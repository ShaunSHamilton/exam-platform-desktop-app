# Exam Platform Desktop App (dApp)

Candidates take freeCodeCamp exams in this Tauri app. It belongs to [freeCodeCamp/exam-platform](https://github.com/freeCodeCamp/exam-platform), usually checked out alongside this repo at `../exam-platform/`. These are separate Git repositories. Check both working trees when changing their shared contract.

## Where to work

- `frontend/`: React UI and TanStack Router. Edit `frontend/routes/`, not generated `frontend/routeTree.gen.ts`. `frontend/attempt.tsx` connects the UI to native commands.
- `backend/src/main.rs`: Tauri setup, cold and warm deep links, single-instance handling, and shutdown. `backend/src/attempt.rs`: link validation, API requests, and in-memory session state.
- `runtime/`: environment, tracing, Sentry, and exit codes.
- For launch changes, check `../exam-platform/apps/web-app/src/utils/exams.ts`. The Web App (wApp) handles sign-in, registration, and launching dApp.
- For API or lifecycle changes, check `../exam-platform/apps/auth-api/src/routes/attempts.rs` and `../exam-platform/databases/examiner/src/aapi/attempts.rs`. The Auth API (aAPI) owns attempt state and expiry. It is the only service dApp calls for exam data. Keep database access in the platform repo.

## Attempt contract

- Without a launch code, show only the button to open wApp. Handle `fcc-exam-platform://` links both at startup and while running.
- Validate the link host against the build configuration. Send the one-time code only to the configured aAPI origin. Keep the attempt-scoped bearer token in Rust memory, out of React, persistent storage, logs, and screenshots.
- Redemption leaves the attempt `REGISTERED` and returns a connection token lasting 20 minutes. Only **Start Exam Attempt** moves it to `IN_PROGRESS`, revokes the connection token, reveals the first question, and returns a separate exam token lasting exam duration plus 5 minutes. Replace the token and expiry timer on start; neither session's time carries into the other.
- Require the latest release for the build environment on open, before redeeming a launch code, and before **Start Exam Attempt**. A found update or failed check blocks the app until it is installed or a retry succeeds. `backend/src/update.rs` checks R2 `<env>/latest.json`, then the newest `<env>/` GitHub release. Development skips the check.
- **Submit Exam** marks the attempt `SUBMITTED`, revokes the desktop session, and returns to the browser button. Quitting with a live session marks the attempt `INCOMPLETE`. Shutdown must never overwrite a submission.

## Development and verification

- Use Bun and Cargo. See [README.md](README.md) for prerequisites, setup, and release signing. Use `ENVIRONMENT=development` for local builds and checks. `backend/build.rs` defaults to production and reads process variables before `.env`. Rebuild after changing origins. Development uses `127.0.0.1`, staging uses `.dev`, production uses `.org`.
- For end-to-end testing, run `bun run dev seed cdb` then `bun run dev wapp` in `../exam-platform/`. In this repo run `bun install --frozen-lockfile` then `bun run tauri:dev`. Vite alone cannot test native commands or protocol handling.
- Open `http://127.0.0.1:13003` in a browser on the same OS as dApp. A Windows browser does not use WSL's Linux protocol registration. Test cold launch, warm launch, submission, and quit on a separate attempt. Verify status in wApp. Retain any screenshots outside Git and report their paths.
- Before handing off code changes, run `bun run check`, `cargo fmt --all --check`, `cargo clippy --workspace --all-targets --locked`, and `cargo test --workspace --locked`. Keep Rust `tauri` and `@tauri-apps/api` on matching major/minor versions.
- Leave code comments to human authors.
