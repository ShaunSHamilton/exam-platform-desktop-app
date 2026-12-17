# Practice walkthrough (Windows)

Start a **dedicated development instance** on the hidden desktop in [AGENTS.md](../../AGENTS.md), built with `MOCK_DATA=true` and launched with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333 --mute-audio`. No platform stack or launch link is required. Leave it on **Open practice exam**. Never use a candidate session. Close the test app after the run.

From the repository in PowerShell, copy the script into a scratch directory with Playwright installed:

```powershell
$work = Join-Path $env:TEMP 'exam-practice-test'
New-Item -ItemType Directory -Force $work | Out-Null
Copy-Item tests/e2e/practice.mjs $work
Push-Location $work
bun add playwright-core
node practice.mjs
Pop-Location
```

The script checks all 68 questions at three widths, request counts, revisits, play limits, navigation during playback, microphone cancellation and denial, automatic and early stop, track release, interview resume, expiry during recording and navigation, failed saves, and submission. It uses a synthetic Web Audio stream in the page instead of the machine microphone. Use `bun test` for the service and save queue tests without WebView2.
