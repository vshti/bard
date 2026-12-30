//! What the page may ask of the app, and what it hears from it. `apps/web/src/platform/tauri/bridge.ts` has the same names.
use crate::{
    google::Google,
    media::{Controls, Names, Place, Playback, Press},
    signin::{PATIENCE, SignIn},
    tokens::{Key, State, Tokens},
};
use serde::Serialize;
use std::{
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tauri::{
    AppHandle, Manager, State as Kept, WebviewWindow,
    ipc::{Channel, InvokeBody, Request},
};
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
    /// Bard is about to end: the page saves, and then says `quit_ready`.
    Quit,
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
    pub page: Page,
    /// Once the window is there.
    pub controls: OnceLock<Box<dyn Controls>>,
    playing: Mutex<Playback>,
    waiting: Mutex<Option<Waiting>>,
    saved: Notify,
}

impl Shell {
    pub fn new(google: Google, tokens: Arc<Tokens>) -> Self {
        Self { google, tokens, page: Page::default(), controls: OnceLock::new(), playing: Mutex::new(Playback::None), waiting: Mutex::default(), saved: Notify::new() }
    }

    pub fn press(&self, press: Press) {
        self.page.tell(Event::Media { press });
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
pub fn listen(shell: Kept<'_, Shell>, events: Channel<Event>) {
    *shell.page.0.lock().unwrap() = Some(events);
}

#[derive(Serialize)]
pub struct Account {
    state: State,
    /// The end of the Client ID, for Settings.
    key: Option<String>,
}

#[tauri::command]
pub fn account(shell: Kept<'_, Shell>) -> Account {
    let key = shell.tokens.key().map(|k| k.id.chars().skip(k.id.chars().count().saturating_sub(4)).collect());
    Account { state: shell.tokens.state(), key }
}

#[tauri::command]
pub async fn set_key(shell: Kept<'_, Shell>, id: String, secret: String) -> Result<(), String> {
    give_up_sign_in(shell.clone());
    shell.tokens.set_key(Key { id, secret }).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn sign_in(app: AppHandle, shell: Kept<'_, Shell>) -> Result<(), String> {
    let key = shell.tokens.key().ok_or("set credentials before signing in")?;
    let it = SignIn::begin(shell.google.clone(), key.clone()).await?;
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
    shell.tokens.signed_in(key, answer?).await.map_err(|e| format!("sign-in failed: {e}"))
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
    shell.tokens.sign_out().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn token(shell: Kept<'_, Shell>, refused: Option<String>) -> Result<String, &'static str> {
    shell.tokens.get(refused.as_deref()).await.map_err(|r| r.code())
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

/// The picture is the whole body.
#[tauri::command]
pub fn media_cover(app: AppHandle, request: Request<'_>) -> Result<(), &'static str> {
    let InvokeBody::Raw(picture) = request.body() else {
        eprintln!("the cover came as text");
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

/// The checks can't reach the tray's menu.
#[cfg(feature = "demo")]
#[tauri::command]
pub fn press_tray(app: AppHandle, item: String) {
    crate::tray::act(&app, &item);
}
