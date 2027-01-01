//! Writes down what is said in an audiobook, on this PC. What it needs is loaded once, when the listener wants it. Parakeet
//! is heard with by `ear.rs`, the others by CrispASR, each in a process of its own. The page says which file comes next, and keeps the words.
use crate::{
    ear::{HEAR, MODEL, READY, Word},
    google,
    sound::{Bytes, Sound, Unheard},
    stream::{No, Streams},
};
use reqwest::multipart;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, BufRead, BufReader, Read, Seek, Write},
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU16, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::async_runtime::{handle, spawn_blocking};

/// What can listen. The page's `EarName`.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Name {
    /// Cohere Transcribe 2 (Apache-2.0) on the graphics card.
    Card,
    /// Its small version, on the processor.
    Processor,
    /// Parakeet TDT 0.6B v3 by NVIDIA (CC BY 4.0), made ready for sherpa-onnx by its makers.
    Parakeet,
}

/// A file that is loaded for it, always the same one.
struct Parcel {
    url: &'static str,
    bytes: u64,
    sha: &'static str,
    is: Is,
}
enum Is {
    /// The model itself, under this name.
    Model(&'static str),
    /// The program that hears with it, CrispASR (MIT), with what it needs beside it.
    Program,
    Parakeet,
}

const MODEL_FILE: &str = "model.gguf";
const PROGRAM: &str = "crispasr.exe";
const CARD: [Parcel; 2] = [
    Parcel {
        url: "https://github.com/CrispStrobe/CrispASR/releases/download/v0.8.61/crispasr-windows-x86_64-vulkan.zip",
        bytes: 38_348_609,
        sha: "528de6bcf1c98691a7c6900ab2599c194725b62613b77429ea534b43b70a8071",
        is: Is::Program,
    },
    Parcel {
        url: "https://huggingface.co/cstr/cohere-transcribe-2.0-GGUF/resolve/22225efed010d41d55c7b6e188111088fab07be4/cohere-transcribe-2-q8_0.gguf",
        bytes: 2_313_732_064,
        sha: "4f9e7fa9b5af1f4f993d6984f2218ffa38502a8578dc821f99aecefbea561820",
        is: Is::Model(MODEL_FILE),
    },
];
const PROCESSOR: [Parcel; 2] = [
    Parcel {
        url: "https://github.com/CrispStrobe/CrispASR/releases/download/v0.8.61/crispasr-windows-x86_64-cpu.zip",
        bytes: 10_057_571,
        sha: "35dcb2920a5b0f8f2f9c4f70245baa3ba02b3ad67658e6415273898bb9ae7dee",
        is: Is::Program,
    },
    Parcel {
        url: "https://huggingface.co/cstr/cohere-transcribe-2.0-nano-GGUF/resolve/e6ea048e799a67d0d41085ccb48d72f34a6aaecb/cohere-transcribe-2-nano-q8_0.gguf",
        bytes: 504_498_240,
        sha: "190d17c4cc5eb57cea55d4b8dae41ec1c033c6f7e8a7bd1efcd526d0cc4e9037",
        is: Is::Model(MODEL_FILE),
    },
];
const PARAKEET: [Parcel; 1] = [Parcel {
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2",
    bytes: 488_140_948,
    sha: "45894326b0394a80b928be7f80dad937e94275acd0ebbd8de356c95f4d539f9d",
    is: Is::Parakeet,
}];

impl Name {
    fn parcels(self) -> &'static [Parcel] {
        match self {
            Name::Card => &CARD,
            Name::Processor => &PROCESSOR,
            Name::Parakeet => &PARAKEET,
        }
    }
    fn bytes(self) -> u64 {
        self.parcels().iter().map(|p| p.bytes).sum()
    }
    /// What it takes once it is here.
    fn room(self) -> u64 {
        match self {
            Name::Card => 2_420_000_000,
            Name::Processor => 530_000_000,
            Name::Parakeet => 670_000_000,
        }
    }
    fn folder(self) -> &'static str {
        match self {
            Name::Card => "cohere-transcribe-2-q8_0",
            Name::Processor => "cohere-transcribe-2-nano-q8_0",
            Name::Parakeet => "parakeet-tdt-0.6b-v3-int8",
        }
    }
    fn files(self) -> &'static [&'static str] {
        if self == Name::Parakeet { &MODEL } else { &[PROGRAM, MODEL_FILE] }
    }
}

/// While something is unpacked it is there twice.
const MORE_ROOM: u64 = 650_000_000;
/// A graphics card with less memory has no place for it beside what else it shows.
const CARD_MEMORY: u64 = 5_500_000_000;
/// How much more likely a name of the book becomes where it sounds like one.
const NAMES_COUNT: &str = "4.0";
/// The first time, a graphics card needs a while to get ready.
const READY_WITHIN: Duration = Duration::from_secs(180);
const HEARD_WITHIN: Duration = Duration::from_secs(180);
/// A part of a file is asked for at once.
const AHEAD: u64 = 4 * 1024 * 1024;
/// More threads hardly make it faster, and the PC is needed for other things.
const MOST_THREADS: usize = 4;

/// Why it stopped. The page's `ScribeTrouble`.
#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Trouble {
    /// The page wanted it.
    Stopped,
    Offline,
    Signin,
    Gone,
    Full,
    /// This kind of sound Bard can't take apart.
    Unknown,
    /// The model isn't here.
    Model,
    /// The graphics card did not do it: too much else is on it, or its driver is too old.
    Card,
    Failed,
}

impl From<No> for Trouble {
    fn from(No(status): No) -> Self {
        match status {
            401 => Trouble::Signin,
            404 | 416 => Trouble::Gone,
            _ => Trouble::Offline,
        }
    }
}
impl From<reqwest::Error> for Trouble {
    fn from(_: reqwest::Error) -> Self {
        Trouble::Offline
    }
}
impl From<io::Error> for Trouble {
    fn from(e: io::Error) -> Self {
        if e.kind() == io::ErrorKind::StorageFull { Trouble::Full } else { Trouble::Failed }
    }
}

/// The page's `Ears`.
#[derive(Serialize)]
pub struct State {
    ears: Vec<Known>,
    card: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Known {
    name: Name,
    bytes: u64,
    room: u64,
    is_here: bool,
}

/// A file of a book, from this moment on.
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub file_id: String,
    pub ext: String,
    pub from_ms: u64,
    /// Those that may be said, the most frequent first.
    pub names: Vec<String>,
    pub ear: Name,
}

/// What was said in a piece of the file. The times are the file's.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Heard {
    pub to_ms: u64,
    pub words: Vec<(u64, String, u8)>,
}

pub struct Scribe {
    /// The model's own folder.
    home: PathBuf,
    free: fn(&Path) -> u64,
    streams: Arc<Streams>,
    /// Kept between two files: reading the model takes seconds.
    ear: Mutex<Option<(Name, Ear)>>,
    /// Counts what was begun or stopped. Whoever finds another number than its own is not wanted any more.
    turn: AtomicU64,
    /// One loads or removes the model at a time.
    model: tokio::sync::Mutex<()>,
}

impl Scribe {
    pub fn new(home: &Path, free: fn(&Path) -> u64, streams: Arc<Streams>) -> Self {
        Self { home: home.join("Listening"), free, streams, ear: Mutex::default(), turn: AtomicU64::new(0), model: Default::default() }
    }

    fn folder(&self, ear: Name) -> PathBuf {
        self.home.join(ear.folder())
    }

    fn has(&self, ear: Name) -> bool {
        let folder = self.folder(ear);
        ear.files().iter().all(|f| folder.join(f).is_file())
    }

    pub fn state(&self) -> State {
        // What CrispASR is made for; processors since 2013 have it.
        #[cfg(target_arch = "x86_64")]
        let can = std::is_x86_feature_detected!("avx2");
        #[cfg(not(target_arch = "x86_64"))]
        let can = false;
        let all = if can { &[Name::Card, Name::Processor, Name::Parakeet][..] } else { &[Name::Parakeet] };
        State { ears: all.iter().map(|&name| Known { name, bytes: name.bytes(), room: name.room(), is_here: self.has(name) }).collect(), card: if can { card() } else { None } }
    }

    /// The one that writes stops soon. So does the loading of the model.
    pub fn stop(&self) {
        self.turn.fetch_add(1, Ordering::SeqCst);
    }

    /// Nothing more to write for now: its memory is given back.
    pub fn rest(self: &Arc<Self>) {
        self.stop();
        let me = self.clone();
        // It may be in use for a moment yet.
        spawn_blocking(move || drop(me.ear.lock().unwrap_or_else(|e| e.into_inner()).take()));
    }

    // ---- the model

    /// What was loaded before stays, and the rest is added to it.
    pub async fn load_model(&self, ear: Name, came: impl Fn(f64)) -> Result<(), Trouble> {
        let _alone = self.model.lock().await;
        if self.has(ear) {
            return Ok(());
        }
        let mine = self.turn.load(Ordering::SeqCst);
        fs::create_dir_all(&self.home)?;
        let part_of = |p: &Parcel| self.home.join(format!("{}.part", &p.sha[..16]));
        let here: u64 = ear.parcels().iter().map(|p| fs::metadata(part_of(p)).map_or(0, |m| m.len().min(p.bytes))).sum();
        if (self.free)(&self.home) < ear.bytes() - here + MORE_ROOM {
            return Err(Trouble::Full);
        }
        // Put together beside it: what is in the folder is whole.
        let (new, whole) = (self.home.join("unpacking"), self.folder(ear));
        let _ = fs::remove_dir_all(&new);
        let mut before = 0;
        for parcel in ear.parcels() {
            self.fetch(parcel, &part_of(parcel), mine, |bytes| came((before + bytes) as f64 / ear.bytes() as f64)).await?;
            before += parcel.bytes;
        }
        let parts: Vec<(&'static Parcel, PathBuf)> = ear.parcels().iter().map(|p| (p, part_of(p))).collect();
        spawn_blocking(move || {
            let done = (|| {
                for (parcel, part) in &parts {
                    if let Err(e) = unpack(parcel, part, &new) {
                        // Of no more use, unless there was no room for what is in it.
                        if e.kind() != io::ErrorKind::StorageFull {
                            let _ = fs::remove_file(part);
                        }
                        return Err(e);
                    }
                }
                let _ = fs::remove_dir_all(&whole);
                fs::rename(&new, &whole)
            })();
            match done {
                Ok(()) => parts.iter().for_each(|(_, part)| drop(fs::remove_file(part))),
                Err(_) => drop(fs::remove_dir_all(&new)),
            }
            done
        })
        .await
        .map_err(|_| Trouble::Failed)??;
        Ok(())
    }

    async fn fetch(&self, parcel: &Parcel, part: &Path, mine: u64, came: impl Fn(u64)) -> Result<(), Trouble> {
        let mut here = fs::metadata(part).map_or(0, |m| m.len());
        if here > parcel.bytes {
            fs::remove_file(part)?;
            here = 0;
        }
        if here == parcel.bytes {
            return Ok(());
        }
        let http = google::client().build()?;
        let mut res = http.get(parcel.url).header("Range", format!("bytes={here}-")).send().await?.error_for_status()?;
        if res.status() != 206 {
            here = 0; // all of it comes
        }
        let mut file = fs::OpenOptions::new().create(true).write(true).truncate(here == 0).append(here > 0).open(part)?;
        while let Some(more) = res.chunk().await? {
            if self.turn.load(Ordering::SeqCst) != mine {
                return Err(Trouble::Stopped);
            }
            file.write_all(&more)?;
            here += more.len() as u64;
            came(here);
        }
        if here < parcel.bytes { Err(Trouble::Offline) } else { Ok(()) }
    }

    pub async fn remove_model(self: Arc<Self>, ear: Name) -> Result<(), Trouble> {
        let _alone = self.model.lock().await;
        let me = self.clone();
        spawn_blocking(move || {
            let mut slot = me.ear.lock().unwrap_or_else(|e| e.into_inner());
            // Its files are open as long as it lives.
            if slot.as_ref().is_some_and(|(name, _)| *name == ear) {
                *slot = None;
            }
            match fs::remove_dir_all(me.folder(ear)) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e.into()),
                _ => Ok(()),
            }
        })
        .await
        .map_err(|_| Trouble::Failed)?
    }

    // ---- writing

    /// Tells each piece as it is done, to the end of the file, and None after the last.
    pub async fn write_down(self: Arc<Self>, task: Task, tell: impl Fn(Option<Heard>) + Send + 'static) -> Result<(), Trouble> {
        if !self.has(task.ear) {
            return Err(Trouble::Model);
        }
        let mine = self.turn.fetch_add(1, Ordering::SeqCst) + 1;
        // The size that Drive says, not the one that was listed.
        let (_, size) = self.streams.bytes(&task.file_id, 0, 0).await?;
        let size = size.ok_or(Trouble::Gone)?;
        spawn_blocking(move || {
            let mut slot = self.ear.lock().unwrap_or_else(|e| e.into_inner());
            let done = self.write(&mut slot, mine, &task, size, &tell);
            // One that failed may be in any state.
            if matches!(done, Err(Trouble::Failed | Trouble::Card)) {
                *slot = None;
            }
            done
        })
        .await
        .map_err(|_| Trouble::Failed)?
    }

    fn write(&self, slot: &mut Option<(Name, Ear)>, mine: u64, task: &Task, size: u64, tell: &impl Fn(Option<Heard>)) -> Result<(), Trouble> {
        let is_wanted = || if self.turn.load(Ordering::SeqCst) == mine { Ok(()) } else { Err(Trouble::Stopped) };
        is_wanted()?;
        let why = Arc::new(AtomicU16::new(0));
        let told = |e: Unheard| match e {
            Unheard::Unread(_) => Trouble::from(No(why.load(Ordering::SeqCst))),
            Unheard::Unknown(_) => Trouble::Unknown,
        };
        let bytes = Loaded { streams: self.streams.clone(), id: task.file_id.clone(), size, why: why.clone() };
        let mut sound = Sound::open(bytes, &task.ext, task.from_ms).map_err(told)?;
        // Whatever goes wrong in there, for the listener it is the graphics card.
        let of_ear = |e: Trouble| if task.ear == Name::Card && e == Trouble::Failed { Trouble::Card } else { e };
        if slot.as_ref().is_none_or(|(name, _)| *name != task.ear) {
            *slot = None;
            *slot = Some((task.ear, Ear::start(task.ear, &self.folder(task.ear)).map_err(of_ear)?));
        }
        let (_, ear) = slot.as_mut().ok_or(Trouble::Failed)?;
        let names = task.names.iter().filter(|n| !n.contains(',')).map(String::as_str).collect::<Vec<_>>().join(",");
        while let Some(piece) = sound.next_piece().map_err(told)? {
            is_wanted()?;
            let words = ear.hear(piece.rate, &piece.samples, &names).map_err(of_ear)?;
            is_wanted()?;
            tell(Some(Heard { to_ms: piece.to_ms(), words: words.into_iter().map(|(ms, word, sure)| (piece.from_ms + u64::from(ms), word, sure)).collect() }));
        }
        tell(None);
        Ok(())
    }
}

/// A file in Drive, or kept on this PC.
struct Loaded {
    streams: Arc<Streams>,
    id: String,
    size: u64,
    /// The status of what went wrong.
    why: Arc<AtomicU16>,
}

impl Bytes for Loaded {
    fn at(&self, from: u64) -> Result<Vec<u8>, String> {
        let to = (from + AHEAD).min(self.size) - 1;
        match handle().block_on(self.streams.bytes(&self.id, from, to)) {
            Ok((bytes, _)) => Ok(bytes),
            Err(No(status)) => {
                self.why.store(status, Ordering::SeqCst);
                Err(format!("Drive said {status}"))
            }
        }
    }
    fn size(&self) -> u64 {
        self.size
    }
}

/// The strongest graphics card with enough memory of its own.
fn card() -> Option<String> {
    #[cfg(windows)]
    {
        use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE, IDXGIFactory1};
        let factory: IDXGIFactory1 = unsafe { CreateDXGIFactory1() }.ok()?;
        (0..)
            .map_while(|i| unsafe { factory.EnumAdapters1(i) }.ok())
            .filter_map(|a| unsafe { a.GetDesc1() }.ok())
            .filter(|d| d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 == 0 && d.DedicatedVideoMemory as u64 >= CARD_MEMORY)
            .max_by_key(|d| d.DedicatedVideoMemory)
            .map(|d| String::from_utf16_lossy(&d.Description).trim_end_matches('\0').to_owned())
    }
    #[cfg(not(windows))]
    {
        let _ = CARD_MEMORY;
        None
    }
}

fn unpack(parcel: &Parcel, part: &Path, to: &Path) -> io::Result<()> {
    let mut file = fs::File::open(part)?;
    let mut sum = Sha256::new();
    io::copy(&mut file, &mut sum)?;
    drop(file);
    if sum.finalize().iter().map(|b| format!("{b:02x}")).collect::<String>() != parcel.sha {
        return Err(io::Error::other("another file than expected"));
    }
    fs::create_dir_all(to)?;
    match parcel.is {
        Is::Model(name) => fs::rename(part, to.join(name)),
        Is::Program => unzip(fs::File::open(part)?, to),
        Is::Parakeet => unpack_files(fs::File::open(part)?, to),
    }
}

/// All its files into this one folder, whatever the archive says.
fn unzip(packed: impl Read + Seek, to: &Path) -> io::Result<()> {
    let mut all = zip::ZipArchive::new(BufReader::new(packed)).map_err(io::Error::other)?;
    for i in 0..all.len() {
        let mut entry = all.by_index(i).map_err(io::Error::other)?;
        if entry.is_dir() {
            continue;
        }
        // Made on Windows: its names can have either stroke.
        let name = entry.name().rsplit(['/', '\\']).next().unwrap_or_default().to_owned();
        if name.is_empty() || name == ".." || name.contains(':') {
            return Err(io::Error::other("a strange name"));
        }
        let mut file = fs::File::create(to.join(name))?;
        io::copy(&mut entry, &mut file)?;
        file.sync_all()?;
    }
    if to.join(PROGRAM).is_file() { Ok(()) } else { Err(io::Error::other("files are missing")) }
}

/// Only the files that are needed, and into this folder, whatever the archive says.
fn unpack_files(packed: impl Read, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    let mut all = tar::Archive::new(bzip2::read::BzDecoder::new(BufReader::new(packed)));
    let mut missing: Vec<&str> = MODEL.to_vec();
    for entry in all.entries()? {
        let mut entry = entry?;
        let name = entry.path()?.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_owned();
        if let Some(i) = missing.iter().position(|m| *m == name) {
            let mut file = fs::File::create(to.join(missing.remove(i)))?;
            io::copy(&mut entry, &mut file)?;
            file.sync_all()?;
        }
    }
    if missing.is_empty() { Ok(()) } else { Err(io::Error::other("files are missing")) }
}

/// The process that hears.
enum Ear {
    Own(Own),
    Server(Server),
}

impl Ear {
    fn start(name: Name, model: &Path) -> Result<Self, Trouble> {
        Ok(match name {
            Name::Parakeet => Ear::Own(Own::start(model)?),
            _ => Ear::Server(Server::start(model, name == Name::Card)?),
        })
    }
    fn hear(&mut self, rate: u32, samples: &[f32], names: &str) -> Result<Vec<Word>, Trouble> {
        match self {
            Ear::Own(ear) => ear.hear(rate, samples),
            Ear::Server(ear) => ear.hear(rate, samples, names),
        }
    }
}

/// It gets only what the rest of the PC leaves, and no window.
fn quietly(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const BELOW_NORMAL: u32 = 0x4000;
        const NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(BELOW_NORMAL | NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = command;
}
fn cores() -> usize {
    std::thread::available_parallelism().map_or(2, |n| n.get())
}

/// Bard itself, see `ear.rs`.
struct Own {
    child: Child,
    /// None once it is to end.
    input: Option<ChildStdin>,
    output: BufReader<ChildStdout>,
}

impl Own {
    fn start(model: &Path) -> Result<Self, Trouble> {
        let mut command = Command::new(std::env::current_exe()?);
        command.arg(HEAR).arg(model).arg((cores() / 2).clamp(1, MOST_THREADS).to_string());
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        quietly(&mut command);
        let mut child = command.spawn()?;
        let input = child.stdin.take();
        let output = BufReader::new(child.stdout.take().ok_or(Trouble::Failed)?);
        let mut ear = Self { child, input, output };
        if ear.line()? != READY {
            return Err(Trouble::Failed);
        }
        Ok(ear)
    }

    fn line(&mut self) -> Result<String, Trouble> {
        let mut line = String::new();
        self.output.read_line(&mut line).map_err(|_| Trouble::Failed)?;
        Ok(line.trim_end().to_owned())
    }

    fn hear(&mut self, rate: u32, samples: &[f32]) -> Result<Vec<Word>, Trouble> {
        let mut bytes = Vec::with_capacity(8 + samples.len() * 4);
        bytes.extend(rate.to_le_bytes());
        bytes.extend((samples.len() as u32).to_le_bytes());
        samples.iter().for_each(|s| bytes.extend(s.to_le_bytes()));
        let input = self.input.as_mut().ok_or(Trouble::Failed)?;
        input.write_all(&bytes).and_then(|()| input.flush()).map_err(|_| Trouble::Failed)?;
        // An empty line is that of one that has ended.
        serde_json::from_str(&self.line()?).map_err(|_| Trouble::Failed)
    }
}

impl Drop for Own {
    fn drop(&mut self) {
        drop(self.input.take());
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// CrispASR. It answers on a port of this PC, which nobody else can use without the key.
struct Server {
    child: Child,
    /// It ends with Bard, also when Bard is ended by force.
    #[cfg(windows)]
    _tie: Option<std::os::windows::io::OwnedHandle>,
    http: reqwest::Client,
    url: String,
    key: String,
}

#[derive(Deserialize)]
struct Answer {
    segments: Vec<Segment>,
}
#[derive(Deserialize)]
struct Segment {
    #[serde(default)]
    words: Vec<Said>,
}
#[derive(Deserialize)]
struct Said {
    word: String,
    start: f64,
}

impl Server {
    fn start(model: &Path, on_card: bool) -> Result<Self, Trouble> {
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?.local_addr()?.port();
        let mut key = [0; 24];
        getrandom::fill(&mut key).map_err(|_| Trouble::Failed)?;
        let key: String = key.iter().map(|b| format!("{b:02x}")).collect();
        let mut command = Command::new(model.join(PROGRAM));
        command.current_dir(model).arg("--server").arg("-m").arg(model.join(MODEL_FILE));
        command.args(["--host", "127.0.0.1", "--port", &port.to_string()]);
        if on_card {
            command.args(["--gpu-backend", "vulkan", "-t", "2"]);
        } else {
            command.args(["--no-gpu", "-t", &(cores() / 2).clamp(1, MOST_THREADS * 2).to_string()]);
        }
        command.env("CRISPASR_API_KEYS", &key).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        quietly(&mut command);
        let child = command.spawn()?;
        let http = reqwest::Client::builder().no_proxy().timeout(HEARD_WITHIN).build().map_err(|_| Trouble::Failed)?;
        let mut ear = Self {
            #[cfg(windows)]
            _tie: tie(&child),
            child,
            http,
            url: format!("http://127.0.0.1:{port}"),
            key,
        };
        let began = Instant::now();
        while !ear.is_ready() {
            if began.elapsed() > READY_WITHIN || ear.child.try_wait()?.is_some() {
                return Err(Trouble::Failed);
            }
            std::thread::sleep(Duration::from_millis(200));
        }
        Ok(ear)
    }

    fn is_ready(&self) -> bool {
        handle().block_on(async { self.http.get(format!("{}/health", self.url)).timeout(Duration::from_secs(5)).send().await.is_ok_and(|r| r.status() == 200) })
    }

    fn hear(&mut self, rate: u32, samples: &[f32], names: &str) -> Result<Vec<Word>, Trouble> {
        let file = multipart::Part::bytes(wav(rate, samples)).file_name("piece.wav");
        let mut form = multipart::Form::new().part("file", file).text("response_format", "verbose_json");
        if !names.is_empty() {
            form = form.text("hotwords", names.to_owned()).text("hotwords_boost", NAMES_COUNT);
        }
        let asked = self.http.post(format!("{}/v1/audio/transcriptions", self.url)).bearer_auth(&self.key).multipart(form);
        let answer: Answer = handle().block_on(async { asked.send().await?.error_for_status()?.json().await }).map_err(|_| Trouble::Failed)?;
        Ok(answer.segments.into_iter().flat_map(|s| s.words).filter(|w| !w.word.trim().is_empty()).map(|w| ((w.start.max(0.0) * 1000.0).round() as u32, w.word.trim().to_owned(), 100)).collect())
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(windows)]
fn tie(child: &Child) -> Option<std::os::windows::io::OwnedHandle> {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows::Win32::{
        Foundation::HANDLE,
        System::JobObjects::{AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation, SetInformationJobObject},
    };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    unsafe {
        let job = OwnedHandle::from_raw_handle(CreateJobObjectW(None, None).ok()?.0);
        let handle = HANDLE(job.as_raw_handle());
        SetInformationJobObject(handle, JobObjectExtendedLimitInformation, (&raw const limits).cast(), size_of_val(&limits) as u32).ok()?;
        AssignProcessToJobObject(handle, HANDLE(child.as_raw_handle())).ok()?;
        Some(job)
    }
}

/// One channel, 16 bits.
fn wav(rate: u32, samples: &[f32]) -> Vec<u8> {
    let size = samples.len() as u32 * 2;
    let mut out = Vec::with_capacity(44 + size as usize);
    out.extend(b"RIFF");
    out.extend((36 + size).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(1u16.to_le_bytes());
    out.extend(1u16.to_le_bytes());
    out.extend(rate.to_le_bytes());
    out.extend((rate * 2).to_le_bytes());
    out.extend(2u16.to_le_bytes());
    out.extend(16u16.to_le_bytes());
    out.extend(b"data");
    out.extend(size.to_le_bytes());
    samples.iter().for_each(|s| out.extend(((s.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes()));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn archive(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut tar = tar::Builder::new(bzip2::write::BzEncoder::new(Vec::new(), bzip2::Compression::fast()));
        for (name, bytes) in files {
            let mut head = tar::Header::new_gnu();
            head.set_size(bytes.len() as u64);
            head.set_mode(0o644);
            tar.append_data(&mut head, name, *bytes).unwrap();
        }
        tar.into_inner().unwrap().finish().unwrap()
    }

    #[test]
    fn unpacks_only_what_the_model_needs() {
        let home = std::env::temp_dir().join(format!("bard-scribe-{}", std::process::id()));
        let mut files: Vec<(String, &[u8])> = MODEL.iter().map(|m| (format!("model/{m}"), &b"x"[..])).collect();
        files.push(("model/README.md".into(), b"no"));
        let named: Vec<(&str, &[u8])> = files.iter().map(|(n, b)| (n.as_str(), *b)).collect();
        unpack_files(&archive(&named)[..], &home).unwrap();
        let mut here: Vec<_> = fs::read_dir(&home).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        here.sort();
        let mut wanted = MODEL.map(String::from).to_vec();
        wanted.sort();
        assert_eq!(here, wanted);
        assert!(unpack_files(&archive(&named[1..])[..], &home).is_err());
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn unpacks_the_program_into_one_folder() {
        let home = std::env::temp_dir().join(format!("bard-program-{}", std::process::id()));
        fs::create_dir_all(&home).unwrap();
        let packed = |names: &[&str]| {
            let mut zip = zip::ZipWriter::new(io::Cursor::new(Vec::new()));
            for name in names {
                zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
                zip.write_all(b"x").unwrap();
            }
            zip.finish().unwrap()
        };
        assert!(unzip(packed(&["a/LICENSE"]), &home).is_err());
        unzip(packed(&["a\\crispasr.exe", "../../b/c.dll"]), &home).unwrap();
        assert!(home.join("crispasr.exe").is_file() && home.join("c.dll").is_file());
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn reads_what_the_program_heard() {
        let said = r#"{"text": "And so,", "segments": [{"id": 0, "words": [{"word": "And", "start": 0.32, "end": 0.58}, {"word": "so,", "start": 0.58, "end": 0.96}]}, {"id": 1, "text": ""}]}"#;
        let words: Vec<_> = serde_json::from_str::<Answer>(said).unwrap().segments.into_iter().flat_map(|s| s.words).map(|w| (w.start, w.word)).collect();
        assert_eq!(words, [(0.32, "And".into()), (0.58, "so,".into())]);
        let sound = wav(24_000, &[0.0, 1.0, -2.0]);
        assert_eq!((sound.len(), &sound[44..]), (50, &[0, 0, 0xff, 0x7f, 0x01, 0x80][..]));
    }

    #[test]
    fn says_why_the_sound_did_not_come() {
        assert_eq!([401, 404, 504, 0].map(|s| Trouble::from(No(s))), [Trouble::Signin, Trouble::Gone, Trouble::Offline, Trouble::Offline]);
    }
}
