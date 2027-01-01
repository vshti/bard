//! What the page may ask of the app, and what it hears from it. `apps/web/src/platform/tauri/bridge.ts` has the same names.
use crate::{
    downloads::{All, Downloads, Report, Wanted},
    google::Google,
    habits::{Habits, Shown},
    media::{Controls, Names, Place, Playback, Press},
    pin::Pin,
    scribe::{Heard, Name as EarName, Scribe, State as ScribeState, Task, Trouble},
    signin::{PATIENCE, SignIn},
    tokens::{Key, State, Tokens},
    vault::Vault,
};
use reqwest::header::CONTENT_TYPE;
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tauri::{
    AppHandle, Manager, State as Kept, Url, WebviewWindow,
    ipc::{Channel, InvokeBody, Request, Response},
};
use tauri_plugin_dialog::DialogExt;
use tokio::{
    sync::{Notify, oneshot},
    time::timeout,
};

/// So long the place may take on its way to Drive when Bard quits.
const LAST_SAVE: Duration = Duration::from_secs(3);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum Event {
    Media {
        #[serde(flatten)]
        press: Press,
    },
    Download {
        #[serde(flatten)]
        report: Report,
    },
    /// The window fills the screen, or no longer.
    Window {
        maximized: bool,
    },
    /// Chosen in the tray's menu.
    Sleep {
        timer: Option<SleepTimer>,
    },
    /// Bard is about to end: the page saves, and then says `quit_ready`.
    Quit,
}

/// The page's `SleepTimer`.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum SleepTimer {
    Minutes { minutes: u32 },
    EndOfChapter,
}

#[derive(Default)]
pub struct Page(Mutex<Option<Channel<Event>>>);

impl Page {
    /// False when no page is there to hear it.
    pub fn tell(&self, event: Event) -> bool {
        self.0.lock().unwrap().as_ref().is_some_and(|c| c.send(event).is_ok())
    }
}

struct Waiting {
    url: String,
    /// Dropped, the sign-in that waits is given up.
    _until: oneshot::Sender<()>,
}

pub struct Shell {
    pub google: Google,
    pub tokens: Arc<Tokens>,
    pub downloads: Arc<Downloads>,
    pub habits: Habits,
    gemini: Box<dyn Vault>,
    pub page: Page,
    /// Once the window is there.
    pub controls: OnceLock<Box<dyn Controls>>,
    playing: Mutex<Playback>,
    waiting: Mutex<Option<Waiting>>,
    saved: Notify,
}

impl Shell {
    pub fn new(google: Google, tokens: Arc<Tokens>, downloads: Arc<Downloads>, habits: Habits, gemini: Box<dyn Vault>) -> Self {
        Self { google, tokens, downloads, habits, gemini, page: Page::default(), controls: OnceLock::new(), playing: Mutex::new(Playback::None), waiting: Mutex::default(), saved: Notify::new() }
    }

    pub fn press(&self, press: Press) {
        self.page.tell(Event::Media { press });
    }

    pub fn has_book(&self) -> bool {
        *self.playing.lock().unwrap() != Playback::None
    }

    /// Play or Pause, whichever it is now.
    pub fn toggle(&self) {
        let playing = *self.playing.lock().unwrap() == Playback::Playing;
        self.press(if playing { Press::Pause } else { Press::Play });
    }
}

/// The page sees that nobody looks, and then does as in a browser's hidden tab: it saves, and draws nothing.
pub fn set_seen(window: &WebviewWindow, seen: bool) {
    #[cfg(windows)]
    let _ = window.with_webview(move |view| {
        // SAFETY: on the main thread, where WebView2 lives.
        let _ = unsafe { view.controller().SetIsVisible(seen) };
    });
    #[cfg(not(windows))]
    let _ = (window, seen);
}

pub fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        set_seen(&window, true);
        let _ = window.set_focus();
    }
}

pub fn quit(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let shell = app.state::<Shell>();
        // As if it was closed first: the page then puts everything away, not only the place.
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.hide();
            set_seen(&window, false);
        }
        // Of a shutdown that was called off.
        let _ = timeout(Duration::ZERO, shell.saved.notified()).await;
        if shell.page.tell(Event::Quit) {
            let _ = timeout(LAST_SAVE, shell.saved.notified()).await;
        }
        app.exit(0);
    });
}

/// Only what a browser is for: a link in a book could start anything else on this PC.
pub fn open_outside(url: &str) {
    if ["https://", "http://", "mailto:"].iter().any(|s| url.starts_with(s)) {
        let _ = tauri_plugin_opener::open_url(url, None::<&str>);
    }
}

#[cfg(not(feature = "demo"))]
fn open_sign_in(url: String) {
    open_outside(&url);
}

/// Nobody is there to press Allow: the fake Google sends it back at once.
#[cfg(feature = "demo")]
fn open_sign_in(url: String) {
    tauri::async_runtime::spawn(async move { reqwest::get(url).await.map(drop) });
}

// ---- what the page asks

#[tauri::command]
pub fn listen(window: WebviewWindow, shell: Kept<'_, Shell>, events: Channel<Event>) {
    *shell.page.0.lock().unwrap() = Some(events);
    tell_shape(&window);
}

pub fn tell_shape(window: &WebviewWindow) {
    window.state::<Shell>().page.tell(Event::Window { maximized: window.is_maximized().unwrap_or(false) });
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Act {
    Drag,
    Minimize,
    Maximize,
    Close,
}

/// The page's own title bar.
#[tauri::command]
pub fn act_on_window(window: WebviewWindow, act: Act) -> tauri::Result<()> {
    match act {
        Act::Drag => window.start_dragging(),
        Act::Minimize => window.minimize(),
        Act::Maximize if window.is_maximized()? => window.unmaximize(),
        Act::Maximize => window.maximize(),
        Act::Close => window.close(),
    }
}

#[tauri::command]
pub fn show_bard(app: AppHandle, window: WebviewWindow) {
    // A pinned one stays.
    if !app.state::<Pin>().is_on() {
        crate::tray::close_player(&window);
    }
    show(&app);
}

#[tauri::command]
pub fn pinned(pin: Kept<'_, Pin>) -> bool {
    pin.is_on()
}

#[tauri::command]
pub fn size_player(window: WebviewWindow, tall: bool) -> tauri::Result<()> {
    crate::tray::size_player(&window, tall)
}

/// In percent.
#[tauri::command]
pub fn player_size(pin: Kept<'_, Pin>) -> u32 {
    pin.size()
}

#[tauri::command]
pub fn set_player_size(window: WebviewWindow, size: u32) -> tauri::Result<()> {
    crate::tray::set_player_size(&window, size)
}

#[tauri::command]
pub fn set_pinned(pin: Kept<'_, Pin>, on: bool) -> Result<(), String> {
    pin.set(on).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn habits(shell: Kept<'_, Shell>) -> Shown {
    shell.habits.shown()
}

#[tauri::command]
pub fn set_keep_in_tray(shell: Kept<'_, Shell>, on: bool) -> Result<(), String> {
    shell.habits.set_keep_in_tray(on).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_start_with_windows(shell: Kept<'_, Shell>, on: bool) -> Result<(), String> {
    shell.habits.set_start_with_windows(on).map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct Account {
    state: State,
    /// The end of the Client ID, for Settings.
    key: Option<String>,
    /// Bard may add books to Drive.
    adds: bool,
}

#[tauri::command]
pub fn account(shell: Kept<'_, Shell>) -> Account {
    let key = shell.tokens.key().map(|k| k.id.chars().skip(k.id.chars().count().saturating_sub(4)).collect());
    Account { state: shell.tokens.state(), key, adds: shell.tokens.may_add() }
}

/// For the listener's other devices, when they ask for it.
#[tauri::command]
pub fn google_key(shell: Kept<'_, Shell>) -> Option<Key> {
    shell.tokens.key()
}

#[tauri::command]
pub async fn set_key(shell: Kept<'_, Shell>, id: String, secret: String) -> Result<(), String> {
    give_up_sign_in(shell.clone());
    shell.tokens.set_key(Key { id, secret }).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn sign_in(app: AppHandle, shell: Kept<'_, Shell>, add: bool) -> Result<(), String> {
    let key = shell.tokens.key().ok_or("set credentials before signing in")?;
    let it = SignIn::begin(shell.google.clone(), key.clone(), add || shell.tokens.may_add()).await?;
    let url = it.url();
    let (until, given_up) = oneshot::channel();
    *shell.waiting.lock().unwrap() = Some(Waiting { url: url.clone(), _until: until });
    open_sign_in(url);
    let answer = tokio::select! {
        done = timeout(PATIENCE, it.finish()) => done.unwrap_or_else(|_| Err("sign-in failed: timed_out".into())),
        _ = given_up => return Err("sign-in failed: given_up".into()),
    };
    *shell.waiting.lock().unwrap() = None;
    show(&app);
    shell.tokens.signed_in(key, answer?).await.map_err(|e| format!("sign-in failed: {e}"))?;
    shell.downloads.signed_in();
    Ok(())
}

#[tauri::command]
pub fn open_sign_in_again(shell: Kept<'_, Shell>) {
    if let Some(waiting) = &*shell.waiting.lock().unwrap() {
        open_sign_in(waiting.url.clone());
    }
}

#[tauri::command]
pub fn give_up_sign_in(shell: Kept<'_, Shell>) {
    *shell.waiting.lock().unwrap() = None;
}

#[tauri::command]
pub async fn sign_out(shell: Kept<'_, Shell>) -> Result<(), String> {
    give_up_sign_in(shell.clone());
    shell.tokens.sign_out().await.map_err(|e| e.to_string())?;
    shell.downloads.forget_queue();
    Ok(())
}

#[tauri::command]
pub async fn token(shell: Kept<'_, Shell>, refused: Option<String>) -> Result<String, &'static str> {
    shell.tokens.get(refused.as_deref()).await.map_err(|r| r.code())
}

/// The reader's own key for Google's Gemini. The page asks Google with it, so the page gets it.
#[tauri::command]
pub async fn gemini_key(shell: Kept<'_, Shell>) -> Result<Option<String>, String> {
    shell.gemini.read().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_gemini_key(shell: Kept<'_, Shell>, key: Option<String>) -> Result<(), String> {
    match key {
        Some(key) => shell.gemini.write(&key),
        None => shell.gemini.clear(),
    }
    .map_err(|e| e.to_string())
}

// ---- the text of an audiobook

#[tauri::command]
pub async fn scribe(scribe: Kept<'_, Arc<Scribe>>) -> Result<ScribeState, ()> {
    Ok(scribe.state())
}

/// `came` hears how much of it is here, 0 to 1.
#[tauri::command]
pub async fn load_model(scribe: Kept<'_, Arc<Scribe>>, ear: EarName, came: Channel<f64>) -> Result<(), Trouble> {
    let told = Mutex::new(std::time::Instant::now());
    scribe
        .load_model(ear, |part| {
            let mut last = told.lock().unwrap();
            if last.elapsed() > Duration::from_millis(250) {
                *last = std::time::Instant::now();
                let _ = came.send(part);
            }
        })
        .await
}

#[tauri::command]
pub async fn remove_model(scribe: Kept<'_, Arc<Scribe>>, ear: EarName) -> Result<(), Trouble> {
    scribe.inner().clone().remove_model(ear).await
}

/// Resolves at the end of the file. One at a time: the one before stops.
#[tauri::command]
pub async fn write_down(scribe: Kept<'_, Arc<Scribe>>, task: Task, heard: Channel<Option<Heard>>) -> Result<(), Trouble> {
    scribe.inner().clone().write_down(task, move |piece| drop(heard.send(piece))).await
}

#[tauri::command]
pub fn stop_writing(scribe: Kept<'_, Arc<Scribe>>) {
    scribe.stop();
}

/// Nothing is left to write.
#[tauri::command]
pub fn rest_scribe(scribe: Kept<'_, Arc<Scribe>>) {
    scribe.rest();
}

fn on_main(app: &AppHandle, act: impl FnOnce(&dyn Controls) + Send + 'static) {
    let shown = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(controls) = shown.state::<Shell>().controls.get() {
            act(&**controls);
        }
    });
}

#[tauri::command]
pub fn media_names(app: AppHandle, names: Names) {
    crate::tray::show_names(&app, &names);
    on_main(&app, move |c| c.names(names));
}

/// The one site that lets no page of another site have its pictures as data.
fn has_pictures(url: &Url) -> bool {
    url.scheme() == "https" && url.host_str() == Some("assets.hardcover.app") && url.port().is_none()
}

/// A book's cover at Hardcover. Rejects with the status, or with 0.
#[tauri::command]
pub async fn picture(url: Url) -> Result<Response, u16> {
    const LIMIT: usize = 20 << 20;
    if !has_pictures(&url) {
        return Err(0);
    }
    let http = crate::google::client().redirect(reqwest::redirect::Policy::none()).build().map_err(|_| 0u16)?;
    let mut res = http.get(url).send().await.map_err(|_| 0u16)?;
    if !res.status().is_success() {
        return Err(res.status().as_u16());
    }
    let is_picture = res.headers().get(CONTENT_TYPE).is_some_and(|t| t.as_bytes().starts_with(b"image/"));
    if !is_picture {
        return Err(404);
    }
    let mut all = Vec::new();
    while let Some(piece) = res.chunk().await.map_err(|_| 0u16)? {
        all.extend_from_slice(&piece);
        if all.len() > LIMIT {
            return Err(0);
        }
    }
    Ok(Response::new(all))
}

/// The picture is the whole body.
#[tauri::command]
pub fn media_cover(app: AppHandle, request: Request<'_>) -> Result<(), &'static str> {
    let InvokeBody::Raw(picture) = request.body() else {
        return Err("no picture");
    };
    let picture = picture.clone();
    on_main(&app, move |c| c.cover(picture));
    Ok(())
}

#[tauri::command]
pub fn media_playing(app: AppHandle, shell: Kept<'_, Shell>, playing: Playback) {
    *shell.playing.lock().unwrap() = playing;
    crate::tray::show_playing(&app, playing);
    on_main(&app, move |c| c.playing(playing));
}

#[tauri::command]
pub fn media_place(app: AppHandle, place: Place) {
    on_main(&app, move |c| c.place(place));
}

#[tauri::command]
pub fn quit_ready(shell: Kept<'_, Shell>) {
    shell.saved.notify_one();
}

// They touch the disk, so none of these on the main thread.

#[tauri::command]
pub async fn download(shell: Kept<'_, Shell>, book: Wanted) -> Result<(), String> {
    shell.downloads.ready().await;
    shell.downloads.add(book).map_err(|e| e.to_string())
}

/// Also one that is still on its way.
#[tauri::command(rename_all = "camelCase")]
pub async fn remove_download(shell: Kept<'_, Shell>, book_id: String) -> Result<(), String> {
    shell.downloads.ready().await;
    shell.downloads.remove(&book_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn downloads(shell: Kept<'_, Shell>) -> Result<All, ()> {
    shell.downloads.ready().await;
    Ok(shell.downloads.all())
}

#[tauri::command]
pub fn online(shell: Kept<'_, Shell>) {
    shell.downloads.wake();
}

#[derive(Serialize)]
pub struct Folder {
    path: String,
    /// Books that couldn't move there.
    left: usize,
}

fn folder(shell: &Shell) -> Folder {
    Folder { path: shell.downloads.folder().display().to_string(), left: shell.downloads.left_behind() }
}

#[tauri::command]
pub async fn downloads_folder(shell: Kept<'_, Shell>) -> Result<Folder, ()> {
    Ok(folder(&shell))
}

/// Where they lie then, also when the listener chose nothing.
#[tauri::command]
pub async fn choose_downloads_folder(app: AppHandle, shell: Kept<'_, Shell>) -> Result<Folder, String> {
    let (answer, chosen) = oneshot::channel();
    let mut dialog = app.dialog().file().set_title("Folder for downloads").set_directory(shell.downloads.folder());
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.pick_folder(move |folder| drop(answer.send(folder)));
    if let Some(folder) = chosen.await.ok().flatten() {
        let folder = folder.into_path().map_err(|e| e.to_string())?;
        shell.downloads.choose(&folder).map_err(|e| e.to_string())?;
    }
    Ok(folder(&shell))
}

/// Where the listener wants it; the file is the whole body, and its name a header. False when they chose no place.
#[tauri::command]
pub async fn save_file(app: AppHandle, request: Request<'_>) -> Result<bool, String> {
    let InvokeBody::Raw(file) = request.body() else {
        return Err("no file".into());
    };
    let name = request.headers().get("name").and_then(|n| n.to_str().ok()).ok_or("no name")?;
    let Some(path) = place_for(&app, name).await? else {
        return Ok(false);
    };
    tokio::fs::write(path, file).await.map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg(not(feature = "demo"))]
async fn place_for(app: &AppHandle, name: &str) -> Result<Option<PathBuf>, String> {
    let (answer, chosen) = oneshot::channel();
    let mut dialog = app.dialog().file().set_file_name(name);
    if let Some((_, ending)) = name.rsplit_once('.') {
        dialog = dialog.add_filter(ending.to_uppercase(), &[ending]);
    }
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.save_file(move |path| drop(answer.send(path)));
    chosen.await.ok().flatten().map(|path| path.into_path().map_err(|e| e.to_string())).transpose()
}

/// The checks can't answer a dialog of Windows: there it goes to Bard's own folder.
#[cfg(feature = "demo")]
async fn place_for(app: &AppHandle, name: &str) -> Result<Option<PathBuf>, String> {
    Ok(Some(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join(name)))
}

/// The checks can't reach the tray's menu.
#[cfg(feature = "demo")]
#[tauri::command]
pub fn press_tray(app: AppHandle, item: String) {
    crate::tray::act(&app, &item);
}
