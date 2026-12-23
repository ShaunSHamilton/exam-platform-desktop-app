use std::{
    sync::{Arc, Mutex, PoisonError, mpsc},
    thread,
    time::{Duration, Instant},
};

use tauri::{
    AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, Position, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};

const PREFIX: &str = "cover-";
const CHECK_EVERY: Duration = Duration::from_millis(1000);
const MAX_MISSES: u32 = 3;

#[derive(Clone, Copy, Debug, PartialEq)]
struct Area {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

impl Area {
    fn new(position: &PhysicalPosition<i32>, size: &PhysicalSize<u32>) -> Self {
        Self {
            x: position.x,
            y: position.y,
            width: size.width,
            height: size.height,
        }
    }

    fn of(monitor: &Monitor) -> Self {
        Self::new(monitor.position(), monitor.size())
    }

    /// Where to put a window, in the units its display uses. macOS would otherwise convert with
    /// the scale of the display that the window is on before it moves.
    fn origin(&self, scale: f64) -> Position {
        if cfg!(target_os = "macos") {
            PhysicalPosition::new(self.x, self.y)
                .to_logical::<f64>(scale)
                .into()
        } else {
            PhysicalPosition::new(self.x, self.y).into()
        }
    }

    fn contains(&self, other: &Self) -> bool {
        self.x <= other.x
            && self.y <= other.y
            && self.x + self.width as i32 >= other.x + other.width as i32
            && self.y + self.height as i32 >= other.y + other.height as i32
    }
}

/// The displays to cover: all but the one with the exam. A mirror shows the exam itself.
fn others(monitors: &[Display], exam: Area) -> Vec<Display> {
    let mut others: Vec<Display> = Vec::new();
    for display in monitors {
        if display.area != exam && !others.iter().any(|other| other.area == display.area) {
            others.push(*display);
        }
    }
    others
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Display {
    area: Area,
    scale: f64,
}

struct Cover {
    display: Display,
    window: WebviewWindow,
}

impl Cover {
    /// Opens hidden, so that it can be thrown away if the exam ended in the meantime.
    fn open(app: &AppHandle, id: usize, display: Display) -> tauri::Result<Self> {
        let window = WebviewWindowBuilder::new(
            app,
            format!("{PREFIX}{id}"),
            WebviewUrl::App("cover.html".into()),
        )
        .title("Display covered")
        .visible(false)
        .focused(false)
        .focusable(false)
        .decorations(false)
        .resizable(false)
        .closable(false)
        .minimizable(false)
        .maximizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .build()?;
        Ok(Self { display, window })
    }

    fn place(&self) -> tauri::Result<()> {
        let Display { area, scale } = self.display;
        // Moving first lets the window take on the scale of its display before it is sized.
        self.window.set_position(area.origin(scale))?;
        self.window
            .set_size(PhysicalSize::new(area.width, area.height))?;
        self.window.show()?;
        // A native full screen on macOS is a space of its own that can be swiped away.
        #[cfg(not(target_os = "macos"))]
        self.window.set_fullscreen(true)?;
        Ok(())
    }

    fn covers(&self) -> bool {
        let window = &self.window;
        let (Ok(position), Ok(size)) = (window.outer_position(), window.outer_size()) else {
            return false;
        };
        window.is_visible().unwrap_or(false)
            && !window.is_minimized().unwrap_or(true)
            && Area::new(&position, &size).contains(&self.display.area)
    }
}

impl Drop for Cover {
    fn drop(&mut self) {
        let _ = self.window.destroy();
    }
}

#[derive(Default)]
struct Covers {
    open: Vec<Cover>,
    next: usize,
}

impl Covers {
    /// Covers what needs it now and reports whether every other display is covered.
    fn sync(&mut self, app: &AppHandle, live: impl Fn() -> bool) -> tauri::Result<bool> {
        let Some(exam) = app.get_webview_window("main") else {
            return Ok(false);
        };
        let current = exam.current_monitor()?.or(exam.primary_monitor()?);
        let Some(current) = current.as_ref().map(Area::of) else {
            return Ok(false);
        };
        let monitors: Vec<_> = exam
            .available_monitors()?
            .iter()
            .map(|monitor| Display {
                area: Area::of(monitor),
                scale: monitor.scale_factor(),
            })
            .collect();
        let others = others(&monitors, current);
        self.open.retain(|cover| others.contains(&cover.display));
        let mut covered = true;
        for display in others {
            // One display that cannot be covered must not leave the rest open.
            match self.cover(app, display, &live) {
                Ok(done) => covered &= done,
                Err(err) => {
                    tracing::warn!(target: "proctoring", %err, "could not cover a display");
                    covered = false;
                }
            }
        }
        Ok(covered)
    }

    fn cover(
        &mut self,
        app: &AppHandle,
        display: Display,
        live: impl Fn() -> bool,
    ) -> tauri::Result<bool> {
        if let Some(cover) = self.open.iter().find(|cover| cover.display == display) {
            // Another app can also ask to stay on top. The last one to ask wins.
            cover.window.set_always_on_top(true)?;
            if !cover.covers() {
                cover.place()?;
            }
            return Ok(cover.covers());
        }
        self.next += 1;
        let cover = Cover::open(app, self.next, display)?;
        if !live() {
            return Ok(false);
        }
        cover.place()?;
        let covers = cover.covers();
        self.open.push(cover);
        Ok(covers)
    }
}

/// A window that just opened takes a moment to reach its place, so one miss is not a failure.
#[derive(Default)]
struct Coverage {
    covered: Option<bool>,
    misses: u32,
}

impl Coverage {
    fn record(&mut self, covered: bool) {
        self.misses = if covered { 0 } else { self.misses + 1 };
        if covered || self.misses >= MAX_MISSES {
            self.covered = Some(covered);
        }
    }
}

/// Keeps opaque windows on top of every display without the exam, until this is dropped or the time
/// is up. The system removes them if the app crashes.
pub(super) struct Covering {
    covered: Arc<Mutex<Option<bool>>>,
    _running: mpsc::Sender<()>,
}

impl Covering {
    /// Window calls wait for the main thread, so they get a thread that nothing else waits for.
    pub fn start(app: &AppHandle, until: Instant) -> Self {
        let covered = Arc::new(Mutex::new(None));
        let (running, ended) = mpsc::channel();
        let (app, status) = (app.clone(), Arc::clone(&covered));
        thread::spawn(move || {
            let mut covers = Covers::default();
            let mut coverage = Coverage::default();
            let left = || until.checked_duration_since(Instant::now());
            let live = || left().is_some() && app.get_webview_window("main").is_some();
            while live() {
                let result = covers.sync(&app, live);
                if let Err(err) = &result {
                    tracing::warn!(target: "proctoring", %err, "could not check displays");
                }
                coverage.record(result.unwrap_or(false));
                *status.lock().unwrap_or_else(PoisonError::into_inner) = coverage.covered;
                let pause = left().unwrap_or_default().min(CHECK_EVERY);
                if ended.recv_timeout(pause) != Err(mpsc::RecvTimeoutError::Timeout) {
                    break;
                }
            }
        });
        Self {
            covered,
            _running: running,
        }
    }

    /// Whether every other display was covered at the last check.
    pub fn covered(&self) -> Option<bool> {
        *self.covered.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Covers would keep the app running after its main window closes.
pub fn close(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(PREFIX) {
            let _ = window.destroy();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(x: i32, width: u32) -> Area {
        Area {
            x,
            y: 0,
            width,
            height: 1080,
        }
    }

    fn covered(areas: &[Area], exam: Area) -> Vec<Area> {
        let displays: Vec<_> = areas
            .iter()
            .map(|area| Display {
                area: *area,
                scale: 1.0,
            })
            .collect();
        let others = others(&displays, exam);
        others.iter().map(|display| display.area).collect()
    }

    #[test]
    fn covers_every_display_but_the_one_with_the_exam() {
        let (left, exam, right) = (area(-1920, 1920), area(0, 2560), area(2560, 1920));
        assert_eq!(covered(&[left, exam, right], exam), [left, right]);
        assert_eq!(covered(&[left, exam, right], right), [left, exam]);
        assert!(covered(&[exam], exam).is_empty());
    }

    #[test]
    fn mirrors_are_covered_once_and_never_over_the_exam() {
        let (exam, other) = (area(0, 1920), area(1920, 1920));
        assert_eq!(covered(&[exam, exam, other, other], exam), [other]);
    }

    #[test]
    fn only_a_display_that_stays_uncovered_is_a_failure() {
        let mut coverage = Coverage::default();
        let mut after = |covered| {
            coverage.record(covered);
            coverage.covered
        };
        assert_eq!(after(false), None);
        assert_eq!(after(true), Some(true));
        assert_eq!([after(false), after(false)], [Some(true); 2]);
        assert_eq!(after(false), Some(false));
        assert_eq!(after(true), Some(true));
    }

    #[test]
    fn a_cover_must_reach_every_edge() {
        let display = area(0, 1920);
        assert!(display.contains(&display));
        assert!(area(-1, 1922).contains(&display));
        assert!(!area(1, 1920).contains(&display));
        assert!(!area(0, 1919).contains(&display));
    }
}
