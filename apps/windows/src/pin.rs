//! Whether the small player is pinned: it then stays when something else is clicked, and opens where it was left.
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::Mutex,
};

#[derive(Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
struct Kept {
    on: bool,
    /// Its upper left corner on the screen.
    at: Option<(i32, i32)>,
    /// It had room for text there.
    #[serde(default)]
    tall: bool,
    /// It grew upwards to that.
    #[serde(default)]
    upwards: Option<bool>,
}

pub struct Pin {
    file: PathBuf,
    kept: Mutex<Kept>,
}

impl Pin {
    pub fn open(folder: &Path) -> Self {
        let file = folder.join("small-player.json");
        let kept = fs::read(&file).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default();
        Self { file, kept: Mutex::new(kept) }
    }

    pub fn is_on(&self) -> bool {
        self.kept.lock().unwrap().on
    }

    /// Of a pinned one that was moved or closed.
    pub fn shape(&self) -> (bool, Option<bool>) {
        let kept = self.kept.lock().unwrap();
        if kept.on { (kept.tall, kept.upwards) } else { (false, None) }
    }

    /// Only of a pinned one.
    pub fn place(&self) -> Option<(i32, i32)> {
        let kept = self.kept.lock().unwrap();
        kept.at.filter(|_| kept.on)
    }

    pub fn set(&self, on: bool) -> io::Result<()> {
        // It is pinned where it stands, not where it once was.
        self.keep(Kept { on, at: None, tall: false, upwards: None })
    }

    pub fn moved_to(&self, at: (i32, i32), (tall, upwards): (bool, Option<bool>)) -> io::Result<()> {
        if self.is_on() { self.keep(Kept { on: true, at: Some(at), tall, upwards }) } else { Ok(()) }
    }

    fn keep(&self, new: Kept) -> io::Result<()> {
        let mut kept = self.kept.lock().unwrap();
        if *kept == new {
            return Ok(());
        }
        fs::write(&self.file, serde_json::to_vec(&new)?)?;
        *kept = new;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pinned_player_opens_where_it_was_left_also_after_a_new_start() {
        let folder = std::env::temp_dir().join(format!("bard-pin-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let pin = || Pin::open(&folder);
        assert!(!pin().is_on());
        pin().moved_to((1, 2), (true, None)).unwrap();
        assert_eq!(pin().place(), None);
        assert_eq!(pin().shape(), (false, None));
        pin().set(true).unwrap();
        pin().moved_to((-300, 40), (true, Some(false))).unwrap();
        assert!(pin().is_on());
        assert_eq!(pin().place(), Some((-300, 40)));
        assert_eq!(pin().shape(), (true, Some(false)));
        // Of a Bard before there were two heights.
        fs::write(folder.join("small-player.json"), r#"{"on":true,"at":[5,6]}"#).unwrap();
        assert_eq!((pin().place(), pin().shape()), (Some((5, 6)), (false, None)));
        pin().set(false).unwrap();
        assert_eq!(pin().place(), None);
        fs::write(folder.join("small-player.json"), "no json").unwrap();
        assert!(!pin().is_on());
        fs::remove_dir_all(folder).unwrap();
    }
}
