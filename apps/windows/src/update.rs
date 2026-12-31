//! New versions of Bard, from its releases on GitHub. The page asks for each step, as nothing happens without the listener.
//! Whether a file is Bard's own is for its signature to say (`pubkey` in `tauri.conf.json`), whoever it came from.
use std::sync::Mutex;
use tauri::{AppHandle, State as Kept, ipc::Channel};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

/// The page's `UpdateTrouble`.
type Trouble = &'static str;

#[derive(Default)]
pub struct Updates {
    found: Mutex<Option<Update>>,
    loaded: Mutex<Option<(Update, Vec<u8>)>>,
}

fn trouble(e: Error) -> Trouble {
    eprintln!("update: {e}");
    match e {
        Error::Reqwest(_) | Error::Network(_) | Error::ReleaseNotFound => "offline",
        Error::Io(e) if e.kind() == std::io::ErrorKind::StorageFull => "full",
        _ => "failed",
    }
}

/// How much is here in whole percents, each told once.
struct Came {
    bytes: u64,
    told: u64,
}

impl Came {
    fn more(&mut self, bytes: usize, of: Option<u64>) -> Option<f64> {
        self.bytes += bytes as u64;
        let percent = (self.bytes * 100 / of.filter(|&all| all > 0)?).min(100);
        (percent > self.told).then(|| {
            self.told = percent;
            percent as f64 / 100.0
        })
    }
}

#[tauri::command]
pub fn version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
pub async fn check_update(app: AppHandle, updates: Kept<'_, Updates>) -> Result<Option<String>, Trouble> {
    let found = app.updater().map_err(trouble)?.check().await.map_err(trouble)?;
    let version = found.as_ref().map(|u| u.version.clone());
    *updates.found.lock().unwrap() = found;
    Ok(version)
}

#[tauri::command]
pub async fn load_update(updates: Kept<'_, Updates>, came: Channel<f64>) -> Result<(), Trouble> {
    let update = updates.found.lock().unwrap().clone().ok_or("failed")?;
    let mut so_far = Came { bytes: 0, told: 0 };
    let tell = |bytes, of| {
        if let Some(part) = so_far.more(bytes, of) {
            let _ = came.send(part);
        }
    };
    let bytes = update.download(tell, || {}).await.map_err(trouble)?;
    *updates.loaded.lock().unwrap() = Some((update, bytes));
    Ok(())
}

/// The page has stored the place. The installer waits for Bard to end, and starts the new one.
#[tauri::command]
pub async fn install_update(updates: Kept<'_, Updates>) -> Result<(), Trouble> {
    let (update, bytes) = updates.loaded.lock().unwrap().take().ok_or("failed")?;
    update.install(bytes).map_err(trouble)
}

#[cfg(test)]
mod tests {
    use super::Came;
    use base64::{Engine, engine::general_purpose::STANDARD};
    use minisign_verify::{PublicKey, Signature};

    #[test]
    fn each_percent_is_told_once() {
        let mut came = Came { bytes: 0, told: 0 };
        assert_eq!(came.more(5, Some(1_000)), None);
        assert_eq!(came.more(5, Some(1_000)), Some(0.01));
        assert_eq!(came.more(1, Some(1_000)), None);
        assert_eq!(came.more(989, Some(1_000)), Some(1.0));
        assert_eq!(came.more(10, None), None);
    }

    /// Made by `.github/release/sign.mjs --example`: what it signs is what the updater takes.
    #[test]
    fn takes_the_signature_of_the_release_script() {
        let example: serde_json::Value = serde_json::from_str(include_str!("../tests/signature.json")).unwrap();
        let text = |name: &str| String::from_utf8(STANDARD.decode(example[name].as_str().unwrap()).unwrap()).unwrap();
        let key = PublicKey::decode(&text("pubkey")).unwrap();
        let signature = Signature::decode(&text("signature")).unwrap();
        key.verify(b"an installer", &signature, true).unwrap();
        assert!(key.verify(b"another one", &signature, true).is_err());
        assert!(signature.trusted_comment().split('\t').any(|f| f == "version:26.1231.525"));
    }
}
