use std::time::Instant;

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
#[cfg(not(target_os = "linux"))]
use tauri_plugin_opener::OpenerExt;

use super::{Desktop, View};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Displays {
    count: usize,
    /// At least two of them show the same picture.
    mirrored: bool,
    /// Whether every display without the exam is covered. Only set when the exam asks for it.
    #[serde(skip_serializing_if = "Option::is_none")]
    covered: Option<bool>,
}

/// Counts connected displays and mirrors. The window system lists mirrored displays as one.
#[cfg(windows)]
fn connected() -> Option<(usize, bool)> {
    use windows::Win32::{Devices::Display::*, Foundation::ERROR_SUCCESS};
    // The layout can change between the two calls.
    for _ in 0..3 {
        let (mut paths, mut modes) = (0, 0);
        let sized =
            unsafe { GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut paths, &mut modes) };
        if sized != ERROR_SUCCESS {
            return None;
        }
        let mut path = vec![DISPLAYCONFIG_PATH_INFO::default(); paths as usize];
        let mut mode = vec![DISPLAYCONFIG_MODE_INFO::default(); modes as usize];
        let queried = unsafe {
            QueryDisplayConfig(
                QDC_ONLY_ACTIVE_PATHS,
                &mut paths,
                path.as_mut_ptr(),
                &mut modes,
                mode.as_mut_ptr(),
                None,
            )
        };
        if queried == ERROR_SUCCESS {
            let sources: std::collections::HashSet<_> = path[..paths as usize]
                .iter()
                .map(|path| {
                    let source = &path.sourceInfo;
                    (
                        source.adapterId.HighPart,
                        source.adapterId.LowPart,
                        source.id,
                    )
                })
                .collect();
            return Some((paths as usize, sources.len() < paths as usize));
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn connected() -> Option<(usize, bool)> {
    type List = unsafe extern "C" fn(u32, *mut u32, *mut u32) -> i32;
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGGetOnlineDisplayList(max: u32, displays: *mut u32, count: *mut u32) -> i32;
        fn CGGetActiveDisplayList(max: u32, displays: *mut u32, count: *mut u32) -> i32;
    }
    let count = |list: List| {
        let mut count = 0;
        (unsafe { list(0, std::ptr::null_mut(), &mut count) } == 0).then_some(count as usize)
    };
    let online = count(CGGetOnlineDisplayList)?;
    Some((online, count(CGGetActiveDisplayList)? < online))
}

#[cfg(target_os = "linux")]
fn connected() -> Option<(usize, bool)> {
    None
}

#[tauri::command]
pub async fn check_displays(
    app: AppHandle,
    desktop: State<'_, Desktop>,
) -> Result<Displays, String> {
    let window = app.get_webview_window("main").ok_or("no exam window")?;
    let monitors = window.available_monitors().map_err(|err| err.to_string())?;
    let mirrors = monitors.iter().enumerate().any(|(i, monitor)| {
        let same = |other: &tauri::Monitor| other.position() == monitor.position();
        monitors[..i].iter().any(same)
    });
    let (count, mirrored) = connected().unwrap_or_default();
    let mut attempt = desktop.attempt.lock().await;
    let sitting = matches!(attempt.view, View::Exam { deadline, .. } if deadline > Instant::now());
    let covered = if sitting && attempt.proctoring.cover_displays() {
        let covered = attempt.covers.sync(&app, &window);
        if let Err(err) = &covered {
            tracing::warn!(target: "proctoring", %err, "could not cover a display");
        }
        Some(covered.unwrap_or(false))
    } else {
        None
    };
    Ok(Displays {
        count: count.max(monitors.len()),
        mirrored: mirrored || mirrors,
        covered,
    })
}

#[tauri::command]
pub fn display_settings(_app: AppHandle) -> Result<(), ()> {
    #[cfg(windows)]
    let url = "ms-settings:display";
    #[cfg(target_os = "macos")]
    let url = "x-apple.systempreferences:com.apple.Displays-Settings.extension";
    #[cfg(not(target_os = "linux"))]
    return _app.opener().open_url(url, None::<&str>).map_err(|_| ());
    #[cfg(target_os = "linux")]
    {
        for (tool, args) in [
            ("gnome-control-center", &["display"][..]),
            ("systemsettings", &["kcm_kscreen"]),
            ("xfce4-display-settings", &[]),
        ] {
            if std::process::Command::new(tool).args(args).spawn().is_ok() {
                return Ok(());
            }
        }
        Err(())
    }
}

#[cfg(windows)]
mod windows_display {
    use tauri::{State, Window};
    use windows::{
        Win32::Graphics::Gdi::{
            ChangeDisplaySettingsExW, DEVMODEW, DISP_CHANGE_SUCCESSFUL, DM_PELSHEIGHT,
            DM_PELSWIDTH, DM_POSITION, ENUM_CURRENT_SETTINGS, EnumDisplaySettingsW,
        },
        core::HSTRING,
    };

    use crate::attempt::{Desktop, View};

    pub struct Disabled {
        name: HSTRING,
        original: DEVMODEW,
    }

    fn apply(name: &HSTRING, mode: &DEVMODEW) -> Result<(), ()> {
        let result =
            unsafe { ChangeDisplaySettingsExW(name, Some(mode), None, Default::default(), None) };
        (result == DISP_CHANGE_SUCCESSFUL).then_some(()).ok_or(())
    }

    impl Drop for Disabled {
        fn drop(&mut self) {
            if apply(&self.name, &self.original).is_err() {
                tracing::warn!("Could not restore the secondary display");
            }
        }
    }

    fn can_disable(name: &str, primary: &str, current: &str, active: &[&str]) -> bool {
        name != primary && name != current && active.contains(&primary) && active.contains(&name)
    }

    #[tauri::command]
    pub async fn disable_display(
        window: Window,
        desktop: State<'_, Desktop>,
        name: String,
    ) -> Result<(), ()> {
        let mut attempt = desktop.attempt.lock().await;
        if !matches!(attempt.view, View::Exam { deadline, .. } if deadline > std::time::Instant::now())
            || !attempt.proctoring.allow_disable()
            || attempt.disabled.is_some()
        {
            return Err(());
        }
        let primary = window.primary_monitor().map_err(|_| ())?.ok_or(())?;
        let current = window.current_monitor().map_err(|_| ())?.ok_or(())?;
        let displays = window.available_monitors().map_err(|_| ())?;
        let active: Vec<_> = displays
            .iter()
            .filter_map(|display| display.name().map(String::as_str))
            .collect();
        if !can_disable(
            &name,
            primary.name().ok_or(())?,
            current.name().ok_or(())?,
            &active,
        ) {
            return Err(());
        }
        let name = HSTRING::from(name);
        let mut original = DEVMODEW {
            dmSize: size_of::<DEVMODEW>() as u16,
            ..Default::default()
        };
        if !unsafe { EnumDisplaySettingsW(&name, ENUM_CURRENT_SETTINGS, &mut original) }.as_bool() {
            return Err(());
        }
        let detached = DEVMODEW {
            dmFields: DM_POSITION | DM_PELSWIDTH | DM_PELSHEIGHT,
            dmPelsWidth: 0,
            dmPelsHeight: 0,
            ..original
        };
        apply(&name, &detached)?;
        attempt.disabled = Some(Disabled { name, original });
        Ok(())
    }

    #[test]
    fn only_an_active_secondary_display_away_from_the_exam_can_be_disabled() {
        let active = ["primary", "exam", "secondary"];
        for name in ["primary", "exam", "missing"] {
            assert!(!can_disable(name, "primary", "exam", &active));
        }
        assert!(!can_disable("secondary", "primary", "exam", &["secondary"]));
        assert!(can_disable("secondary", "primary", "exam", &active));
    }
}

#[cfg(windows)]
pub use windows_display::*;
