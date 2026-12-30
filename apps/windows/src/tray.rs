//! Bard's icon beside the clock. A left click opens a small player, or the window when no book is open; a right click
//! opens the menu.
use crate::{
    media::{Names, Playback, Press},
    shell::{self, Event, Shell, SleepTimer},
};
use std::{
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Rect, WindowEvent, Wry,
    menu::{MenuBuilder, MenuItem, MenuItemBuilder, Submenu, SubmenuBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::Color,
};

const ID: &str = "bard";
/// The window of the small player.
pub const PLAYER: &str = "tray";
/// Bard mode's: a bard who stands on the desktop, and stays until sent away.
pub const DESK_BARD: &str = "tray-bard";
const DESK_BARD_SIZE: (f64, f64) = (320.0, 390.0);
/// Its size, before Windows' scaling.
const SIZE: (f64, f64) = (340.0, 214.0);
/// What the lines of a narrated ebook add to its height.
const LINES: f64 = 110.0;
/// Between it and the icon, and the edges of the screen.
const GAP: i32 = 8;
/// A click on the icon takes the focus away from the player first, which closes it: the same click doesn't open it again.
const SAME_CLICK: Duration = Duration::from_millis(400);
/// While it opens, the focus wanders between the windows and what is in them.
const OPENING: Duration = Duration::from_millis(600);
const LOOK_EVERY: Duration = Duration::from_millis(150);
const TIMERS: [(&str, &str); 6] = [("sleep:15", "15 min"), ("sleep:30", "30 min"), ("sleep:45", "45 min"), ("sleep:60", "60 min"), ("sleep:chapter", "End of chapter"), ("sleep:off", "Off")];

/// When the small player was closed.
#[derive(Default)]
struct Closed(Mutex<Option<Instant>>);

/// Whether the open book has lines to show.
#[derive(Default)]
pub struct Lines(pub AtomicBool);

/// Whether bard mode is on.
#[derive(Default)]
pub struct BardMode(pub AtomicBool);

/// What is only there with a book.
struct ForBook {
    toggle: MenuItem<Wry>,
    back: MenuItem<Wry>,
    forward: MenuItem<Wry>,
    sleep: Submenu<Wry>,
}

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let item = |id: &str, text: &str| MenuItemBuilder::with_id(id, text);
    let book = ForBook {
        toggle: item("toggle", "Play").enabled(false).build(app)?,
        back: item("back", "Skip back").enabled(false).build(app)?,
        forward: item("forward", "Skip forward").enabled(false).build(app)?,
        sleep: TIMERS.iter().fold(SubmenuBuilder::new(app, "Sleep timer").enabled(false), |menu, (id, text)| menu.text(*id, *text)).build()?,
    };
    let menu = MenuBuilder::new(app)
        .items(&[&book.toggle, &book.back, &book.forward, &book.sleep])
        .separator()
        .items(&[&item("show", "Show Bard").build(app)?, &item("quit", "Quit").build(app)?])
        .build()?;
    app.manage(book);
    app.manage(Closed::default());
    app.manage(Lines::default());
    app.manage(BardMode::default());
    TrayIconBuilder::with_id(ID)
        .icon(app.default_window_icon().expect("Bard's icon").clone())
        .tooltip("Bard")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| act(app, e.id().as_ref()))
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } = e {
                clicked(tray.app_handle(), rect);
            }
        })
        .build(app)?;
    Ok(())
}

pub fn act(app: &AppHandle, item: &str) {
    let shell = app.state::<Shell>();
    match item {
        "toggle" => shell.toggle(),
        "back" => shell.press(Press::SeekBackward),
        "forward" => shell.press(Press::SeekForward),
        "show" => shell::show(app),
        "quit" => shell::quit(app),
        // As a click on the icon; only the checks say this.
        "icon" => clicked(app, app.tray_by_id(ID).and_then(|t| t.rect().ok().flatten()).unwrap_or_default()),
        _ => {
            if let Some(timer) = timer(item) {
                shell.page.tell(Event::Sleep { timer });
            }
        }
    }
}

/// `sleep:off` is none.
fn timer(item: &str) -> Option<Option<SleepTimer>> {
    match item.strip_prefix("sleep:")? {
        "off" => Some(None),
        "chapter" => Some(Some(SleepTimer::EndOfChapter)),
        minutes => Some(Some(SleepTimer::Minutes { minutes: minutes.parse().ok()? })),
    }
}

fn clicked(app: &AppHandle, icon: Rect) {
    if !app.state::<Shell>().has_book() {
        return shell::show(app);
    }
    let desk_bard = app.state::<BardMode>().0.load(Ordering::Relaxed);
    // The click came before the player saw that it was left.
    if let Some(player) = app.get_webview_window(if desk_bard { DESK_BARD } else { PLAYER }).filter(|w| w.is_visible().unwrap_or(false)) {
        return close_player(&player);
    }
    if app.state::<Closed>().0.lock().unwrap().is_some_and(|at| at.elapsed() < SAME_CLICK) {
        return;
    }
    // Not from here: Tauri warns that making a window in an event handler can hang on Windows.
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(e) = if desk_bard { open_desk_bard(&app, icon) } else { open_player(&app, icon) } {
            eprintln!("no small player: {e}");
            shell::show(&app);
        }
    });
}

/// Made at the first click, and only hidden after that.
fn open_player(app: &AppHandle, icon: Rect) -> tauri::Result<()> {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _one = ONE_AT_A_TIME.lock().unwrap();
    let window = match app.get_webview_window(PLAYER) {
        Some(window) => window,
        None => {
            let window = crate::window(app, PLAYER, "index.html?tray").title("Bard, small player").inner_size(SIZE.0, SIZE.1).resizable(false).skip_taskbar(true).always_on_top(true).visible(false).build()?;
            only_hides(&window);
            window
        }
    };
    let (at, size): (PhysicalPosition<i32>, PhysicalSize<i32>) = (icon.position.to_physical(1.0), icon.size.to_physical(1.0));
    let monitor = app.monitor_from_point(f64::from(at.x), f64::from(at.y))?.or(app.primary_monitor()?);
    if let Some(monitor) = monitor {
        let area = monitor.work_area();
        let height = SIZE.1 + if app.state::<Lines>().0.load(Ordering::Relaxed) { LINES } else { 0.0 };
        let own = ((SIZE.0 * monitor.scale_factor()) as i32, (height * monitor.scale_factor()) as i32);
        let (x, y) = beside((at.x, at.y, size.width, size.height), (area.position.x, area.position.y, area.size.width as i32, area.size.height as i32), own);
        window.set_position(PhysicalPosition::new(x, y))?;
        window.set_size(PhysicalSize::new(own.0, own.1))?;
    }
    window.show()?;
    shell::set_seen(&window, true);
    window.set_focus()?;
    std::thread::spawn(move || close_when_left(&window));
    Ok(())
}

fn only_hides(window: &tauri::WebviewWindow) {
    let this = window.clone();
    window.on_window_event(move |e| {
        if let WindowEvent::CloseRequested { api, .. } = e {
            api.prevent_close();
            close_player(&this);
        }
    });
}

/// Over the icon at first; after that where it was dragged to. Nothing is seen of the window but what the page draws.
fn open_desk_bard(app: &AppHandle, icon: Rect) -> tauri::Result<()> {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _one = ONE_AT_A_TIME.lock().unwrap();
    let window = match app.get_webview_window(DESK_BARD) {
        Some(window) => window,
        None => {
            let window = crate::window(app, DESK_BARD, "index.html?tray-bard")
                .title("Bard, the bard")
                .inner_size(DESK_BARD_SIZE.0, DESK_BARD_SIZE.1)
                .transparent(true)
                .background_color(Color(0, 0, 0, 0))
                .shadow(false)
                .resizable(false)
                .skip_taskbar(true)
                .always_on_top(true)
                .visible(false)
                .build()?;
            only_hides(&window);
            let (at, size): (PhysicalPosition<i32>, PhysicalSize<i32>) = (icon.position.to_physical(1.0), icon.size.to_physical(1.0));
            if let Some(monitor) = app.monitor_from_point(f64::from(at.x), f64::from(at.y))?.or(app.primary_monitor()?) {
                let area = monitor.work_area();
                let own = ((DESK_BARD_SIZE.0 * monitor.scale_factor()) as i32, (DESK_BARD_SIZE.1 * monitor.scale_factor()) as i32);
                let (x, y) = beside((at.x, at.y, size.width, size.height), (area.position.x, area.position.y, area.size.width as i32, area.size.height as i32), own);
                window.set_position(PhysicalPosition::new(x, y))?;
            }
            window
        }
    };
    window.show()?;
    shell::set_seen(&window, true);
    window.set_focus()
}

/// Whichever of the two is there goes: from now on the other one comes.
pub fn set_bard_mode(app: &AppHandle, on: bool) {
    if app.state::<BardMode>().0.swap(on, Ordering::Relaxed) != on
        && let Some(window) = app.get_webview_window(if on { PLAYER } else { DESK_BARD })
    {
        close_player(&window);
    }
}

/// It goes when anything else is clicked. Asked of Windows: what the window hears of its focus also comes when only the
/// page in it takes that over, and then the player would vanish as it opens.
fn close_when_left(player: &tauri::WebviewWindow) {
    let own = own_handle(player);
    let opened = Instant::now();
    let mut was_in_front = false;
    // Should Windows not let it to the front, it stays until something else than this comes there.
    let mut first = 0;
    while player.is_visible().unwrap_or(false) {
        let now = in_front();
        was_in_front |= now == own;
        if opened.elapsed() < OPENING {
            first = now;
        } else if now != 0 && now != own && (was_in_front || now != first) {
            // For a moment there may be none.
            return close_player(player);
        }
        std::thread::sleep(LOOK_EVERY);
    }
}

#[cfg(windows)]
fn in_front() -> isize {
    // SAFETY: asks only which one it is.
    unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() }.0 as isize
}

#[cfg(windows)]
fn own_handle(window: &tauri::WebviewWindow) -> isize {
    window.hwnd().map_or(0, |h| h.0 as isize)
}

#[cfg(not(windows))]
fn in_front() -> isize {
    0
}

#[cfg(not(windows))]
fn own_handle(_: &tauri::WebviewWindow) -> isize {
    0
}

pub fn close_player(window: &tauri::WebviewWindow) {
    if window.is_visible().unwrap_or(false) {
        *window.state::<Closed>().0.lock().unwrap() = Some(Instant::now());
        let _ = window.hide();
        shell::set_seen(window, false);
    }
}

/// Over the icon in the middle, or under it when the taskbar is at the top; never beyond the edges of the screen.
/// `icon` and `area` are x, y, width and height.
fn beside(icon: (i32, i32, i32, i32), area: (i32, i32, i32, i32), (width, height): (i32, i32)) -> (i32, i32) {
    let within = |at: i32, from: i32, room: i32, own: i32| at.min(from + room - own - GAP).max(from + GAP);
    let above = icon.1 - height - GAP;
    let y = if above >= area.1 { above } else { icon.1 + icon.3 + GAP };
    (within(icon.0 + (icon.2 - width) / 2, area.0, area.2, width), within(y, area.1, area.3, height))
}

pub fn show_names(app: &AppHandle, names: &Names) {
    // Windows takes 127 letters.
    let text: String = if names.title.is_empty() { "Bard".into() } else { format!("Bard: {}", names.title).chars().take(120).collect() };
    if let Some(tray) = app.tray_by_id(ID) {
        let _ = tray.set_tooltip(Some(text));
    }
}

pub fn show_playing(app: &AppHandle, playing: Playback) {
    let book = app.state::<ForBook>();
    let _ = book.toggle.set_text(if playing == Playback::Playing { "Pause" } else { "Play" });
    for item in [&book.toggle, &book.back, &book.forward] {
        let _ = item.set_enabled(playing != Playback::None);
    }
    let _ = book.sleep.set_enabled(playing != Playback::None);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_small_player_stays_on_the_screen() {
        let own = (340, 214);
        let screen = (0, 0, 1920, 1032); // without the taskbar at the bottom
        assert_eq!(beside((1600, 1040, 24, 32), screen, own), (1442, 810));
        assert_eq!(beside((1880, 1040, 24, 32), screen, own).0, 1920 - 340 - GAP);
        // The taskbar at the top, and on a second screen to the left.
        assert_eq!(beside((-300, 4, 24, 32), (-1920, 48, 1920, 1032), own), (-458, 56));
    }

    #[test]
    fn every_timer_of_the_menu_is_one() {
        for (id, _) in TIMERS {
            assert!(timer(id).is_some(), "{id}");
        }
        assert_eq!(serde_json::to_string(&timer("sleep:15").unwrap()).unwrap(), r#"{"kind":"minutes","minutes":15}"#);
        assert_eq!(serde_json::to_string(&timer("sleep:chapter").unwrap()).unwrap(), r#"{"kind":"endOfChapter"}"#);
        assert!(timer("show").is_none());
    }
}
