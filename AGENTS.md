# Exam Platform Desktop App (dApp)

Candidates take freeCodeCamp exams in this Tauri app. It belongs to [freeCodeCamp/exam-platform](https://github.com/freeCodeCamp/exam-platform), usually checked out alongside this repo at `../exam-platform/`. These are separate Git repositories. Check both working trees when changing their shared contract.

## Where to work

- `frontend/`: React UI and TanStack Router. Edit `frontend/routes/`, not generated `frontend/routeTree.gen.ts`. `frontend/attempt.tsx` connects the UI to native commands.
- `backend/src/main.rs`: Tauri setup, cold and warm deep links, single-instance handling, and shutdown. `backend/src/attempt.rs`: link validation, API requests, and in-memory session state.
- `runtime/`: environment, tracing, Sentry, and exit codes.
- `frontend/exam/proctoring/` and `backend/src/attempt/proctoring.rs`: exam monitoring. `docs/proctoring.md` lists the settings and events that the exam API and dApp share. Update it with every change to them.

## Testing the desktop app end to end (Windows)

You can drive the real app from a script without a window appearing on the user's screen or a browser opening a protocol link. The method:

1. Run the platform dev stack and mint launch links with a script instead of wApp.
2. Run dApp on a separate, invisible Win32 desktop with the WebView2 DevTools protocol (CDP) on.
3. Deliver links as command-line arguments, the same way Windows does for a protocol launch.
4. Drive the UI with Playwright over CDP and check attempt status in the Examiner Database (eDb).

### 1. Start the platform

`mint-link.mjs` signs in a candidate, registers for the first seeded exam, and prints a link. A launch code expires after 1 minute, so mint it right before each launch. Use a new email per scenario so each gets its own attempt.

```js
// mint-link.mjs <email> - prints a fcc-exam-platform:// link valid for 1 minute
const api = "http://127.0.0.1:13001/api/v1";
const login = await fetch(`${api}/auth/dev/session`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: "dApp E2E", email: process.argv[2] }),
});
if (!login.ok) throw new Error(`login ${login.status}`);
const cookie = login.headers
  .getSetCookie()
  .map((c) => c.split(";")[0])
  .join("; ");
const call = async (method, path) => {
  const res = await fetch(api + path, { method, headers: { cookie } });
  if (!res.ok)
    throw new Error(`${method} ${path} ${res.status} ${await res.text()}`);
  return res.json();
};
const { items: [exam] } = await call("GET", "/exams");
const attemptId =
  exam.attemptId ??
  (await call("PUT", `/exams/${encodeURIComponent(exam.id)}/registration`)).attemptId;
const { code } = await call("POST", `/attempts/${attemptId}/launch-codes`);
console.log(`fcc-exam-platform://127.0.0.1/connect?code=${code}`);
```

### 2. Launch dApp on a hidden desktop

`CreateDesktop` makes a desktop the user never sees. Processes started on it inherit it, so their windows open there. Calling it again with the same name opens the existing desktop. `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` exposes CDP.

```powershell
# launch-hidden.ps1 - prints the PID of the launched process
param([string]$Command, [string]$WorkDir, [string]$DesktopName = "examenvtest")
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class HiddenDesktop {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct STARTUPINFO { public int cb; public string lpReserved, lpDesktop, lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError; }
  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern IntPtr CreateDesktop(string n, IntPtr d, IntPtr m, int f, uint a, IntPtr s);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CreateProcess(string a, string c, IntPtr pa, IntPtr ta, bool i, uint f,
    IntPtr e, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  public static int Launch(string desktop, string cmd, string cwd) {
    if (CreateDesktop(desktop, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000u, IntPtr.Zero) == IntPtr.Zero)
      throw new Exception("CreateDesktop failed " + Marshal.GetLastWin32Error());
    var si = new STARTUPINFO(); si.cb = Marshal.SizeOf(si); si.lpDesktop = "WinSta0\\" + desktop;
    PROCESS_INFORMATION pi;
    if (!CreateProcess(null, cmd, IntPtr.Zero, IntPtr.Zero, false, 0x08000000u, IntPtr.Zero, cwd, ref si, out pi))
      throw new Exception("CreateProcess failed " + Marshal.GetLastWin32Error());
    return pi.dwProcessId;
  }
}
"@
[HiddenDesktop]::Launch($DesktopName, $Command, $WorkDir)
```

Build and start dApp once with `tauri dev`. Keep the PID it prints to clean up later.

```powershell
.\launch-hidden.ps1 -WorkDir $PWD -Command 'cmd.exe /c set WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333&& bun --bun run tauri:dev > tauri.log 2>&1'
```

- The app is ready when `http://127.0.0.1:9333/json/list` lists the page `http://localhost:1420/`.
- A first Rust build can take about 10 minutes; rebuilds are much faster. `tauri:dev` bakes the dev identifier from `backend/tauri.dev.conf.json` into `target\debug\desktop-app.exe`, so later steps can start that binary directly.
- Vite hot-reloads frontend changes. You can switch the frontend files between two versions (e.g. `git checkout <ref> -- <files>`) and run the same script against both without rebuilding Rust. Do not switch branches if `backend/` differs between them, or `tauri dev` will rebuild Rust.
- `tauri dev` registers `fcc-exam-platform://` to the debug binary. Do not open links with `start` or a browser; the app would open on the user's desktop. Pass them as arguments instead.

### 3. Run the scenarios

Without a link the app shows **Open Exam Platform in Browser**. Do not click it during automated tests; it opens a browser on the user's desktop.

- **Warm launch**: with dApp running, mint a link and start a second instance with it. The single-instance plugin forwards the link to the running app and the second process exits. Expect **Start Exam Attempt**.

  ```powershell
  $link = bun mint-link.mjs "dapp-e2e-warm-$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())@example.com"
  .\launch-hidden.ps1 -WorkDir $PWD -Command "target\debug\desktop-app.exe `"$link`""
  ```

- **Start and submit**: click **Start Exam Attempt**, expect a question and **Submit Exam**, click it, expect **Open Exam Platform in Browser**. eDb status: `SUBMITTED`.
- **Quit**: close the app gracefully so the `RunEvent::Exit` handler calls aAPI. Post `WM_CLOSE` to the `Tauri Window` class only, with `close-hidden.ps1` below. After **Start Exam Attempt**, expect **Are you sure you want to exit?**. Click **Cancel** or press Escape and verify the attempt stays `IN_PROGRESS`. Post `WM_CLOSE` again and click **Exit exam**; expect `INCOMPLETE`. Outside an active exam, the window closes without confirmation. Quitting also ends `tauri dev` and its Vite server. These do not work:
  - `taskkill` without `/F`, even when run on the hidden desktop, leaves the window open.
  - `WM_CLOSE` to every top-level window of the process also hits `Tao Thread Event Target` and the single-instance window. The window closes, but the event loop stalls, `RunEvent::Exit` never fires, and the process stays alive with the attempt `IN_PROGRESS`.
  - `taskkill /F` skips shutdown and leaves the attempt live.

  ```powershell
  # close-hidden.ps1 - posts WM_CLOSE to the Tauri windows of a process on a hidden desktop
  param([int]$ProcessId, [string]$DesktopName = "examenvtest")
  Add-Type -TypeDefinition @"
  using System; using System.Text; using System.Runtime.InteropServices;
  public static class HiddenClose {
    delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr OpenDesktop(string n, int f, bool i, uint a);
    [DllImport("user32.dll")] static extern bool EnumDesktopWindows(IntPtr d, EnumProc p, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
    public static int Close(string desktop, int target) {
      var d = OpenDesktop(desktop, 0, false, 0x0040u);
      if (d == IntPtr.Zero) throw new Exception("OpenDesktop failed " + Marshal.GetLastWin32Error());
      int posted = 0;
      EnumDesktopWindows(d, (h, l) => {
        int pid; GetWindowThreadProcessId(h, out pid);
        var c = new StringBuilder(64); GetClassName(h, c, 64);
        if (pid == target && c.ToString() == "Tauri Window" && PostMessage(h, 0x0010u, IntPtr.Zero, IntPtr.Zero)) posted++;
        return true;
      }, IntPtr.Zero);
      return posted;
    }
  }
  "@
  [HiddenClose]::Close($DesktopName, $ProcessId)
  ```

  ```powershell
  .\close-hidden.ps1 -ProcessId (Get-Process desktop-app).Id   # prints 1
  ```

- **Cold launch**: start Vite with `bun run dev` (no window, port 1420), mint a link, then start the built binary with it. Expect **Start Exam Attempt**. Rebuild through `tauri:dev` first if Rust changed; a build can outlast the 1-minute code.

  ```powershell
  .\launch-hidden.ps1 -WorkDir $PWD -Command "cmd.exe /c set WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333&& target\debug\desktop-app.exe `"$link`""
  ```

### 4. Drive it with Playwright over CDP

Install `playwright-core` in a scratch directory outside this repo, not as a dependency here.

```js
import { chromium } from "playwright-core";
const browser = await chromium.connectOverCDP("http://127.0.0.1:9333");
const page = browser.contexts()[0].pages()[0];
await page.getByRole("button", { name: "Start Exam Attempt" }).click();
await page.getByRole("button", { name: "Submit Exam" }).click();
await page
  .getByRole("button", { name: "Open Exam Platform in Browser" })
  .waitFor();
process.exit(0); // only ends the CDP connection; the app keeps running
```

- Tauri IPC and Rust `reqwest` calls to aAPI do not appear as network traffic in CDP. Assert on what the UI shows instead, and check eDb for what aAPI stored.
- To get page screenshots, use `page.screenshot()`. A desktop capture would not show the hidden desktop. Never capture a page showing a token.
- To catch races, sample the UI repeatedly (for example every 50 ms for a few seconds) and record each distinct state. A single assertion after a wait can miss a stale render that an `attempt-changed` event later replaces.
- Run the same script against the old code and the fixed code. This shows the bug reproduces before the fix and is gone after it.

### 5. Clean up

- Stop only the processes you launched: `taskkill /T /F /PID <pid>` for the `tauri dev` tree, plus any `desktop-app.exe` or Vite process you started yourself. Stop them after the quit scenario, not instead of it.

## Testing proctoring

- Never use the real camera, microphone, or screen of the user. Replace `MediaDevices.prototype.getUserMedia` in the page and return a canvas stream or a `MediaStreamAudioDestinationNode`. Patch the prototype: WebKit drops patches on `navigator.mediaDevices`.
- Windows cannot take screenshots of a hidden desktop, so `Screenshots` is reported as not working there. Test pictures, displays, and covers on Linux.
- On Linux, run a packaged debug build (`bun run tauri build --debug --no-bundle --config backend/tauri.dev.conf.json`) in a container with `Xorg` and its dummy driver for two displays, `openbox`, and `tauri-driver`. Give the container `--shm-size=1g`.
- `tauri-driver` sessions grant the camera and microphone by themselves. Test `backend/src/permission.rs` without it, for example with `xdotool`.
- Recording answers on Linux needs the GStreamer `bad` plugins (`transcodebin`).
