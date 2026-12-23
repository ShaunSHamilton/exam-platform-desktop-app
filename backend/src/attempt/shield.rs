use std::{
    sync::{Arc, Mutex, MutexGuard, PoisonError, mpsc},
    time::Duration,
};

const ACK: Duration = Duration::from_secs(1);
const TRIES: usize = 3;

#[derive(Default)]
struct State {
    protected: bool,
    captures: usize,
}

/// Keeps the exam window out of other apps' captures, except while this app reads the screen.
pub(super) struct Shield<W: Surface>(Arc<Inner<W>>);

struct Inner<W> {
    surface: W,
    state: Mutex<State>,
}

pub(super) trait Surface {
    /// Queues the change and reports whether it worked. Changes must apply in call order.
    fn protect(&self, on: bool, done: Option<mpsc::Sender<bool>>);
    /// Blocks until the screen shows the last change.
    fn composited(&self);
}

impl<W: Surface> Clone for Shield<W> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl<W: Surface> Shield<W> {
    pub fn new(surface: W) -> Self {
        Self(Arc::new(Inner {
            surface,
            state: Mutex::default(),
        }))
    }

    pub fn protect(&self, on: bool) {
        let mut state = lock(&self.0.state);
        if state.protected != on {
            state.protected = on;
            if state.captures == 0 {
                self.0.surface.protect(on, None);
            }
        }
    }

    pub fn lease(&self) -> Lease<W> {
        Lease(self.clone(), Arc::default())
    }
}

#[derive(Clone, Copy, Default, PartialEq)]
enum Stage {
    #[default]
    Waiting,
    Lowered,
    Ended,
}

/// Lets one capture see the exam window. Dropping any copy ends it for all of them.
pub(super) struct Lease<W: Surface>(Shield<W>, Arc<Mutex<Stage>>);

impl<W: Surface> Clone for Lease<W> {
    fn clone(&self) -> Self {
        Self(self.0.clone(), self.1.clone())
    }
}

impl<W: Surface> Lease<W> {
    /// Blocks until captures can see the window. Do not call on the main thread.
    pub fn lower(&self) {
        let Inner { surface, state } = &*self.0.0;
        let (sent, done) = mpsc::channel();
        {
            let mut stage = lock(&self.1);
            if *stage != Stage::Waiting {
                return;
            }
            *stage = Stage::Lowered;
            let mut state = lock(state);
            state.captures += 1;
            if !state.protected {
                return;
            }
            surface.protect(false, Some(sent));
        }
        if done.recv_timeout(ACK) != Ok(true) {
            tracing::warn!("exam window may be missing from a screenshot");
        }
        surface.composited();
    }
}

impl<W: Surface> Drop for Lease<W> {
    fn drop(&mut self) {
        let mut stage = lock(&self.1);
        if std::mem::replace(&mut *stage, Stage::Ended) == Stage::Lowered {
            let mut state = lock(&self.0.0.state);
            state.captures -= 1;
            if state.captures == 0 && state.protected {
                self.0.0.surface.protect(true, None);
            }
        }
    }
}

pub(super) struct ExamWindow(pub tauri::WebviewWindow);

fn apply(window: &tauri::WebviewWindow, on: bool) -> bool {
    let applied = window.set_content_protected(on).is_ok();
    #[cfg(windows)]
    let applied = applied && affinity(window) == Some(on);
    applied
}

impl Surface for ExamWindow {
    fn protect(&self, on: bool, done: Option<mpsc::Sender<bool>>) {
        let window = self.0.clone();
        let queued = self.0.run_on_main_thread(move || {
            let applied = (0..TRIES).any(|_| apply(&window, on));
            if !applied {
                tracing::error!(on, "could not change exam window protection");
            }
            if let Some(done) = done {
                let _ = done.send(applied);
            }
        });
        if queued.is_err() {
            tracing::error!(on, "could not reach the exam window");
        }
    }

    fn composited(&self) {
        // Two frames can already be queued when protection changes.
        #[cfg(windows)]
        for _ in 0..3 {
            let _ = unsafe { windows::Win32::Graphics::Dwm::DwmFlush() };
        }
        #[cfg(target_os = "macos")]
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(windows)]
fn affinity(window: &tauri::WebviewWindow) -> Option<bool> {
    use windows::Win32::UI::WindowsAndMessaging::GetWindowDisplayAffinity;
    let mut affinity = 0;
    unsafe { GetWindowDisplayAffinity(window.hwnd().ok()?, &mut affinity) }.ok()?;
    Some(affinity != 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Recorder(Mutex<Vec<bool>>);

    impl Surface for Arc<Recorder> {
        fn protect(&self, on: bool, done: Option<mpsc::Sender<bool>>) {
            self.0.lock().unwrap().push(on);
            if let Some(done) = done {
                done.send(true).unwrap();
            }
        }
        fn composited(&self) {}
    }

    fn shield() -> (Shield<Arc<Recorder>>, impl Fn() -> Vec<bool>) {
        let recorder = Arc::new(Recorder::default());
        let seen = recorder.clone();
        (Shield::new(recorder), move || {
            std::mem::take(&mut *seen.0.lock().unwrap())
        })
    }

    #[test]
    fn overlapping_captures_restore_protection_once_after_the_last() {
        let (shield, changes) = shield();
        shield.protect(true);
        let (first, second) = (shield.lease(), shield.lease());
        first.lower();
        second.lower();
        assert_eq!(changes(), [true, false, false]);
        drop(first);
        assert!(changes().is_empty());
        drop(second);
        assert_eq!(changes(), [true]);
    }

    #[test]
    fn a_capture_that_hangs_or_panics_does_not_keep_the_window_visible() {
        let (shield, changes) = shield();
        shield.protect(true);
        let waiting = shield.lease();
        let hung = waiting.clone();
        hung.lower();
        drop(waiting);
        assert_eq!(changes(), [true, false, true]);
        hung.lower();
        drop(hung);
        assert!(changes().is_empty());

        let capture = shield.lease();
        let result = std::thread::spawn(move || {
            capture.lower();
            panic!("capture failed");
        })
        .join();
        assert!(result.is_err());
        assert_eq!(changes(), [false, true]);
    }

    #[test]
    fn an_unprotected_exam_never_changes_the_window() {
        let (shield, changes) = shield();
        shield.protect(false);
        shield.lease().lower();
        assert!(changes().is_empty());
    }

    #[test]
    fn an_exam_that_ends_during_a_capture_stays_unprotected() {
        let (shield, changes) = shield();
        shield.protect(true);
        let capture = shield.lease();
        capture.lower();
        shield.protect(false);
        drop(capture);
        assert_eq!(changes(), [true, false]);
    }

    #[test]
    fn protection_requested_during_a_capture_waits_for_it() {
        let (shield, changes) = shield();
        let capture = shield.lease();
        capture.lower();
        shield.protect(true);
        assert!(changes().is_empty());
        drop(capture);
        assert_eq!(changes(), [true]);
    }
}
