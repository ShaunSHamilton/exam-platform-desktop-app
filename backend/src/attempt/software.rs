use std::{
    collections::BTreeSet,
    sync::{Mutex, PoisonError},
};

use serde::{Deserialize, Serialize};
use sysinfo::{Process, ProcessRefreshKind, ProcessesToUpdate, Product, System, UpdateKind};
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

/// Calls in a browser have no process of their own, only a page title.
fn browser_call(title: &str) -> Option<&'static str> {
    let title = title.trim();
    if ["Meet - ", "Meet – ", "Meet: "]
        .iter()
        .any(|start| title.starts_with(start))
        || title.contains("meet.google.com")
    {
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
    pub fn hidden_windows() -> Vec<u32> {
        let mut found = Vec::new();
        let _ = unsafe { EnumWindows(Some(visit), LPARAM(&raw mut found as isize)) };
        found.retain(|pid| *pid != std::process::id());
        found
    }
}

#[cfg(not(windows))]
mod session {
    pub fn remote() -> bool {
        cfg!(target_os = "linux") && std::env::var_os("XRDP_SESSION").is_some()
    }

    pub fn hidden_windows() -> Vec<u32> {
        Vec::new()
    }
}

fn scan(policy: &Policy) -> BTreeSet<Found> {
    static SYSTEM: Mutex<Option<System>> = Mutex::new(None);
    let watches = |category| policy.watch.contains(&category);
    let mut found = BTreeSet::new();
    let mut add = |category, app: &str| {
        found.insert(Found {
            category,
            app: app.to_owned(),
        });
    };

    let mut system = SYSTEM.lock().unwrap_or_else(PoisonError::into_inner);
    if system.is_none() {
        *system = System::new().ok();
    }
    if let Some(system) = &mut *system {
        system.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing()
                .without_tasks()
                .with_exe(UpdateKind::OnlyIfNotSet),
        );
        let extra: Vec<_> = policy.apps.iter().map(|app| app.trim()).collect();
        for process in system.processes().values() {
            let name = executable(process);
            for (category, app) in known(&name).filter(|(category, _)| watches(*category)) {
                add(category, app);
            }
            for app in &extra {
                if app.to_lowercase() == name {
                    add(Category::Other, app);
                }
            }
        }
        if watches(Category::HiddenWindow) {
            for pid in session::hidden_windows() {
                let process = system.process(sysinfo::Pid::from_u32(pid));
                add(
                    Category::HiddenWindow,
                    &process.map_or_else(|| "Unknown".into(), executable),
                );
            }
        }
    }
    drop(system);

    if watches(Meeting) {
        for window in xcap::Window::all().unwrap_or_default() {
            if window.pid().is_ok_and(|pid| pid != std::process::id())
                && let Some(app) = window.title().ok().as_deref().and_then(browser_call)
            {
                add(Meeting, app);
            }
        }
    }
    if watches(Category::VirtualMachine)
        && let Some(machine) = virtual_machine(
            &Product::vendor_name().unwrap_or_default(),
            &Product::name().unwrap_or_default(),
        )
    {
        add(Category::VirtualMachine, &machine);
    }
    if watches(Category::RemoteSession) && session::remote() {
        add(Category::RemoteSession, "Remote desktop session");
    }
    found
}

pub(super) async fn running(policy: Policy) -> Result<BTreeSet<Found>, ()> {
    tauri::async_runtime::spawn_blocking(move || scan(&policy))
        .await
        .map_err(|_| ())
}

#[tauri::command]
pub async fn check_software(desktop: State<'_, Desktop>) -> Result<BTreeSet<Found>, ()> {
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
        assert_eq!(
            browser_call("Meet - abc-defg-hij - Google Chrome"),
            Some("Google Meet")
        );
        assert_eq!(browser_call("Meet – Weekly sync"), Some("Google Meet"));
        assert_eq!(
            browser_call("Chat | Microsoft Teams - Edge"),
            Some("Microsoft Teams")
        );
        for title in [
            "",
            "Meeting notes",
            "How to use Google Meet",
            "Zoom in and out",
        ] {
            assert_eq!(browser_call(title), None, "{title}");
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
        let found: Vec<_> = scan(&policy).into_iter().collect();
        assert_eq!(
            found,
            [Found {
                category: Category::Other,
                app: own
            }]
        );
    }
}
