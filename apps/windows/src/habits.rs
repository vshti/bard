//! The two switches in Settings that are for the app itself: what closing the window does, and whether Bard starts with Windows.
use serde::Serialize;
use std::{
    fs, io,
    path::{Path, PathBuf},
};

/// What Windows starts Bard with: it then waits beside the clock.
pub const HIDDEN: &str = "--hidden";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    keep_in_tray: bool,
    start_with_windows: bool,
}

pub struct Habits {
    /// There as long as closing the window ends Bard.
    ends: PathBuf,
    /// Bard's name in the list of what Windows starts. The uninstaller takes the same one out.
    name: String,
}

impl Habits {
    pub fn new(folder: &Path, name: &str) -> Self {
        Self { ends: folder.join("closing-ends"), name: name.into() }
    }

    pub fn shown(&self) -> Shown {
        Shown { keep_in_tray: self.keep_in_tray(), start_with_windows: start::is_on(&self.name) }
    }

    pub fn keep_in_tray(&self) -> bool {
        !self.ends.exists()
    }

    pub fn set_keep_in_tray(&self, on: bool) -> io::Result<()> {
        if !on {
            return fs::write(&self.ends, "");
        }
        match fs::remove_file(&self.ends) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }

    pub fn set_start_with_windows(&self, on: bool) -> io::Result<()> {
        start::set(&self.name, on)
    }
}

#[cfg(windows)]
mod start {
    use super::HIDDEN;
    use std::{env, io};
    use windows::{
        Win32::{
            Foundation::{ERROR_FILE_NOT_FOUND, WIN32_ERROR},
            System::Registry::{HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_BINARY, RRF_RT_REG_SZ, RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW},
        },
        core::{HSTRING, PCWSTR, w},
    };

    const RUN: PCWSTR = w!(r"Software\Microsoft\Windows\CurrentVersion\Run");

    /// Where Windows notes what was turned off in its own settings or in the Task Manager: the first byte is odd then.
    const APPROVED: PCWSTR = w!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run");

    pub fn is_on(name: &str) -> bool {
        let name = HSTRING::from(name);
        // SAFETY: asks only whether it is there.
        let listed = unsafe { RegGetValueW(HKEY_CURRENT_USER, RUN, &name, RRF_RT_REG_SZ, None, None, None) }.is_ok();
        let (mut note, mut length) = ([0u8; 64], 64u32);
        // SAFETY: at most `length` bytes are written.
        let noted = unsafe { RegGetValueW(HKEY_CURRENT_USER, APPROVED, &name, RRF_RT_REG_BINARY, None, Some(note.as_mut_ptr().cast()), Some(&mut length)) }.is_ok();
        listed && !(noted && note[0] & 1 == 1)
    }

    fn remove(key: PCWSTR, name: &HSTRING) -> WIN32_ERROR {
        // SAFETY: only this one value.
        match unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key, name) } {
            ERROR_FILE_NOT_FOUND => WIN32_ERROR(0),
            e => e,
        }
    }

    pub fn set(name: &str, on: bool) -> io::Result<()> {
        let name = HSTRING::from(name);
        let done: WIN32_ERROR = if on {
            let command: Vec<u16> = format!("\"{}\" {HIDDEN}\0", env::current_exe()?.display()).encode_utf16().collect();
            // SAFETY: the text and its length in bytes, with the 0 at its end.
            unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, RUN, &name, REG_SZ.0, Some(command.as_ptr().cast()), (command.len() * 2) as u32) }
        } else {
            remove(RUN, &name)
        };
        done.ok().and_then(|()| remove(APPROVED, &name).ok()).map_err(io::Error::other)
    }

    #[cfg(test)]
    use windows::Win32::System::Registry::REG_BINARY;
    #[cfg(test)]
    pub fn turn_off_as_windows_does(name: &str) {
        let note = [3u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        // SAFETY: the bytes and how many they are.
        unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, APPROVED, &HSTRING::from(name), REG_BINARY.0, Some(note.as_ptr().cast()), note.len() as u32) }.ok().unwrap();
    }
}

#[cfg(not(windows))]
mod start {
    pub fn is_on(_: &str) -> bool {
        false
    }
    pub fn set(_: &str, _: bool) -> std::io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One for each test.
    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("bard-habits-{}-{name}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn closing_the_window_keeps_bard_beside_the_clock_until_told_otherwise() {
        let folder = folder("tray");
        let habits = || Habits::new(&folder, "Bard test");
        assert!(habits().keep_in_tray());
        habits().set_keep_in_tray(true).unwrap();
        habits().set_keep_in_tray(false).unwrap();
        assert!(!habits().keep_in_tray());
        habits().set_keep_in_tray(true).unwrap();
        assert!(habits().keep_in_tray());
        fs::remove_dir_all(folder).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn windows_starts_bard_once_it_is_on() {
        let folder = folder("start");
        let habits = Habits::new(&folder, "Bard test");
        for on in [true, true, false, false] {
            habits.set_start_with_windows(on).unwrap();
            assert_eq!(habits.shown().start_with_windows, on);
        }
        habits.set_start_with_windows(true).unwrap();
        start::turn_off_as_windows_does("Bard test");
        assert!(!habits.shown().start_with_windows);
        habits.set_start_with_windows(true).unwrap();
        assert!(habits.shown().start_with_windows);
        habits.set_start_with_windows(false).unwrap();
    }
}
