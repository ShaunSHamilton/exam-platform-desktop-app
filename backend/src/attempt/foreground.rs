use std::time::{Duration, Instant};

use xcap::Monitor;

const POLL: Duration = Duration::from_millis(50);
const MIN_WAIT: Duration = Duration::from_millis(500);
const STABLE: Duration = Duration::from_millis(250);
const MAX_WAIT: Duration = Duration::from_millis(1500);

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Foreground {
    Exam,
    Unknown,
    Other(u32),
}

struct Settling {
    started: Instant,
    current: Foreground,
    since: Instant,
}

impl Settling {
    fn new(now: Instant) -> Self {
        Self {
            started: now,
            current: Foreground::Unknown,
            since: now,
        }
    }

    fn done(&mut self, now: Instant, seen: Foreground) -> bool {
        if seen != self.current {
            self.current = seen;
            self.since = now;
        }
        let waited = now - self.started;
        waited >= MAX_WAIT
            || waited >= MIN_WAIT
                && self.current != Foreground::Unknown
                && now - self.since >= STABLE
    }
}

pub(super) async fn settle() -> Foreground {
    let mut settling = Settling::new(Instant::now());
    loop {
        tokio::time::sleep(POLL).await;
        let seen = tauri::async_runtime::spawn_blocking(current)
            .await
            .unwrap_or(Foreground::Unknown);
        if settling.done(Instant::now(), seen) {
            return seen;
        }
    }
}

fn window(id: u32) -> Option<xcap::Window> {
    xcap::Window::all()
        .ok()?
        .into_iter()
        .find(|window| window.id().is_ok_and(|found| found == id))
}

pub(super) fn app_name(id: u32) -> Option<String> {
    let name = window(id)?.app_name().ok()?;
    let name: String = name.trim().chars().take(100).collect();
    (!name.is_empty()).then_some(name)
}

#[cfg(windows)]
mod platform {
    use windows::Win32::{
        Foundation::HWND,
        Graphics::Gdi::{MONITOR_DEFAULTTONEAREST, MonitorFromWindow},
        UI::WindowsAndMessaging::{GetClassNameW, GetForegroundWindow, GetWindowThreadProcessId},
    };

    use super::{Foreground, Monitor};

    const SWITCHERS: [&str; 3] = [
        "XamlExplorerHostIslandWindow",
        "MultitaskingViewFrame",
        "ForegroundStaging",
    ];

    pub fn current() -> Foreground {
        let window = unsafe { GetForegroundWindow() };
        if window.is_invalid() {
            return Foreground::Unknown;
        }
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(window, Some(&mut pid)) };
        if pid == std::process::id() {
            return Foreground::Exam;
        }
        let mut class = [0; 64];
        let length = unsafe { GetClassNameW(window, &mut class) }.max(0) as usize;
        if SWITCHERS.contains(&String::from_utf16_lossy(&class[..length]).as_str()) {
            return Foreground::Unknown;
        }
        Foreground::Other(window.0 as usize as u32)
    }

    pub fn monitor(id: u32) -> Option<Monitor> {
        let window = HWND(id as i32 as isize as *mut _);
        let handle = unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST) };
        Monitor::all()
            .ok()?
            .into_iter()
            .find(|monitor| monitor.id().is_ok_and(|id| id == handle.0 as usize as u32))
    }
}

#[cfg(not(windows))]
mod platform {
    use super::{Foreground, Monitor};

    pub fn current() -> Foreground {
        let Ok(windows) = xcap::Window::all() else {
            return Foreground::Unknown;
        };
        // macOS marks every window of the active app as focused. Take the front one.
        let Some(front) = windows
            .iter()
            .filter(|window| window.is_focused().unwrap_or(false))
            .max_by_key(|window| window.z().unwrap_or(i32::MIN))
        else {
            return Foreground::Unknown;
        };
        match (front.pid(), front.id()) {
            (Ok(pid), _) if pid == std::process::id() => Foreground::Exam,
            (_, Ok(id)) => Foreground::Other(id),
            _ => Foreground::Unknown,
        }
    }

    pub fn monitor(id: u32) -> Option<Monitor> {
        let window = super::window(id)?;
        let x = window.x().ok()? + (window.width().ok()? / 2) as i32;
        let y = window.y().ok()? + (window.height().ok()? / 2) as i32;
        Monitor::from_point(x, y).ok()
    }
}

use platform::current;
pub(super) use platform::monitor;

#[cfg(test)]
mod tests {
    use super::*;

    fn settles_after(samples: &[(u64, Foreground)]) -> Option<u64> {
        let start = Instant::now();
        let mut settling = Settling::new(start);
        samples
            .iter()
            .find(|(ms, seen)| settling.done(start + Duration::from_millis(*ms), *seen))
            .map(|(ms, _)| *ms)
    }

    #[test]
    fn waits_for_the_new_window_to_appear_and_stay() {
        let other = Foreground::Other(1);
        let steady: Vec<_> = (1..40).map(|n| (n * 50, other)).collect();
        assert_eq!(settles_after(&steady), Some(500));
        let late: Vec<_> = (1..40)
            .map(|n| (n * 50, if n < 10 { Foreground::Unknown } else { other }))
            .collect();
        assert_eq!(settles_after(&late), Some(750));
        let changing: Vec<_> = (1..40)
            .map(|n| (n * 50, Foreground::Other(n as u32)))
            .collect();
        assert_eq!(settles_after(&changing), Some(1500));
        let hidden: Vec<_> = (1..40).map(|n| (n * 50, Foreground::Unknown)).collect();
        assert_eq!(settles_after(&hidden), Some(1500));
    }
}
