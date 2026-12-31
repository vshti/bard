//! The sound of a book for the page's player, at `https://bard.localhost/stream/<fileId>`:
//!   ?ext=<ext>&size=<bytes>           a file in Drive
//!   ?ext=…&at=<n>&size=<n>            a sound inside an EPUB, as if it were a file of its own
//!   …&packed=<n>                      the same, unpacked first
//!
//! The page's service worker does this on the web (`apps/web/src/sw/streamProxy.ts`). WebView2 takes only whole
//! answers here, so each is a piece of at most `PIECE`, and the player asks for the next.
use crate::{downloads::Downloads, google::Google, tokens::Tokens};
use reqwest::header::{AUTHORIZATION, CONTENT_RANGE, RANGE};
use std::{
    collections::{HashMap, VecDeque},
    io::{Read, SeekFrom},
    path::Path,
    sync::{Arc, OnceLock},
    time::Duration,
};
use tauri::http::{Request, Response, StatusCode};
use tokio::{
    io::{AsyncReadExt, AsyncSeekExt},
    sync::Mutex,
    time::sleep,
};
use url::Url;

pub const PIECE: u64 = 1024 * 1024;
/// A packed sound is unpacked whole, in memory: no larger than this, packed and unpacked. As on the web.
const MOST_PACKED: u64 = 64 * 1024 * 1024;
const MOST_UNPACKED: u64 = 2 * MOST_PACKED;
/// The one that plays, and the one after or before it.
const MOST_KEPT: usize = 2;
/// Before the second and the third try, when Drive is out of reach for a moment.
const AGAIN: [u64; 2] = [500, 2000];
/// The same without a connection. The player takes an answer that says no for the end, so it must outlast a change of
/// Wi-Fi or a PC that wakes up.
const RECONNECT: [u64; 6] = [500, 1000, 2000, 4000, 8000, 8000];

type Answer = Response<Vec<u8>>;
type Unpacked = Arc<Mutex<Option<Arc<Vec<u8>>>>>;

pub struct Streams {
    google: Google,
    tokens: Arc<Tokens>,
    /// Empty until Tauri has said where they lie.
    downloads: Arc<OnceLock<Arc<Downloads>>>,
    /// The page's own address: no other may read an answer.
    page: &'static str,
    unpacked: Mutex<VecDeque<(String, Unpacked)>>,
}

#[derive(Debug, PartialEq, Clone, Copy)]
enum Wanted {
    From(u64, Option<u64>),
    Last(u64),
}

fn wanted(range: &str) -> Option<Wanted> {
    let (from, to) = range.trim().strip_prefix("bytes=")?.split_once('-')?;
    let number = |s: &str| (s.len() <= 15 && s.bytes().all(|b| b.is_ascii_digit())).then(|| s.parse().ok()).flatten();
    match (from, to) {
        ("", last) => Some(Wanted::Last(number(last)?)),
        (from, "") => Some(Wanted::From(number(from)?, None)),
        (from, to) => {
            let (from, to) = (number(from)?, number(to)?);
            (from <= to).then_some(Wanted::From(from, Some(to)))
        }
    }
}

/// The piece to answer with, first and last byte, of something `size` long. None: there is nothing there.
fn piece(wanted: Wanted, size: u64) -> Option<(u64, u64)> {
    let (from, to) = match wanted {
        Wanted::From(from, to) => (from, to.unwrap_or(u64::MAX).min(size.checked_sub(1)?)),
        Wanted::Last(0) => return None,
        Wanted::Last(n) => (size.saturating_sub(n), size.checked_sub(1)?),
    };
    (from < size).then(|| (from, to.min(from + PIECE - 1)))
}

fn content_type(ext: &str) -> &'static str {
    match ext {
        "mp3" => "audio/mpeg",
        "m4b" | "m4a" | "mp4" => "audio/mp4",
        "aac" => "audio/aac",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        _ => "application/octet-stream",
    }
}

pub fn is_id(id: &str) -> bool {
    (1..=200).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Google can't be reached.
const NO_LINE: u16 = 504;

/// Why there is no sound.
pub struct No(pub u16);

impl Streams {
    pub fn new(google: Google, tokens: Arc<Tokens>, downloads: Arc<OnceLock<Arc<Downloads>>>, page: &'static str) -> Self {
        Self { google, tokens, downloads, page, unpacked: Mutex::default() }
    }

    pub async fn answer(&self, req: Request<Vec<u8>>) -> Answer {
        #[cfg(feature = "demo")]
        let began = std::time::Instant::now();
        let mut res = self.find(&req).await.unwrap_or_else(|No(status)| {
            let mut res = Response::new(Vec::new());
            *res.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY);
            res
        });
        #[cfg(feature = "demo")]
        eprintln!("{} {:?}: {} after {:?}", req.uri().path(), req.headers().get("range"), res.status(), began.elapsed());
        // The sound goes through Web Audio for the wave and skipped silence, which needs leave to read it.
        for (name, value) in [("Access-Control-Allow-Origin", self.page), ("Access-Control-Expose-Headers", "Content-Range, Content-Length"), ("Accept-Ranges", "bytes")] {
            res.headers_mut().insert(name, value.parse().expect("a header"));
        }
        res
    }

    async fn find(&self, req: &Request<Vec<u8>>) -> Result<Answer, No> {
        let url = Url::parse(&req.uri().to_string()).map_err(|_| No(400))?;
        let id = url.path().strip_prefix("/stream/").filter(|id| is_id(id)).ok_or(No(404))?;
        let query: HashMap<_, _> = url.query_pairs().into_owned().collect();
        let number = |name: &str| match query.get(name) {
            None => Ok(None),
            Some(s) if s.len() <= 15 && s.bytes().all(|b| b.is_ascii_digit()) => s.parse().map(Some).map_err(|_| No(400)),
            Some(_) => Err(No(400)),
        };
        let (at, size, packed): (Option<u64>, Option<u64>, Option<u64>) = (number("at")?, number("size")?, number("packed")?);
        // The whole of a book at once is never wanted.
        let range = req.headers().get("range").and_then(|r| r.to_str().ok()).and_then(wanted).ok_or(No(413))?;
        let kind = content_type(query.get("ext").map_or("", String::as_str));

        let Some(at) = at else { return self.file(id, range, size.filter(|s| *s > 0), kind).await };
        let size = size.filter(|s| *s > 0).ok_or(No(400))?;
        let Some((from, to)) = piece(range, size) else { return Ok(nothing_there(size)) };
        let bytes = match packed {
            None => self.bytes(id, at + from, at + to).await?.0,
            Some(0) => return Err(No(400)),
            Some(packed) => self.unpack(id, at, packed, size).await?[from as usize..=to as usize].to_vec(),
        };
        Ok(part(bytes, from, size, kind))
    }

    async fn file(&self, id: &str, range: Wanted, size: Option<u64>, kind: &'static str) -> Result<Answer, No> {
        let (from, to) = match (range, size) {
            (_, Some(size)) => match piece(range, size) {
                Some(it) => it,
                None => return Ok(nothing_there(size)),
            },
            (Wanted::From(from, to), None) => (from, to.unwrap_or(u64::MAX).min(from + PIECE - 1)),
            (Wanted::Last(_), None) => return Err(No(416)),
        };
        let (bytes, whole) = self.bytes(id, from, to).await?;
        let size = whole.or(size).ok_or(No(502))?;
        Ok(part(bytes, from, size, kind))
    }

    /// Bytes `from` to `to` of a file in Drive, and how long Drive says the file is.
    pub async fn bytes(&self, id: &str, from: u64, to: u64) -> Result<(Vec<u8>, Option<u64>), No> {
        if let Some(path) = self.downloads.get().and_then(|d| d.file(id))
            && let Some(here) = from_disk(&path, from, to).await
        {
            return Ok(here);
        }
        let mut tries = 0;
        loop {
            match self.ask(id, from, to).await {
                // Drive says 403 also when it is asked too often, but then it can't be told from a real no.
                Err(No(status)) if status == 429 || status >= 500 => {
                    let waits: &[u64] = if status == NO_LINE { &RECONNECT } else { &AGAIN };
                    let Some(ms) = waits.get(tries) else { return Err(No(status)) };
                    tries += 1;
                    sleep(Duration::from_millis(*ms)).await;
                }
                done => return done,
            }
        }
    }

    /// What Drive answers to `range`, with a new token if it doesn't take the old one.
    pub async fn open(&self, id: &str, range: &str) -> Result<reqwest::Response, No> {
        let token = |refused| async move { self.tokens.get(refused).await.map_err(|r| No(if r == crate::tokens::Refused::SignIn { 401 } else { NO_LINE })) };
        let once = |token: String| async move {
            let url = format!("{}{id}?alt=media", self.google.files);
            self.google.http.get(url).header(AUTHORIZATION, format!("Bearer {token}")).header(RANGE, range).send().await.map_err(|_| No(NO_LINE))
        };
        let first = token(None).await?;
        let mut res = once(first.clone()).await?;
        if res.status() == StatusCode::UNAUTHORIZED {
            res = once(token(Some(&first)).await?).await?;
        }
        match res.status().as_u16() {
            206 => Ok(res),
            // The whole file, however large: not what was asked for.
            200 => Err(No(502)),
            status => Err(No(status)),
        }
    }

    async fn ask(&self, id: &str, from: u64, to: u64) -> Result<(Vec<u8>, Option<u64>), No> {
        let mut res = self.open(id, &format!("bytes={from}-{to}")).await?;
        let said = res.headers().get(CONTENT_RANGE).and_then(|v| v.to_str().ok()).and_then(|v| v.rsplit('/').next()?.parse().ok());
        // Never more than was asked for, whatever comes.
        let most = (to - from + 1) as usize;
        let mut bytes = Vec::new();
        while let Some(more) = res.chunk().await.map_err(|_| No(NO_LINE))? {
            bytes.extend_from_slice(&more);
            if bytes.len() > most {
                return Err(No(502));
            }
        }
        // Drive ends a piece early only at the end of the file.
        if bytes.is_empty() || (bytes.len() < most && said.is_some_and(|size: u64| from + (bytes.len() as u64) < size)) {
            return Err(No(NO_LINE));
        }
        Ok((bytes, said))
    }

    /// Several pieces of one sound wait for the same unpacking.
    async fn unpack(&self, id: &str, at: u64, packed: u64, size: u64) -> Result<Arc<Vec<u8>>, No> {
        if packed > MOST_PACKED || size > MOST_UNPACKED {
            return Err(No(413));
        }
        let key = format!("{id}/{at}/{packed}/{size}");
        let slot = {
            let mut all = self.unpacked.lock().await;
            let old = all.iter().position(|(k, _)| *k == key).and_then(|i| all.remove(i));
            let one = old.unwrap_or_else(|| (key, Unpacked::default()));
            all.push_back(one.clone());
            if all.len() > MOST_KEPT {
                all.pop_front();
            }
            one.1
        };
        let mut slot = slot.lock().await;
        if let Some(done) = &*slot {
            return Ok(done.clone());
        }
        let mut bytes = Vec::with_capacity(packed as usize);
        while (bytes.len() as u64) < packed {
            let from = at + bytes.len() as u64;
            bytes.extend(self.bytes(id, from, (from + 8 * PIECE).min(at + packed) - 1).await?.0);
        }
        let mut out = Vec::new();
        // One more than it says shows that it is longer.
        flate2::read::DeflateDecoder::new(&bytes[..]).take(size + 1).read_to_end(&mut out).map_err(|_| No(502))?;
        if out.len() as u64 != size {
            return Err(No(502));
        }
        let out = Arc::new(out);
        *slot = Some(out.clone());
        Ok(out)
    }
}

/// As Drive would answer. None: the file is gone or ends before that, and Drive is asked.
async fn from_disk(path: &Path, from: u64, to: u64) -> Option<(Vec<u8>, Option<u64>)> {
    let mut file = tokio::fs::File::open(path).await.ok()?;
    let size = file.metadata().await.ok()?.len();
    let to = to.min(size.checked_sub(1)?);
    if from > to {
        return None;
    }
    file.seek(SeekFrom::Start(from)).await.ok()?;
    let mut bytes = vec![0; (to - from + 1) as usize];
    file.read_exact(&mut bytes).await.ok()?;
    Some((bytes, Some(size)))
}

fn part(bytes: Vec<u8>, from: u64, size: u64, kind: &'static str) -> Answer {
    Response::builder()
        .status(206)
        .header("Content-Type", kind)
        .header("Content-Length", bytes.len())
        .header("Content-Range", format!("bytes {from}-{}/{size}", from + bytes.len() as u64 - 1))
        .body(bytes)
        .expect("an answer")
}

fn nothing_there(size: u64) -> Answer {
    Response::builder().status(416).header("Content-Range", format!("bytes */{size}")).body(Vec::new()).expect("an answer")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        testing::{Asked, Reply, Server},
        tokens::Key,
        vault::Memory,
    };
    use std::{io::Write, sync::atomic::{AtomicUsize, Ordering}};

    fn file(length: usize) -> Vec<u8> {
        (0..length).map(|i| (i / 7) as u8).collect()
    }

    /// Gives pieces of `data` as Drive does.
    fn drive(data: &[u8], asked: &Asked) -> Reply {
        let range = asked.head.split("range: bytes=").nth(1).unwrap().lines().next().unwrap();
        let (from, to) = range.split_once('-').unwrap();
        let from: usize = from.parse().unwrap();
        let to = to.parse::<usize>().unwrap().min(data.len() - 1);
        (206, vec![("Content-Range", format!("bytes {from}-{to}/{}", data.len()))], data[from..=to].to_vec())
    }

    async fn streams(answer: impl Fn(&Asked) -> Reply + Send + Sync + 'static) -> (Streams, Server) {
        let server = Server::start(move |asked| {
            if asked.path == "/token" { (200, vec![], br#"{"access_token":"new"}"#.to_vec()) } else { answer(asked) }
        })
        .await;
        let google = Google::at(&server.base);
        let tokens = Tokens::new(google.clone(), Box::new(Memory::default()));
        let key = Key { id: "a".into(), secret: "b".into() };
        tokens.signed_in(key, serde_json::from_str(r#"{"access_token":"old","refresh_token":"r"}"#).unwrap()).await.unwrap();
        (Streams::new(google, Arc::new(tokens), Arc::default(), "https://tauri.localhost"), server)
    }

    async fn get(streams: &Streams, path: &str, range: Option<&str>) -> Answer {
        let mut req = Request::builder().uri(format!("https://bard.localhost{path}"));
        if let Some(range) = range {
            req = req.header("Range", range);
        }
        streams.answer(req.body(vec![]).unwrap()).await
    }

    fn header<'a>(res: &'a Answer, name: &str) -> &'a str {
        res.headers().get(name).map_or("", |v| v.to_str().unwrap())
    }

    #[test]
    fn ranges() {
        assert_eq!(wanted("bytes=0-99"), Some(Wanted::From(0, Some(99))));
        assert_eq!(wanted("bytes=5-"), Some(Wanted::From(5, None)));
        assert_eq!(wanted("bytes=-5"), Some(Wanted::Last(5)));
        for bad in ["bytes=-", "bytes=9-5", "bytes=a-", "bytes=0-1,3-4", "items=0-1", "bytes=+1-2", "bytes=9999999999999999-"] {
            assert_eq!(wanted(bad), None, "{bad}");
        }
        assert_eq!(piece(Wanted::From(0, None), 10 * PIECE), Some((0, PIECE - 1)));
        assert_eq!(piece(Wanted::From(5, Some(900)), 10), Some((5, 9)));
        assert_eq!(piece(Wanted::Last(3), 10), Some((7, 9)));
        assert_eq!(piece(Wanted::Last(30), 10), Some((0, 9)));
        assert_eq!(piece(Wanted::From(10, None), 10), None);
        assert_eq!(piece(Wanted::Last(0), 10), None);
        assert_eq!(piece(Wanted::From(0, None), 0), None);
    }

    #[tokio::test]
    async fn gives_a_file_in_pieces() {
        let data = file(3 * PIECE as usize + 100);
        let all = data.clone();
        let (streams, server) = streams(move |a| drive(&all, a)).await;
        let res = get(&streams, "/stream/abc?ext=m4b&size=3145828", Some("bytes=1000-")).await;
        assert_eq!(res.status(), 206);
        assert_eq!(res.body(), &data[1000..1000 + PIECE as usize]);
        assert_eq!(header(&res, "content-range"), format!("bytes 1000-{}/3145828", 999 + PIECE));
        assert_eq!(header(&res, "content-type"), "audio/mp4");
        assert_eq!(header(&res, "access-control-allow-origin"), "https://tauri.localhost");
        // The length in Drive counts, not the one that was listed; and without any it works too.
        for path in ["/stream/abc?ext=mp3&size=9999999", "/stream/abc?ext=mp3", "/stream/abc?ext=mp3&size=0"] {
            let res = get(&streams, path, Some("bytes=3145800-")).await;
            assert_eq!((res.status().as_u16(), res.body().as_slice()), (206, &data[3145800..]), "{path}");
            assert_eq!(header(&res, "content-range"), "bytes 3145800-3145827/3145828");
        }
        assert_eq!(get(&streams, "/stream/abc?ext=mp3&size=3145828", Some("bytes=-28")).await.body(), &data[3145800..]);
        let asked = server.asked();
        assert!(asked[0].path == "/drive/v3/files/abc?alt=media" && asked[0].head.contains("authorization: bearer old"));
        assert_eq!(header(&get(&streams, "/stream/abc?size=5", Some("bytes=5-")).await, "content-range"), "bytes */5");
    }

    #[tokio::test]
    async fn refuses_what_the_player_never_asks() {
        let (streams, server) = streams(|_| (500, vec![], vec![])).await;
        for (path, range, status) in [
            ("/stream/abc", None, 413),
            ("/stream/abc", Some("bytes=x"), 413),
            ("/stream/", Some("bytes=0-"), 404),
            ("/stream/..%2Fabout", Some("bytes=0-"), 404),
            ("/stream/a/b", Some("bytes=0-"), 404),
            ("/other/abc", Some("bytes=0-"), 404),
            ("/stream/abc?at=1", Some("bytes=0-"), 400),
            ("/stream/abc?at=-1&size=4", Some("bytes=0-"), 400),
            ("/stream/abc?at=1&size=4&packed=0", Some("bytes=0-"), 400),
            ("/stream/abc?at=1&size=999999999&packed=5", Some("bytes=0-"), 413),
        ] {
            assert_eq!(get(&streams, path, range).await.status(), status, "{path} {range:?}");
        }
        assert!(server.asked().is_empty());
    }

    #[tokio::test]
    async fn gets_a_new_token_once_and_tries_again_when_drive_falters() {
        let data = file(100);
        let (ok, _server) = streams(move |a| if a.head.contains("bearer new") { drive(&data, a) } else { (401, vec![], vec![]) }).await;
        assert_eq!(get(&ok, "/stream/abc?size=100", Some("bytes=0-")).await.status(), 206);

        let (never, server) = streams(|_| (401, vec![], vec![])).await;
        assert_eq!(get(&never, "/stream/abc?size=100", Some("bytes=0-")).await.status(), 401);
        assert_eq!(server.asked().len(), 3); // file, token, file

        let (data, tries) = (file(100), AtomicUsize::new(0));
        let (falters, _server) = streams(move |a| if tries.fetch_add(1, Ordering::SeqCst) == 0 { (503, vec![], vec![]) } else { drive(&data, a) }).await;
        assert_eq!(get(&falters, "/stream/abc?size=100", Some("bytes=0-")).await.status(), 206);

        // The whole file in place of a piece.
        let (whole, _server) = streams(|_| (200, vec![], file(100))).await;
        assert_eq!(get(&whole, "/stream/abc?size=100", Some("bytes=0-9")).await.status(), 502);
    }

    #[tokio::test]
    async fn finds_a_sound_inside_an_epub() {
        let sound = file(5000);
        let mut packer = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
        packer.write_all(&sound).unwrap();
        let packed = packer.finish().unwrap();
        let n = packed.len();
        let epub = [&file(300)[..], &sound, &packed, &[9; 50]].concat();
        let (streams, server) = streams(move |a| drive(&epub, a)).await;

        let res = get(&streams, "/stream/abc?ext=mp3&at=300&size=5000", Some("bytes=100-")).await;
        assert_eq!((res.body().as_slice(), header(&res, "content-range")), (&sound[100..], "bytes 100-4999/5000"));

        let before = server.asked().len();
        let path = format!("/stream/abc?ext=mp3&at=5300&size=5000&packed={n}");
        for from in [0, 100, 4999] {
            let res = get(&streams, &path, Some(&format!("bytes={from}-"))).await;
            assert_eq!((res.status().as_u16(), res.body().as_slice()), (206, &sound[from..]));
        }
        assert_eq!(server.asked().len(), before + 1);
        // Longer or shorter than the book says.
        for size in [4999, 5001] {
            assert_eq!(get(&streams, &format!("/stream/abc?at=5300&size={size}&packed={n}"), Some("bytes=0-")).await.status(), 502);
        }
    }
}
