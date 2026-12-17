# Approval Chime 1.2 (Multi-IDE)

**How it works** — Plays a sound when an AI coding agent requests tool approval. It runs locally, never sends log data anywhere, and never approves or denies requests automatically.

## Features

- **IDE Provider Interface (`providers/`)** — Works across **Kiro**, **Antigravity**, **VS Code** (Copilot / Claude Code), **OpenAI Codex** (CLI & Desktop App), **ChatGPT Desktop App** (macOS), and **any other IDE** (Cursor, Windsurf, custom agents) via a pluggable provider contract:
  - **Kiro**: Automatically tails the current window's `Kiro Logs.log` for `acp.tool_approval.request`.
  - **Antigravity**: Listens for `PreToolUse` lifecycle hook events via `~/.gemini/config/hooks.json` (one-click install via **Approval Chime: Setup IDE Hook / Integration**).
  - **Codex (CLI / Desktop)**: Listens for `PermissionRequest` lifecycle hook events via `~/.codex/hooks.json` (one-click install + `[features] hooks = true` in `~/.codex/config.toml`) and macOS `com.openai.codex` notifications.
  - **ChatGPT Desktop (macOS)**: Watches macOS notification / `com.openai.chat` unified log stream alongside your active IDE provider.
  - **VS Code / Cursor / Claude Code**: Listens for hook events via the bundled `trigger.js` bridge (`~/.approval-chime/events.log`) with workspace-scoped cross-window deduplication.
  - **Custom / Any IDE**: Configure arbitrary log file paths and regex patterns in the Settings UI or `approvalChime.customLogPath` / `approvalChime.customPattern`.
- **Unfocused-Only Notifications** — Enable **Only notify when window is not in focus** (`approvalChime.notifyOnlyWhenUnfocused` or Settings UI) to suppress chimes while the active IDE window (or ChatGPT / Codex desktop app on macOS) is currently in focus.
- **Time-of-Day Audio Schedules** — Assign different audio clips to different hours of the day using the **Approval Chime: Configure Sounds & Schedule** UI (`chime.configure`):
  - Native time pickers (`Start Time` / `End Time`), including overnight ranges (e.g. `22:00` to `06:00`).
  - Live 24-hour timeline bar and active rule indicator.
  - Automatic fallback to your default sound when no time slot matches.
  - Automatic migration of existing `~/.kiro/approval-chime/sound.wav` clips to `~/.approval-chime/sound.wav`.

## Commands

- **Approval Chime: Configure Sounds & Schedule** (`chime.configure`) — Open the Webview UI (also accessible from the `Chime` status bar item).
- **Approval Chime: Setup IDE Hook / Integration** (`chime.setupHook`) — Install the Antigravity global hook or copy hook snippets for VS Code Copilot, Claude Code, Cursor, or CLI tools.
- **Approval Chime: Choose Sound** (`chime.choose`) — Pick a custom default audio file (`.wav`, `.mp3`, `.aiff`, `.m4a`, `.caf` on macOS).
- **Approval Chime: Preview Sound** (`chime.preview`) — Play the currently active scheduled (or default) sound.
- **Approval Chime: Restore Default Sound** (`chime.reset`) — Restore the bundled default chime.
- **Approval Chime: Status** (`chime.status`) — Check the active IDE provider, detection count, and active sound.
- **Approval Chime: Enable / Disable for Workspace** (`chime.enable` / `chime.disable`).

## Implementing a New IDE Provider

Create a module in `providers/` implementing the provider interface and register it in `providers/index.js`:

```js
module.exports = {
  id: 'my-ide',
  displayName: 'My IDE',
  description: 'Watches My IDE approval events.',
  priority: 75,
  usesSignalBridge: false,
  detect(ctx) {
    return /my-ide/i.test(ctx.appName)
  },
  createListener(ctx, notify) {
    return require('../monitor')({ file: '...', match: /approval/ }, notify)
  }
}
```

## Development & Tests

```bash
node test.js
```
