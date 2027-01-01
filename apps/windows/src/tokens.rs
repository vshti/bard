//! Who is signed in, and the access tokens for Drive. The refresh token never leaves this file but for the vault.
use crate::{google::Google, vault::Vault};
use serde::{Deserialize, Serialize};
use std::{
    io,
    sync::Mutex as Quick,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

/// A token with less than this left is replaced before it is used.
const MARGIN: Duration = Duration::from_secs(120);

#[derive(Serialize, Deserialize, Clone)]
struct Kept {
    id: String,
    secret: String,
    refresh: Option<String>,
    /// This sign-in may add files to Drive.
    #[serde(default)]
    adds: bool,
}

/// The user's own Google key.
#[derive(Serialize, Clone)]
pub struct Key {
    pub id: String,
    pub secret: String,
}

#[derive(Clone)]
struct Access {
    token: String,
    until: Instant,
}

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Refused {
    /// Only signing in again helps.
    SignIn,
    /// Google can't be reached, or had no answer.
    Network,
}

impl Refused {
    pub fn code(self) -> &'static str {
        match self {
            Refused::SignIn => "needs-ui",
            Refused::Network => "network",
        }
    }
}

/// The names of the page's `AuthState`.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum State {
    NoCredentials,
    SignedOut,
    SignedIn,
    Expired,
}

#[derive(Deserialize)]
pub struct Answer {
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub expires_in: Option<u64>,
    pub scope: Option<String>,
    pub error: Option<String>,
    /// Not Google's word: the listener let Bard add files.
    #[serde(skip)]
    pub adds: bool,
}

pub struct Tokens {
    google: Google,
    vault: Box<dyn Vault>,
    kept: Quick<Option<Kept>>,
    expired: Quick<bool>,
    /// Held while a token is fetched, so all who want one at the same time get that one.
    access: Mutex<Option<Access>>,
}

impl Tokens {
    pub fn new(google: Google, vault: Box<dyn Vault>) -> Self {
        // What can't be read is asked for again in Setup.
        let kept = vault.read().ok().flatten().and_then(|text| serde_json::from_str(&text).ok());
        Self { google, vault, kept: Quick::new(kept), expired: Quick::new(false), access: Mutex::new(None) }
    }

    pub fn state(&self) -> State {
        match &*self.kept.lock().unwrap() {
            None => State::NoCredentials,
            Some(Kept { refresh: None, .. }) => State::SignedOut,
            Some(_) if *self.expired.lock().unwrap() => State::Expired,
            Some(_) => State::SignedIn,
        }
    }

    pub fn key(&self) -> Option<Key> {
        self.kept.lock().unwrap().as_ref().map(|k| Key { id: k.id.clone(), secret: k.secret.clone() })
    }

    pub fn may_add(&self) -> bool {
        self.kept.lock().unwrap().as_ref().is_some_and(|k| k.adds)
    }

    /// The vault first: what it doesn't take isn't so.
    fn keep(&self, kept: Kept) -> io::Result<()> {
        self.vault.write(&serde_json::to_string(&kept)?)?;
        *self.kept.lock().unwrap() = Some(kept);
        *self.expired.lock().unwrap() = false;
        Ok(())
    }

    /// Another key signs out: its sign-in belongs to the old one.
    pub async fn set_key(&self, key: Key) -> io::Result<()> {
        let mut access = self.access.lock().await;
        let same = self.kept.lock().unwrap().clone().filter(|k| k.id == key.id && k.secret == key.secret);
        let adds = same.as_ref().is_some_and(|k| k.adds);
        let refresh = same.and_then(|k| k.refresh);
        if refresh.is_none() {
            *access = None;
        }
        self.keep(Kept { id: key.id, secret: key.secret, refresh, adds })
    }

    pub async fn signed_in(&self, key: Key, answer: Answer) -> io::Result<()> {
        let mut access = self.access.lock().await;
        // The browser had it for minutes, and meanwhile another key may have come.
        if self.key().is_some_and(|k| k.id != key.id || k.secret != key.secret) {
            return Err(io::Error::other("the key is another one now"));
        }
        let (Some(token), Some(refresh)) = (answer.access_token, answer.refresh_token) else {
            return Err(io::Error::other("Google's answer has no token"));
        };
        self.keep(Kept { id: key.id, secret: key.secret, refresh: Some(refresh), adds: answer.adds })?;
        *access = Some(Access { token, until: until(answer.expires_in) });
        Ok(())
    }

    /// The key stays.
    pub async fn sign_out(&self) -> io::Result<()> {
        let mut access = self.access.lock().await;
        let Some(key) = self.key() else { return Ok(()) };
        self.keep(Kept { id: key.id, secret: key.secret, refresh: None, adds: false })?;
        *access = None;
        Ok(())
    }

    /// `refused`: a token that Drive didn't take, so another one is wanted.
    pub async fn get(&self, refused: Option<&str>) -> Result<String, Refused> {
        let mut access = self.access.lock().await;
        if let Some(a) = &*access
            && Some(a.token.as_str()) != refused
            && a.until > Instant::now() + MARGIN
        {
            return Ok(a.token.clone());
        }
        let Some(Kept { id, secret, refresh: Some(refresh), .. }) = self.kept.lock().unwrap().clone() else {
            return Err(Refused::SignIn);
        };
        let form = [("grant_type", "refresh_token"), ("client_id", &id), ("client_secret", &secret), ("refresh_token", &refresh)];
        let res = self.google.http.post(&self.google.token).form(&form).send().await.map_err(|_| Refused::Network)?;
        let answer: Answer = res.json().await.map_err(|_| Refused::Network)?;
        // `invalid_client`: the key was deleted at Google, and no waiting brings it back.
        if matches!(answer.error.as_deref(), Some("invalid_grant" | "invalid_client" | "unauthorized_client" | "deleted_client")) {
            *access = None;
            *self.expired.lock().unwrap() = true;
            return Err(Refused::SignIn);
        }
        let token = answer.access_token.ok_or(Refused::Network)?;
        *access = Some(Access { token: token.clone(), until: until(answer.expires_in) });
        *self.expired.lock().unwrap() = false;
        Ok(token)
    }
}

fn until(expires_in: Option<u64>) -> Instant {
    Instant::now() + Duration::from_secs(expires_in.unwrap_or(3600).min(24 * 3600))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{testing::Server, vault::Memory};
    use std::sync::Arc;

    fn key() -> Key {
        Key { id: "id".into(), secret: "secret".into() }
    }

    fn answer(access: &str, refresh: Option<&str>) -> Answer {
        Answer { access_token: Some(access.into()), refresh_token: refresh.map(Into::into), expires_in: Some(3600), scope: None, error: None, adds: false }
    }

    async fn signed_in(server: &Server) -> Tokens {
        let tokens = Tokens::new(Google::at(&server.base), Box::new(Memory::default()));
        tokens.set_key(key()).await.unwrap();
        tokens.signed_in(key(), answer("first", Some("refresh"))).await.unwrap();
        tokens
    }

    #[tokio::test]
    async fn many_at_once_fetch_one_token() {
        let server = Server::start(|_| (200, vec![], br#"{"access_token":"second","expires_in":3600}"#.to_vec())).await;
        let tokens = Arc::new(signed_in(&server).await);
        assert_eq!(tokens.get(None).await.unwrap(), "first");
        let all: Vec<_> = (0..5).map(|_| tokio::spawn({ let t = tokens.clone(); async move { t.get(Some("first")).await.unwrap() } })).collect();
        for one in all {
            assert_eq!(one.await.unwrap(), "second");
        }
        let asked = server.asked();
        assert_eq!(asked.len(), 1);
        assert!(asked[0].body.contains("refresh_token=refresh") && asked[0].body.contains("grant_type=refresh_token"));
    }

    #[tokio::test]
    async fn a_dead_sign_in_is_expired_and_a_lost_line_is_not() {
        let server = Server::start(|_| (400, vec![], br#"{"error":"invalid_grant"}"#.to_vec())).await;
        let tokens = signed_in(&server).await;
        assert_eq!(tokens.get(Some("first")).await, Err(Refused::SignIn));
        assert_eq!(tokens.state(), State::Expired);

        let server = Server::start(|_| (503, vec![], b"busy".to_vec())).await;
        let tokens = signed_in(&server).await;
        assert_eq!(tokens.get(Some("first")).await, Err(Refused::Network));
        assert_eq!(tokens.state(), State::SignedIn);
        assert_eq!(tokens.get(None).await.unwrap(), "first");
    }

    #[tokio::test]
    async fn signing_out_keeps_the_key_and_another_key_signs_out() {
        let server = Server::start(|_| (500, vec![], vec![])).await;
        let tokens = signed_in(&server).await;
        assert_eq!(tokens.state(), State::SignedIn);
        tokens.set_key(key()).await.unwrap();
        assert_eq!(tokens.state(), State::SignedIn);
        tokens.set_key(Key { id: "other".into(), secret: "secret".into() }).await.unwrap();
        assert_eq!(tokens.state(), State::SignedOut);
        assert_eq!(tokens.get(None).await, Err(Refused::SignIn));

        let tokens = signed_in(&server).await;
        tokens.sign_out().await.unwrap();
        assert_eq!(tokens.state(), State::SignedOut);
        assert_eq!(tokens.key().unwrap().id, "id");
        assert_eq!(tokens.get(None).await, Err(Refused::SignIn));
    }

    #[tokio::test]
    async fn knows_whether_it_may_add_until_somebody_signs_out() {
        let tokens = Tokens::new(Google::at("http://127.0.0.1:1"), Box::new(Memory::default()));
        tokens.set_key(key()).await.unwrap();
        tokens.signed_in(key(), Answer { adds: true, ..answer("a", Some("r")) }).await.unwrap();
        tokens.set_key(key()).await.unwrap();
        assert!(tokens.may_add());
        tokens.sign_out().await.unwrap();
        assert!(!tokens.may_add());
    }

    #[test]
    fn a_new_start_reads_the_vault() {
        let vault = Memory::default();
        vault.write(r#"{"id":"a","secret":"b","refresh":"c"}"#).unwrap();
        assert_eq!(Tokens::new(Google::at("http://127.0.0.1:1"), Box::new(vault)).state(), State::SignedIn);
        let vault = Memory::default();
        vault.write("not json").unwrap();
        assert_eq!(Tokens::new(Google::at("http://127.0.0.1:1"), Box::new(vault)).state(), State::NoCredentials);
    }
}
