//! A small HTTP server for the tests, which writes down what it was asked.
use std::sync::{Arc, Mutex};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

#[derive(Clone, Default, Debug)]
pub struct Asked {
    pub path: String,
    /// In small letters.
    pub head: String,
    pub body: String,
}

pub type Reply = (u16, Vec<(&'static str, String)>, Vec<u8>);

pub struct Server {
    pub base: String,
    asked: Arc<Mutex<Vec<Asked>>>,
}

impl Server {
    pub async fn start(answer: impl Fn(&Asked) -> Reply + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let asked = Arc::new(Mutex::new(Vec::new()));
        let (all, answer) = (asked.clone(), Arc::new(answer));
        tokio::spawn(async move {
            while let Ok((mut line, _)) = listener.accept().await {
                let (all, answer) = (all.clone(), answer.clone());
                tokio::spawn(async move {
                    let mut bytes = Vec::new();
                    let at = loop {
                        if line.read_buf(&mut bytes).await.unwrap_or(0) == 0 {
                            return;
                        }
                        if let Some(at) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                            break at;
                        }
                    };
                    let head = String::from_utf8_lossy(&bytes[..at]).into_owned();
                    let length = head.to_lowercase().split("content-length: ").nth(1).and_then(|l| l.lines().next()?.parse().ok()).unwrap_or(0);
                    while bytes.len() < at + 4 + length {
                        line.read_buf(&mut bytes).await.unwrap();
                    }
                    let one = Asked {
                        path: head.split(' ').nth(1).unwrap_or("").into(),
                        head: head.to_lowercase(),
                        body: String::from_utf8_lossy(&bytes[at + 4..]).into_owned(),
                    };
                    let (status, headers, body) = answer(&one);
                    all.lock().unwrap().push(one);
                    let extra: String = headers.iter().map(|(n, v)| format!("{n}: {v}\r\n")).collect();
                    let head = format!("HTTP/1.1 {status} X\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                    let _ = line.write_all(&[head.as_bytes(), &body].concat()).await;
                });
            }
        });
        Self { base, asked }
    }

    pub fn asked(&self) -> Vec<Asked> {
        self.asked.lock().unwrap().clone()
    }
}
