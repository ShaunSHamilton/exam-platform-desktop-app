use std::time::Duration;

use image::{
    DynamicImage, RgbaImage,
    codecs::jpeg::JpegEncoder,
    imageops::{replace, thumbnail},
};
use reqwest::StatusCode;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use tokio::sync::Semaphore;

use super::{
    Desktop, ExamShield,
    foreground::{self, Foreground},
    software,
};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub(super) enum Trigger {
    WindowFocus,
    QuestionNavigation,
    QuestionSubmission,
    FaceLost,
    FaceReturned,
    MultipleFaces,
    VirtualCamera,
    GazeAway,
    GazeReturned,
    Noise,
    NoiseEnded,
    WindowState,
    RestrictedInput,
    Interval,
    ConnectionLost,
    Suspended,
    MonitoringStatus,
    Displays,
    Software,
}

#[derive(Deserialize, Serialize)]
enum Component {
    Screenshots,
    ExamWindow,
    ContentProtection,
    Displays,
    Camera,
    FaceDetection,
    FaceModel,
    Microphone,
    Software,
}

/// As the candidate sees it.
#[derive(Deserialize, Serialize)]
enum Direction {
    Left,
    Right,
    Up,
    Down,
}

#[derive(Deserialize, Serialize)]
enum Input {
    Copy,
    Cut,
    Paste,
    ContextMenu,
    Print,
    PrintScreen,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all_fields = "camelCase")]
enum Details {
    WindowFocus {
        focused: bool,
        #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
        app: Option<String>,
    },
    QuestionNavigation {
        to_question_id: String,
    },
    QuestionSubmission,
    FaceLost,
    FaceReturned {
        absent_ms: u64,
    },
    MultipleFaces {
        count: u32,
    },
    VirtualCamera {
        name: String,
        blocked: bool,
    },
    GazeAway {
        direction: Direction,
        repeated: bool,
    },
    GazeReturned {
        away_ms: u64,
    },
    Noise {
        voice: bool,
    },
    NoiseEnded {
        voice: bool,
        duration_ms: u64,
    },
    WindowState {
        minimized: bool,
    },
    RestrictedInput {
        input: Input,
        blocked: bool,
    },
    Interval,
    #[serde(rename_all = "camelCase")]
    ConnectionLost {
        offline_ms: u64,
    },
    #[serde(rename_all = "camelCase")]
    Suspended {
        duration_ms: u64,
    },
    MonitoringStatus {
        component: Component,
        working: bool,
    },
    Displays {
        count: u32,
        mirrored: bool,
    },
    Software {
        category: software::Category,
        app: String,
        running: bool,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    at: u64,
    question_id: String,
    #[serde(flatten)]
    details: Details,
}

impl Event {
    pub(super) fn at(&self) -> u64 {
        self.at
    }

    pub(super) fn lost_focus(&self) -> bool {
        matches!(self.details, Details::WindowFocus { focused: false, .. })
    }

    pub(super) fn set_app(&mut self, name: Option<String>) {
        if let Details::WindowFocus { app, .. } = &mut self.details {
            *app = name;
        }
    }

    pub(super) fn trigger(&self) -> Trigger {
        match self.details {
            Details::WindowFocus { .. } => Trigger::WindowFocus,
            Details::QuestionNavigation { .. } => Trigger::QuestionNavigation,
            Details::QuestionSubmission => Trigger::QuestionSubmission,
            Details::FaceLost => Trigger::FaceLost,
            Details::FaceReturned { .. } => Trigger::FaceReturned,
            Details::MultipleFaces { .. } => Trigger::MultipleFaces,
            Details::VirtualCamera { .. } => Trigger::VirtualCamera,
            Details::GazeAway { .. } => Trigger::GazeAway,
            Details::GazeReturned { .. } => Trigger::GazeReturned,
            Details::Noise { .. } => Trigger::Noise,
            Details::NoiseEnded { .. } => Trigger::NoiseEnded,
            Details::WindowState { .. } => Trigger::WindowState,
            Details::RestrictedInput { .. } => Trigger::RestrictedInput,
            Details::Interval => Trigger::Interval,
            Details::ConnectionLost { .. } => Trigger::ConnectionLost,
            Details::Suspended { .. } => Trigger::Suspended,
            Details::MonitoringStatus { .. } => Trigger::MonitoringStatus,
            Details::Displays { .. } => Trigger::Displays,
            Details::Software { .. } => Trigger::Software,
        }
    }
}

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Size {
    max_width: u32,
    max_height: u32,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    all_displays: bool,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Screenshots {
    triggers: Vec<Trigger>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    interval_seconds: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    away_seconds: Option<u32>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    required: bool,
    #[serde(flatten)]
    size: Size,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
enum MonitorMode {
    Detect,
    AllowDisable,
    Block,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Gaze {
    away_seconds: u32,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
enum MicrophoneMode {
    /// Only voices.
    Voice,
    /// Voices and other loud sounds.
    Sound,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
enum CameraMode {
    Detect,
    Block,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
enum InputMode {
    Detect,
    Block,
}

#[derive(Clone, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Policy {
    events: Vec<Trigger>,
    #[serde(skip_serializing_if = "Option::is_none")]
    screenshots: Option<Screenshots>,
    webcam: bool,
    face_detection: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    multiple_faces: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    virtual_camera: Option<CameraMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    gaze: Option<Gaze>,
    #[serde(skip_serializing_if = "Option::is_none")]
    microphone: Option<MicrophoneMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    monitors: Option<MonitorMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    restricted_input: Option<InputMode>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(super) focused_app: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(super) content_protection: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) software: Option<software::Policy>,
}

impl Policy {
    #[cfg(windows)]
    pub fn allow_disable(&self) -> bool {
        matches!(self.monitors, Some(MonitorMode::AllowDisable))
    }

    pub fn from_paper(paper: &Value) -> Result<Self, StatusCode> {
        let Some(config) = paper.get("proctoring") else {
            return Ok(Self::default());
        };
        Self::checked(config).map_err(|_| StatusCode::BAD_GATEWAY)
    }

    /// Reads a policy and refuses values that this app cannot use.
    pub fn checked<'de, D: Deserializer<'de>>(source: D) -> Result<Self, D::Error> {
        let policy = Self::deserialize(source)?;
        policy
            .valid()
            .then_some(policy)
            .ok_or_else(|| serde::de::Error::custom("unusable proctoring settings"))
    }

    fn valid(&self) -> bool {
        if let Some(shots) = &self.screenshots
            && (!(1..=3840).contains(&shots.size.max_width)
                || !(1..=3840).contains(&shots.size.max_height)
                || shots
                    .interval_seconds
                    .is_some_and(|seconds| !(30..=3600).contains(&seconds))
                || shots
                    .away_seconds
                    .is_some_and(|seconds| !(5..=600).contains(&seconds)))
        {
            return false;
        }
        self.software.as_ref().is_none_or(software::Policy::valid)
            && self
                .gaze
                .as_ref()
                .is_none_or(|gaze| (2..=60).contains(&gaze.away_seconds))
    }

    pub(super) fn cover_displays(&self) -> bool {
        matches!(self.monitors, Some(MonitorMode::Block))
    }

    pub(super) fn requires_screenshots(&self) -> bool {
        self.screenshots
            .as_ref()
            .is_some_and(|shots| shots.required)
    }

    fn detects(&self, trigger: Trigger) -> bool {
        match trigger {
            Trigger::FaceLost | Trigger::FaceReturned => self.face_detection,
            Trigger::MultipleFaces => self.multiple_faces,
            Trigger::VirtualCamera => self.virtual_camera.is_some(),
            Trigger::GazeAway | Trigger::GazeReturned => self.gaze.is_some(),
            Trigger::Noise | Trigger::NoiseEnded => self.microphone.is_some(),
            Trigger::RestrictedInput => self.restricted_input.is_some(),
            Trigger::Displays => self.monitors.is_some(),
            Trigger::Software => self.software.is_some(),
            Trigger::Interval => self
                .screenshots
                .as_ref()
                .is_some_and(|shots| shots.interval_seconds.is_some()),
            Trigger::WindowFocus
            | Trigger::QuestionNavigation
            | Trigger::QuestionSubmission
            | Trigger::WindowState
            | Trigger::ConnectionLost
            | Trigger::Suspended
            | Trigger::MonitoringStatus => true,
        }
    }

    pub fn reports(&self, event: &Event) -> bool {
        let trigger = event.trigger();
        trigger != Trigger::Interval && self.detects(trigger) && self.events.contains(&trigger)
    }

    pub(super) fn screenshot(&self, event: &Event) -> Option<Size> {
        let shots = self.screenshots.as_ref()?;
        let trigger = event.trigger();
        (shots.triggers.contains(&trigger) && self.detects(trigger)).then_some(shots.size)
    }
}

pub(super) struct Screenshot {
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

fn jpeg(frame: RgbaImage, size: Size) -> Option<Screenshot> {
    let image = DynamicImage::ImageRgba8(frame);
    let image = if image.width() > size.max_width || image.height() > size.max_height {
        image.thumbnail(size.max_width, size.max_height)
    } else {
        image
    };
    let mut bytes = Vec::new();
    JpegEncoder::new_with_quality(&mut bytes, 80)
        .encode_image(&image.to_rgb8())
        .ok()?;
    Some(Screenshot {
        bytes,
        width: image.width(),
        height: image.height(),
    })
}

/// Puts every display in one picture, from left to right.
fn stitch(mut frames: Vec<(i32, RgbaImage)>, size: Size) -> RgbaImage {
    frames.sort_by_key(|(x, _)| *x);
    let width: u32 = frames.iter().map(|(_, frame)| frame.width()).sum();
    let height = frames.iter().map(|(_, frame)| frame.height()).max();
    let scale = (f64::from(size.max_width) / f64::from(width.max(1)))
        .min(f64::from(size.max_height) / f64::from(height.unwrap_or(1).max(1)))
        .min(1.0);
    let scaled = |length: u32| ((f64::from(length) * scale) as u32).max(1);
    let parts: Vec<_> = frames
        .iter()
        .map(|(_, frame)| thumbnail(frame, scaled(frame.width()), scaled(frame.height())))
        .collect();
    let mut picture = RgbaImage::new(
        parts.iter().map(RgbaImage::width).sum(),
        parts.iter().map(RgbaImage::height).max().unwrap_or(1),
    );
    let mut x = 0;
    for part in &parts {
        replace(&mut picture, part, x, 0);
        x += i64::from(part.width());
    }
    picture
}

fn display(shown: Option<Foreground>) -> Option<xcap::Monitor> {
    if let Some(Foreground::Other(window)) = shown
        && let Some(monitor) = foreground::monitor(window)
    {
        return Some(monitor);
    }
    let displays = xcap::Monitor::all().ok()?;
    let single = displays.len() == 1;
    displays
        .into_iter()
        .find(|m| single || m.is_primary().unwrap_or(false))
}

/// The status the page gets when the screen could not be read.
pub(super) const NOT_CAPTURED: StatusCode = StatusCode::FAILED_DEPENDENCY;
const CAPTURE_RETRY: Duration = Duration::from_millis(500);
const CAPTURE_LIMIT: Duration = Duration::from_secs(5);

struct Failure {
    reason: String,
    /// The screen can be locked or changing. A system call that never returned is not worth more.
    retry: bool,
}

impl<T: ToString> From<T> for Failure {
    fn from(reason: T) -> Self {
        Self {
            reason: reason.to_string(),
            retry: true,
        }
    }
}

#[cfg(target_os = "macos")]
mod permission {
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
    }

    /// Without permission macOS returns the wallpaper instead of an error.
    pub fn granted() -> bool {
        unsafe { CGPreflightScreenCaptureAccess() }
    }

    pub fn request() {
        unsafe { CGRequestScreenCaptureAccess() };
    }
}

/// Lock and permission screens can return a frame of one flat color instead of an error.
fn blank(frame: &RgbaImage) -> bool {
    let mut pixels = frame.pixels().step_by(97);
    let first = pixels.next();
    pixels.all(|pixel| Some(pixel) == first)
}

/// One display with a plain background is fine. All of them plain means nothing was read.
fn nothing_shown(frames: &[(i32, RgbaImage)]) -> bool {
    frames.iter().all(|(_, frame)| blank(frame))
}

pub(super) async fn works(
    policy: &Policy,
    shield: &ExamShield,
    attempt: Option<(&Desktop, &str)>,
) -> bool {
    #[cfg(target_os = "macos")]
    if !permission::granted() {
        permission::request();
    }
    let size = Size {
        max_width: 320,
        max_height: 320,
        all_displays: policy
            .screenshots
            .as_ref()
            .is_some_and(|shots| shots.size.all_displays),
    };
    capture(size, None, shield, attempt).await.is_ok()
}

/// Returns `None` when the candidate came back before the window they opened could be captured,
/// or when the attempt ended first.
pub(super) async fn capture(
    size: Size,
    shown: Option<Foreground>,
    shield: &ExamShield,
    attempt: Option<(&Desktop, &str)>,
) -> Result<Option<Screenshot>, StatusCode> {
    let mut failure = match capture_once(size, shown, shield, attempt).await {
        Ok(shot) => return Ok(shot),
        Err(failure) => failure,
    };
    if failure.retry {
        tokio::time::sleep(CAPTURE_RETRY).await;
        failure = match capture_once(size, shown, shield, attempt).await {
            Ok(shot) => return Ok(shot),
            Err(failure) => failure,
        };
    }
    tracing::warn!(target: "proctoring", reason = failure.reason, "no screenshot");
    Err(NOT_CAPTURED)
}

fn stuck() -> Failure {
    Failure {
        reason: "the capture never finished".into(),
        retry: false,
    }
}

async fn capture_once(
    size: Size,
    shown: Option<Foreground>,
    shield: &ExamShield,
    attempt: Option<(&Desktop, &str)>,
) -> Result<Option<Screenshot>, Failure> {
    static CAPTURES: Semaphore = Semaphore::const_new(2);
    let permit = tokio::time::timeout(CAPTURE_LIMIT, CAPTURES.acquire())
        .await
        .ok()
        .and_then(Result::ok)
        .ok_or_else(stuck)?;
    if let Some((desktop, token)) = attempt
        && !desktop.holds(token).await
    {
        return Ok(None);
    }
    // Dropping either copy hides the exam again, so a capture that hangs cannot keep it visible.
    let lease = shield.lease();
    let visible = lease.clone();
    let task = tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        #[cfg(target_os = "macos")]
        if !permission::granted() {
            return Err("no screen recording permission".into());
        }
        // The wait for a permit can outlast the visit, or the candidate can move on again.
        let shown = shown.map(|seen| match foreground::current() {
            Foreground::Unknown => seen,
            now => now,
        });
        if shown == Some(Foreground::Exam) {
            return Ok(None);
        }
        let displays = if size.all_displays {
            xcap::Monitor::all().map_err(|err| err.to_string())?
        } else {
            vec![display(shown).ok_or("no display")?]
        };
        if !visible.lower() {
            return Err("the exam window stayed hidden".into());
        }
        let frames: Result<Vec<_>, _> = displays
            .iter()
            .map(|display| Ok::<_, xcap::XCapError>((display.x()?, display.capture_image()?)))
            .collect();
        drop(visible);
        let mut frames = frames.map_err(|err| err.to_string())?;
        if nothing_shown(&frames) {
            return Err("blank frame".into());
        }
        let frame = if frames.len() == 1 {
            frames.remove(0).1
        } else {
            stitch(frames, size)
        };
        let shot = jpeg(frame, size).ok_or("could not encode")?;
        Ok(Some(shot))
    });
    match tokio::time::timeout(CAPTURE_LIMIT, task).await {
        Ok(result) => result?,
        Err(_) => Err(stuck()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::GenericImageView;
    use serde_json::json;

    #[test]
    fn bounds_screenshots_without_upscaling_or_stretching() {
        let size = Size {
            max_width: 128,
            max_height: 72,
            all_displays: false,
        };
        for (w, h, expected) in [
            (400, 200, (128, 64)),
            (200, 400, (36, 72)),
            (40, 30, (40, 30)),
        ] {
            let shot = jpeg(RgbaImage::new(w, h), size).unwrap();
            assert_eq!((shot.width, shot.height), expected);
            let image =
                image::load_from_memory_with_format(&shot.bytes, image::ImageFormat::Jpeg).unwrap();
            assert_eq!(image.dimensions(), expected);
        }
    }

    #[test]
    fn all_displays_share_one_picture_from_left_to_right() {
        let size = Size {
            max_width: 200,
            max_height: 200,
            all_displays: true,
        };
        let solid = |width, height, red| {
            RgbaImage::from_pixel(width, height, image::Rgba([red, 0, 0, 255]))
        };
        let picture = stitch(
            vec![(100, solid(300, 100, 9)), (-1, solid(100, 200, 5))],
            size,
        );
        assert_eq!(picture.dimensions(), (200, 100));
        assert_eq!(picture.get_pixel(0, 99)[0], 5);
        assert_eq!(picture.get_pixel(199, 49)[0], 9);
        assert_eq!(picture.get_pixel(199, 99)[3], 0);

        let mut desktop = solid(100, 200, 0);
        assert!(nothing_shown(&[
            (0, desktop.clone()),
            (100, solid(300, 100, 0))
        ]));
        desktop
            .enumerate_pixels_mut()
            .for_each(|(x, _, pixel)| pixel.0[1] = x as u8);
        assert!(!nothing_shown(&[(0, desktop), (100, solid(300, 100, 0))]));
    }

    #[test]
    fn a_flat_frame_is_not_evidence() {
        let mut frame = RgbaImage::new(200, 100);
        assert!(blank(&frame));
        frame
            .enumerate_pixels_mut()
            .for_each(|(x, _, pixel)| pixel.0[0] = x as u8);
        assert!(!blank(&frame));
    }

    #[test]
    fn rejects_invalid_dimensions() {
        for width in [0, -1, 3841] {
            let paper = json!({"proctoring":{"screenshots":{
                "maxWidth":width,"maxHeight":360,"triggers":["QuestionSubmission"]
            }}});
            assert!(Policy::from_paper(&paper).is_err());
        }
    }

    #[test]
    fn rejects_intervals_that_would_flood_or_never_fire() {
        for (field, seconds, valid) in [
            ("intervalSeconds", 29, false),
            ("intervalSeconds", 30, true),
            ("intervalSeconds", 3600, true),
            ("intervalSeconds", 3601, false),
            ("awaySeconds", 4, false),
            ("awaySeconds", 5, true),
            ("awaySeconds", 600, true),
            ("awaySeconds", 601, false),
        ] {
            let mut paper = json!({"proctoring":{"screenshots":{
                "maxWidth":640,"maxHeight":360,"triggers":["Interval"]
            }}});
            paper["proctoring"]["screenshots"][field] = seconds.into();
            assert_eq!(
                Policy::from_paper(&paper).is_ok(),
                valid,
                "{field} {seconds}"
            );
        }
    }
}
