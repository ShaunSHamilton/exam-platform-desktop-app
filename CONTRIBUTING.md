# Development

## Prerequisites

- Bun
- Rust
- Tauri CLI

## Quickstart

```bash
cp .env.example .env
bun i
cargo tauri dev
```

This application requires the Exam Platform services to be running.

## Releases

Pushes to `master` update the release-please PR. Use the built-in `GITHUB_TOKEN`,
not a PAT or an app token: a maintainer must approve the bot PR's workflow runs.
The `release-builds` check requires unsigned x86_64 Tauri builds on Linux,
Windows and macOS. It is skipped on ordinary PRs.

Merging the release PR creates a tagged production draft. All seven signed builds
must finish before `latest.json` is assembled from their signatures and public
GitHub download URLs. The workflow publishes the GitHub release before syncing
`<environment>/latest.json` to R2, so the downloads are live first. If signing
or packaging fails, re-run the failed jobs, not the entire release-please run.
To retry only the R2 sync, run **upload to r2** with the latest published release
ID for that channel. An older ID would overwrite the channel's current manifest.

For an RC, run **publish** on the desired ref, select `staging` or `development`,
and check one or more targets. The source is the dispatch commit. The version
comes from the pending `master` release PR's manifest, e.g. `staging/0.2.0-rc.0`.
There is no version fallback. A partial staging release offers no update to
unselected targets; development skips update checks.

### One-time repository setup

After the workflows land on `master`, a repository admin can enable bot PR
creation and install the required check once from the repository root:

```sh
repo=freeCodeCamp/exam-platform-desktop-app
gh api --method PUT "repos/$repo/actions/permissions/workflow" -F can_approve_pull_request_reviews=true
gh api --method POST "repos/$repo/rulesets" --input .github/master-ruleset.json
```

Configure these under **Settings → Secrets and variables → Actions** before publishing:

- Variables: `TAURI_SIGNING_PUBLIC_KEY` (contents of the `.pub` file matching
  the updater signing key), `SENTRY_ORG`, `SENTRY_PROJECT`.
- Updater secrets: `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
- Windows secrets: `AZURE_VAULT_ID`, `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`.
- Apple secrets: `KEYCHAIN_PASSWORD`, `APPLE_DEVELOPER_ID_CERT`,
  `MAC_APP_DIRECT_PROVISIONING_PROFILE`, `APPLE_API_KEY_ID`, `APPLE_API_KEY`, `APPLE_API_ISSUER`.
- Sentry secrets: `SENTRY_DSN`, `SENTRY_AUTH_TOKEN`.
- R2 secrets: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_ENDPOINT`.
