//! Bard's icon beside the clock. A left click opens a small player, or the window when no book is open; a right click
//! opens the menu.
use crate::{
    media::{Names, Playback, Press},
    pin::Pin,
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
    AppHandle, Manager, PhysicalPosition, PhysicalRect, PhysicalSize, Rect, WindowEvent, Wry,
    menu::{MenuBuilder, MenuItem, MenuItemBuilder, Submenu, SubmenuBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

const ID: &str = "bard";
/// The window of the small player.
pub const PLAYER: &str = "tray";
/// Its size, before Windows' scaling.
const SIZE: (f64, f64) = (380.0, 184.0);
/// What text or a choice adds to its height.
const MORE: f64 = 124.0;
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

/// The height the small player has now.
#[derive(Default)]
struct Shape {
    tall: AtomicBool,
    /// It grew upwards, and shrinks the same way. Not known of one that opened tall at the icon.
    upwards: Mutex<Option<bool>>,
}

impl Shape {
    fn kept(&self) -> (bool, Option<bool>) {
        (self.tall.load(Ordering::Relaxed), *self.upwards.lock().unwrap())
    }

    fn size(&self, scale: f64) -> PhysicalSize<i32> {
        let more = if self.tall.load(Ordering::Relaxed) { MORE } else { 0.0 };
        PhysicalSize::new((SIZE.0 * scale) as i32, ((SIZE.1 + more) * scale) as i32)
    }
}

/// How much larger it is than it was made: as was chosen, as long as it fits the screen with its text. `room`: width and
/// height of the screen, `scale` that of Windows.
fn larger(percent: u32, scale: f64, room: Option<(i32, i32)>) -> f64 {
    let chosen = f64::from(percent) / 100.0;
    let fits = room.map_or(chosen, |(width, height)| (f64::from(width) / (SIZE.0 * scale)).min(f64::from(height) / ((SIZE.1 + MORE) * scale)));
    chosen.min(fits).max(1.0)
}

/// What is in it grows with it, and it becomes as large as that.
fn zoom(player: &tauri::WebviewWindow, scale: f64, area: Option<PhysicalRect<i32, u32>>) -> tauri::Result<PhysicalSize<i32>> {
    let by = larger(player.state::<Pin>().size(), scale, area.map(|a| (a.size.width as i32, a.size.height as i32)));
    player.set_zoom(by)?;
    Ok(player.state::<Shape>().size(scale * by))
}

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
    let (tall, upwards) = app.state::<Pin>().shape();
    app.manage(Shape { tall: tall.into(), upwards: upwards.into() });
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
    // The click came before the player saw that it was left.
    if let Some(player) = app.get_webview_window(PLAYER).filter(|w| w.is_visible().unwrap_or(false)) {
        return close_player(&player);
    }
    if app.state::<Closed>().0.lock().unwrap().is_some_and(|at| at.elapsed() < SAME_CLICK) {
        return;
    }
    // Not from here: Tauri warns that making a window in an event handler can hang on Windows.
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(e) = open_player(&app, icon) {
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
            let window = crate::window(app, PLAYER, "index.html?tray").title("Bard, small player").inner_size(SIZE.0, SIZE.1).resizable(false).maximizable(false).skip_taskbar(true).always_on_top(true).visible(false).build()?;
            let this = window.clone();
            window.on_window_event(move |e| {
                if let WindowEvent::CloseRequested { api, .. } = e {
                    api.prevent_close();
                    close_player(&this);
                }
            });
            window
        }
    };
    if let Some(own) = pinned_place(app, &window)? {
        window.set_position(own.0)?;
        window.set_size(own.1)?;
        return present(window);
    }
    *app.state::<Shape>().upwards.lock().unwrap() = None;
    let (at, size): (PhysicalPosition<i32>, PhysicalSize<i32>) = (icon.position.to_physical(1.0), icon.size.to_physical(1.0));
    let monitor = app.monitor_from_point(f64::from(at.x), f64::from(at.y))?.or(app.primary_monitor()?);
    if let Some(monitor) = monitor {
        let area = monitor.work_area();
        let own = zoom(&window, monitor.scale_factor(), Some(*area))?;
        let (x, y) = beside((at.x, at.y, size.width, size.height), (area.position.x, area.position.y, area.size.width as i32, area.size.height as i32), (own.width, own.height));
        window.set_position(PhysicalPosition::new(x, y))?;
        window.set_size(own)?;
    }
    present(window)
}

/// Where a pinned player was left, if that is still on a screen.
fn pinned_place(app: &AppHandle, window: &tauri::WebviewWindow) -> tauri::Result<Option<(PhysicalPosition<i32>, PhysicalSize<i32>)>> {
    let Some(at) = app.state::<Pin>().place() else { return Ok(None) };
    let whole = window.outer_size()?;
    let middle = (f64::from(at.0) + f64::from(whole.width) / 2.0, f64::from(at.1) + f64::from(whole.height) / 2.0);
    let Some(monitor) = app.monitor_from_point(middle.0, middle.1)? else { return Ok(None) };
    let (area, scale) = (monitor.work_area(), monitor.scale_factor());
    let own = zoom(window, scale, Some(*area))?;
    // Around what is seen of it, Windows keeps an edge for the shadow: that may be beyond the screen.
    let edge = window.inner_position()?.x - window.outer_position()?.x;
    let (x, y) = (within(at.0 + edge, area.position.x, area.size.width as i32, own.width, 0) - edge, within(at.1, area.position.y, area.size.height as i32, own.height, 0));
    Ok(Some((PhysicalPosition::new(x, y), own)))
}

fn present(window: tauri::WebviewWindow) -> tauri::Result<()> {
    window.show()?;
    shell::set_seen(&window, true);
    window.set_focus()?;
    std::thread::spawn(move || close_when_left(&window));
    Ok(())
}

/// It goes when anything else is clicked. Asked of Windows: what the window hears of its focus also comes when only the
/// page in it takes that over, and then the player would vanish as it opens. A pinned one stays, and its place is kept.
fn close_when_left(player: &tauri::WebviewWindow) {
    let own = own_handle(player);
    let opened = Instant::now();
    let pin = player.state::<Pin>();
    let mut was_in_front = false;
    let mut was_at = None;
    // Should Windows not let it to the front, it stays until something else than this comes there.
    let mut first = 0;
    while player.is_visible().unwrap_or(false) {
        let now = in_front();
        was_in_front |= now == own;
        if pin.is_on() {
            // Once it rests there.
            let at = player.outer_position().ok();
            if at == was_at {
                keep_place(player);
            }
            was_at = at;
        } else if opened.elapsed() < OPENING {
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

/// Asked by its page. It grows to where there is more room, so that its controls stay where they are.
pub fn size_player(player: &tauri::WebviewWindow, tall: bool) -> tauri::Result<()> {
    let shape = player.state::<Shape>();
    if shape.tall.swap(tall, Ordering::Relaxed) == tall {
        return Ok(());
    }
    if tall {
        *shape.upwards.lock().unwrap() = None;
    }
    resize(player)
}

/// Asked by its page. In percent.
pub fn set_player_size(player: &tauri::WebviewWindow, percent: u32) -> tauri::Result<()> {
    player.state::<Pin>().set_size(percent)?;
    resize(player)
}

fn resize(player: &tauri::WebviewWindow) -> tauri::Result<()> {
    let shape = player.state::<Shape>();
    let (at, whole, own) = (player.outer_position()?, player.outer_size()?, player.inner_size()?);
    let area = player.current_monitor()?.map(|m| *m.work_area());
    let new = zoom(player, player.scale_factor()?, area)?;
    let (wider, higher) = (new.width - own.width as i32, new.height - own.height as i32);
    let (more_left, more_above) = area.map_or((true, true), |a| {
        let before = |at: i32, from: i32, room: u32, own: u32| at - from > from + room as i32 - at - own as i32;
        (before(at.x, a.position.x, a.size.width, whole.width), before(at.y, a.position.y, a.size.height, whole.height))
    });
    let upwards = {
        let mut known = shape.upwards.lock().unwrap();
        if shape.tall.load(Ordering::Relaxed) { *known.get_or_insert(more_above) } else { known.unwrap_or(more_above) }
    };
    let mut x = if more_left { at.x - wider } else { at.x };
    let mut y = if upwards { at.y - higher } else { at.y };
    if let Some(area) = area {
        // Of what is seen: the edge for the shadow may be beyond the screen.
        if wider != 0 {
            let edge = player.inner_position()?.x - at.x;
            x = within(x + edge, area.position.x, area.size.width as i32, new.width, 0) - edge;
        }
        y = within(y, area.position.y, area.size.height as i32, new.height, 0);
    }
    place(player, (x, y), (whole.width as i32 + wider, whole.height as i32 + higher))?;
    keep_place(player);
    Ok(())
}

/// Both at once: one after the other would be seen. Of the whole window, with its edge.
#[cfg(windows)]
fn place(window: &tauri::WebviewWindow, at: (i32, i32), size: (i32, i32)) -> tauri::Result<()> {
    use windows::Win32::UI::WindowsAndMessaging::{SWP_NOACTIVATE, SWP_NOZORDER, SetWindowPos};
    // SAFETY: Bard's own window.
    unsafe { SetWindowPos(window.hwnd()?, None, at.0, at.1, size.0, size.1, SWP_NOZORDER | SWP_NOACTIVATE) }.map_err(|e| tauri::Error::Io(std::io::Error::other(e)))
}

#[cfg(not(windows))]
fn place(_: &tauri::WebviewWindow, _: (i32, i32), _: (i32, i32)) -> tauri::Result<()> {
    Ok(())
}

/// Of a pinned one.
fn keep_place(player: &tauri::WebviewWindow) {
    if player.is_minimized().unwrap_or(true) {
        return;
    }
    if let Ok(at) = player.outer_position()
        && let Err(e) = player.state::<Pin>().moved_to((at.x, at.y), player.state::<Shape>().kept())
    {
        eprintln!("the small player's place isn't kept: {e}");
    }
}

pub fn close_player(window: &tauri::WebviewWindow) {
    if window.is_visible().unwrap_or(false) {
        keep_place(window);
        *window.state::<Closed>().0.lock().unwrap() = Some(Instant::now());
        let _ = window.hide();
        shell::set_seen(window, false);
    }
}

/// Over the icon in the middle, or under it when the taskbar is at the top; never beyond the edges of the screen.
/// `icon` and `area` are x, y, width and height.
fn beside(icon: (i32, i32, i32, i32), area: (i32, i32, i32, i32), (width, height): (i32, i32)) -> (i32, i32) {
    let above = icon.1 - height - GAP;
    let y = if above >= area.1 { above } else { icon.1 + icon.3 + GAP };
    (within(icon.0 + (icon.2 - width) / 2, area.0, area.2, width, GAP), within(y, area.1, area.3, height, GAP))
}

fn within(at: i32, from: i32, room: i32, own: i32, gap: i32) -> i32 {
    at.min(from + room - own - gap).max(from + gap)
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
    fn the_small_player_grows_only_as_far_as_the_screen() {
        assert_eq!(larger(100, 1.0, Some((1920, 1032))), 1.0);
        assert_eq!(larger(200, 1.5, Some((1920, 1032))), 2.0);
        assert_eq!(larger(200, 2.0, Some((1920, 1032))), 1032.0 / 616.0);
        assert_eq!(larger(150, 1.0, None), 1.5);
        // Never smaller than it was made.
        assert_eq!(larger(200, 1.0, Some((300, 200))), 1.0);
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
