use std::{
    collections::BTreeSet,
    sync::{Mutex, PoisonError},
};

use serde::{Deserialize, Serialize};
use sysinfo::{Pid, Process, ProcessRefreshKind, ProcessesToUpdate, Product, System, UpdateKind};
use tauri::State;

use super::{Desktop, View};

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
pub(super) enum Category {
    /// Video calls and their screen sharing.
    Meeting,
    Chat,
    /// Screen recording and streaming.
    Recording,
    /// Lets another person see or control this computer.
    RemoteControl,
    Assistant,
    /// Windows that hide themselves from screenshots.
    HiddenWindow,
    /// The exam runs in a virtual machine.
    VirtualMachine,
    /// The exam runs in a remote desktop session.
    RemoteSession,
    /// Apps the exam lists by itself.
    Other,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Policy {
    watch: Vec<Category>,
    /// More executable names to look for, without a path or `.exe`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    apps: Vec<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub must_close: bool,
}

impl Policy {
    pub fn valid(&self) -> bool {
        self.apps.len() <= 100
            && self
                .apps
                .iter()
                .all(|app| !app.trim().is_empty() && app.len() <= 100)
    }
}

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize)]
pub struct Found {
    category: Category,
    app: String,
}

/// Category, display name, and executable names on any system in lower case without `.exe`.
type Rule = (Category, &'static str, &'static [&'static str]);

use Category::{Assistant, Chat, Meeting, Recording, RemoteControl};
const RULES: &[Rule] = &[
    (Meeting, "Zoom", &["zoom", "zoom.us", "zoomwebviewhost"]),
    (
        Meeting,
        "Microsoft Teams",
        &[
            "ms-teams",
            "teams",
            "msteams",
            "microsoft teams",
            "teams-for-linux",
        ],
    ),
    (
        Meeting,
        "Webex",
        &[
            "webex",
            "webexmta",
            "ciscocollabhost",
            "atmgr",
            "cisco webex meetings",
        ],
    ),
    (Meeting, "Skype", &["skype", "skypeforlinux"]),
    (
        Meeting,
        "GoTo",
        &["goto", "g2mlauncher", "g2mcomm", "gotomeeting"],
    ),
    (Meeting, "FaceTime", &["facetime"]),
    (Meeting, "Jitsi Meet", &["jitsi meet", "jitsi-meet"]),
    (Chat, "Discord", &["discord", "discordptb", "discordcanary"]),
    (Chat, "Slack", &["slack"]),
    (Chat, "Telegram", &["telegram", "telegram-desktop"]),
    (Chat, "WhatsApp", &["whatsapp", "whatsapp.root"]),
    (Chat, "Signal", &["signal", "signal-desktop"]),
    (
        Recording,
        "OBS Studio",
        &["obs64", "obs32", "obs", "obs studio"],
    ),
    (
        Recording,
        "Streamlabs",
        &["streamlabs", "streamlabs desktop", "streamlabs obs"],
    ),
    (Recording, "XSplit", &["xsplit.core", "xsplit broadcaster"]),
    (Recording, "Loom", &["loom"]),
    (
        Recording,
        "Camtasia",
        &["camtasia", "camtasiastudio", "camrecorder"],
    ),
    (Recording, "Bandicam", &["bdcam"]),
    (Recording, "ShareX", &["sharex"]),
    (
        Recording,
        "Snagit",
        &["snagit", "snagit32", "snagitcapture"],
    ),
    (Recording, "ScreenToGif", &["screentogif"]),
    (Recording, "SimpleScreenRecorder", &["simplescreenrecorder"]),
    (
        RemoteControl,
        "TeamViewer",
        &["teamviewer", "teamviewer_desktop"],
    ),
    (RemoteControl, "AnyDesk", &["anydesk"]),
    (RemoteControl, "RustDesk", &["rustdesk"]),
    (
        RemoteControl,
        "Chrome Remote Desktop",
        &[
            "remoting_host",
            "remoting_desktop",
            "chrome-remote-desktop-host",
        ],
    ),
    (RemoteControl, "Parsec", &["parsec", "parsecd"]),
    (RemoteControl, "Quick Assist", &["quickassist"]),
    (
        RemoteControl,
        "Remote Desktop",
        &["mstsc", "windows app", "remmina"],
    ),
    (
        RemoteControl,
        "Splashtop",
        &["strwinclt", "srserver", "splashtop streamer"],
    ),
    (RemoteControl, "UltraViewer", &["ultraviewer_desktop"]),
    (
        RemoteControl,
        "ScreenConnect",
        &["screenconnect.windowsclient"],
    ),
    (RemoteControl, "Sunshine", &["sunshine"]),
    (
        RemoteControl,
        "VNC",
        &[
            "vncviewer",
            "winvnc",
            "tvnviewer",
            "x11vnc",
            "vncserver",
            "vncserver-x11",
        ],
    ),
    (Assistant, "ChatGPT", &["chatgpt"]),
    (Assistant, "Claude", &["claude"]),
    (Assistant, "Copilot", &["copilot", "m365copilot"]),
    (Assistant, "Perplexity", &["perplexity"]),
    (Assistant, "Cluely", &["cluely"]),
    (
        Assistant,
        "Interview Coder",
        &["interview-coder", "interview coder"],
    ),
    (Assistant, "LM Studio", &["lm studio", "lm-studio"]),
    (Assistant, "Ollama", &["ollama", "ollama app"]),
];

const BROWSERS: &[&str] = &[
    "chrome",
    "google chrome",
    "google-chrome",
    "chromium",
    "chromium-browser",
    "msedge",
    "microsoft edge",
    "microsoft-edge",
    "firefox",
    "firefox-bin",
    "librewolf",
    "zen",
    "brave",
    "brave browser",
    "brave-browser",
    "opera",
    "opera internet browser",
    "org.mozilla.firefox",
    "firefox_firefox",
    "vivaldi",
    "vivaldi-bin",
    "arc",
    "safari",
    "duckduckgo",
];

/// Calls in a browser have no process of their own, only a page title.
fn browser_call(executable: &str, title: &str) -> Option<&'static str> {
    // Documents and search results can carry the name of a meeting too.
    let document = [
        "- Google Docs",
        "- Google Sheets",
        "- Google Slides",
        "- Google Search",
    ];
    if !BROWSERS.contains(&executable) || document.iter().any(|site| title.contains(site)) {
        return None;
    }
    let title = title.trim();
    if title.starts_with("Meet - ") || title.starts_with("Meet – ") {
        return Some("Google Meet");
    }
    [
        ("| Microsoft Teams", "Microsoft Teams"),
        ("| Jitsi Meet", "Jitsi Meet"),
        ("- Zoom Workplace", "Zoom"),
    ]
    .iter()
    .find_map(|(part, app)| title.contains(part).then_some(*app))
}

fn known(executable: &str) -> impl Iterator<Item = (Category, &'static str)> {
    RULES
        .iter()
        .filter(move |(_, _, names)| names.contains(&executable))
        .map(|(category, app, _)| (*category, *app))
}

/// Linux cuts process names after 15 characters, so the path is better when it can be read.
fn executable(process: &Process) -> String {
    let path = process.exe().and_then(|path| path.file_name());
    let name = path.unwrap_or(process.name()).to_string_lossy();
    let name = name.trim_end_matches(" (deleted)").to_lowercase();
    name.strip_suffix(".exe").unwrap_or(&name).to_owned()
}

const MACHINES: [&str; 9] = [
    "vmware",
    "virtualbox",
    "innotek",
    "qemu",
    "kvm",
    "parallels",
    "bochs",
    "xen",
    "virtual machine",
];

/// The firmware names the maker of the computer. A hypervisor bit would also be set on ordinary
/// Windows computers that use virtualization for their own security.
fn virtual_machine(vendor: &str, product: &str) -> Option<String> {
    let name = format!("{vendor} {product}").trim().to_owned();
    let lower = name.to_lowercase();
    let found = MACHINES.iter().any(|machine| {
        // Whole words, so that a product like "Xenia" is not mistaken for Xen.
        lower.match_indices(machine).any(|(at, _)| {
            let bounded = |c: Option<char>| c.is_none_or(|c| !c.is_alphanumeric());
            bounded(lower[..at].chars().next_back())
                && (machine.len() > 4 || bounded(lower[at + machine.len()..].chars().next()))
        })
    });
    found.then(|| name.chars().take(100).collect())
}

#[cfg(windows)]
mod session {
    use windows::{
        Win32::{
            Foundation::{HWND, LPARAM, RECT},
            UI::WindowsAndMessaging::{
                EnumWindows, GetSystemMetrics, GetWindowDisplayAffinity, GetWindowRect,
                GetWindowThreadProcessId, IsWindowVisible, SM_REMOTESESSION,
            },
        },
        core::BOOL,
    };

    pub fn remote() -> bool {
        unsafe { GetSystemMetrics(SM_REMOTESESSION) != 0 }
    }

    unsafe extern "system" fn visit(window: HWND, found: LPARAM) -> BOOL {
        let found = unsafe { &mut *(found.0 as *mut Vec<u32>) };
        let (mut affinity, mut area, mut pid) = (0, RECT::default(), 0);
        unsafe {
            if IsWindowVisible(window).as_bool()
                && GetWindowDisplayAffinity(window, &mut affinity).is_ok()
                && affinity != 0
                && GetWindowRect(window, &mut area).is_ok()
                && area.right > area.left
                && area.bottom > area.top
            {
                GetWindowThreadProcessId(window, Some(&mut pid));
                found.push(pid);
            }
        }
        true.into()
    }

    /// Processes with a visible window that is left out of screenshots.
    pub fn hidden_windows() -> Option<Vec<u32>> {
        let mut found = Vec::new();
        unsafe { EnumWindows(Some(visit), LPARAM(&raw mut found as isize)) }.ok()?;
        found.retain(|pid| *pid != std::process::id());
        Some(found)
    }
}

#[cfg(not(windows))]
mod session {
    pub fn remote() -> bool {
        cfg!(target_os = "linux") && std::env::var_os("XRDP_SESSION").is_some()
    }

    /// Linux has no such windows. macOS does, and this app cannot find them yet.
    pub fn hidden_windows() -> Option<Vec<u32>> {
        cfg!(target_os = "linux").then(Vec::new)
    }
}

#[derive(Default, Serialize)]
pub struct Scan {
    pub(super) found: BTreeSet<Found>,
    /// What could not be looked for. Nothing is known about it.
    missing: BTreeSet<Category>,
}

/// Other people can be logged in too. What they run is not the candidate's. On Windows, an app that
/// the candidate starts as another user still runs in their own session.
fn same_person(process: &Process, own: &Process) -> bool {
    if cfg!(windows) {
        own.session_id().is_some() && process.session_id() == own.session_id()
    } else {
        own.user_id().is_some() && process.user_id() == own.user_id()
    }
}

/// Fails when processes cannot be read at all.
fn scan(policy: &Policy) -> Result<Scan, ()> {
    static SYSTEM: Mutex<Option<System>> = Mutex::new(None);
    let watches = |category| policy.watch.contains(&category);
    let (mut found, mut missing) = (BTreeSet::new(), BTreeSet::new());
    let mut add = |category, app: &str| {
        found.insert(Found {
            category,
            app: app.to_owned(),
        });
    };

    let mut system = SYSTEM.lock().unwrap_or_else(PoisonError::into_inner);
    let system = match &mut *system {
        Some(system) => system,
        empty => empty.insert(System::new().map_err(|_| ())?),
    };
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing()
            .without_tasks()
            // On Linux a process can become another program.
            .with_exe(UpdateKind::Always)
            .with_user(UpdateKind::OnlyIfNotSet),
    );
    let own = system
        .process(Pid::from_u32(std::process::id()))
        .ok_or(())?;
    for process in system.processes().values() {
        if !same_person(process, own) {
            continue;
        }
        let name = executable(process);
        for (category, app) in known(&name).filter(|(category, _)| watches(*category)) {
            add(category, app);
        }
        for app in policy.apps.iter().map(|app| app.trim()) {
            if app.to_lowercase() == name {
                add(Category::Other, app);
            }
        }
    }
    let name_of = |pid| {
        system
            .process(Pid::from_u32(pid))
            .map_or_else(|| "Unknown".into(), executable)
    };
    if watches(Category::HiddenWindow) {
        let hidden = session::hidden_windows();
        if hidden.is_none() {
            missing.insert(Category::HiddenWindow);
        }
        for pid in hidden.unwrap_or_default() {
            add(Category::HiddenWindow, &name_of(pid));
        }
    }
    if watches(Meeting) {
        let windows = xcap::Window::all();
        if let Err(err) = &windows {
            tracing::warn!(target: "proctoring", %err, "could not list windows");
            missing.insert(Meeting);
        }
        for window in windows.unwrap_or_default() {
            let Ok(title) = window.title() else { continue };
            // Sandboxed browsers on Linux give no process ID, or one that means nothing here.
            let names = [
                window.app_name().ok().map(|name| name.to_lowercase()),
                window.pid().ok().map(name_of),
            ];
            for app in names
                .iter()
                .flatten()
                .filter_map(|name| browser_call(name, &title))
            {
                add(Meeting, app);
            }
        }
    }
    if watches(Category::VirtualMachine) {
        match (Product::vendor_name(), Product::name()) {
            (Err(_), Err(_)) => {
                missing.insert(Category::VirtualMachine);
            }
            (vendor, product) => {
                if let Some(machine) =
                    virtual_machine(&vendor.unwrap_or_default(), &product.unwrap_or_default())
                {
                    add(Category::VirtualMachine, &machine);
                }
            }
        }
    }
    if watches(Category::RemoteSession) && session::remote() {
        add(Category::RemoteSession, "Remote desktop session");
    }
    Ok(Scan { found, missing })
}

pub(super) async fn running(policy: Policy) -> Result<Scan, ()> {
    tauri::async_runtime::spawn_blocking(move || scan(&policy))
        .await
        .map_err(|_| ())?
}

#[tauri::command]
pub async fn check_software(desktop: State<'_, Desktop>) -> Result<Scan, ()> {
    let policy = {
        let attempt = desktop.attempt.lock().await;
        match &attempt.view {
            View::Ready { proctoring }
            | View::Exam {
                disclosed: proctoring,
                ..
            } => proctoring.software.clone(),
            _ => None,
        }
    };
    running(policy.ok_or(())?).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules_are_written_the_way_they_are_compared() {
        for (_, app, names) in RULES {
            for name in *names {
                assert_eq!(*name, name.to_lowercase(), "{app}");
                assert!(!name.ends_with(".exe"), "{app}");
                assert_eq!(known(name).count(), 1, "{name}");
            }
        }
        assert_eq!(known("notepad").count(), 0);
        assert_eq!(known("obsidian").count(), 0);
    }

    #[test]
    fn browser_calls_are_found_by_title() {
        for (browser, title, app) in [
            (
                "chrome",
                "Meet - abc-defg-hij - Google Chrome",
                "Google Meet",
            ),
            (
                "firefox",
                "Meet – Weekly sync — Mozilla Firefox",
                "Google Meet",
            ),
            ("msedge", "Chat | Microsoft Teams - Edge", "Microsoft Teams"),
        ] {
            assert_eq!(browser_call(browser, title), Some(app));
            assert_eq!(browser_call("winword", title), None);
        }
        for title in [
            "",
            "Meeting notes",
            "Meet - Weekly sync - Google Docs - Google Chrome",
            "meet.google.com - Google Search",
            "How to use Google Meet",
            "Zoom in and out",
        ] {
            assert_eq!(browser_call("chrome", title), None, "{title}");
        }
    }

    #[test]
    fn firmware_names_reveal_virtual_machines() {
        for (vendor, product) in [
            ("VMware, Inc.", "VMware7,1"),
            ("innotek GmbH", "VirtualBox"),
            ("QEMU", "Standard PC (Q35 + ICH9, 2009)"),
            ("Microsoft Corporation", "Virtual Machine"),
            (
                "Parallels International GmbH.",
                "Parallels ARM Virtual Machine",
            ),
            ("Xen", "HVM domU"),
        ] {
            assert!(virtual_machine(vendor, product).is_some(), "{product}");
        }
        for (vendor, product) in [
            ("", ""),
            ("LENOVO", "20XW0026US"),
            ("Microsoft Corporation", "Surface Laptop"),
            ("Xenia Computers", "Workstation"),
            ("Apple Inc.", "Mac15,3"),
        ] {
            assert!(virtual_machine(vendor, product).is_none(), "{product}");
        }
    }

    #[test]
    fn a_running_process_is_found_by_the_name_the_exam_lists() {
        let own = std::env::current_exe().unwrap();
        let own = own.file_stem().unwrap().to_string_lossy().to_uppercase();
        let policy = Policy {
            watch: Vec::new(),
            apps: vec![format!(" {own} "), "no-such-app".into()],
            must_close: false,
        };
        assert!(policy.valid());
        let scan = scan(&policy).unwrap();
        assert!(scan.missing.is_empty());
        let found: Vec<_> = scan.found.into_iter().collect();
        assert_eq!(
            found,
            [Found {
                category: Category::Other,
                app: own
            }]
        );
    }
}
