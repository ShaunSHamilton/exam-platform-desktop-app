use std::{
    sync::atomic::{AtomicUsize, Ordering},
    time::{Duration, Instant},
};

use reqwest::{Method, RequestBuilder, Response, StatusCode, header::CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{
    AppHandle, Manager, State, Webview,
    ipc::{Channel, JavaScriptChannelId},
};
use tracing::Instrument;

use super::{
    Attempt, Desktop, ExamShield, View,
    foreground::Foreground,
    link::{Backoff, UNREACHABLE},
    proctoring::{self, Event, Policy, Size},
};

#[cfg(test)]
mod tests;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Operation {
    Paper,
    Question {
        id: String,
    },
    Save {
        id: String,
        answer: Value,
    },
    Play {
        id: String,
        src: String,
    },
    Record {
        id: String,
        part: u32,
        mime: String,
        bytes: Vec<u8>,
    },
    Recording {
        id: String,
        part: u32,
    },
    Pass {
        id: String,
        part: u32,
    },
    Event {
        event: Event,
    },
    Screenshot {
        event: Event,
    },
    Submit,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Reply {
    Json {
        value: Value,
    },
    Audio {
        bytes: Vec<u8>,
        mime: String,
        remaining: Option<String>,
    },
    Empty,
}

#[derive(Clone, Copy)]
enum Expected {
    Paper,
    Screenshot(Size),
    Json,
    Audio,
    Empty,
    Submission,
}

impl Desktop {
    fn delivery_request(
        &self,
        operation: Operation,
        token: &str,
        policy: &Policy,
    ) -> Result<(RequestBuilder, Expected), StatusCode> {
        let question = |method, id: &str, tail: &[&str]| {
            if matches!(id, "" | "." | "..") {
                return Err(StatusCode::BAD_REQUEST);
            }
            let mut path = vec!["attempt", "questions", id];
            path.extend_from_slice(tail);
            Ok(self.request(method, &path, token))
        };
        Ok(match operation {
            Operation::Paper => (
                self.request(Method::GET, &["attempt", "paper"], token),
                Expected::Paper,
            ),
            Operation::Question { id } => (question(Method::GET, &id, &[])?, Expected::Json),
            Operation::Save { id, answer } => (
                question(Method::PUT, &id, &["answer"])?.json(&answer),
                Expected::Empty,
            ),
            Operation::Play { id, src } => (
                question(Method::POST, &id, &["plays"])?.body(src),
                Expected::Audio,
            ),
            Operation::Record {
                id,
                part,
                mime,
                bytes,
            } => (
                question(Method::PUT, &id, &["recordings", &part.to_string()])?
                    .header(CONTENT_TYPE, mime)
                    .timeout(Duration::from_secs(60))
                    .body(bytes),
                Expected::Empty,
            ),
            Operation::Recording { id, part } => (
                question(Method::GET, &id, &["recordings", &part.to_string()])?,
                Expected::Audio,
            ),
            Operation::Pass { id, part } => (
                question(Method::PUT, &id, &["passes", &part.to_string()])?,
                Expected::Empty,
            ),
            Operation::Event { event } => {
                if !policy.reports(&event) {
                    return Err(StatusCode::FORBIDDEN);
                }
                (
                    self.request(Method::POST, &["attempt", "events"], token)
                        .json(&event),
                    Expected::Empty,
                )
            }
            Operation::Screenshot { event } => (
                self.request(Method::POST, &["attempt", "screenshots"], token)
                    .query(&event)
                    .timeout(Duration::from_secs(60))
                    .header(CONTENT_TYPE, "image/jpeg"),
                Expected::Screenshot(policy.screenshot(&event).ok_or(StatusCode::FORBIDDEN)?),
            ),
            Operation::Submit => (
                self.request(Method::POST, &["attempt", "submission"], token),
                Expected::Submission,
            ),
        })
    }
}

/// Screenshots wait in memory during an outage. Past this limit new ones are dropped.
const MAX_QUEUED_BYTES: usize = 128 * 1024 * 1024;

struct Queued<'a>(&'a AtomicUsize, usize);

impl<'a> Queued<'a> {
    fn new(total: &'a AtomicUsize, bytes: usize) -> Option<Self> {
        let before = total.fetch_add(bytes, Ordering::Relaxed);
        let queued = Self(total, bytes);
        (before + bytes <= MAX_QUEUED_BYTES).then_some(queued)
    }
}

impl Drop for Queued<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(self.1, Ordering::Relaxed);
    }
}

impl Desktop {
    pub(super) async fn holds(&self, token: &str) -> bool {
        self.attempt.lock().await.token.as_deref() == Some(token)
    }

    /// Sends proctoring reports one at a time, oldest first, and retries through outages.
    async fn report(
        &self,
        app: &AppHandle,
        operation: Operation,
        captured: Option<Channel<bool>>,
    ) -> Result<(), u16> {
        // Joining the queue first keeps the order, however long this report takes to prepare.
        let (_turn, prepared) = tokio::try_join!(
            async { Ok(self.reports.lock().await) },
            self.prepare(app, operation, captured)
        )?;
        let Some(Report {
            token,
            request,
            queued: _queued,
        }) = prepared
        else {
            return Ok(());
        };
        let mut backoff = Backoff::default();
        while self.holds(&token).await {
            let copy = request
                .try_clone()
                .ok_or(StatusCode::BAD_REQUEST.as_u16())?;
            let result = send(copy, Expected::Empty).await;
            self.link.observe(app, &result);
            let Err(status) = result else {
                return Ok(());
            };
            let Some(delay) = backoff.next(status) else {
                let mut attempt = self.attempt.lock().await;
                if status == StatusCode::UNAUTHORIZED.as_u16()
                    && attempt.token.as_deref() == Some(&token)
                {
                    attempt.expire(app);
                }
                return Err(status);
            };
            self.link.pause(delay).await;
        }
        Err(StatusCode::UNAUTHORIZED.as_u16())
    }

    async fn prepare(
        &self,
        app: &AppHandle,
        mut operation: Operation,
        captured: Option<Channel<bool>>,
    ) -> Result<Option<Report<'_>>, u16> {
        let shown = follow_focus(self, &mut operation).await;
        let (token, request, expected) = {
            let attempt = self.attempt.lock().await;
            let (token, deadline) = attempt.sitting()?;
            if Instant::now() >= deadline {
                return Err(StatusCode::FORBIDDEN.as_u16());
            }
            let (request, expected) = self
                .delivery_request(operation, token, &attempt.proctoring)
                .map_err(|status| status.as_u16())?;
            (token.to_owned(), request, expected)
        };
        let Expected::Screenshot(size) = expected else {
            return Ok(Some(Report {
                token,
                request,
                queued: None,
            }));
        };
        let shield = app.state::<ExamShield>();
        let shot = proctoring::capture(size, shown, &shield, Some((self, &token)))
            .await
            .map_err(|status| status.as_u16())?;
        if let Some(captured) = captured {
            let _ = captured.send(shot.is_some());
        }
        let Some(shot) = shot else {
            return Ok(None);
        };
        tracing::debug!(target: "proctoring", width = shot.width, height = shot.height, bytes = shot.bytes.len(), "captured JPEG");
        let queued = Queued::new(&self.queued, shot.bytes.len())
            .ok_or(StatusCode::INSUFFICIENT_STORAGE.as_u16())?;
        Ok(Some(Report {
            token,
            request: request.body(shot.bytes),
            queued: Some(queued),
        }))
    }
}

struct Report<'a> {
    token: String,
    request: RequestBuilder,
    queued: Option<Queued<'a>>,
}

async fn audio(response: Response) -> Result<Reply, StatusCode> {
    let headers = response.headers();
    let mime = headers
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .ok_or(StatusCode::BAD_GATEWAY)?
        .to_owned();
    let remaining = headers
        .get("Plays-Remaining")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let bytes = response
        .bytes()
        .await
        .map_err(|_| StatusCode::BAD_GATEWAY)?
        .to_vec();
    Ok(Reply::Audio {
        bytes,
        mime,
        remaining,
    })
}

async fn send(request: RequestBuilder, expected: Expected) -> Result<Reply, u16> {
    let response = request.send().await.map_err(|_| UNREACHABLE)?;
    if !response.status().is_success() {
        return Err(response.status().as_u16());
    }
    let reply = match expected {
        Expected::Paper | Expected::Json => response
            .json()
            .await
            .map(|value| Reply::Json { value })
            .map_err(|_| StatusCode::BAD_GATEWAY),
        Expected::Audio => audio(response).await,
        Expected::Empty | Expected::Screenshot(_) | Expected::Submission => Ok(Reply::Empty),
    };
    reply.map_err(|status| status.as_u16())
}

/// Webview timers slow to once a minute while the exam window is hidden. Native timers do not.
#[tauri::command]
pub async fn wait(ms: u32) {
    tokio::time::sleep(Duration::from_millis(ms.into())).await;
}

#[tauri::command]
pub async fn deliver(
    app: AppHandle,
    desktop: State<'_, Desktop>,
    webview: Webview,
    operation: Operation,
    captured: Option<JavaScriptChannelId>,
) -> Result<Reply, u16> {
    let (kind, event) = match &operation {
        Operation::Event { event } => ("event", event),
        Operation::Screenshot { event } => ("screenshot", event),
        _ => return deliver_inner(app, desktop, webview, operation, captured).await,
    };
    let span =
        tracing::debug_span!(target: "proctoring", "report", kind, trigger = ?event.trigger());
    async move {
        let started = Instant::now();
        let result = deliver_inner(app, desktop, webview, operation, captured).await;
        let elapsed_ms = started.elapsed().as_millis() as u64;
        match &result {
            Ok(_) => tracing::debug!(target: "proctoring", elapsed_ms, "sent"),
            Err(status) => {
                tracing::debug!(target: "proctoring", status, elapsed_ms, "report failed")
            }
        }
        result
    }
    .instrument(span)
    .await
}

async fn follow_focus(desktop: &Desktop, operation: &mut Operation) -> Option<Foreground> {
    let (event, screenshot) = match operation {
        Operation::Event { event } => (event, false),
        Operation::Screenshot { event } => (event, true),
        _ => return None,
    };
    let named = {
        let attempt = desktop.attempt.lock().await;
        let policy = &attempt.proctoring;
        let wanted = if screenshot {
            policy.screenshot(event).is_some()
        } else {
            policy.focused_app && policy.reports(event)
        };
        if !event.lost_focus() || !wanted {
            return None;
        }
        policy.focused_app
    };
    let switch = desktop.switches.observe(event.at(), named).await;
    event.set_app(switch.app);
    Some(switch.shown)
}

async fn deliver_inner(
    app: AppHandle,
    desktop: State<'_, Desktop>,
    webview: Webview,
    operation: Operation,
    captured: Option<JavaScriptChannelId>,
) -> Result<Reply, u16> {
    if matches!(
        operation,
        Operation::Event { .. } | Operation::Screenshot { .. }
    ) {
        let captured = captured.map(|id| id.channel_on(webview));
        return desktop
            .report(&app, operation, captured)
            .await
            .map(|()| Reply::Empty);
    }
    let attempt = desktop.attempt.lock().await;
    let token = attempt.sitting()?.0.to_owned();
    let (request, expected) = desktop
        .delivery_request(operation, &token, &attempt.proctoring)
        .map_err(|status| status.as_u16())?;
    let submitting = matches!(expected, Expected::Submission);
    let submission_guard = submitting.then_some(attempt);
    let result = send(request, expected).await;
    desktop.link.observe(&app, &result);
    let mut attempt = match submission_guard {
        Some(guard) => guard,
        None => desktop.attempt.lock().await,
    };
    if attempt.token.as_ref() != Some(&token) {
        return Err(StatusCode::UNAUTHORIZED.as_u16());
    }
    match &result {
        Ok(Reply::Json { value }) if matches!(expected, Expected::Paper) => {
            let policy = Policy::from_paper(value).map_err(|status| status.as_u16())?;
            if !matches!(&attempt.view, View::Exam { disclosed, .. } if disclosed == &policy) {
                return Err(StatusCode::BAD_GATEWAY.as_u16());
            }
            attempt.proctoring = policy;
        }
        Err(status) if *status == StatusCode::UNAUTHORIZED.as_u16() => attempt.expire(&app),
        Ok(_) if submitting => *attempt = Attempt::default(),
        _ => {}
    }
    result
}
