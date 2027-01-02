//! Bard as a Windows app: the web app in a window of its own (`apps/web`, mode `windows`), with what a page can't do.
mod downloads;
mod ear;
mod google;
mod habits;
mod media;
mod shell;
mod scribe;
mod signin;
mod sound;
mod stream;
#[cfg(test)]
mod testing;
mod tokens;
mod pin;
mod tray;
mod update;
mod vault;

use downloads::Downloads;
use habits::Habits;
use shell::Shell;
use std::sync::{Arc, OnceLock};
use stream::Streams;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent, Wry, webview::{Color, NewWindowResponse, ScrollBarStyle}};
use tauri_plugin_window_state::StateFlags;
use tokens::Tokens;

/// The page's own address. Its stores hang on it: never change it.
const PAGE: &str = "https://tauri.localhost";

#[cfg(not(feature = "demo"))]
const ID: &str = "io.github.vshti.bard";
#[cfg(feature = "demo")]
const ID: &str = "io.github.vshti.bard.demo";

/// Exactly there: Tauri itself looks at neither the port nor what comes before the name.
fn is_page(url: &url::Url) -> bool {
    url.origin().ascii_serialization() == PAGE && url.username().is_empty() && url.password().is_none()
}

/// What WebView2 is started with. The first three are its usual ones here; the media keys are Bard's own (`media.rs`).
/// The last two: linked devices talk directly in the home's own network, and nobody has to be asked first, as the page is
/// Bard's own. Never WebRtcHideLocalIpsWithMdns here: without it WebView2 also can't look up the name that an iPad tells
/// instead of its address. Then only the iPad could begin, and Windows' firewall lets nobody in who wasn't spoken to first.
fn browser_args() -> String {
    let mut args = String::from(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,HardwareMediaKeyHandling,\
         LocalNetworkAccessChecks,LocalNetworkAccessChecksWebRTC",
    );
    args += " --autoplay-policy=no-user-gesture-required";
    #[cfg(feature = "demo")]
    if let Ok(port) = std::env::var("BARD_DEBUG_PORT") {
        args += &format!(" --remote-debugging-port={port}");
    }
    args
}

fn scroll_bars() -> ScrollBarStyle {
    #[cfg(windows)]
    return ScrollBarStyle::FluentOverlay;
    #[cfg(not(windows))]
    return ScrollBarStyle::Default;
}

fn vault(name: &str) -> Box<dyn vault::Vault> {
    #[cfg(windows)]
    return Box::new(vault::Credentials::new(name));
    #[cfg(not(windows))]
    return Box::new({
        let _ = name;
        vault::Memory::default()
    });
}

/// Windows then takes the window, the shortcut and the media controls for one app.
#[cfg(windows)]
fn name_this_app() {
    use windows::{Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID, core::HSTRING};
    // SAFETY: only a text is read.
    let _ = unsafe { SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(ID)) };
}

/// Windows shuts down, or the listener logs off: the page still gets to save. There is no time to wait for it.
#[cfg(windows)]
mod goodbye {
    use crate::shell::{Event, Shell};
    use std::sync::OnceLock;
    use tauri::{AppHandle, Manager, WebviewWindow};
    use windows::Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        UI::{
            Shell::{DefSubclassProc, SetWindowSubclass},
            WindowsAndMessaging::WM_QUERYENDSESSION,
        },
    };

    static APP: OnceLock<AppHandle> = OnceLock::new();

    pub fn listen(window: &WebviewWindow) -> tauri::Result<()> {
        let _ = APP.set(window.app_handle().clone());
        // SAFETY: on the window's own thread, and the function is there as long as the window.
        let _ = unsafe { SetWindowSubclass(window.hwnd()?, Some(heard), 1, 0) };
        Ok(())
    }

    unsafe extern "system" fn heard(window: HWND, message: u32, w: WPARAM, l: LPARAM, _: usize, _: usize) -> LRESULT {
        if message == WM_QUERYENDSESSION
            && let Some(app) = APP.get()
        {
            app.state::<Shell>().page.tell(Event::Quit);
        }
        // SAFETY: handed on as it came.
        unsafe { DefSubclassProc(window, message, w, l) }
    }
}

/// What both windows have in common. WebView2 wants the same of all that share a folder.
fn window<'a>(app: &'a AppHandle, label: &str, page: &str) -> WebviewWindowBuilder<'a, Wry, AppHandle> {
    WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
        .title("Bard")
        .background_color(Color(0x0b, 0x0b, 0x0d, 0xff))
        .theme(Some(tauri::Theme::Dark))
        // The page draws its own title bar, all across the window: a scrollbar would stand beside it.
        .decorations(false)
        .shadow(true)
        .scroll_bar_style(scroll_bars())
        .use_https_scheme(true)
        // Books dropped on the window are the page's to take.
        .disable_drag_drop_handler()
        // No reloading, printing or searching as in a browser.
        .browser_accelerator_keys(false)
        .additional_browser_args(&browser_args())
        // Bard has no other pages: links lead to the browser.
        .on_navigation(|url| {
            let ours = is_page(url);
            if !ours {
                shell::open_outside(url.as_str());
            }
            ours
        })
        .on_new_window(|url, _| {
            shell::open_outside(url.as_str());
            NewWindowResponse::Deny
        })
}

pub fn run() {
    // Another Bard started this one, to write down what is said in a book.
    let args: Vec<_> = std::env::args_os().collect();
    if let [_, what, model, threads] = &args[..]
        && what == ear::HEAR
    {
        let threads = threads.to_str().and_then(|n| n.parse().ok()).unwrap_or(1);
        if let Err(e) = ear::hear(model.as_ref(), threads) {
            eprintln!("{e}");
            std::process::exit(1);
        }
        return;
    }
    #[cfg(windows)]
    name_this_app();
    let google = google::Google::new();
    let tokens = Arc::new(Tokens::new(google.clone(), vault(ID)));
    let downloads: Arc<OnceLock<Arc<Downloads>>> = Arc::default();
    let streams = Arc::new(Streams::new(google.clone(), tokens.clone(), downloads.clone(), PAGE));
    let (loader, heard) = (streams.clone(), streams.clone());

    tauri::Builder::default()
        // First, so that a second start ends before it does anything.
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            // Windows may start it once more, unseen, when it runs already.
            if !args.iter().any(|a| a == habits::HIDDEN) {
                shell::show(app);
            }
        }))
        // Not whether it was visible: Bard would start hidden after it was quit from the tray.
        .plugin(tauri_plugin_window_state::Builder::new().with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED).with_denylist(&[tray::PLAYER]).build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(update::Updates::default())
        .register_asynchronous_uri_scheme_protocol("bard", move |_, request, responder| {
            let streams = streams.clone();
            tauri::async_runtime::spawn(async move { responder.respond(streams.answer(request).await) });
        })
        .invoke_handler(tauri::generate_handler![
            shell::listen,
            shell::account,
            shell::set_key,
            shell::google_key,
            shell::sign_in,
            shell::open_sign_in_again,
            shell::give_up_sign_in,
            shell::sign_out,
            shell::token,
            shell::media_names,
            shell::media_cover,
            shell::media_playing,
            shell::media_place,
            shell::quit_ready,
            shell::picture,
            shell::download,
            shell::remove_download,
            shell::downloads,
            shell::online,
            shell::act_on_window,
            shell::show_bard,
            shell::habits,
            shell::pinned,
            shell::set_pinned,
            shell::size_player,
            shell::player_size,
            shell::set_player_size,
            shell::set_keep_in_tray,
            shell::set_start_with_windows,
            shell::downloads_folder,
            shell::choose_downloads_folder,
            shell::save_file,
            shell::gemini_key,
            shell::set_gemini_key,
            shell::scribe,
            shell::load_model,
            shell::remove_model,
            shell::write_down,
            shell::stop_writing,
            shell::rest_scribe,
            update::version,
            update::check_update,
            update::load_update,
            update::install_update,
            #[cfg(feature = "demo")]
            shell::press_tray,
        ])
        .setup(move |app| {
            // Before the window: its page asks for them at once.
            let teller = app.handle().clone();
            let folder = app.path().app_local_data_dir()?;
            let books = Arc::new(Downloads::open(&folder, downloads::free_bytes, move |report| {
                if let Some(shell) = teller.try_state::<Shell>() {
                    shell.page.tell(shell::Event::Download { report });
                }
            }));
            let _ = downloads.set(books.clone());
            app.manage(Shell::new(google, tokens, books.clone(), Habits::new(&folder, &app.package_info().name), vault(&format!("{ID}.gemini"))));
            tauri::async_runtime::spawn(books.run(loader));
            app.manage(Arc::new(scribe::Scribe::new(&folder, downloads::free_bytes, heard)));
            app.manage(pin::Pin::open(&folder));
            tray::install(app.handle())?;
            // Windows itself started Bard: it waits beside the clock.
            let hidden = std::env::args().any(|a| a == habits::HIDDEN);
            let window = window(app.handle(), "main", "index.html")
                .inner_size(1240.0, 820.0)
                .min_inner_size(400.0, 520.0)
                .visible(!hidden)
                .build()?;
            if hidden {
                shell::set_seen(&window, false);
            }
            #[cfg(windows)]
            {
                goodbye::listen(&window)?;
                let by = app.handle().clone();
                match media::Session::new(window.hwnd()?, move |press| by.state::<Shell>().press(press)) {
                    Ok(session) => drop(app.state::<Shell>().controls.set(Box::new(session))),
                    Err(e) => eprintln!("no media controls: {e}"),
                }
            }
            let this = window.clone();
            window.on_window_event(move |e| match e {
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    if this.state::<Shell>().habits.keep_in_tray() {
                        let _ = this.hide();
                        shell::set_seen(&this, false);
                    } else {
                        shell::quit(this.app_handle());
                    }
                }
                WindowEvent::Resized(_) => {
                    // Also told behind a window that isn't shown.
                    shell::set_seen(&this, this.is_visible().unwrap_or(true) && !this.is_minimized().unwrap_or(false));
                    shell::tell_shape(&this);
                }
                _ => {}
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Bard didn't start");
}

#[cfg(test)]
mod tests {
    /// WebView2 looks names of other devices up only with it, and an iPad tells nothing else.
    #[test]
    fn linked_devices_are_found_by_name() {
        assert!(!super::browser_args().contains("WebRtcHideLocalIpsWithMdns"));
    }

    #[test]
    fn only_the_page_itself_is_ours() {
        let ours = |url: &str| super::is_page(&url.parse().unwrap());
        assert!(ours("https://tauri.localhost/") && ours("https://tauri.localhost/index.html?a=1#/library"));
        for other in ["https://tauri.localhost.evil.com/", "https://tauri.localhost@evil.com/", "https://tauri.localhost:8443/", "https://a@tauri.localhost/", "http://tauri.localhost/", "tauri://localhost/", "about:blank", "file:///c:/"] {
            assert!(!ours(other), "{other}");
        }
    }
}
