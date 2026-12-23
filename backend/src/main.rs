// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::ExitCode;

use runtime::{Exit, Telemetry, telemetry::DEFAULT_TRACES_SAMPLE_RATE};
use tauri::Manager;
use tauri_plugin_deep_link::DeepLinkExt;

mod attempt;
#[cfg(target_os = "linux")]
mod permission;
mod update;

fn main() -> ExitCode {
    let telemetry = match env!("ENVIRONMENT").parse().and_then(|environment| {
        Telemetry::new(
            environment,
            Some(env!("SENTRY_DSN")),
            DEFAULT_TRACES_SAMPLE_RATE,
        )
    }) {
        Ok(telemetry) => telemetry,
        Err(err) => {
            eprintln!("{err}");
            return Exit::Config.into();
        }
    };
    let _sentry = runtime::telemetry::init(runtime::release!(), &telemetry);

    let builder = tauri::Builder::default();
    #[cfg(target_os = "linux")]
    let builder = builder.on_permission_request(permission::permission);

    let app = match builder
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            attempt::open_web_app,
            attempt::connect,
            attempt::view,
            attempt::start,
            attempt::exam_hidden,
            attempt::delivery::deliver,
            attempt::delivery::wait,
            attempt::link::connection,
            attempt::check_screenshots,
            attempt::protection_works,
            attempt::displays::check_displays,
            attempt::software::check_software,
            attempt::hearing::start_listening,
            attempt::hearing::hear,
            attempt::displays::display_settings,
            #[cfg(windows)]
            attempt::displays::disable_display,
            update::update_status,
            update::check_update,
            update::install_update
        ])
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                attempt::covers::close(window.app_handle());
            }
        })
        .setup(|app| {
            attempt::manage(app.handle())?;
            app.manage(update::Updates::new()?);
            app.manage(attempt::hearing::Ear::default());
            #[cfg(any(target_os = "linux", all(debug_assertions, windows)))]
            if let Err(err) = app.deep_link().register_all() {
                tracing::warn!(%err, "could not register desktop links");
            }
            let handle = app.handle().clone();
            app.deep_link()
                .on_open_url(move |event| attempt::open(&handle, event.urls()));
            match app.deep_link().get_current()? {
                Some(urls) if !urls.is_empty() => attempt::open(app.handle(), urls),
                _ => update::spawn_check(app.handle()),
            }
            Ok(())
        })
        .build(tauri::generate_context!())
    {
        Ok(app) => app,
        Err(err) => {
            tracing::error!(%err, "failed to build Tauri application");
            return Exit::Failure.into();
        }
    };

    // `run_return`, not `run`: `run` exits the process itself, skipping the Sentry guard's flush. Tauri's own exit code passes through.
    let code = app.run_return(|app, event| {
        if let tauri::RunEvent::Exit = event {
            tauri::async_runtime::block_on(app.state::<attempt::Desktop>().quit());
        }
    });
    ExitCode::from(u8::try_from(code).unwrap_or(Exit::Failure.code()))
}
