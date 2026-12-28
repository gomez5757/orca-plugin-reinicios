# Rate Limits & Resets (Orca Plugin)

[English](README.md) · [简体中文](README.zh-CN.md)

An Orca panel plugin that displays live usage limits for **Codex**, **Claude**, and **Antigravity** and projects when each quota would run out at the current pace. This plugin is **strictly read-only** — redeem available Claude or Codex resets directly from Orca's native bottom status bar.

![Know when your Codex, Claude or Antigravity quota will run out, before it does.](assets/cover.png)

**Know when your Codex, Claude or Antigravity quota will run out, before it does.**

## Preview

![Rate Limits & Resets preview](assets/preview.png)

## What it does

- Displays active windows (`Weekly`, `5 h`, `Fable · weekly`, `Month`, and Antigravity model groups such as `Gemini` and `Claude & GPT`).
- Shows a progress bar with an elapsed-time tick marker so you can tell at a glance whether usage is ahead or behind schedule.
- Estimates weekly pace, projected run-out time, and a sustainable daily quota budget.
- Shows extra credit balances separately from manual reset counts.
- Displays a short read-only hint when **Claude** or **Codex** resets are available, directing you to redeem them from Orca's native status bar.
- Respects provider `Retry-After` pauses and avoids polling providers more often than needed.
- Adapts cleanly to narrow or compact Orca panes.
- Supports 9 languages (`en`, `zh-CN`, `es`, `ja`, `ko`, `pt-BR`, `de`, `fr`, `ru`) with automatic locale detection (`auto` setting).

## How it works (honest details)

This plugin uses **trusted-worker** execution because it reads local Orca state and calls Orca's local RPC client:

- **Orca local RPC (`RuntimeClient`):** resolves Orca's bundled `resources/app.asar.unpacked/out/cli/runtime/client.js` across Windows, macOS, and Linux, then makes **read-only** `accounts.list` calls to mirror Orca's status bar snapshot. It does not call any mutating RPC methods.
- **Local usage readings:** reads `orca-usage-readings.json` from Orca's data directory (read-only) to pick up fresher local readings between RPC polls:
  - Windows: `%APPDATA%\orca\orca-usage-readings.json`
  - macOS: `~/Library/Application Support/orca/orca-usage-readings.json`
  - Linux: `$XDG_CONFIG_HOME/orca/orca-usage-readings.json` (fallback `~/.config/orca/orca-usage-readings.json`)
- **Fast opening:** Orca's private plugin storage (`storage:own`) keeps the latest local quota windows for a preview while live data loads. The preview skips managed accounts, expired windows and readings older than 20 minutes. It contains no account IDs, credit balances or reset offers.
- **Read-only account access:** the panel never launches external processes or redeems resets. Use Orca's bottom status bar to redeem **Claude** or **Codex** resets.
- **No external dependencies or private scripts:** relies only on Orca's own data and read-only `accounts.list` RPC.

> **Compatibility note:** Because this plugin loads Orca's internal `RuntimeClient` file directly from the Orca installation directory, future Orca releases that move or change that file may require an update. If `RuntimeClient` cannot be found, the panel displays a clear error message instead of crashing.

## Requirements

- Orca `>= 1.4.314`
- Windows, macOS, or Linux

## Validate & Test

```bash
node --check main.mjs
node --check limites.mjs
node --check i18n.mjs
node --check prueba.mjs
node prueba.mjs
orca plugin validate .
```

## Install locally

1. Copy or clone this folder to a local directory.
2. Validate it with `orca plugin validate <path>`.
3. Load/install it in Orca as a local trusted-worker plugin (Orca will ask you to approve it).

## Resumen en español

Plugin de panel de **solo lectura** para **Orca** (`>= 1.4.314`) en Windows, macOS y Linux que muestra los límites de **Codex**, **Claude** y **Antigravity** y estima cuándo se agotaría la cuota al ritmo actual. Para canjear reinicios de Claude o Codex, usa la barra de estado inferior nativa de Orca.

Funciona usando el cliente RPC local de Orca únicamente en lectura (`RuntimeClient` → `accounts.list`) y el archivo local `orca-usage-readings.json` de Orca. No ejecuta procesos externos, no escribe archivos ni canjea reinicios. Si no encuentra el `RuntimeClient` de Orca, muestra un aviso claro en el panel sin cerrarse ni fallar.

## License

MIT © 2026 gomez5757
