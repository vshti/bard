//! Where Google is. The demo app has a fake one on this PC (`pnpm -C apps/web fake-drive`).
use std::time::Duration;

/// Exactly these two, as on the web.
pub const SCOPES: [&str; 2] = ["https://www.googleapis.com/auth/drive.readonly", "https://www.googleapis.com/auth/drive.appdata"];

/// New files in Drive, and nothing of the others. Asked for only when the listener wants to add books.
pub const ADD_SCOPE: &str = "https://www.googleapis.com/auth/drive.file";

#[derive(Clone)]
pub struct Google {
    pub http: reqwest::Client,
    pub sign_in: String,
    pub token: String,
    /// The id of a file comes after it.
    pub files: String,
}

impl Google {
    #[cfg(not(feature = "demo"))]
    pub fn new() -> Self {
        Self {
            http: client().build().expect("the HTTP client"),
            sign_in: "https://accounts.google.com/o/oauth2/v2/auth".into(),
            token: "https://oauth2.googleapis.com/token".into(),
            files: "https://www.googleapis.com/drive/v3/files/".into(),
        }
    }

    #[cfg(feature = "demo")]
    pub fn new() -> Self {
        Self::at("http://127.0.0.1:5190")
    }

    #[cfg(any(test, feature = "demo"))]
    pub fn at(base: &str) -> Self {
        Self {
            http: client().build().expect("the HTTP client"),
            sign_in: format!("{base}/o/oauth2/v2/auth"),
            token: format!("{base}/token"),
            files: format!("{base}/drive/v3/files/"),
        }
    }
}

impl Default for Google {
    fn default() -> Self {
        Self::new()
    }
}

pub fn client() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        // Between two pieces of an answer, so a slow line is not cut off.
        .read_timeout(Duration::from_secs(20))
        .user_agent("Bard")
}
