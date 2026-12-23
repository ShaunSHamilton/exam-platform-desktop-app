use std::{
    sync::{Mutex, PoisonError},
    time::{Duration, Instant},
};

use reqwest::{Client, Url};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Notify;

use super::Desktop;

/// Reported to the page when no response arrived at all, as `XMLHttpRequest` does.
pub(super) const UNREACHABLE: u16 = 0;
const PROBE_EVERY: Duration = Duration::from_secs(3);
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_ERROR_RETRIES: u32 = 6;
const MAX_DELAY: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    online: bool,
    offline_ms: u64,
}

#[derive(Default)]
pub(super) struct Link {
    lost: Mutex<Option<Instant>>,
    restored: Notify,
}

impl Link {
    fn lost(&self) -> std::sync::MutexGuard<'_, Option<Instant>> {
        self.lost.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn state(&self) -> Connection {
        let lost = *self.lost();
        Connection {
            online: lost.is_none(),
            offline_ms: lost.map_or(0, |since| since.elapsed().as_millis() as u64),
        }
    }

    fn lose(&self) -> bool {
        let mut lost = self.lost();
        let first = lost.is_none();
        lost.get_or_insert_with(Instant::now);
        first
    }

    fn restore(&self) -> Option<Connection> {
        let since = self.lost().take()?;
        self.restored.notify_waiters();
        Some(Connection {
            online: true,
            offline_ms: since.elapsed().as_millis() as u64,
        })
    }

    pub(super) fn observe<T>(&self, app: &AppHandle, result: &Result<T, u16>) {
        if matches!(result, Err(UNREACHABLE)) {
            if self.lose() {
                let _ = app.emit("connection-changed", self.state());
                tauri::async_runtime::spawn(probe(app.clone()));
            }
        } else if let Some(restored) = self.restore() {
            let _ = app.emit("connection-changed", restored);
        }
    }

    /// Waits before the next try. A restored connection ends the wait early.
    pub(super) async fn pause(&self, delay: Duration) {
        let _ = tokio::time::timeout(delay, self.restored.notified()).await;
    }
}

async fn reachable(client: &Client, api: Url) -> bool {
    client.get(api).timeout(PROBE_TIMEOUT).send().await.is_ok()
}

async fn probe(app: AppHandle) {
    let desktop = app.state::<Desktop>();
    while !desktop.link.state().online {
        tokio::time::sleep(PROBE_EVERY).await;
        if reachable(&desktop.client, desktop.api.clone()).await {
            desktop.link.observe(&app, &Ok(()));
        }
    }
}

#[tauri::command]
pub fn connection(desktop: tauri::State<'_, Desktop>) -> Connection {
    desktop.link.state()
}

#[derive(Default)]
pub(super) struct Backoff {
    tries: u32,
    errors: u32,
}

impl Backoff {
    /// The delay before another try, or `None` when the failure is final.
    /// An unreachable service is retried for as long as the session lasts.
    pub(super) fn next(&mut self, status: u16) -> Option<Duration> {
        let transient = matches!(status, UNREACHABLE | 408 | 500 | 502 | 503 | 504);
        if status == UNREACHABLE {
            self.errors = 0;
        } else {
            if !transient || self.errors >= MAX_ERROR_RETRIES {
                return None;
            }
            // A service that just came back deserves quick tries again.
            if self.errors == 0 {
                self.tries = 0;
            }
            self.errors += 1;
        }
        let delay = Duration::from_secs(1 << self.tries.min(5)).min(MAX_DELAY);
        self.tries += 1;
        Some(delay)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_outage_is_announced_once_and_measured() {
        let link = Link::default();
        assert!(link.state().online);
        assert!(link.restore().is_none());
        assert!(link.lose());
        assert!(!link.lose());
        assert!(!link.state().online);
        std::thread::sleep(Duration::from_millis(20));
        let restored = link.restore().unwrap();
        assert!(restored.online && restored.offline_ms >= 20);
        assert!(link.restore().is_none());
    }

    #[test]
    fn server_errors_are_retried_a_few_times_and_refusals_never() {
        for status in [400, 401, 403, 409, 413, 424, 429] {
            assert_eq!(Backoff::default().next(status), None);
        }
        let mut backoff = Backoff::default();
        let delays: Vec<_> = std::iter::from_fn(|| backoff.next(503))
            .map(|delay| delay.as_secs())
            .collect();
        assert_eq!(delays, [1, 2, 4, 8, 16, 30]);
    }

    #[test]
    fn a_long_outage_leaves_every_server_error_retry_for_the_recovery() {
        let mut backoff = Backoff::default();
        for _ in 0..50 {
            backoff.next(UNREACHABLE).unwrap();
        }
        assert_eq!(backoff.next(503), Some(Duration::from_secs(1)));
        assert_eq!(backoff.next(503), Some(Duration::from_secs(2)));
    }

    #[test]
    fn an_unreachable_service_is_retried_indefinitely_with_a_capped_delay() {
        let mut backoff = Backoff::default();
        let last = (0..1000).map(|_| backoff.next(UNREACHABLE).unwrap()).last();
        assert_eq!(last, Some(MAX_DELAY));
    }
}
