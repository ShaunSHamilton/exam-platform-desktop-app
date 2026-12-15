use std::time::Duration;

use reqwest::{Client, StatusCode, Url};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Mutex;

use crate::update::Updates;

const UNAVAILABLE: &str = "Could not reach the exam service. Try again.";
const INVALID: &str = "Connection expired. Reconnect from the web app.";

#[derive(Deserialize)]
struct Credentials {
    token: String,
    expires_in: u64,
}

#[derive(Deserialize)]
struct Started {
    prompt: String,
    #[serde(flatten)]
    credentials: Credentials,
}

#[derive(Clone, Default, Serialize)]
#[serde(tag = "page", rename_all = "lowercase")]
pub enum View {
    #[default]
    Home,
    Ready,
    Exam {
        prompt: String,
    },
    Error {
        message: &'static str,
    },
}

#[derive(Default)]
struct Attempt {
    token: Option<String>,
    view: View,
    expiry: Option<tauri::async_runtime::JoinHandle<()>>,
}

impl Attempt {
    fn new(app: &AppHandle, credentials: Credentials, view: View) -> Self {
        let handle = app.clone();
        let expiry = tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(credentials.expires_in)).await;
            let desktop = handle.state::<Desktop>();
            let mut attempt = desktop.attempt.lock().await;
            attempt.token = None;
            attempt.view = View::Error { message: INVALID };
            let _ = handle.emit("attempt-changed", ());
        });
        Self {
            token: Some(credentials.token),
            view,
            expiry: Some(expiry),
        }
    }
}

impl Drop for Attempt {
    fn drop(&mut self) {
        if let Some(expiry) = &self.expiry {
            expiry.abort();
        }
    }
}

pub struct Desktop {
    client: Client,
    attempt: Mutex<Attempt>,
}

fn launch_code(url: &Url, api: &Url) -> Option<String> {
    let local = api.host_str() == Some("127.0.0.1") && url.host_str() == Some("localhost");
    if url.scheme() != "fcc-exam-platform"
        || (!local && url.host_str() != api.host_str())
        || url.path() != "/connect"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let mut pairs = url.query_pairs();
    let (key, code) = pairs.next()?;
    (key == "code"
        && pairs.next().is_none()
        && code.len() == 64
        && code.bytes().all(|b| b.is_ascii_hexdigit()))
    .then(|| code.into_owned())
}

impl Desktop {
    pub fn new() -> reqwest::Result<Self> {
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self {
            client,
            attempt: Mutex::default(),
        })
    }

    async fn post(&self, action: &str, token: &str) -> Result<reqwest::Response, &'static str> {
        let timeout = if action == "quit" { 3 } else { 10 };
        let response = self
            .client
            .post(format!("{}/desktop/{action}", env!("AUTH_API_URL")))
            .timeout(Duration::from_secs(timeout))
            .bearer_auth(token)
            .send()
            .await
            .map_err(|_| UNAVAILABLE)?;
        match response.status() {
            StatusCode::UNAUTHORIZED => Err(INVALID),
            status if status.is_success() => Ok(response),
            _ => Err(UNAVAILABLE),
        }
    }

    async fn redeem(&self, url: &Url) -> Result<Credentials, &'static str> {
        let api = Url::parse(env!("AUTH_API_URL")).map_err(|_| UNAVAILABLE)?;
        let code = launch_code(url, &api)
            .ok_or("Invalid link. Open the matching desktop app from the web app.")?;
        self.post("session", &code)
            .await?
            .json()
            .await
            .map_err(|_| UNAVAILABLE)
    }

    pub async fn quit(&self) {
        let mut attempt = self.attempt.lock().await;
        if let Some(token) = attempt.token.take()
            && let Err(err) = self.post("quit", &token).await
        {
            tracing::warn!(%err, "failed to close desktop session");
        }
    }
}

pub fn open(app: &AppHandle, urls: Vec<Url>) {
    let Some(url) = urls.into_iter().next() else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let desktop = app.state::<Desktop>();
        let mut attempt = desktop.attempt.lock().await;
        if matches!(attempt.view, View::Exam { .. })
            || app.state::<Updates>().require(&app).await.is_err()
        {
            return;
        }
        match desktop.redeem(&url).await {
            Ok(credentials) => {
                let previous = attempt.token.take();
                *attempt = Attempt::new(&app, credentials, View::Ready);
                drop(attempt);
                if let Some(token) = previous {
                    let _ = desktop.post("quit", &token).await;
                }
            }
            Err(message) if attempt.token.is_none() => attempt.view = View::Error { message },
            Err(_) => return,
        }
        let _ = app.emit("attempt-changed", ());
    });
}

#[tauri::command]
pub fn open_web_app(app: AppHandle) -> Result<(), &'static str> {
    app.opener()
        .open_url(env!("WEB_APP_URL"), None::<&str>)
        .map_err(|_| "Could not open your browser.")
}

#[tauri::command]
pub async fn view(desktop: State<'_, Desktop>) -> Result<View, ()> {
    Ok(desktop.attempt.lock().await.view.clone())
}

#[tauri::command]
pub async fn start(
    app: AppHandle,
    desktop: State<'_, Desktop>,
    updates: State<'_, Updates>,
) -> Result<(), &'static str> {
    let mut attempt = desktop.attempt.lock().await;
    updates.require(&app).await?;
    let token = attempt.token.as_deref().ok_or(INVALID)?;
    let result = desktop.post("start", token).await;
    if matches!(result, Err(INVALID)) {
        *attempt = Attempt::default();
    }
    let started: Started = result?.json().await.map_err(|_| UNAVAILABLE)?;
    *attempt = Attempt::new(
        &app,
        started.credentials,
        View::Exam {
            prompt: started.prompt,
        },
    );
    Ok(())
}

#[tauri::command]
pub async fn submit(desktop: State<'_, Desktop>) -> Result<(), &'static str> {
    let mut attempt = desktop.attempt.lock().await;
    if !matches!(attempt.view, View::Exam { .. }) {
        return Err(INVALID);
    }
    let token = attempt.token.as_deref().ok_or(INVALID)?;
    let result = desktop.post("submit", token).await;
    if result.is_ok() || matches!(result, Err(INVALID)) {
        *attempt = Attempt::default();
    }
    result.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_matching_app_links() {
        let code = "a".repeat(64);
        for host in [
            "127.0.0.1",
            "auth-api.freecodecamp.dev",
            "auth-api.freecodecamp.org",
        ] {
            let api = Url::parse(&format!("https://{host}")).unwrap();
            let link =
                Url::parse(&format!("fcc-exam-platform://{host}/connect?code={code}")).unwrap();
            assert_eq!(launch_code(&link, &api), Some(code.clone()));
        }
        let api = Url::parse("https://auth-api.freecodecamp.org").unwrap();
        for link in [
            format!("fcc-exam-platform://auth-api.freecodecamp.dev/connect?code={code}"),
            format!("https://auth-api.freecodecamp.org/connect?code={code}"),
            format!("fcc-exam-platform://auth-api.freecodecamp.org/other?code={code}"),
            format!(
                "fcc-exam-platform://auth-api.freecodecamp.org/connect?code={code}&code={code}"
            ),
            "fcc-exam-platform://auth-api.freecodecamp.org/connect?code=short".into(),
        ] {
            assert!(launch_code(&Url::parse(&link).unwrap(), &api).is_none());
        }
    }
}
