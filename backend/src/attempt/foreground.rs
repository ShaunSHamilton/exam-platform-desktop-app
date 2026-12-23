use std::{
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use tokio::sync::OnceCell;
use xcap::Monitor;

const POLL: Duration = Duration::from_millis(50);
const MIN_WAIT: Duration = Duration::from_millis(350);
const STABLE: Duration = Duration::from_millis(200);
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

#[derive(Clone)]
pub(super) struct Switch {
    pub shown: Foreground,
    pub app: Option<String>,
}

type Observation = (u64, Arc<OnceCell<Switch>>);

/// Shares one observation between the event and the screenshot of the same focus change.
#[derive(Default)]
pub(super) struct Switches(Mutex<Option<Observation>>);

impl Switches {
    fn cell(&self, at: u64) -> Arc<OnceCell<Switch>> {
        let mut last = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        match &*last {
            Some((seen, cell)) if *seen == at => cell.clone(),
            _ => last.insert((at, Arc::default())).1.clone(),
        }
    }

    /// Every report of one focus change must pass the same `named`, which comes from the policy.
    pub async fn observe(&self, at: u64, named: bool) -> Switch {
        self.cell(at).get_or_init(|| observe(named)).await.clone()
    }
}

async fn observe(named: bool) -> Switch {
    let shown = settle().await;
    let app = match shown {
        Foreground::Other(window) if named => {
            tauri::async_runtime::spawn_blocking(move || app_name(window))
                .await
                .ok()
                .flatten()
        }
        _ => None,
    };
    Switch { shown, app }
}

async fn settle() -> Foreground {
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

fn app_name(id: u32) -> Option<String> {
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
    use super::{Foreground, Monitor, lookup_point, scale};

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
        let (x, y) = lookup_point(x, y, scale());
        Monitor::from_point(x, y).ok()
    }
}

/// On X11, xcap reports windows in physical pixels but multiplies monitor lookups by the scale.
#[cfg(target_os = "linux")]
fn scale() -> f32 {
    Monitor::all()
        .ok()
        .and_then(|all| all.first()?.scale_factor().ok())
        .filter(|scale| *scale > 0.0)
        .unwrap_or(1.0)
}

#[cfg(target_os = "macos")]
fn scale() -> f32 {
    1.0
}

#[cfg(any(not(windows), test))]
fn lookup_point(x: i32, y: i32, scale: f32) -> (i32, i32) {
    ((x as f32 / scale) as i32, (y as f32 / scale) as i32)
}

pub(super) use platform::{current, monitor};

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
        assert_eq!(settles_after(&steady), Some(350));
        let late: Vec<_> = (1..40)
            .map(|n| (n * 50, if n < 10 { Foreground::Unknown } else { other }))
            .collect();
        assert_eq!(settles_after(&late), Some(700));
        let changing: Vec<_> = (1..40)
            .map(|n| (n * 50, Foreground::Other(n as u32)))
            .collect();
        assert_eq!(settles_after(&changing), Some(1500));
        let hidden: Vec<_> = (1..40).map(|n| (n * 50, Foreground::Unknown)).collect();
        assert_eq!(settles_after(&hidden), Some(1500));
        let returned: Vec<_> = (1..40)
            .map(|n| (n * 50, if n < 4 { other } else { Foreground::Exam }))
            .collect();
        assert_eq!(settles_after(&returned), Some(400));
    }

    #[test]
    fn scaled_displays_are_looked_up_in_logical_pixels() {
        assert_eq!(lookup_point(5760, 1080, 2.0), (2880, 540));
        assert_eq!(lookup_point(-960, 540, 1.0), (-960, 540));
    }

    #[test]
    fn reports_of_one_focus_change_share_an_observation() {
        let switches = Switches::default();
        let first = switches.cell(1);
        assert!(Arc::ptr_eq(&first, &switches.cell(1)));
        assert!(!Arc::ptr_eq(&first, &switches.cell(2)));
    }
}
