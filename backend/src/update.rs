use std::{error::Error, sync::Mutex, time::Duration};

use reqwest::{Client, Url, header::USER_AGENT};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::{Error as UpdateError, Update, UpdaterExt};

use crate::attempt::Desktop;

const DOWNLOADS: &str = "https://exam-platform-downloads.freecodecamp.org";
const RELEASES: &str =
    "https://api.github.com/repos/freeCodeCamp/exam-platform-desktop-app/releases?per_page=100";
const TIMEOUT: Duration = Duration::from_secs(10);

const REQUIRED: &str = "Install the update to continue.";
const CHECK_FAILED: &str = "Could not check for updates. Try again.";
const INSTALL_FAILED: &str = "Could not install the update. Try again.";
const RATE_LIMITED: &str =
    "Too many update downloads from your network. Wait about an hour, then try again.";

type BoxError = Box<dyn Error + Send + Sync>;

#[derive(Clone, Default, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum Status {
    #[default]
    Checking,
    Current,
    Available {
        version: String,
    },
    Installing {
        progress: Option<u8>,
    },
    Failed {
        message: &'static str,
    },
}

#[derive(Default)]
struct Pending {
    status: Status,
    update: Option<Update>,
}

pub struct Updates {
    client: Client,
    checking: tokio::sync::Mutex<()>,
    pending: Mutex<Pending>,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
}

fn latest_json(releases: Vec<Release>, environment: &str) -> Option<String> {
    let prefix = format!("{environment}/");
    releases
        .into_iter()
        .find(|release| !release.draft && release.tag_name.starts_with(&prefix))?
        .assets
        .into_iter()
        .find(|asset| asset.name == "latest.json")
        .map(|asset| asset.browser_download_url)
}

async fn check(app: &AppHandle, endpoint: Url) -> tauri_plugin_updater::Result<Option<Update>> {
    let mut builder = app
        .updater_builder()
        .endpoints(vec![endpoint])?
        .timeout(TIMEOUT);
    if tauri_plugin_updater::target().as_deref() == Some("windows-aarch64") {
        builder = builder.target("windows-x86_64");
    }
    update_for_target(builder.build()?.check().await, env!("ENVIRONMENT"))
}

fn update_for_target(
    result: tauri_plugin_updater::Result<Option<Update>>,
    environment: &str,
) -> tauri_plugin_updater::Result<Option<Update>> {
    // Staging releases may deliberately target only a subset of architectures.
    // Never ignore a missing production target or a failed download.
    match result {
        Err(UpdateError::TargetNotFound(_) | UpdateError::TargetsNotFound(_))
            if environment == "staging" =>
        {
            Ok(None)
        }
        other => other,
    }
}

fn install_message(error: &UpdateError) -> &'static str {
    // The updater reports non-success HTTP statuses as network error text.
    match error {
        UpdateError::Network(message)
            if message.contains("status: 403") || message.contains("status: 429") =>
        {
            RATE_LIMITED
        }
        _ => INSTALL_FAILED,
    }
}

impl Updates {
    pub fn new() -> reqwest::Result<Self> {
        Ok(Self {
            client: Client::builder().timeout(TIMEOUT).build()?,
            checking: tokio::sync::Mutex::default(),
            pending: Mutex::default(),
        })
    }

    fn status(&self) -> Status {
        self.pending
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .status
            .clone()
    }

    fn set(&self, app: &AppHandle, status: Status, update: Option<Update>) {
        *self.pending.lock().unwrap_or_else(|err| err.into_inner()) = Pending { status, update };
        let _ = app.emit("update-changed", ());
    }

    fn take(&self) -> Option<Update> {
        self.pending
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .update
            .take()
    }

    async fn github(&self) -> Result<Option<Url>, BoxError> {
        let releases = self
            .client
            .get(RELEASES)
            .header(USER_AGENT, "exam-platform-desktop-app")
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        Ok(latest_json(releases, env!("ENVIRONMENT"))
            .map(|url| Url::parse(&url))
            .transpose()?)
    }

    async fn find(&self, app: &AppHandle) -> Result<Option<Update>, BoxError> {
        if env!("ENVIRONMENT") == "development" {
            return Ok(None);
        }
        let r2 = Url::parse(&format!("{DOWNLOADS}/{}/latest.json", env!("ENVIRONMENT")))?;
        match check(app, r2).await {
            Ok(update) => Ok(update),
            Err(err) => {
                tracing::warn!(%err, "could not check downloads for updates, trying GitHub");
                match self.github().await? {
                    Some(url) => Ok(check(app, url).await?),
                    None => Ok(None),
                }
            }
        }
    }

    pub async fn require(&self, app: &AppHandle) -> Result<(), &'static str> {
        let _checking = self.checking.lock().await;
        match self.status() {
            Status::Installing { .. } => return Err(REQUIRED),
            Status::Current => {}
            _ => self.set(app, Status::Checking, None),
        }
        match self.find(app).await {
            Ok(None) => {
                if !matches!(self.status(), Status::Current) {
                    self.set(app, Status::Current, None);
                }
                Ok(())
            }
            Ok(Some(update)) => {
                let version = update.version.clone();
                self.set(app, Status::Available { version }, Some(update));
                Err(REQUIRED)
            }
            Err(err) => {
                tracing::warn!(%err, "could not check for updates");
                self.set(
                    app,
                    Status::Failed {
                        message: CHECK_FAILED,
                    },
                    None,
                );
                Err(CHECK_FAILED)
            }
        }
    }

    async fn install(&self, app: &AppHandle, update: Update) -> tauri_plugin_updater::Result<()> {
        let mut downloaded = 0;
        let mut progress = None;
        let bytes = update
            .download(
                |chunk, total| {
                    downloaded += chunk as u64;
                    let percent = total
                        .filter(|&total| total > 0)
                        .map(|total| u8::try_from(downloaded * 100 / total).unwrap_or(100));
                    if percent != progress {
                        progress = percent;
                        self.set(app, Status::Installing { progress }, None);
                    }
                },
                || {},
            )
            .await?;
        app.state::<Desktop>().quit().await;
        update.install(bytes)?;
        Ok(())
    }
}

pub fn spawn_check(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = app.state::<Updates>().require(&app).await;
    });
}

#[tauri::command]
pub fn update_status(updates: State<'_, Updates>) -> Status {
    updates.status()
}

#[tauri::command]
pub async fn check_update(app: AppHandle, updates: State<'_, Updates>) -> Result<(), &'static str> {
    updates.require(&app).await
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    updates: State<'_, Updates>,
) -> Result<(), &'static str> {
    let update = {
        let _checking = updates.checking.lock().await;
        let update = updates.take().ok_or(REQUIRED)?;
        updates.set(&app, Status::Installing { progress: None }, None);
        update
    };
    if let Err(err) = updates.install(&app, update).await {
        tracing::error!(%err, "could not install update");
        let message = install_message(&err);
        updates.set(&app, Status::Failed { message }, None);
        return Err(message);
    }
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_partial_staging_releases_can_skip_a_target() {
        let missing = || Err(UpdateError::TargetsNotFound(vec!["linux-i686".into()]));
        assert!(matches!(update_for_target(missing(), "staging"), Ok(None)));
        assert!(update_for_target(missing(), "production").is_err());
        let windows = Err(UpdateError::TargetNotFound("windows-x86_64".into()));
        assert!(matches!(update_for_target(windows, "staging"), Ok(None)));
        assert!(update_for_target(Err(UpdateError::ReleaseNotFound), "staging").is_err());
    }

    #[test]
    fn identifies_rate_limited_downloads() {
        let status = |s| UpdateError::Network(format!("Download request failed with status: {s}"));
        assert_eq!(install_message(&status("403 Forbidden")), RATE_LIMITED);
        assert_eq!(
            install_message(&status("429 Too Many Requests")),
            RATE_LIMITED
        );
        assert_eq!(install_message(&status("404 Not Found")), INSTALL_FAILED);
    }

    fn release(tag_name: &str, draft: bool, asset: &str) -> Release {
        Release {
            tag_name: tag_name.into(),
            draft,
            assets: vec![Asset {
                name: asset.into(),
                browser_download_url: format!("https://github.com/{tag_name}/{asset}"),
            }],
        }
    }

    #[test]
    fn picks_newest_published_release_for_environment() {
        let releases = || {
            vec![
                release("staging/1.2.0-rc.1", true, "latest.json"),
                release("production/1.1.0", false, "latest.json"),
                release("staging/1.2.0-rc.0", false, "latest.json"),
                release("staging/1.1.0-rc.0", false, "latest.json"),
            ]
        };
        assert_eq!(
            latest_json(releases(), "staging").as_deref(),
            Some("https://github.com/staging/1.2.0-rc.0/latest.json")
        );
        assert_eq!(
            latest_json(releases(), "production").as_deref(),
            Some("https://github.com/production/1.1.0/latest.json")
        );
        assert_eq!(latest_json(releases(), "development"), None);
        assert_eq!(
            latest_json(
                vec![release("production/1.1.0", false, "app.tar.gz")],
                "production"
            ),
            None
        );
    }
}
