# Development

## Prerequisites

- Bun
- Rust
- [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS
  (also install NASM on `PATH` if building 32-bit Windows). Bun installs the Tauri CLI.

## Quickstart

```bash
cp .env.example .env
bun i
bun run tauri:dev
```

This application requires the Exam Platform services to be running.
