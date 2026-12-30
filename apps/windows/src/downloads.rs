//! Books kept on this PC. They are loaded one after the other, in the order they were asked for, and go on where they
//! were when Bard starts again.
//!
//! Each book has a folder of its own, named by `folder_of`, with its files as they are in Drive and `book.json`, which
//! says what it is and how it stands. A file still on its way ends in `.part`. The folder they all lie in is the
//! listener's choice; books from the one before move over when nothing else is to do.
use crate::stream::{No, Streams, is_id};
use reqwest::header::CONTENT_RANGE;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs, io,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{
    sync::{Notify, watch},
    time::timeout,
};

/// Left free, for Windows and for the places.
const KEEP_FREE: u64 = 500 * 1024 * 1024;
const TELL_EVERY: Duration = Duration::from_millis(500);
/// So much comes before it is written, and before another look at whether the book is still wanted.
const PIECE: usize = 1024 * 1024;
/// This many times in a row without a byte, and there is no connection.
const TRIES: u32 = 3;
const AGAIN: Duration = Duration::from_secs(1);
/// Without a connection. `wake` ends it sooner.
const LATER: Duration = Duration::from_secs(30);
/// The page waits 5 s for its books.
const PATIENCE: Duration = Duration::from_secs(4);
const ABOUT: &str = "book.json";
const LEFT: &str = "left.json";
const MOVING: &str = ".moving";

/// A file as Drive listed it. The page's `DownloadedPart`.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct File {
    pub file_id: String,
    pub size: u64,
    #[serde(default)]
    pub md5: Option<String>,
    #[serde(default)]
    pub modified: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Wanted {
    pub book_id: String,
    pub parts: Vec<File>,
}

/// The page's `DownloadWhy`.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Why {
    Signin,
    Full,
    Gone,
    Changed,
    Other,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
enum Stand {
    Queued,
    Whole,
    Failed(Why),
}

#[derive(Serialize, Deserialize, Clone)]
struct Kept {
    #[serde(flatten)]
    want: Wanted,
    stand: Stand,
    /// When it was asked for: the queue's order.
    asked: u64,
}

struct Book {
    kept: Kept,
    dir: PathBuf,
}

impl Book {
    fn save(&self) -> io::Result<()> {
        write_whole(&self.dir.join(ABOUT), &serde_json::to_vec(&self.kept)?)
    }
    fn has(&self, f: &File) -> bool {
        fs::metadata(self.dir.join(&f.file_id)).is_ok_and(|m| m.len() == f.size)
    }
    fn here(&self) -> u64 {
        self.kept.want.parts.iter().map(|f| if self.has(f) { f.size } else { fs::metadata(self.dir.join(half(f))).map_or(0, |m| m.len().min(f.size)) }).sum()
    }
    fn total(&self) -> u64 {
        self.kept.want.parts.iter().map(|f| f.size).sum()
    }
}

/// The page's `NativeDownload`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub book_id: String,
    pub state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub done: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waits: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub why: Option<Why>,
}

#[derive(Serialize)]
pub struct Whole {
    #[serde(flatten)]
    want: Wanted,
    bytes: u64,
}

/// The page's `NativeDownloads`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct All {
    whole: Vec<Whole>,
    loading: Vec<Report>,
    free_bytes: u64,
}

/// Which folders hold books: the one for new ones, and those that books may still be in.
#[derive(Serialize, Deserialize, Clone, Default)]
struct Places {
    chosen: Option<PathBuf>,
    #[serde(default)]
    before: Vec<PathBuf>,
}

struct Shelf {
    places: Places,
    books: Vec<Book>,
    /// The book that loads, and how much of it is here.
    going: Option<(String, u64)>,
    offline: bool,
    /// Folders that hold books and haven't been read: not yet, or their disk isn't there.
    unread: Vec<PathBuf>,
    /// Books that couldn't move to the chosen folder. Not tried again until another one is chosen, or Bard starts.
    stuck: HashSet<PathBuf>,
}

pub struct Downloads {
    /// This Bard, on this PC.
    me: String,
    usual: PathBuf,
    places_file: PathBuf,
    free: fn(&Path) -> u64,
    tell: Box<dyn Fn(Report) + Send + Sync>,
    shelf: Mutex<Shelf>,
    wake: Notify,
    /// The folders were read, as far as they are there.
    ready: watch::Sender<bool>,
}

fn half(f: &File) -> String {
    format!("{}.part", f.file_id)
}

/// An id could be longer than a name may be, or no name at all.
fn folder_of(book_id: &str) -> String {
    Sha256::digest(book_id).iter().take(16).map(|b| format!("{b:02x}")).collect()
}

fn write_whole(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let new = path.with_extension("new");
    let mut file = fs::File::create(&new)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(new, path)
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_micros() as u64)
}

/// Whether both lead to one folder: `Z:\\` and `\\\\nas\\x` can, and names that differ only in capitals.
fn same(a: &Path, b: &Path) -> bool {
    a == b || matches!((fs::canonicalize(a), fs::canonicalize(b)), (Ok(a), Ok(b)) if a == b)
}

/// In a book's folder while it is brought here or taken away, so that the next start can finish that.
#[derive(Serialize, Deserialize)]
struct Left {
    /// Two PCs can share a folder: only the one that wrote it.
    by: String,
    files: Vec<String>,
}

fn names(parts: &[File]) -> Vec<String> {
    parts.iter().map(|f| f.file_id.clone()).collect()
}

fn gone(done: io::Result<()>) -> io::Result<()> {
    done.or_else(|e| if e.kind() == io::ErrorKind::NotFound { Ok(()) } else { Err(e) })
}

/// Takes a book's folder away, but never what Bard didn't put there: what else is in it stays, and the folder too.
fn clear(dir: &Path, files: Vec<String>, me: &str) -> io::Result<()> {
    if !dir.exists() {
        return Ok(());
    }
    let left = Left { by: me.into(), files };
    let _ = write_whole(&dir.join(LEFT), &serde_json::to_vec(&left)?);
    // First the word of it: what is left of the rest is then nobody's.
    gone(fs::remove_file(dir.join(ABOUT)))?;
    let mut done = gone(fs::remove_file(dir.join("book.new"))).and(gone(fs::remove_file(dir.join("left.new"))));
    for name in left.files.iter().filter(|f| is_id(f)) {
        for ending in ["", ".part", MOVING] {
            done = done.and(gone(fs::remove_file(dir.join(format!("{name}{ending}")))));
        }
    }
    done?;
    gone(fs::remove_file(dir.join(LEFT)))?;
    let _ = fs::remove_dir(dir); // not when something else is in it
    Ok(())
}

/// Copied to a name of its own first: Windows makes a file as long as it will be before anything is in it.
fn bring(from: &Path, to: &Path, name: &str) -> io::Result<bool> {
    let size = match fs::metadata(from.join(name)) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
        m => m?.len(),
    };
    let new = to.join(format!("{name}{MOVING}"));
    fs::copy(from.join(name), &new)?;
    let file = fs::OpenOptions::new().append(true).open(&new)?;
    file.sync_all()?;
    if file.metadata()?.len() != size {
        return Err(io::Error::other("not all of it came"));
    }
    drop(file);
    fs::rename(new, to.join(name))?;
    Ok(true)
}

/// None: the folder can't be reached.
fn read_books(root: &Path, me: &str) -> Option<Vec<Book>> {
    let all = fs::read_dir(root).ok()?;
    let is_ours = |name: &str| name.len() == 32 && name.bytes().all(|b| b.is_ascii_hexdigit());
    let books = all
        .flatten()
        .filter(|e| e.file_name().to_str().is_some_and(is_ours))
        .filter_map(|e| {
            let dir = e.path();
            // Bard ended while it was taken away, or brought here.
            if let Err(e) = fs::metadata(dir.join(ABOUT))
                && e.kind() == io::ErrorKind::NotFound
            {
                let left: Left = serde_json::from_slice(&fs::read(dir.join(LEFT)).ok()?).ok()?;
                if left.by == me {
                    let _ = clear(&dir, left.files, me);
                }
                return None;
            }
            let kept: Kept = serde_json::from_slice(&fs::read(dir.join(ABOUT)).ok()?).ok()?;
            // Only what this has written itself.
            let ours = e.file_name() == *folder_of(&kept.want.book_id) && kept.want.parts.iter().all(|f| is_id(&f.file_id));
            ours.then_some(Book { kept, dir })
        })
        .collect();
    Some(books)
}

enum Stop {
    /// Cancelled, or asked for with other files.
    Unwanted,
    Failed(Why),
    /// Drive can't be reached.
    Offline,
    /// Drive says no, but maybe only because it was asked too often.
    Refused,
}

impl From<No> for Stop {
    fn from(No(status): No) -> Self {
        match status {
            401 => Stop::Failed(Why::Signin),
            404 => Stop::Failed(Why::Gone),
            416 => Stop::Failed(Why::Changed),
            403 | 429 => Stop::Refused,
            400..=499 => Stop::Failed(Why::Other),
            _ => Stop::Offline,
        }
    }
}

impl Downloads {
    /// `home`: where Bard keeps its own things on this PC.
    pub fn open(home: &Path, free: fn(&Path) -> u64, tell: impl Fn(Report) + Send + Sync + 'static) -> Self {
        let (usual, places_file) = (home.join("Books"), home.join("downloads.json"));
        let places: Places = fs::read(&places_file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let unread = [places.chosen.as_ref().unwrap_or(&usual)].into_iter().chain(&places.before).cloned().collect();
        let shelf = Mutex::new(Shelf { places, books: Vec::new(), going: None, offline: false, unread, stuck: HashSet::new() });
        let me = format!("{} {}", std::env::var("COMPUTERNAME").unwrap_or_default(), home.display());
        Self { me, usual, places_file, free, tell: Box::new(tell), shelf, wake: Notify::new(), ready: watch::Sender::new(false) }
    }

    /// Finds the books in the folders that weren't read yet. A disk that is away can take long to say so.
    fn read(&self) {
        let unread = self.shelf().unread.clone();
        for root in unread {
            let Some(found) = read_books(&root, &self.me) else { continue };
            let mut shelf = self.shelf();
            shelf.unread.retain(|r| *r != root);
            for mut book in found {
                // Somebody has taken a file away: it comes again.
                if book.kept.stand == Stand::Whole && !book.kept.want.parts.iter().all(|f| book.has(f)) {
                    book.kept.stand = Stand::Queued;
                }
                let id = book.kept.want.book_id.clone();
                if let Some(i) = shelf.books.iter().position(|b| b.kept.want.book_id == id) {
                    if same(&shelf.books[i].dir, &book.dir) {
                        continue;
                    }
                    // Bard ended just after it was moved, or it was asked for again while this disk was away.
                    let is_whole = |b: &Book| b.kept.stand == Stand::Whole;
                    let other = if is_whole(&book) && !is_whole(&shelf.books[i]) { std::mem::replace(&mut shelf.books[i], book) } else { book };
                    let _ = clear(&other.dir, names(&other.kept.want.parts), &self.me);
                } else {
                    shelf.books.push(book);
                }
                self.say(&shelf, &id);
            }
            shelf.books.sort_by_key(|b| b.kept.asked);
        }
        self.ready.send_replace(true);
    }

    /// Before the page asks for anything. Not for ever: what comes later is told.
    pub async fn ready(&self) {
        let _ = timeout(PATIENCE, self.ready.subscribe().wait_for(|r| *r)).await;
    }

    fn shelf(&self) -> MutexGuard<'_, Shelf> {
        self.shelf.lock().unwrap()
    }

    fn root(&self, shelf: &Shelf) -> PathBuf {
        shelf.places.chosen.clone().unwrap_or_else(|| self.usual.clone())
    }

    /// The connection may be back, or somebody signed in.
    pub fn wake(&self) {
        self.wake.notify_one();
    }

    // ---- what the page asks

    pub fn add(&self, want: Wanted) -> io::Result<()> {
        if want.parts.is_empty() || !want.parts.iter().all(|f| is_id(&f.file_id)) {
            return Err(io::Error::other("no files"));
        }
        let mut shelf = self.shelf();
        if shelf.books.iter().any(|b| b.kept.want == want && b.kept.stand == Stand::Queued) {
            self.say(&shelf, &want.book_id);
            self.wake();
            return Ok(());
        }
        let old = shelf.books.iter().position(|b| b.kept.want.book_id == want.book_id).map(|i| shelf.books.remove(i));
        let (dir, before) = match old {
            Some(b) => (b.dir, b.kept.want.parts),
            None => (self.root(&shelf).join(folder_of(&want.book_id)), Vec::new()),
        };
        // Files that are other ones now, or not of the book any more.
        for f in before.iter().filter(|f| !want.parts.contains(f)) {
            let _ = fs::remove_file(dir.join(&f.file_id));
            let _ = fs::remove_file(dir.join(half(f)));
        }
        let mut book = Book { kept: Kept { want, stand: Stand::Queued, asked: now() }, dir };
        if book.kept.want.parts.iter().all(|f| book.has(f)) {
            book.kept.stand = Stand::Whole;
        }
        let made = fs::create_dir_all(&book.dir).and_then(|()| book.save());
        if made.is_err() {
            book.kept.stand = Stand::Failed(if (self.free)(&book.dir) < KEEP_FREE { Why::Full } else { Why::Other });
        }
        let id = book.kept.want.book_id.clone();
        shelf.books.push(book);
        self.say(&shelf, &id);
        self.wake();
        Ok(())
    }

    /// Nothing of it stays on this PC.
    pub fn remove(&self, book_id: &str) -> io::Result<()> {
        let mut shelf = self.shelf();
        let Some(i) = shelf.books.iter().position(|b| b.kept.want.book_id == book_id) else { return Ok(()) };
        let (dir, files) = (shelf.books[i].dir.clone(), names(&shelf.books[i].kept.want.parts));
        // Not after the lock: it could be asked for again, into the same folder.
        let done = clear(&dir, files, &self.me);
        if done.is_err() && dir.join(ABOUT).exists() {
            return done;
        }
        shelf.books.remove(i);
        shelf.stuck.remove(&dir);
        (self.tell)(Report { book_id: book_id.into(), state: "none", done: None, total: None, waits: None, why: None });
        drop(shelf);
        self.wake();
        done // what couldn't go goes at the next start
    }

    pub fn all(&self) -> All {
        let shelf = self.shelf();
        let is_whole = |b: &&Book| b.kept.stand == Stand::Whole;
        All {
            whole: shelf.books.iter().filter(is_whole).map(|b| Whole { want: b.kept.want.clone(), bytes: b.total() }).collect(),
            loading: shelf.books.iter().filter(|b| !is_whole(b)).map(|b| report(&shelf, b)).collect(),
            free_bytes: (self.free)(&self.root(&shelf)).saturating_sub(KEEP_FREE),
        }
    }

    /// A file that is here whole, whatever the rest of its book does: only then it has its name.
    pub fn file(&self, file_id: &str) -> Option<PathBuf> {
        let shelf = self.shelf();
        let book = shelf.books.iter().find(|b| b.kept.want.parts.iter().any(|f| f.file_id == file_id && b.has(f)))?;
        Some(book.dir.join(file_id))
    }

    /// After a sign-in: what only waited for that.
    pub fn signed_in(&self) {
        let mut shelf = self.shelf();
        for book in shelf.books.iter_mut().filter(|b| b.kept.stand == Stand::Failed(Why::Signin)) {
            book.kept.stand = Stand::Queued;
            let _ = book.save();
        }
        drop(shelf);
        self.wake();
    }

    /// After signing out. Whole books stay.
    pub fn forget_queue(&self) {
        let ids: Vec<String> = self.shelf().books.iter().filter(|b| b.kept.stand != Stand::Whole).map(|b| b.kept.want.book_id.clone()).collect();
        for id in ids {
            let _ = self.remove(&id);
        }
    }

    pub fn folder(&self) -> PathBuf {
        self.root(&self.shelf())
    }

    /// How many books couldn't move to it.
    pub fn left_behind(&self) -> usize {
        let shelf = self.shelf();
        shelf.books.iter().filter(|b| shelf.stuck.contains(&b.dir)).count()
    }

    /// New books go there from now on, into a folder of their own, and those that are here move over.
    pub fn choose(&self, folder: &Path) -> io::Result<()> {
        let mut shelf = self.shelf();
        let (old, new) = (self.root(&shelf), if folder.ends_with("Bard books") { folder.to_path_buf() } else { folder.join("Bard books") });
        // In a book's own folder it would go with the book.
        if folder.ancestors().skip(1).any(|a| same(a, &old)) {
            return Err(io::Error::other("inside the folder of downloads"));
        }
        fs::create_dir_all(&new)?;
        if same(&old, &new) {
            return Ok(());
        }
        let mut places = shelf.places.clone();
        places.before.retain(|p| !same(p, &new) && !same(p, &old));
        places.before.push(old);
        places.chosen = Some(new);
        write_whole(&self.places_file, &serde_json::to_vec(&places)?)?;
        shelf.places = places;
        shelf.stuck.clear();
        drop(shelf);
        self.wake();
        Ok(())
    }

    // ---- the work

    fn say(&self, shelf: &Shelf, book_id: &str) {
        if let Some(book) = shelf.books.iter().find(|b| b.kept.want.book_id == book_id) {
            (self.tell)(report(shelf, book));
        }
    }

    /// For as long as Bard runs.
    pub async fn run(self: Arc<Self>, streams: Arc<Streams>) {
        loop {
            // At the start, and again when something happens: the disk may be there by now.
            if !self.shelf().unread.is_empty() {
                let this = self.clone();
                let _ = tauri::async_runtime::spawn_blocking(move || this.read()).await;
            }
            let next = {
                let shelf = self.shelf();
                shelf.books.iter().find(|b| b.kept.stand == Stand::Queued).map(|b| (b.kept.want.clone(), b.kept.asked))
            };
            if let Some((want, asked)) = next {
                self.book(&streams, &want, asked).await;
            } else if !self.move_one().await {
                self.wake.notified().await;
            }
        }
    }

    async fn book(&self, streams: &Streams, want: &Wanted, asked: u64) {
        let id = &want.book_id;
        {
            let mut shelf = self.shelf();
            let here = shelf.books.iter().find(|b| b.kept.want.book_id == *id).map_or(0, Book::here);
            shelf.going = Some((id.clone(), here));
            self.say(&shelf, id);
        }
        let done = self.parts(streams, want, asked).await;
        let offline = {
            let mut shelf = self.shelf();
            shelf.going = None;
            shelf.offline = matches!(done, Err(Stop::Offline));
            let stand = match done {
                Ok(()) => Some(Stand::Whole),
                Err(Stop::Failed(why)) => Some(Stand::Failed(why)),
                Err(Stop::Unwanted | Stop::Offline | Stop::Refused) => None,
            };
            if let (Some(stand), Some(book)) = (stand, shelf.books.iter_mut().find(|b| is(b, id, asked))) {
                book.kept.stand = stand;
                let _ = book.save(); // not saved, it is found whole or goes on at the next start
            }
            self.say(&shelf, id);
            shelf.offline
        };
        if offline {
            let _ = timeout(LATER, self.wake.notified()).await;
            self.shelf().offline = false;
        }
    }

    async fn parts(&self, streams: &Streams, want: &Wanted, asked: u64) -> Result<(), Stop> {
        let (dir, missing) = {
            let shelf = self.shelf();
            let book = shelf.books.iter().find(|b| is(b, &want.book_id, asked)).ok_or(Stop::Unwanted)?;
            (book.dir.clone(), book.total() - book.here())
        };
        if (self.free)(&dir) < KEEP_FREE.saturating_add(missing) {
            return Err(Stop::Failed(Why::Full));
        }
        for f in &want.parts {
            let mut tries = 0;
            loop {
                let before = fs::metadata(dir.join(half(f))).map_or(0, |m| m.len());
                match self.file_of(streams, want, asked, &dir, f).await {
                    Err(stop @ (Stop::Offline | Stop::Refused)) => {
                        let brought = fs::metadata(dir.join(half(f))).map_or(0, |m| m.len()) > before;
                        tries = if brought { 1 } else { tries + 1 };
                        if tries == TRIES {
                            return Err(if matches!(stop, Stop::Refused) { Stop::Failed(Why::Other) } else { stop });
                        }
                        tokio::time::sleep(AGAIN * tries).await;
                    }
                    Err(other) => return Err(other),
                    Ok(()) => break,
                }
            }
        }
        Ok(())
    }

    async fn file_of(&self, streams: &Streams, want: &Wanted, asked: u64, dir: &Path, f: &File) -> Result<(), Stop> {
        let (path, whole) = (dir.join(half(f)), dir.join(&f.file_id));
        let disk = |_: io::Error| Stop::Failed(if (self.free)(dir) < KEEP_FREE { Why::Full } else { Why::Other });
        // Only while it is wanted, and never as it is being taken away.
        let with = |act: &dyn Fn() -> io::Result<()>| {
            let shelf = self.shelf();
            if !shelf.books.iter().any(|b| is(b, &want.book_id, asked)) {
                return Err(Stop::Unwanted);
            }
            act().map_err(disk)
        };
        if fs::metadata(&whole).is_ok_and(|m| m.len() == f.size) {
            return Ok(());
        }
        let mut at = fs::metadata(&path).map_or(0, |m| m.len());
        if at > f.size {
            with(&|| fs::remove_file(&path))?;
            at = 0;
        }
        if f.size == 0 {
            with(&|| fs::write(&path, []))?;
        }
        if at < f.size {
            let mut res = streams.open(&f.file_id, &format!("bytes={at}-")).await?;
            let said = res.headers().get(CONTENT_RANGE).and_then(|v| v.to_str().ok()).and_then(|v| v.rsplit('/').next()?.parse::<u64>().ok());
            if said.is_some_and(|size| size != f.size) {
                return Err(Stop::Failed(Why::Changed));
            }
            let mut told = Instant::now();
            let mut bytes: Vec<u8> = Vec::with_capacity(PIECE + 64 * 1024);
            loop {
                let more = res.chunk().await;
                if let Ok(Some(more)) = &more {
                    bytes.extend_from_slice(more);
                }
                let ends = !matches!(more, Ok(Some(_)));
                if at + bytes.len() as u64 > f.size {
                    return Err(Stop::Failed(Why::Changed));
                }
                if bytes.len() >= PIECE || (ends && !bytes.is_empty()) {
                    if (self.free)(dir) < KEEP_FREE {
                        return Err(Stop::Failed(Why::Full));
                    }
                    with(&|| fs::OpenOptions::new().create(true).append(true).open(&path)?.write_all(&bytes))?;
                    at += bytes.len() as u64;
                    let mut shelf = self.shelf();
                    if let Some((_, here)) = &mut shelf.going {
                        *here += bytes.len() as u64;
                    }
                    if told.elapsed() >= TELL_EVERY {
                        told = Instant::now();
                        self.say(&shelf, &want.book_id);
                    }
                    bytes.clear();
                }
                if ends {
                    break;
                }
            }
            if at < f.size {
                return Err(Stop::Offline);
            }
        }
        let (from, md5) = (path.clone(), f.md5.clone());
        let same = tauri::async_runtime::spawn_blocking(move || -> io::Result<bool> {
            let mut file = fs::OpenOptions::new().read(true).append(true).open(&from)?;
            file.sync_all()?;
            let Some(md5) = md5 else { return Ok(true) };
            let mut sum = md5::Md5::new();
            io::copy(&mut file, &mut sum)?;
            Ok(sum.finalize().iter().map(|b| format!("{b:02x}")).collect::<String>().eq_ignore_ascii_case(&md5))
        });
        match same.await {
            Ok(Ok(true)) => with(&|| fs::rename(&path, &whole)),
            Ok(Ok(false)) => {
                with(&|| fs::remove_file(&path))?;
                Err(Stop::Failed(Why::Changed))
            }
            _ => with(&|| Err(io::Error::other("it can't be read"))),
        }
    }

    /// Takes one book over to the chosen folder. False when there is none left to take.
    async fn move_one(&self) -> bool {
        let (from, to, kept) = {
            let mut shelf = self.shelf();
            let root = self.root(&shelf);
            let Some(i) = shelf.books.iter().position(|b| !shelf.stuck.contains(&b.dir) && !b.dir.parent().is_some_and(|p| same(p, &root))) else { return false };
            let (from, kept, here) = (shelf.books[i].dir.clone(), shelf.books[i].kept.clone(), shelf.books[i].here());
            let to = root.join(folder_of(&kept.want.book_id));
            // On the same disk that is all.
            if fs::create_dir_all(&root).is_ok() && !to.exists() && fs::rename(&from, &to).is_ok() {
                shelf.books[i].dir = to;
                return true;
            }
            let left = Left { by: self.me.clone(), files: names(&kept.want.parts) };
            let begun = (self.free)(&root) >= KEEP_FREE.saturating_add(here)
                && fs::create_dir_all(&to).is_ok()
                && serde_json::to_vec(&left).is_ok_and(|l| write_whole(&to.join(LEFT), &l).is_ok())
                && gone(fs::remove_file(to.join(ABOUT))).is_ok();
            if !begun {
                shelf.stuck.insert(from);
                return true;
            }
            (from, to, kept)
        };
        let (a, b, k) = (from.clone(), to.clone(), kept.clone());
        let copied = tauri::async_runtime::spawn_blocking(move || -> io::Result<()> {
            for f in &k.want.parts {
                if !bring(&a, &b, &f.file_id)? && !bring(&a, &b, &half(f))? && k.stand == Stand::Whole {
                    return Err(io::Error::other("a file is missing"));
                }
            }
            Ok(())
        });
        let mut copied = copied.await.is_ok_and(|r| r.is_ok());
        let mut shelf = self.shelf();
        let files = names(&kept.want.parts);
        if let Some(book) = shelf.books.iter_mut().find(|b| is(b, &kept.want.book_id, kept.asked)) {
            if copied {
                book.dir = to.clone();
                // It counts there only with its `book.json`, which is the last to come.
                copied = book.save().is_ok();
            }
            if copied {
                let _ = fs::remove_file(to.join(LEFT));
                let _ = clear(&from, files, &self.me);
                return true;
            }
            book.dir = from.clone();
            shelf.stuck.insert(from);
        }
        // It may have been asked for anew meanwhile, and be there now.
        if !shelf.books.iter().any(|b| b.dir == to) {
            let _ = clear(&to, files, &self.me);
        }
        true
    }
}

fn is(b: &Book, id: &str, asked: u64) -> bool {
    b.kept.want.book_id == id && b.kept.asked == asked
}

fn report(shelf: &Shelf, book: &Book) -> Report {
    let id = &book.kept.want.book_id;
    let going = shelf.going.as_ref().filter(|(g, _)| g == id).map(|(_, here)| *here);
    let of = |state| Report { book_id: id.clone(), state, done: None, total: Some(book.total()), waits: None, why: None };
    match book.kept.stand {
        Stand::Whole => of("done"),
        Stand::Failed(why) => Report { why: Some(why), ..of("error") },
        Stand::Queued => Report {
            done: Some(going.unwrap_or_else(|| book.here()).min(book.total())),
            waits: match going {
                Some(_) => None,
                None if shelf.offline => Some("connection"),
                None => Some("turn"),
            },
            ..of("downloading")
        },
    }
}

/// How much more fits on the disk of `path`, which needn't be there yet.
#[cfg(windows)]
pub fn free_bytes(path: &Path) -> u64 {
    use windows::{Win32::Storage::FileSystem::GetDiskFreeSpaceExW, core::HSTRING};
    let there = path.ancestors().find(|p| p.is_dir()).unwrap_or(path);
    let mut free = 0;
    // SAFETY: the text and the number outlive the call. When it can't be told, the disk says it when it is full.
    match unsafe { GetDiskFreeSpaceExW(&HSTRING::from(there), Some(&mut free), None, None) } {
        Ok(()) => free,
        Err(_) => u64::MAX,
    }
}
#[cfg(not(windows))]
pub fn free_bytes(_: &Path) -> u64 {
    u64::MAX
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        google::Google,
        testing::{Asked, Reply, Server},
        tokens::{Key, Tokens},
        vault::Memory,
    };
    use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};

    static NTH: AtomicU32 = AtomicU32::new(0);

    struct Home(PathBuf);
    impl Home {
        fn new() -> Self {
            Self(std::env::temp_dir().join(format!("bard-downloads-{}-{}", std::process::id(), NTH.fetch_add(1, Ordering::SeqCst))))
        }
    }
    impl Drop for Home {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn data(id: u8, length: usize) -> Vec<u8> {
        (0..length).map(|i| (i / 7) as u8 ^ id).collect()
    }
    fn md5(bytes: &[u8]) -> Option<String> {
        Some(md5::Md5::digest(bytes).iter().map(|b| format!("{b:02x}")).collect())
    }
    fn file(id: &str, bytes: &[u8]) -> File {
        File { file_id: id.into(), size: bytes.len() as u64, md5: md5(bytes), modified: None }
    }
    fn book(id: &str, parts: Vec<File>) -> Wanted {
        Wanted { book_id: id.into(), parts }
    }
    /// The rest of `bytes` from where it was asked, but at most `most`, as if the line then broke.
    fn rest(bytes: &[u8], asked: &Asked, most: usize) -> Reply {
        let from: usize = asked.head.split("range: bytes=").nth(1).unwrap().split('-').next().unwrap().parse().unwrap();
        let to = bytes.len().min(from.saturating_add(most));
        (206, vec![("Content-Range", format!("bytes {from}-{}/{}", bytes.len() - 1, bytes.len()))], bytes[from..to].to_vec())
    }

    struct Bard {
        downloads: Arc<Downloads>,
        streams: Arc<Streams>,
        told: Arc<Mutex<Vec<Report>>>,
        server: Server,
        work: Option<tokio::task::JoinHandle<()>>,
    }
    impl Bard {
        async fn start(home: &Home, free: fn(&Path) -> u64, drive: impl Fn(&Asked) -> Reply + Send + Sync + 'static) -> Self {
            let server = Server::start(move |a| if a.path == "/token" { (400, vec![], br#"{"error":"invalid_grant"}"#.to_vec()) } else { drive(a) }).await;
            let google = Google::at(&server.base);
            let tokens = Tokens::new(google.clone(), Box::new(Memory::default()));
            let key = Key { id: "a".into(), secret: "b".into() };
            tokens.signed_in(key, serde_json::from_str(r#"{"access_token":"t","refresh_token":"r"}"#).unwrap()).await.unwrap();
            let told = Arc::new(Mutex::new(Vec::new()));
            let all = told.clone();
            let downloads = Arc::new(Downloads::open(&home.0, free, move |r| all.lock().unwrap().push(r)));
            downloads.read();
            let streams = Arc::new(Streams::new(google, Arc::new(tokens), Arc::new(downloads.clone().into()), "https://tauri.localhost"));
            Self { downloads, streams, told, server, work: None }
        }
        fn run(mut self) -> Self {
            self.work = Some(tokio::spawn(self.downloads.clone().run(self.streams.clone())));
            self
        }
        async fn until(&self, what: impl Fn(&Self) -> bool) {
            for _ in 0..1000 {
                if what(self) {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            panic!("not in time: {:?}", self.told.lock().unwrap());
        }
        fn last(&self, id: &str) -> Report {
            self.told.lock().unwrap().iter().rev().find(|r| r.book_id == id).unwrap().clone()
        }
        fn whole(&self) -> Vec<String> {
            self.downloads.all().whole.iter().map(|w| w.want.book_id.clone()).collect()
        }
    }
    impl Drop for Bard {
        fn drop(&mut self) {
            if let Some(work) = &self.work {
                work.abort();
            }
        }
    }
    fn roomy(_: &Path) -> u64 {
        u64::MAX
    }

    #[tokio::test]
    async fn keeps_a_book_and_plays_it_without_drive() {
        let home = Home::new();
        let (a, b) = (data(1, 3 * PIECE + 5), data(2, 100));
        let want = book("b1", vec![file("aa", &a), file("bb", &b)]);
        let (one, two) = (a.clone(), b.clone());
        let bard = Bard::start(&home, roomy, move |q| rest(if q.path.contains("/aa?") { &one } else { &two }, q, usize::MAX)).await.run();
        bard.downloads.add(want.clone()).unwrap();
        bard.until(|b| b.whole() == ["b1"]).await;
        assert_eq!(bard.last("b1"), Report { book_id: "b1".into(), state: "done", done: None, total: Some((a.len() + b.len()) as u64), waits: None, why: None });

        let asked = bard.server.asked().len();
        let req = tauri::http::Request::builder().uri("https://bard.localhost/stream/aa?ext=m4b&size=1").header("Range", "bytes=0-9").body(vec![]).unwrap();
        // The length that was listed is older than the file.
        assert_eq!(bard.streams.answer(req).await.body(), &a[..1]);
        assert_eq!(bard.server.asked().len(), asked);

        // Also after a new start, with no Drive at all; a file that somebody took away comes again.
        let again = Bard::start(&home, roomy, |_| (500, vec![], vec![])).await;
        assert_eq!(again.whole(), ["b1"]);
        fs::remove_file(again.downloads.file("bb").unwrap()).unwrap();
        let (third, two) = (b.clone(), b.clone());
        let bard = Bard::start(&home, roomy, move |q| rest(&third, q, usize::MAX)).await.run();
        bard.until(|b| b.whole() == ["b1"]).await;
        assert_eq!(fs::read(bard.downloads.file("bb").unwrap()).unwrap(), two);
        assert!(bard.server.asked().iter().all(|q| q.path.contains("/bb?")));

        bard.downloads.remove("b1").unwrap();
        assert_eq!((bard.last("b1").state, fs::read_dir(home.0.join("Books")).unwrap().count()), ("none", 0));
        assert_eq!(bard.downloads.file("aa"), None);
    }

    #[tokio::test]
    async fn goes_on_where_the_line_broke_and_after_a_new_start() {
        let home = Home::new();
        let a = data(1, 4 * PIECE);
        let all = a.clone();
        let half_way = Bard::start(&home, roomy, move |q| rest(&all, q, PIECE)).await.run();
        half_way.downloads.add(book("b1", vec![file("aa", &a)])).unwrap();
        half_way.until(|b| b.server.asked().len() >= 2).await;
        drop(half_way);
        let all = a.clone();
        let bard = Bard::start(&home, roomy, move |q| rest(&all, q, usize::MAX)).await;
        assert_eq!(bard.downloads.all().loading[0].waits, Some("turn"));
        let bard = bard.run();
        bard.until(|b| b.whole() == ["b1"]).await;
        assert!(!bard.server.asked()[0].head.contains("bytes=0-"));
        assert_eq!(fs::read(bard.downloads.file("aa").unwrap()).unwrap(), a);
    }

    #[tokio::test]
    async fn says_why_it_failed_and_goes_on_with_the_next() {
        let home = Home::new();
        let good = data(1, 100);
        let all = good.clone();
        let bard = Bard::start(&home, roomy, move |q| match &q.path {
            p if p.contains("/gone?") => (404, vec![], vec![]),
            p if p.contains("/locked?") => (401, vec![], vec![]),
            p if p.contains("/busy?") => (403, vec![], vec![]),
            _ => rest(&all, q, usize::MAX),
        })
        .await
        .run();
        let other = File { md5: md5(b"other"), ..file("aa", &good) };
        let longer = File { size: 101, ..file("aa", &good) };
        for (id, f) in [("changed", other), ("longer", longer), ("gone", file("gone", &good)), ("busy", file("busy", &good)), ("good", file("aa", &good)), ("locked", file("locked", &good))] {
            bard.downloads.add(book(id, vec![f])).unwrap();
        }
        bard.until(|b| b.last("locked").state == "error").await;
        assert_eq!(bard.whole(), ["good"]);
        for (id, why) in [("changed", Why::Changed), ("longer", Why::Changed), ("gone", Why::Gone), ("locked", Why::Signin), ("busy", Why::Other)] {
            assert_eq!((bard.last(id).state, bard.last(id).why), ("error", Some(why)), "{id}");
        }
        bard.downloads.signed_in();
        assert_eq!(bard.downloads.all().loading.iter().filter(|r| r.state == "downloading").count(), 1);
        bard.downloads.forget_queue();
        assert!(bard.downloads.all().loading.is_empty() && bard.whole() == ["good"]);

        let full = Bard::start(&Home::new(), |_| KEEP_FREE + 50, |_| (500, vec![], vec![])).await.run();
        full.downloads.add(book("b", vec![file("aa", &good)])).unwrap();
        full.until(|b| b.last("b").why == Some(Why::Full)).await;
    }

    #[tokio::test]
    async fn waits_for_a_connection_and_goes_on_when_woken() {
        let home = Home::new();
        let a = data(1, 100);
        let (all, tries) = (a.clone(), AtomicUsize::new(0));
        let bard = Bard::start(&home, roomy, move |q| if tries.fetch_add(1, Ordering::SeqCst) < TRIES as usize { (503, vec![], vec![]) } else { rest(&all, q, usize::MAX) }).await.run();
        bard.downloads.add(book("b1", vec![file("aa", &a)])).unwrap();
        bard.until(|b| b.told.lock().unwrap().iter().any(|r| r.waits == Some("connection"))).await;
        bard.downloads.wake();
        bard.until(|b| b.whole() == ["b1"]).await;
    }

    #[tokio::test]
    async fn a_cancelled_book_leaves_nothing_and_a_new_file_replaces_the_old_one() {
        let home = Home::new();
        let (old, new) = (data(1, 2 * PIECE), data(2, PIECE));
        let same = data(3, 10);
        let (o, n, s) = (old.clone(), new.clone(), same.clone());
        let is_new = Arc::new(AtomicUsize::new(0));
        let flag = is_new.clone();
        let bard = Bard::start(&home, roomy, move |q| match (q.path.contains("/ss?"), flag.load(Ordering::SeqCst)) {
            (true, _) => rest(&s, q, usize::MAX),
            (_, 0) => rest(&o, q, usize::MAX),
            _ => rest(&n, q, usize::MAX),
        })
        .await
        .run();
        bard.downloads.add(book("b1", vec![file("aa", &old), file("ss", &same)])).unwrap();
        bard.downloads.remove("b1").unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(fs::read_dir(home.0.join("Books")).unwrap().count(), 0);

        bard.downloads.add(book("b1", vec![file("aa", &old), file("ss", &same)])).unwrap();
        bard.until(|b| b.whole() == ["b1"]).await;
        is_new.store(1, Ordering::SeqCst);
        let before = bard.server.asked().len();
        bard.downloads.add(book("b1", vec![file("aa", &new), file("ss", &same)])).unwrap();
        assert_eq!(bard.downloads.file("aa"), None);
        bard.until(|b| b.whole() == ["b1"]).await;
        assert_eq!(fs::read(bard.downloads.file("aa").unwrap()).unwrap(), new);
        assert_eq!(bard.server.asked().len(), before + 1);
    }

    #[tokio::test]
    async fn moves_to_the_chosen_folder() {
        let (home, other) = (Home::new(), Home::new());
        let a = data(1, 100);
        let all = a.clone();
        let bard = Bard::start(&home, roomy, move |q| rest(&all, q, usize::MAX)).await.run();
        bard.downloads.add(book("b1", vec![file("aa", &a)])).unwrap();
        bard.until(|b| b.whole() == ["b1"]).await;
        bard.downloads.choose(&other.0).unwrap();
        bard.until(|b| b.downloads.file("aa").unwrap().starts_with(&other.0)).await;
        assert_eq!(fs::read(bard.downloads.file("aa").unwrap()).unwrap(), a);
        bard.until(|_| fs::read_dir(home.0.join("Books")).unwrap().count() == 0).await;
        // Something of somebody else's there stays.
        fs::create_dir_all(other.0.join("Bard books/Mine")).unwrap();
        let again = Bard::start(&home, roomy, |_| (500, vec![], vec![])).await;
        assert_eq!((again.whole(), again.downloads.folder()), (vec!["b1".to_string()], other.0.join("Bard books")));
        assert!(other.0.join("Bard books/Mine").exists());
    }

    /// A whole book on the shelf without a Drive, and `free` room everywhere.
    fn put(home: &Home, free: fn(&Path) -> u64, bytes: &[u8]) -> Arc<Downloads> {
        let downloads = Downloads::open(&home.0, free, |_| {});
        downloads.read();
        let dir = home.0.join("Books").join(folder_of("b1"));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("aa"), bytes).unwrap();
        downloads.add(book("b1", vec![file("aa", bytes)])).unwrap();
        assert_eq!(downloads.all().whole.len(), 1);
        Arc::new(downloads)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_same_folder_by_another_name_loses_nothing() {
        let (home, other) = (Home::new(), Home::new());
        let downloads = put(&home, roomy, b"sound");
        fs::create_dir_all(&other.0).unwrap();
        downloads.choose(&other.0).unwrap();
        while downloads.move_one().await {}
        let alias = home.0.join("alias");
        std::os::unix::fs::symlink(&other.0, &alias).unwrap();
        downloads.choose(&alias).unwrap();
        while downloads.move_one().await {}
        // As if an earlier start had both names.
        let places = Places { chosen: Some(alias.join("Bard books")), before: vec![other.0.join("Bard books")] };
        fs::write(home.0.join("downloads.json"), serde_json::to_vec(&places).unwrap()).unwrap();
        let again = Downloads::open(&home.0, roomy, |_| {});
        again.read();
        assert_eq!(fs::read(again.file("aa").unwrap()).unwrap(), b"sound");
    }

    #[tokio::test]
    async fn what_somebody_else_put_there_stays() {
        let home = Home::new();
        let downloads = put(&home, roomy, b"sound");
        let books = home.0.join("Books");
        let (dir, foreign) = (books.join(folder_of("b1")), books.join("0123456789abcdef0123456789abcdef"));
        fs::write(dir.join("notes.txt"), "mine").unwrap();
        fs::create_dir_all(&foreign).unwrap();
        fs::write(foreign.join("x"), "mine").unwrap();
        assert!(downloads.choose(&dir).is_err());
        downloads.remove("b1").unwrap();
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        // Taken away only halfway: the next start goes on.
        let half_way = books.join(folder_of("b2"));
        fs::create_dir_all(&half_way).unwrap();
        fs::write(half_way.join("bb"), "sound").unwrap();
        fs::write(half_way.join(LEFT), serde_json::to_vec(&Left { by: downloads.me.clone(), files: vec!["bb".into()] }).unwrap()).unwrap();
        Downloads::open(&home.0, roomy, |_| {}).read();
        assert!(foreign.join("x").exists() && dir.join("notes.txt").exists() && !half_way.exists());
    }

    #[tokio::test]
    async fn a_move_to_a_full_disk_leaves_the_book_where_it_is() {
        fn full(path: &Path) -> u64 {
            if path.ends_with("Bard books") { KEEP_FREE + 1 } else { u64::MAX }
        }
        let (home, other) = (Home::new(), Home::new());
        let downloads = put(&home, full, b"sound");
        // Not on the same disk, as it seems: something of that name is there already.
        let there = other.0.join("Bard books").join(folder_of("b1"));
        fs::create_dir_all(&there).unwrap();
        downloads.choose(&other.0).unwrap();
        while downloads.move_one().await {}
        assert_eq!((downloads.left_behind(), fs::read_dir(&there).unwrap().count()), (1, 0));
        assert!(downloads.file("aa").unwrap().starts_with(&home.0));
    }

    #[tokio::test]
    async fn copies_to_another_disk_and_then_clears_the_old_one() {
        let (home, other) = (Home::new(), Home::new());
        let downloads = put(&home, roomy, b"sound");
        let there = other.0.join("Bard books").join(folder_of("b1"));
        fs::create_dir_all(&there).unwrap();
        downloads.choose(&other.0).unwrap();
        while downloads.move_one().await {}
        assert_eq!(fs::read(downloads.file("aa").unwrap()).unwrap(), b"sound");
        let mut names: Vec<_> = fs::read_dir(&there).unwrap().map(|e| e.unwrap().file_name()).collect();
        names.sort();
        assert_eq!(names, ["aa", ABOUT]);
        assert_eq!((downloads.left_behind(), fs::read_dir(home.0.join("Books")).unwrap().count()), (0, 0));
    }

    #[tokio::test]
    async fn a_file_plays_while_another_one_of_the_book_comes_again() {
        let home = Home::new();
        let downloads = put(&home, roomy, b"sound");
        downloads.add(book("b1", vec![file("aa", b"sound"), file("cc", b"new")])).unwrap();
        assert!(downloads.all().whole.is_empty() && downloads.file("aa").is_some() && downloads.file("cc").is_none());
    }

    #[test]
    fn takes_no_names_that_lead_elsewhere() {
        let home = Home::new();
        let downloads = Downloads::open(&home.0, roomy, |_| {});
        assert!(downloads.add(book("b", vec![file("../x", b"1")])).is_err());
        assert!(downloads.add(book("b", vec![])).is_err());
        downloads.add(book("../../b", vec![file("x", b"1")])).unwrap();
        assert_eq!(fs::read_dir(home.0.join("Books")).unwrap().count(), 1);
    }
}
