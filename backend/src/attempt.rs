use std::{
    sync::atomic::AtomicUsize,
    time::{Duration, Instant},
};

use reqwest::{Client, Method, RequestBuilder, StatusCode, Url};
use serde::{Deserialize, Serialize, Serializer, de::DeserializeOwned};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Mutex;

use crate::update::Updates;

pub mod covers;
pub mod delivery;
pub mod displays;
mod foreground;
pub mod hearing;
pub mod link;
mod proctoring;
mod shield;
pub mod software;

const UNAVAILABLE: &str = "Could not reach the exam service. Try again.";
const INVALID: &str = "Connection expired. Reconnect from the web app.";
const INVALID_LINK: &str = "Invalid link. Open the matching desktop app from the web app.";
const INVALID_CODE: &str = "Invalid launch code. Copy a new code from the web app.";
const REDEEMED: &str = "Launch code expired or already used. Reconnect from the web app.";
const IN_PROGRESS: &str = "An exam is already in progress.";
const NO_SCREENSHOTS: &str =
    "This exam needs screenshots, and they do not work on this computer. Fix this, then try again.";
const CLOSE_APPS: &str =
    "This exam cannot start with what was found below. Fix this, then try again.";
const NO_SOFTWARE_CHECK: &str =
    "This exam needs to check what is running, and that does not work on this computer.";
const SUBMISSION_GRACE: Duration = Duration::from_secs(5 * 60);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Credentials {
    token: String,
    expires_in: u64,
}

#[derive(Deserialize)]
struct Connection {
    #[serde(flatten)]
    credentials: Credentials,
    #[serde(deserialize_with = "proctoring::Policy::checked")]
    proctoring: proctoring::Policy,
}

fn remaining_ms<S: Serializer>(deadline: &Instant, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_u128(
        deadline
            .saturating_duration_since(Instant::now())
            .as_millis(),
    )
}

#[derive(Clone, Default, Serialize)]
#[serde(tag = "page", rename_all = "lowercase")]
pub enum View {
    #[default]
    Home,
    Ready {
        proctoring: proctoring::Policy,
    },
    Exam {
        #[serde(rename = "remainingMs", serialize_with = "remaining_ms")]
        deadline: Instant,
        #[serde(skip)]
        disclosed: proctoring::Policy,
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
    proctoring: proctoring::Policy,
    covering: Option<covers::Covering>,
    #[cfg(windows)]
    disabled: Option<displays::Disabled>,
}

impl Attempt {
    fn new(app: &AppHandle, credentials: Credentials, view: View) -> Self {
        let handle = app.clone();
        let expiry = tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(credentials.expires_in)).await;
            let desktop = handle.state::<Desktop>();
            desktop.attempt.lock().await.expire(&handle);
        });
        Self {
            token: Some(credentials.token),
            view,
            expiry: Some(expiry),
            proctoring: proctoring::Policy::default(),
            covering: None,
            #[cfg(windows)]
            disabled: None,
        }
    }

    fn sitting(&self) -> Result<(&str, Instant), u16> {
        match (&self.token, &self.view) {
            (Some(token), View::Exam { deadline, .. }) => Ok((token, *deadline)),
            _ => Err(StatusCode::UNAUTHORIZED.as_u16()),
        }
    }

    fn expire(&mut self, app: &AppHandle) {
        *self = Self::default();
        self.view = View::Error { message: INVALID };
        let _ = app.emit("attempt-changed", ());
    }
}

impl Drop for Attempt {
    fn drop(&mut self) {
        if let Some(expiry) = &self.expiry {
            expiry.abort();
        }
    }
}

type ExamShield = shield::Shield<shield::ExamWindow>;

pub fn manage(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let window = app
        .get_webview_window("main")
        .ok_or("missing exam window")?;
    app.manage(ExamShield::new(shield::ExamWindow(window)));
    app.manage(Desktop::new()?);
    Ok(())
}

pub struct Desktop {
    api: Url,
    client: Client,
    attempt: Mutex<Attempt>,
    switches: foreground::Switches,
    link: link::Link,
    reports: Mutex<()>,
    queued: AtomicUsize,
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
    (key == "code" && pairs.next().is_none() && valid_code(&code)).then(|| code.into_owned())
}

fn valid_code(code: &str) -> bool {
    code.len() == 64 && code.bytes().all(|b| b.is_ascii_hexdigit())
}

fn entered_code(input: &str) -> Option<String> {
    let code: String = input
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect::<String>()
        .to_ascii_lowercase();
    valid_code(&code).then_some(code)
}

/// Lets the exam API refuse versions that ignore the monitoring settings of an exam.
fn user_agent() -> String {
    let version = env!("CARGO_PKG_VERSION");
    format!(
        "exam-platform-desktop-app/{version} ({})",
        std::env::consts::OS
    )
}

impl Desktop {
    pub fn new() -> Result<Self, Box<dyn std::error::Error>> {
        let api = Url::parse(env!("EXAMS_API_URL"))?.join("/api/v1/desktop")?;
        let client = Client::builder()
            .user_agent(user_agent())
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(10))
            .build()?;
        Ok(Self {
            api,
            client,
            attempt: Mutex::default(),
            switches: foreground::Switches::default(),
            link: link::Link::default(),
            reports: Mutex::default(),
            queued: AtomicUsize::new(0),
        })
    }

    fn request(&self, method: Method, path: &[&str], token: &str) -> RequestBuilder {
        let mut url = self.api.clone();
        url.path_segments_mut().expect("API base URL").extend(path);
        self.client.request(method, url).bearer_auth(token)
    }

    async fn credentials<T: DeserializeOwned>(
        &self,
        resource: &str,
        token: &str,
    ) -> Result<T, &'static str> {
        let response = self
            .request(Method::POST, &[resource], token)
            .send()
            .await
            .map_err(|_| UNAVAILABLE)?;
        match response.status() {
            StatusCode::UNAUTHORIZED => Err(INVALID),
            status if status.is_success() => response.json().await.map_err(|_| UNAVAILABLE),
            _ => Err(UNAVAILABLE),
        }
    }

    async fn close_session(&self, token: &str) {
        let result = self
            .request(Method::DELETE, &["session"], token)
            .timeout(Duration::from_secs(3))
            .send()
            .await;
        if !result.is_ok_and(|response| response.status().is_success()) {
            tracing::warn!("failed to close desktop session");
        }
    }

    pub async fn quit(&self) {
        let mut attempt = self.attempt.lock().await;
        if let Some(token) = attempt.token.take() {
            self.close_session(&token).await;
        }
        *attempt = Attempt::default();
    }
}

pub fn open(app: &AppHandle, urls: Vec<Url>) {
    let Some(url) = urls.into_iter().next() else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let code = launch_code(&url, &app.state::<Desktop>().api).ok_or(INVALID_LINK);
        let _ = redeem(&app, code).await;
    });
}

async fn redeem(app: &AppHandle, code: Result<String, &'static str>) -> Result<(), &'static str> {
    let desktop = app.state::<Desktop>();
    let mut attempt = desktop.attempt.lock().await;
    if matches!(attempt.view, View::Exam { .. }) {
        return Err(IN_PROGRESS);
    }
    app.state::<Updates>().require(app).await?;
    let result = match code {
        Ok(code) => desktop
            .credentials("session", &code)
            .await
            .map_err(|message| {
                if message == INVALID {
                    REDEEMED
                } else {
                    message
                }
            }),
        Err(message) => Err(message),
    };
    let Connection {
        credentials,
        proctoring,
    } = match result {
        Ok(connection) => connection,
        Err(message) => {
            if attempt.token.is_none() {
                attempt.view = View::Error { message };
                let _ = app.emit("attempt-changed", ());
            }
            return Err(message);
        }
    };
    let previous = attempt.token.take();
    *attempt = Attempt::new(app, credentials, View::Ready { proctoring });
    drop(attempt);
    if let Some(token) = previous {
        desktop.close_session(&token).await;
    }
    let _ = app.emit("attempt-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn connect(app: AppHandle, code: String) -> Result<(), &'static str> {
    redeem(&app, entered_code(&code).ok_or(INVALID_CODE)).await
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
pub fn protection_works(app: AppHandle) -> bool {
    app.state::<ExamShield>().works()
}

/// Takes a screenshot and throws it away, so that problems and permission prompts come up before
/// the timer starts.
#[tauri::command]
pub async fn check_screenshots(app: AppHandle, desktop: State<'_, Desktop>) -> Result<bool, ()> {
    let (policy, token) = {
        let attempt = desktop.attempt.lock().await;
        let View::Ready { proctoring } = &attempt.view else {
            return Err(());
        };
        (proctoring.clone(), attempt.token.clone().ok_or(())?)
    };
    // Starting the exam replaces the token, which cancels a test that is still waiting.
    let attempt = Some((&*desktop, token.as_str()));
    Ok(proctoring::works(&policy, &app.state::<ExamShield>(), attempt).await)
}

/// Protection outlives the attempt until the page has removed the questions.
#[tauri::command]
pub async fn exam_hidden(app: AppHandle, desktop: State<'_, Desktop>) -> Result<(), ()> {
    let attempt = desktop.attempt.lock().await;
    if !matches!(attempt.view, View::Exam { .. }) {
        app.state::<ExamShield>().protect(false);
    }
    Ok(())
}

#[tauri::command]
pub async fn start(
    app: AppHandle,
    desktop: State<'_, Desktop>,
    updates: State<'_, Updates>,
    proctoring: proctoring::Policy,
) -> Result<(), &'static str> {
    let mut attempt = desktop.attempt.lock().await;
    let View::Ready {
        proctoring: current,
    } = &attempt.view
    else {
        return Err(INVALID);
    };
    // A second launch link can replace the session while the notice is on screen.
    if current != &proctoring {
        return Err("Exam monitoring has changed. Review the settings before starting.");
    }
    updates.require(&app).await?;
    if let Some(software) = proctoring
        .software
        .clone()
        .filter(|software| software.must_close)
    {
        match software::running(software).await {
            Ok(scan) if scan.found.is_empty() => {}
            Ok(_) => return Err(CLOSE_APPS),
            Err(()) => return Err(NO_SOFTWARE_CHECK),
        }
    }
    if proctoring.requires_screenshots()
        && !proctoring::works(&proctoring, &app.state::<ExamShield>(), None).await
    {
        return Err(NO_SCREENSHOTS);
    }
    let token = attempt.token.as_deref().ok_or(INVALID)?;
    let result = desktop.credentials::<Credentials>("attempt", token).await;
    if matches!(result, Err(INVALID)) {
        attempt.expire(&app);
    }
    let credentials = result?;
    let duration = Duration::from_secs(credentials.expires_in).saturating_sub(SUBMISSION_GRACE);
    let deadline = Instant::now().checked_add(duration).ok_or(UNAVAILABLE)?;
    if proctoring.content_protection {
        app.state::<ExamShield>().protect(true);
    }
    let covering = proctoring
        .cover_displays()
        .then(|| covers::Covering::start(&app, deadline));
    *attempt = Attempt::new(
        &app,
        credentials,
        View::Exam {
            deadline,
            disclosed: proctoring,
        },
    );
    attempt.covering = covering;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_desktop_credentials() {
        let credentials: Credentials =
            serde_json::from_str(r#"{"token":"test-token","expiresIn":600}"#).unwrap();
        assert_eq!(credentials.token, "test-token");
        assert_eq!(credentials.expires_in, 600);
    }

    #[test]
    fn ready_view_exposes_only_the_connection_policy() {
        let policy = serde_json::json!({
            "events": ["WindowFocus"], "webcam": true, "faceDetection": true,
            "monitors": "Detect",
            "screenshots": {"triggers": ["FaceLost"], "maxWidth": 640, "maxHeight": 360}
        });
        let connection: Connection = serde_json::from_value(serde_json::json!({
            "token": "test-token", "expiresIn": 600, "proctoring": policy
        }))
        .unwrap();
        let ready = View::Ready {
            proctoring: connection.proctoring,
        };
        assert_eq!(
            serde_json::to_value(ready).unwrap(),
            serde_json::json!({"page": "ready", "proctoring": policy})
        );
    }

    #[test]
    fn connection_requires_an_explicit_policy_even_when_unmonitored() {
        let credentials = serde_json::json!({"token": "test-token", "expiresIn": 600});
        assert!(serde_json::from_value::<Connection>(credentials.clone()).is_err());
        let mut unmonitored = credentials;
        unmonitored["proctoring"] = serde_json::json!({});
        assert!(serde_json::from_value::<Connection>(unmonitored.clone()).is_ok());
        unmonitored["proctoring"]["software"] = serde_json::json!({"watch": [], "apps": [""]});
        assert!(serde_json::from_value::<Connection>(unmonitored).is_err());
    }

    #[test]
    fn accepts_only_matching_app_links() {
        let code = "a".repeat(64);
        for host in [
            "127.0.0.1",
            "exams-api.freecodecamp.dev",
            "exams-api.freecodecamp.org",
        ] {
            let api = Url::parse(&format!("https://{host}")).unwrap();
            let link =
                Url::parse(&format!("fcc-exam-platform://{host}/connect?code={code}")).unwrap();
            assert_eq!(launch_code(&link, &api), Some(code.clone()));
        }
        let api = Url::parse("https://exams-api.freecodecamp.org").unwrap();
        for link in [
            format!("fcc-exam-platform://exams-api.freecodecamp.dev/connect?code={code}"),
            format!("https://exams-api.freecodecamp.org/connect?code={code}"),
            format!("fcc-exam-platform://exams-api.freecodecamp.org/other?code={code}"),
            format!(
                "fcc-exam-platform://exams-api.freecodecamp.org/connect?code={code}&code={code}"
            ),
            "fcc-exam-platform://exams-api.freecodecamp.org/connect?code=short".into(),
        ] {
            assert!(launch_code(&Url::parse(&link).unwrap(), &api).is_none());
        }
    }

    #[test]
    fn normalizes_entered_codes() {
        let code = "0123456789abcdef".repeat(4);
        for input in [
            code.clone(),
            code.to_ascii_uppercase(),
            format!("  {code}\n"),
            code.as_bytes()
                .chunks(8)
                .map(|chunk| std::str::from_utf8(chunk).unwrap())
                .collect::<Vec<_>>()
                .join(" "),
        ] {
            assert_eq!(entered_code(&input), Some(code.clone()));
        }
        for input in [
            String::new(),
            code[1..].into(),
            format!("{code}0"),
            format!("{}g", &code[1..]),
            format!("fcc-exam-platform://127.0.0.1/connect?code={code}"),
        ] {
            assert!(entered_code(&input).is_none());
        }
    }
}
