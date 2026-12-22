use tauri::AppHandle;
#[cfg(not(target_os = "linux"))]
use tauri_plugin_opener::OpenerExt;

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
