use std::{
    sync::{Arc, Mutex, MutexGuard, PoisonError, mpsc},
    time::Duration,
};

use tauri::Emitter;

const ACK: Duration = Duration::from_secs(1);
const TRIES: usize = 3;

#[derive(Default)]
struct State {
    protected: bool,
    captures: usize,
    broken: bool,
}

/// Keeps the exam window out of other apps' captures, except while this app reads the screen.
pub(super) struct Shield<W: Surface>(Arc<Inner<W>>);

struct Inner<W> {
    surface: W,
    state: Mutex<State>,
}

type Task = Box<dyn FnOnce() + Send>;

pub(super) trait Surface: Send + Sync + 'static {
    /// Runs the task later on the thread that owns the window.
    fn queue(&self, task: Task) -> bool;
    /// Changes the window and reports whether that worked.
    fn protect(&self, on: bool) -> bool;
    /// Blocks until the screen shows the last change.
    fn composited(&self);
    fn report(&self, working: bool);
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
        lock(&self.0.state).protected = on;
        self.sync(None);
    }

    /// Applies the state wanted when the window thread gets to it, so a late task cannot undo a
    /// newer one. Sends whether captures can now see the window.
    fn sync(&self, visible: Option<mpsc::Sender<bool>>) {
        let inner = self.0.clone();
        let queued = self.0.surface.queue(Box::new(move || {
            let on = {
                let state = lock(&inner.state);
                state.protected && state.captures == 0
            };
            let applied = (0..TRIES).any(|_| inner.surface.protect(on));
            if !applied {
                tracing::error!(on, "could not change exam window protection");
            }
            // Failing to lift protection only costs a screenshot, which is reported as such.
            if on {
                lock(&inner.state).broken = !applied;
                inner.surface.report(applied);
            }
            if let Some(visible) = visible {
                let _ = visible.send(applied && !on);
            }
        }));
        if !queued {
            tracing::error!("could not reach the exam window");
        }
    }

    pub fn works(&self) -> bool {
        !lock(&self.0.state).broken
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
    /// Blocks until captures can see the window, or returns `false` when they cannot. What is
    /// behind a hidden window shows up in captures, so do not take one then.
    /// Do not call on the main thread.
    pub fn lower(&self) -> bool {
        let Inner { surface, state } = &*self.0.0;
        {
            let mut stage = lock(&self.1);
            if *stage != Stage::Waiting {
                return false;
            }
            *stage = Stage::Lowered;
            let mut state = lock(state);
            state.captures += 1;
            if !state.protected {
                return true;
            }
        }
        let (sent, visible) = mpsc::channel();
        self.0.sync(Some(sent));
        let visible = visible.recv_timeout(ACK) == Ok(true);
        if visible {
            surface.composited();
        }
        visible
    }
}

impl<W: Surface> Drop for Lease<W> {
    fn drop(&mut self) {
        let mut stage = lock(&self.1);
        if std::mem::replace(&mut *stage, Stage::Ended) == Stage::Lowered {
            let restore = {
                let mut state = lock(&self.0.0.state);
                state.captures -= 1;
                state.captures == 0 && state.protected
            };
            if restore {
                self.0.sync(None);
            }
        }
    }
}

pub(super) struct ExamWindow(pub tauri::WebviewWindow);

impl Surface for ExamWindow {
    fn report(&self, working: bool) {
        let _ = self.0.emit("protection-changed", working);
    }

    fn queue(&self, task: Task) -> bool {
        self.0.run_on_main_thread(task).is_ok()
    }

    fn protect(&self, on: bool) -> bool {
        let applied = self.0.set_content_protected(on).is_ok();
        #[cfg(windows)]
        let applied = applied && affinity(&self.0) == Some(on);
        applied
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
    struct Window {
        changes: Mutex<Vec<bool>>,
        /// Holds tasks back while the window thread is busy.
        busy: Mutex<Option<Vec<Task>>>,
        broken: std::sync::atomic::AtomicBool,
        reported: Mutex<Vec<bool>>,
    }

    impl Surface for Arc<Window> {
        fn queue(&self, task: Task) -> bool {
            match &mut *lock(&self.busy) {
                Some(tasks) => tasks.push(task),
                None => task(),
            }
            true
        }
        fn protect(&self, on: bool) -> bool {
            let works = !on || !self.broken.load(std::sync::atomic::Ordering::Relaxed);
            if works {
                lock(&self.changes).push(on);
            }
            works
        }
        fn composited(&self) {}
        fn report(&self, working: bool) {
            lock(&self.reported).push(working);
        }
    }

    impl Window {
        fn changes(&self) -> Vec<bool> {
            std::mem::take(&mut *lock(&self.changes))
        }
    }

    fn shield() -> (Shield<Arc<Window>>, Arc<Window>) {
        let window = Arc::new(Window::default());
        (Shield::new(window.clone()), window)
    }

    #[test]
    fn overlapping_captures_restore_protection_once_after_the_last() {
        let (shield, window) = shield();
        shield.protect(true);
        let (first, second) = (shield.lease(), shield.lease());
        assert!(first.lower() && second.lower());
        assert_eq!(window.changes(), [true, false, false]);
        drop(first);
        assert!(window.changes().is_empty());
        drop(second);
        assert_eq!(window.changes(), [true]);
    }

    #[test]
    fn a_capture_that_hangs_or_panics_does_not_keep_the_window_visible() {
        let (shield, window) = shield();
        shield.protect(true);
        let waiting = shield.lease();
        let hung = waiting.clone();
        assert!(hung.lower());
        drop(waiting);
        assert_eq!(window.changes(), [true, false, true]);
        assert!(!hung.lower());
        drop(hung);
        assert!(window.changes().is_empty());

        let capture = shield.lease();
        let result = std::thread::spawn(move || {
            capture.lower();
            panic!("capture failed");
        })
        .join();
        assert!(result.is_err());
        assert_eq!(window.changes(), [false, true]);
    }

    #[test]
    fn a_busy_window_thread_never_lowers_protection_after_the_capture() {
        let (shield, window) = shield();
        shield.protect(true);
        *lock(&window.busy) = Some(Vec::new());
        let capture = shield.lease();
        assert!(!capture.lower());
        drop(capture);
        let tasks = lock(&window.busy).take().unwrap();
        tasks.into_iter().for_each(|task| task());
        assert_eq!(window.changes(), [true, true, true]);
    }

    #[test]
    fn failing_to_restore_protection_is_never_reported_as_a_recovery() {
        let (shield, window) = shield();
        shield.protect(true);
        assert!(shield.works());
        window
            .broken
            .store(true, std::sync::atomic::Ordering::Relaxed);
        for _ in 0..2 {
            assert!(shield.lease().lower());
        }
        assert!(!shield.works());
        assert_eq!(*lock(&window.reported), [true, false, false]);
    }

    #[test]
    fn an_unprotected_exam_never_changes_the_window() {
        let (shield, window) = shield();
        assert!(shield.lease().lower());
        assert!(window.changes().is_empty());
    }

    #[test]
    fn protection_can_start_and_end_during_a_capture() {
        let (shield, window) = shield();
        let capture = shield.lease();
        assert!(capture.lower());
        shield.protect(true);
        assert!(!window.changes().contains(&true));
        drop(capture);
        assert_eq!(window.changes(), [true]);
        let capture = shield.lease();
        assert!(capture.lower());
        shield.protect(false);
        drop(capture);
        assert!(!window.changes().contains(&true));
    }
}
