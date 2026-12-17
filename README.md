# Exam Platform Desktop App

The desktop app (dApp) candidates take freeCodeCamp exams on. It shows exam content to the candidate and observes the station. It is part of the Exam Platform.

|             |                                                                              |
| ----------- | ---------------------------------------------------------------------------- |
| `frontend/` | React, TanStack Query/Router, built by Vite (`index.html`, `vite.config.ts`) |
| `backend/`  | Tauri crate `desktop-app`                                                    |
| `runtime/`  | Crate for environment, tracing + Sentry, and exit codes                      |
| Reaches     | eAPI only, at `EXAMS_API_URL`                                                |
| Dev port    | `localhost:1420` (Vite, fixed for Tauri)                                     |

## Prerequisites

| Tool                                                             | Version                                   |
| ---------------------------------------------------------------- | ----------------------------------------- |
| [Rust](https://rustup.rs/)                                       | stable, `>= 1.95` (`rust-toolchain.toml`) |
| [Bun](https://bun.sh/)                                           | `1.4.2`                                   |
| [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) | Linux: webkit2gtk-4.1, libsoup-3          |

## Getting Started

```bash
bun install
cp .env.example .env
bun run tauri:dev     # Vite + Tauri, with backend/tauri.dev.conf.json
bun run tauri:build   # release bundle
```

Live builds use the Exams API (eAPI), defaulting to `http://127.0.0.1:13001` in development. See [desktop HTTP API](docs/api-spec.md) for route status. Exam delivery handlers are currently stubs; use mock mode to try a full exam locally.

### Practice exam

Set `MOCK_DATA=true` in `.env` and run `bun run tauri:dev`, or use a [practice build from GitHub Actions](#build-the-practice-exam-on-a-fork). Select **Open practice exam** or **Settings → Practice exam**. Mock builds ignore live links and need no platform stack. Use **Questions** to jump between examples or finish early. Speaking tasks request microphone access only when you press **Begin**. Practice is ungraded and kept in memory; finishing, reloading or closing the app clears it.

`public/practice/paper.json` indexes the examples. Each question has its own file in `public/practice/questions/`. See [delivery](adr/002-question-delivery.md), [audio](adr/003-audio-lifecycle.md) and [live attempt isolation](adr/001-practice-and-live-attempts.md) for the design decisions.

Other commands:

```bash
bun run check         # tsc -b
bun test              # practice delivery, media and saving
bun run fmt           # oxfmt
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked
cargo test --workspace --locked
bun tauri icon public/logo.svg -o backend/icons
reg.exe delete 'HKCU\Software\Classes\fcc-exam-platform' /f # remove deep-link windows->linux passthrough
```

### Build the practice exam on a fork

1. Push `.github/workflows/practice.yml` and the app changes to your fork's default branch. Enable GitHub Actions on the fork if prompted.
2. Select **Actions → Build practice exam → Run workflow** and choose the branch to build.
3. Open the completed run and download the **Artifacts** ZIP for your system. Extract it before running the Linux x64 AppImage (`chmod +x *.AppImage`), Windows x64 installer, or macOS DMG (Apple silicon and Intel).

The workflow builds **Exam Platform Dev** with `ENVIRONMENT=development`. It needs no repository secrets and publishes no release. Windows may warn about the unsigned installer. The macOS app is ad-hoc signed, not notarized, so macOS may require approval in **System Settings → Privacy & Security**.

## Environment Variables

On Windows (PowerShell), load `.env` into the process environment before running a command:

```powershell
.\scripts\WindowsEnv.ps1 -Command "bun run tauri:build"
.\scripts\WindowsEnv.ps1 -EnvPath .env.staging -Command "cargo build --workspace"
```

All except `RUST_LOG` are read at build time: the process environment first, then `.env`. The app runs on candidate machines, so there is no deployment environment to read at runtime.

| Name           | Required                         | Default                                 | Where Set                   | Description                                                                      |
| -------------- | -------------------------------- | --------------------------------------- | --------------------------- | -------------------------------------------------------------------------------- |
| `ENVIRONMENT`  | no                               | `production`                            | Process environment, `.env` | `development`, `staging` or `production`. Read by `build.rs` and Vite.           |
| `SENTRY_DSN`   | unless `ENVIRONMENT=development` | empty                                   | Process environment, `.env` | Sentry project DSN, baked in with `env!`. Empty disables Sentry in development.  |
| `EXAMS_API_URL` | live staging and production | `http://127.0.0.1:13001` in development | Process environment, `.env` | Exams API origin without `/api/v1`. Must match deployment. |
| `MOCK_DATA` | no | `false` | Process environment, `.env` | Only `true` enables bundled practice instead of live delivery. Rebuild after changing. |
| `RUST_LOG`     | no                               | `info`                                  | Process environment         | Read at runtime. Filters what reaches stdout (development) and Sentry.           |

The web app opens `fcc-exam-platform://<exams-api-host>/connect?code=<one-time-code>`. The native app validates the host against its build configuration and exchanges the code only at its configured API. The browser button opens `http://127.0.0.1:13003` in development, `https://exams.freecodecamp.dev` in staging, or `https://exams.freecodecamp.org` in production.

For local testing, run `bun run dev seed cdb` and `bun run dev wapp` in the Exam Platform repository. Launch the desktop app once to register the protocol on Linux or Windows, then register for the sample exam in a browser on the same OS. On macOS, install the app bundle to register the scheme.

## Releases

| Workflow             | Trigger                     | Does                                                                                           |
| -------------------- | --------------------------- | ---------------------------------------------------------------------------------------------- |
| `checks.yml`         | PR, push to `main`          | `tsc`, `cargo fmt`, `clippy`, `test`                                                           |
| `pr-title.yml`       | PR                          | Conventional commit PR title                                                                   |
| `practice.yml`       | manual                      | Downloadable development builds for offline practice on Linux, Windows and macOS              |
| `build.yml`          | PR, called by the two below | Unsigned build matrix on PRs; signed builds uploaded to the release when called                |
| `release-please.yml` | push to `main`              | Release PR. On merge: draft `production/<version>` release, signed build, R2 upload            |
| `publish.yml`        | manual                      | `staging` or `development` release candidate `<env>/<version>-rc.<n>`, signed build, R2 upload |
| `upload-to-r2.yml`   | dispatched by the above     | Syncs the release to R2 under `<env>/`, then publishes the draft release                       |

dApp requires the latest release for its environment on open, before redeeming a launch code, and before starting an attempt. It reads `https://exam-platform-downloads.freecodecamp.org/<env>/latest.json`, falling back to the newest `<env>/` release in GitHub. `plugins.updater.pubkey` in `backend/tauri.conf.json` must be the public key for `TAURI_SIGNING_PRIVATE_KEY`.

`EXAMS_API_URL` is set by `build.yml` from the environment: `https://exams-api.freecodecamp.dev` (staging), `https://exams-api.freecodecamp.org` (production).

Repository secrets:

| Name                                                                          | For                                                             |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `SENTRY_DSN`                                                                  | Baked into staging and production builds                        |
| `SENTRY_AUTH_TOKEN`                                                           | Uploading native debug symbols                                  |
| `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`             | Signing updater artifacts                                       |
| `APPLE_DEVELOPER_ID_CERT`, `KEYCHAIN_PASSWORD`                                | macOS code signing                                              |
| `MAC_APP_DIRECT_PROVISIONING_PROFILE`                                         | macOS provisioning profile for `org.freecodecamp.exam-platform` |
| `APPLE_API_ISSUER`, `APPLE_API_KEY_ID`, `APPLE_API_KEY`                       | macOS notarization                                              |
| `AZURE_VAULT_ID`, `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | Windows code signing with `relic`                               |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_ENDPOINT` | R2 upload                                                       |

Repository variables: `SENTRY_ORG`, `SENTRY_PROJECT`.

`bun run tauri:build` signs by default. Without the signing keys and provisioning profile, build unsigned:

```bash
bun run tauri:build --no-sign --config '{ "bundle": { "createUpdaterArtifacts": false, "macOS": { "files": null } } }'
```

---

Pubkey: plugins.updater.pubkey in tauri.conf.json is a placeholder. With it, a found update fails signature check at install and shows the install error.
R2 host: Set https://exam-platform-downloads.freecodecamp.org in DOWNLOADS in update.rs.
