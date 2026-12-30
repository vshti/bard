//! Bard's icon beside the clock. A left click brings the window back, a right click opens the menu.
use crate::{
    media::{Names, Playback, Press},
    shell::{self, Shell},
};
use tauri::{
    AppHandle, Manager, Wry,
    menu::{MenuBuilder, MenuItem, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

const ID: &str = "bard";

/// What is only there with a book.
struct ForBook {
    toggle: MenuItem<Wry>,
    back: MenuItem<Wry>,
    forward: MenuItem<Wry>,
}

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let item = |id: &str, text: &str| MenuItemBuilder::with_id(id, text);
    let book = ForBook {
        toggle: item("toggle", "Play").enabled(false).build(app)?,
        back: item("back", "Skip back").enabled(false).build(app)?,
        forward: item("forward", "Skip forward").enabled(false).build(app)?,
    };
    let menu = MenuBuilder::new(app)
        .items(&[&book.toggle, &book.back, &book.forward])
        .separator()
        .items(&[&item("show", "Show Bard").build(app)?, &item("quit", "Quit").build(app)?])
        .build()?;
    app.manage(book);
    TrayIconBuilder::with_id(ID)
        .icon(app.default_window_icon().expect("Bard's icon").clone())
        .tooltip("Bard")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| act(app, e.id().as_ref()))
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                shell::show(tray.app_handle());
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
        _ => {}
    }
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
}
