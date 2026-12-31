//! Signing in through the user's own browser. Google sends it back to an address on this PC (RFC 8252).
use crate::{
    google::{ADD_SCOPE, Google, SCOPES},
    tokens::{Answer, Key},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::mpsc,
    time::timeout,
};
use url::Url;

/// So long the listener may take on Google's pages.
pub const PATIENCE: Duration = Duration::from_secs(5 * 60);
/// A browser also opens lines on which it says nothing.
const HEAD: Duration = Duration::from_secs(10);
const LONGEST_HEAD: usize = 16 * 1024;

pub struct SignIn {
    listener: TcpListener,
    address: String,
    state: String,
    verifier: String,
    key: Key,
    google: Google,
    /// Asks for `ADD_SCOPE` too.
    adds: bool,
}

fn random(bytes: usize) -> String {
    let mut all = vec![0; bytes];
    getrandom::fill(&mut all).expect("random bytes from Windows");
    URL_SAFE_NO_PAD.encode(all)
}

fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier))
}

/// What one line of the browser brought.
struct Came {
    line: TcpStream,
    result: Result<String, String>,
}

impl SignIn {
    pub async fn begin(google: Google, key: Key, adds: bool) -> Result<Self, String> {
        let listener = TcpListener::bind("127.0.0.1:0").await.map_err(|_| "no address on this PC is free")?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        Ok(Self { listener, address: format!("http://127.0.0.1:{port}"), state: random(24), verifier: random(48), key, google, adds })
    }

    /// The page to open in the browser.
    pub fn url(&self) -> String {
        let scope = SCOPES.iter().copied().chain(self.adds.then_some(ADD_SCOPE)).collect::<Vec<_>>().join(" ");
        let query = [
            ("client_id", self.key.id.as_str()),
            ("redirect_uri", &self.address),
            ("response_type", "code"),
            ("scope", &scope),
            ("access_type", "offline"),
            ("prompt", "consent"),
            ("code_challenge", &challenge(&self.verifier)),
            ("code_challenge_method", "S256"),
            ("state", &self.state),
        ];
        Url::parse_with_params(&self.google.sign_in, query).expect("Google's address").into()
    }

    /// Waits for the browser to come back, and trades what it brings for tokens. Dropped, it closes the address.
    pub async fn finish(self) -> Result<Answer, String> {
        let (send, mut came) = mpsc::channel::<Came>(1);
        let accept = async {
            loop {
                if let Ok((line, _)) = self.listener.accept().await {
                    let (send, state) = (send.clone(), self.state.clone());
                    tokio::spawn(async move {
                        if let Ok(Some(it)) = timeout(HEAD, read(line, &state)).await {
                            let _ = send.send(it).await;
                        }
                    });
                }
            }
        };
        let Came { mut line, result } = tokio::select! {
            () = accept => unreachable!(),
            Some(it) = came.recv() => it,
        };
        let answer = match result {
            Ok(code) => self.trade(&code).await,
            Err(e) => Err(format!("sign-in failed: {e}")),
        };
        let (title, text) = match &answer {
            Ok(_) => ("Bard is connected", "You can close this tab and return to Bard."),
            Err(_) => ("Sign-in didn't finish", "Close this tab and return to Bard: it says what went wrong."),
        };
        say(&mut line, 200, title, text).await;
        answer
    }

    async fn trade(&self, code: &str) -> Result<Answer, String> {
        let form = [
            ("grant_type", "authorization_code"),
            ("code", code),
            ("client_id", &self.key.id),
            ("client_secret", &self.key.secret),
            ("redirect_uri", &self.address),
            ("code_verifier", &self.verifier),
        ];
        // `reqwest` names the address in its errors, but nothing that was sent.
        let lost = |_| "Network request failed: no answer from Google".to_string();
        let res = self.google.http.post(&self.google.token).form(&form).send().await.map_err(lost)?;
        let status = res.status().as_u16();
        let mut answer: Answer = res.json().await.map_err(lost)?;
        if answer.access_token.is_none() || answer.refresh_token.is_none() {
            return Err(format!("token exchange failed ({status}): {}", answer.error.as_deref().unwrap_or("unknown")));
        }
        // The permissions have a box each on Google's page.
        if let Some(scope) = &answer.scope
            && !SCOPES.iter().all(|wanted| scope.split(' ').any(|s| s == *wanted))
        {
            return Err("sign-in failed: missing_permission".into());
        }
        answer.adds = self.adds && answer.scope.as_ref().is_none_or(|scope| scope.split(' ').any(|s| s == ADD_SCOPE));
        Ok(answer)
    }
}

/// None: it was something else, such as the tab's icon, and was answered.
async fn read(mut line: TcpStream, state: &str) -> Option<Came> {
    let mut head = Vec::new();
    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
        if head.len() > LONGEST_HEAD || line.read_buf(&mut head).await.ok()? == 0 {
            return None;
        }
    }
    let head = String::from_utf8_lossy(&head);
    let mut first = head.lines().next()?.split(' ');
    let (method, path) = (first.next()?, first.next()?);
    let url = Url::parse("http://127.0.0.1").ok()?.join(path).ok()?;
    let query: HashMap<_, _> = url.query_pairs().into_owned().collect();
    if method != "GET" || url.path() != "/" || !(query.contains_key("code") || query.contains_key("error")) {
        say(&mut line, 404, "Nothing here", "").await;
        return None;
    }
    // Any page in the browser can come here. One that doesn't know the state changes nothing.
    if query.get("state").map(String::as_str) != Some(state) {
        say(&mut line, 400, "This isn't the sign-in Bard waits for", "Return to Bard and start again from there.").await;
        return None;
    }
    let result = match (query.get("error"), query.get("code")) {
        (Some(e), _) => Err(e.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(60).collect()),
        (None, Some(code)) => Ok(code.clone()),
        (None, None) => return None,
    };
    Some(Came { line, result })
}

async fn say(line: &mut TcpStream, status: u16, title: &str, text: &str) {
    let page = format!(
        "<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Bard</title>\
        <style>body{{margin:0;min-height:100vh;display:grid;place-content:center;text-align:center;background:#0b0b0d;color:#f4f4f6;font:17px/1.5 'Segoe UI',system-ui,sans-serif}}h1{{font-size:26px;margin:0 0 6px}}p{{margin:0;color:#a9a9b2}}</style>\
        <h1>{title}</h1><p>{text}</p></html>"
    );
    let head = format!(
        "HTTP/1.1 {status} OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\nConnection: close\r\n\r\n",
        page.len()
    );
    let _ = timeout(HEAD, async {
        line.write_all((head + &page).as_bytes()).await?;
        line.shutdown().await
    })
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::Server;

    const GRANTED: &str = r#"{"access_token":"a","refresh_token":"r","expires_in":3599,"scope":"https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/drive.readonly"}"#;

    async fn begin(server: &Server) -> (SignIn, HashMap<String, String>) {
        let it = SignIn::begin(Google::at(&server.base), Key { id: "me".into(), secret: "s&cret".into() }, false).await.unwrap();
        let query = Url::parse(&it.url()).unwrap().query_pairs().into_owned().collect();
        (it, query)
    }

    async fn visit(address: &str, path: &str) -> (u16, String) {
        let res = reqwest::get(format!("{address}{path}")).await.unwrap();
        (res.status().as_u16(), res.text().await.unwrap())
    }

    #[test]
    fn the_challenge_is_the_one_of_rfc_7636() {
        assert_eq!(challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }

    #[tokio::test]
    async fn signs_in_and_isnt_led_astray() {
        let server = Server::start(|_| (200, vec![], GRANTED.into())).await;
        let (it, query) = begin(&server).await;
        assert_eq!(query["scope"], SCOPES.join(" "));
        assert_eq!((query["access_type"].as_str(), query["prompt"].as_str()), ("offline", "consent"));
        let address = query["redirect_uri"].clone();
        let _silent = TcpStream::connect(address.strip_prefix("http://").unwrap()).await.unwrap();
        let waits = tokio::spawn(it.finish());
        assert_eq!(visit(&address, "/favicon.ico").await.0, 404);
        assert_eq!(visit(&address, "/?code=evil&state=guessed").await.0, 400);
        assert_eq!(visit(&address, "/?code=evil").await.0, 400);
        assert_eq!(visit(&address, "/?error=evil&state=").await.0, 400);
        let (status, page) = visit(&address, &format!("/?state={}&code=4%2Fgood", query["state"])).await;
        assert_eq!(status, 200);
        assert!(page.contains("Bard is connected") && !page.contains("good"));
        assert_eq!(waits.await.unwrap().unwrap().refresh_token.as_deref(), Some("r"));
        let asked = server.asked();
        assert_eq!(asked.len(), 1);
        let form: HashMap<_, _> = url::form_urlencoded::parse(asked[0].body.as_bytes()).into_owned().collect();
        assert_eq!((form["code"].as_str(), form["client_secret"].as_str(), form["redirect_uri"].as_str()), ("4/good", "s&cret", address.as_str()));
        assert_eq!(challenge(&form["code_verifier"]), query["code_challenge"]);
        assert!(reqwest::get(address).await.is_err());
    }

    async fn ends_with(answer: &'static str, path: &str) -> String {
        let server = Server::start(move |_| (if answer.contains("error") { 400 } else { 200 }, vec![], answer.into())).await;
        let (it, query) = begin(&server).await;
        let waits = tokio::spawn(it.finish());
        visit(&query["redirect_uri"], &format!("/?state={}&{path}", query["state"])).await;
        waits.await.unwrap().err().unwrap()
    }

    #[tokio::test]
    async fn says_what_went_wrong() {
        assert_eq!(ends_with(GRANTED, "error=access_denied").await, "sign-in failed: access_denied");
        assert_eq!(ends_with(r#"{"error":"invalid_client"}"#, "code=x").await, "token exchange failed (400): invalid_client");
        assert_eq!(
            ends_with(r#"{"access_token":"a","refresh_token":"r","scope":"https://www.googleapis.com/auth/drive.appdata"}"#, "code=x").await,
            "sign-in failed: missing_permission"
        );
        assert!(ends_with("not json", "code=x").await.contains("Network request failed"));
    }

    #[tokio::test]
    async fn adding_books_is_asked_for_apart_and_may_be_left_out() {
        for (given, adds) in [(true, true), (false, false)] {
            let text = if given { GRANTED.replace("drive.readonly", "drive.readonly https://www.googleapis.com/auth/drive.file") } else { GRANTED.into() };
            let server = Server::start(move |_| (200, vec![], text.clone().into())).await;
            let it = SignIn::begin(Google::at(&server.base), Key { id: "me".into(), secret: "s".into() }, true).await.unwrap();
            let query: HashMap<_, _> = Url::parse(&it.url()).unwrap().query_pairs().into_owned().collect();
            assert_eq!(query["scope"], format!("{} {ADD_SCOPE}", SCOPES.join(" ")));
            let waits = tokio::spawn(it.finish());
            visit(&query["redirect_uri"], &format!("/?state={}&code=x", query["state"])).await;
            assert_eq!(waits.await.unwrap().unwrap().adds, adds);
        }
    }

    #[tokio::test]
    async fn given_up_it_closes_the_address() {
        let server = Server::start(|_| (200, vec![], GRANTED.into())).await;
        let (it, query) = begin(&server).await;
        let waits = tokio::spawn(it.finish());
        tokio::task::yield_now().await;
        waits.abort();
        let _ = waits.await;
        assert!(reqwest::get(&query["redirect_uri"]).await.is_err());
    }
}
