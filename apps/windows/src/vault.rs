//! What is secret, in the Windows Credential Manager: the Google key with the sign-in, and the key for Gemini.
use std::io;

/// Keeps one text for this app.
pub trait Vault: Send + Sync + 'static {
    fn read(&self) -> io::Result<Option<String>>;
    fn write(&self, text: &str) -> io::Result<()>;
    /// Nothing there is fine.
    fn clear(&self) -> io::Result<()>;
}

#[cfg(windows)]
pub use credentials::Credentials;

#[cfg(windows)]
mod credentials {
    use super::Vault;
    use std::{io, slice};
    use windows::{
        Win32::{
            Foundation::ERROR_NOT_FOUND,
            Security::Credentials::{
                CRED_MAX_CREDENTIAL_BLOB_SIZE, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredFree, CredReadW, CredWriteW,
            },
        },
        core::{HRESULT, HSTRING, PWSTR},
    };

    pub struct Credentials {
        name: HSTRING,
    }

    impl Credentials {
        pub fn new(name: &str) -> Self {
            Self { name: name.into() }
        }
    }

    fn missing(e: &windows::core::Error) -> bool {
        e.code() == HRESULT::from_win32(ERROR_NOT_FOUND.0)
    }

    impl Vault for Credentials {
        fn read(&self) -> io::Result<Option<String>> {
            let mut found: *mut CREDENTIALW = std::ptr::null_mut();
            // SAFETY: Windows fills `found` when it says yes, and it is given back once it was copied.
            unsafe {
                match CredReadW(&self.name, CRED_TYPE_GENERIC, None, &mut found) {
                    Ok(()) => {}
                    Err(e) if missing(&e) => return Ok(None),
                    Err(e) => return Err(e.into()),
                }
                let it = &*found;
                let bytes = if it.CredentialBlobSize == 0 { Vec::new() } else { slice::from_raw_parts(it.CredentialBlob, it.CredentialBlobSize as usize).to_vec() };
                CredFree(found.cast());
                String::from_utf8(bytes).map(Some).map_err(io::Error::other)
            }
        }

        fn write(&self, text: &str) -> io::Result<()> {
            if text.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
                return Err(io::Error::other("too long for the Credential Manager"));
            }
            let mut name: Vec<u16> = self.name.iter().copied().chain([0]).collect();
            let mut bytes = text.as_bytes().to_vec();
            let it = CREDENTIALW {
                Type: CRED_TYPE_GENERIC,
                TargetName: PWSTR(name.as_mut_ptr()),
                CredentialBlobSize: bytes.len() as u32,
                CredentialBlob: bytes.as_mut_ptr(),
                Persist: CRED_PERSIST_LOCAL_MACHINE,
                ..Default::default()
            };
            // SAFETY: both buffers outlive the call.
            unsafe { CredWriteW(&it, 0) }.map_err(Into::into)
        }

        fn clear(&self) -> io::Result<()> {
            // SAFETY: only the name is read.
            match unsafe { CredDeleteW(&self.name, CRED_TYPE_GENERIC, None) } {
                Err(e) if !missing(&e) => Err(e.into()),
                _ => Ok(()),
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn keeps_replaces_and_forgets() {
            let vault = Credentials::new("io.github.vshti.bard.test");
            vault.clear().unwrap();
            assert_eq!(vault.read().unwrap(), None);
            vault.write("ä first").unwrap();
            vault.write("second").unwrap();
            assert_eq!(vault.read().unwrap().as_deref(), Some("second"));
            assert!(vault.write(&"x".repeat(3000)).is_err());
            assert_eq!(vault.read().unwrap().as_deref(), Some("second"));
            vault.clear().unwrap();
            vault.clear().unwrap();
            assert_eq!(vault.read().unwrap(), None);
        }
    }
}

/// Forgets with the app: for the tests, and for trying the app on Linux.
#[cfg(any(test, not(windows)))]
#[derive(Default)]
pub struct Memory(std::sync::Mutex<Option<String>>);

#[cfg(any(test, not(windows)))]
impl Vault for Memory {
    fn read(&self) -> io::Result<Option<String>> {
        Ok(self.0.lock().unwrap().clone())
    }
    fn write(&self, text: &str) -> io::Result<()> {
        *self.0.lock().unwrap() = Some(text.into());
        Ok(())
    }
    fn clear(&self) -> io::Result<()> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}
