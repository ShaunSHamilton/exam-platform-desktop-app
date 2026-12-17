use std::time::Duration;

use reqwest::{Method, RequestBuilder, Response, StatusCode, header::CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, State};

use super::{Attempt, Desktop, View};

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

enum Expected {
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
                Expected::Json,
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
            Operation::Submit => (
                self.request(Method::POST, &["attempt", "submission"], token),
                Expected::Submission,
            ),
        })
    }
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

async fn send(request: RequestBuilder, expected: Expected) -> Result<Reply, StatusCode> {
    let response = request
        .send()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    if !response.status().is_success() {
        return Err(response.status());
    }
    match expected {
        Expected::Json => response
            .json()
            .await
            .map(|value| Reply::Json { value })
            .map_err(|_| StatusCode::BAD_GATEWAY),
        Expected::Audio => audio(response).await,
        Expected::Empty | Expected::Submission => Ok(Reply::Empty),
    }
}

#[tauri::command]
pub async fn deliver(
    app: AppHandle,
    desktop: State<'_, Desktop>,
    operation: Operation,
) -> Result<Reply, u16> {
    let attempt = desktop.attempt.lock().await;
    if !matches!(attempt.view, View::Exam { .. }) {
        return Err(StatusCode::UNAUTHORIZED.as_u16());
    }
    let token = attempt
        .token
        .clone()
        .ok_or(StatusCode::UNAUTHORIZED.as_u16())?;
    let (request, expected) = desktop
        .delivery_request(operation, &token)
        .map_err(|status| status.as_u16())?;
    let submitting = matches!(expected, Expected::Submission);
    let submission_guard = submitting.then_some(attempt);
    let result = send(request, expected).await;
    let mut attempt = match submission_guard {
        Some(guard) => guard,
        None => desktop.attempt.lock().await,
    };
    if attempt.token.as_ref() != Some(&token) {
        return Err(StatusCode::UNAUTHORIZED.as_u16());
    }
    match result {
        Err(StatusCode::UNAUTHORIZED) => attempt.expire(&app),
        Ok(_) if submitting => *attempt = Attempt::default(),
        _ => {}
    }
    result.map_err(|status| status.as_u16())
}
