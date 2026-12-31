//! Writes down what is said in an audiobook, on this PC. The model for it is loaded once, when the listener wants it;
//! `ear.rs` hears with it, in a process of its own. The page says which file comes next, and keeps the words.
use crate::{
    ear::{HEAR, MODEL, READY, Word},
    google,
    sound::{Bytes, Sound, Unheard},
    stream::{No, Streams},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU16, AtomicU64, Ordering},
    },
};
use tauri::async_runtime::{handle, spawn_blocking};

/// Parakeet TDT 0.6B v3 by NVIDIA (CC BY 4.0), made ready for sherpa-onnx by its makers.
const MODEL_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2";
const MODEL_BYTES: u64 = 488_140_948;
const MODEL_SHA: &str = "45894326b0394a80b928be7f80dad937e94275acd0ebbd8de356c95f4d539f9d";
/// What it needs once it is unpacked, beside the packed file.
const MODEL_ROOM: u64 = 1_300_000_000;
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

/// The page's `ScribeState`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    has_model: bool,
    model_bytes: u64,
}

/// A file of a book, from this moment on.
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub file_id: String,
    pub ext: String,
    pub from_ms: u64,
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
    ear: Mutex<Option<Ear>>,
    /// Counts what was begun or stopped. Whoever finds another number than its own is not wanted any more.
    turn: AtomicU64,
    /// One loads or removes the model at a time.
    model: tokio::sync::Mutex<()>,
}

impl Scribe {
    pub fn new(home: &Path, free: fn(&Path) -> u64, streams: Arc<Streams>) -> Self {
        Self { home: home.join("Listening"), free, streams, ear: Mutex::default(), turn: AtomicU64::new(0), model: Default::default() }
    }

    fn folder(&self) -> PathBuf {
        self.home.join("parakeet-tdt-0.6b-v3-int8")
    }

    pub fn state(&self) -> State {
        let folder = self.folder();
        State { has_model: MODEL.iter().all(|f| folder.join(f).is_file()), model_bytes: MODEL_BYTES }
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
    pub async fn load_model(&self, came: impl Fn(f64)) -> Result<(), Trouble> {
        let _alone = self.model.lock().await;
        if self.state().has_model {
            return Ok(());
        }
        let mine = self.turn.load(Ordering::SeqCst);
        fs::create_dir_all(&self.home)?;
        let packed = self.home.join("model.part");
        let mut here = fs::metadata(&packed).map_or(0, |m| m.len());
        if here > MODEL_BYTES {
            fs::remove_file(&packed)?;
            here = 0;
        }
        if (self.free)(&self.home) < MODEL_BYTES - here + MODEL_ROOM {
            return Err(Trouble::Full);
        }
        if here < MODEL_BYTES {
            let http = google::client().build()?;
            let mut res = http.get(MODEL_URL).header("Range", format!("bytes={here}-")).send().await?.error_for_status()?;
            if res.status() != 206 {
                here = 0; // all of it comes
            }
            let mut file = fs::OpenOptions::new().create(true).write(true).truncate(here == 0).append(here > 0).open(&packed)?;
            while let Some(more) = res.chunk().await? {
                if self.turn.load(Ordering::SeqCst) != mine {
                    return Err(Trouble::Stopped);
                }
                file.write_all(&more)?;
                here += more.len() as u64;
                came(here as f64 / MODEL_BYTES as f64);
            }
            if here < MODEL_BYTES {
                return Err(Trouble::Offline);
            }
        }
        let (new, whole) = (self.home.join("unpacking"), self.folder());
        spawn_blocking(move || {
            let done = unpack(&packed, &new).and_then(|()| {
                let _ = fs::remove_dir_all(&whole);
                fs::rename(&new, &whole)
            });
            if done.is_err() {
                let _ = fs::remove_dir_all(&new);
            }
            // Of no more use, whether it was good or not.
            if done.as_ref().err().is_none_or(|e| e.kind() != io::ErrorKind::StorageFull) {
                let _ = fs::remove_file(&packed);
            }
            done
        })
        .await
        .map_err(|_| Trouble::Failed)??;
        Ok(())
    }

    pub async fn remove_model(self: Arc<Self>) -> Result<(), Trouble> {
        self.stop();
        let _alone = self.model.lock().await;
        let me = self.clone();
        spawn_blocking(move || {
            // Its files are open as long as it lives.
            drop(me.ear.lock().unwrap_or_else(|e| e.into_inner()).take());
            match fs::remove_dir_all(&me.home) {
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
        if !self.state().has_model {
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
            if matches!(done, Err(Trouble::Failed)) {
                *slot = None;
            }
            done
        })
        .await
        .map_err(|_| Trouble::Failed)?
    }

    fn write(&self, slot: &mut Option<Ear>, mine: u64, task: &Task, size: u64, tell: &impl Fn(Option<Heard>)) -> Result<(), Trouble> {
        let is_wanted = || if self.turn.load(Ordering::SeqCst) == mine { Ok(()) } else { Err(Trouble::Stopped) };
        is_wanted()?;
        let why = Arc::new(AtomicU16::new(0));
        let told = |e: Unheard| match e {
            Unheard::Unread(_) => Trouble::from(No(why.load(Ordering::SeqCst))),
            Unheard::Unknown(_) => Trouble::Unknown,
        };
        let bytes = Loaded { streams: self.streams.clone(), id: task.file_id.clone(), size, why: why.clone() };
        let mut sound = Sound::open(bytes, &task.ext, task.from_ms).map_err(told)?;
        let ear = match slot {
            Some(ear) => ear,
            None => slot.insert(Ear::start(&self.folder())?),
        };
        while let Some(piece) = sound.next_piece().map_err(told)? {
            is_wanted()?;
            let words = ear.hear(piece.rate, &piece.samples)?;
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

fn unpack(packed: &Path, to: &Path) -> io::Result<()> {
    let mut file = fs::File::open(packed)?;
    let mut sum = Sha256::new();
    io::copy(&mut file, &mut sum)?;
    if sum.finalize().iter().map(|b| format!("{b:02x}")).collect::<String>() != MODEL_SHA {
        return Err(io::Error::other("another file than expected"));
    }
    unpack_files(fs::File::open(packed)?, to)
}

/// Only the files that are needed, and into this folder, whatever the archive says.
fn unpack_files(packed: impl Read, to: &Path) -> io::Result<()> {
    let _ = fs::remove_dir_all(to);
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
struct Ear {
    child: Child,
    /// None once it is to end.
    input: Option<ChildStdin>,
    output: BufReader<ChildStdout>,
}

impl Ear {
    fn start(model: &Path) -> Result<Self, Trouble> {
        let cores = std::thread::available_parallelism().map_or(2, |n| n.get());
        let mut command = Command::new(std::env::current_exe()?);
        command.arg(HEAR).arg(model).arg((cores / 2).clamp(1, MOST_THREADS).to_string());
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            /// It gets only what the rest of the PC leaves.
            const BELOW_NORMAL: u32 = 0x4000;
            const NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(BELOW_NORMAL | NO_WINDOW);
        }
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

impl Drop for Ear {
    fn drop(&mut self) {
        drop(self.input.take());
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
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
    fn says_why_the_sound_did_not_come() {
        assert_eq!([401, 404, 504, 0].map(|s| Trouble::from(No(s))), [Trouble::Signin, Trouble::Gone, Trouble::Offline, Trouble::Offline]);
    }
}
