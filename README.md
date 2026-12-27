# Rate Limits & Resets (Orca Plugin)

An Orca panel plugin that displays live usage limits for **Codex**, **Claude**, and **Antigravity**, projects when each quota would run out at the current pace, and lets you redeem manual resets when available.

## Preview

![Rate Limits & Resets preview](assets/preview.png)

## What it does

- Displays active windows (`Weekly`, `5 h`, `Fable · weekly`, `Month`, and Antigravity model groups such as `Gemini` and `Claude & GPT`).
- Shows a progress bar with an elapsed-time tick marker so you can tell at a glance whether usage is ahead or behind schedule.
- Estimates weekly pace, projected run-out time, and a sustainable daily quota budget.
- Shows extra credit balances separately from manual reset counts.
- Provides confirmation-gated buttons to redeem available **Claude** reset grants and **Codex** manual reset credits (host accounts only; managed Codex accounts should be reset from Orca's status bar).
- Respects provider `Retry-After` pauses and avoids polling providers more often than needed.
- Adapts cleanly to narrow or compact Orca panes.

## How it works (honest details)

This plugin uses **trusted-worker** execution because it reads local Orca state and calls Orca's local RPC client:

- **Orca local RPC (`RuntimeClient`):** resolves Orca's bundled `resources/app.asar.unpacked/out/cli/runtime/client.js` across Windows, macOS, and Linux, then calls `accounts.list` (and `accounts.useClaudeResetGrant` when redeeming a Claude reset).
- **Local usage readings:** reads `orca-usage-readings.json` from Orca's data directory to pick up fresher local readings between RPC polls:
  - Windows: `%APPDATA%\orca\orca-usage-readings.json`
  - macOS: `~/Library/Application Support/orca/orca-usage-readings.json`
  - Linux: `$XDG_CONFIG_HOME/orca/orca-usage-readings.json` (fallback `~/.config/orca/orca-usage-readings.json`)
- **Codex manual resets:** for a host (non-managed) Codex account, spawns `codex app-server` locally and persists an idempotency key in a per-OS state directory so retrying after a dropped connection never redeems two resets:
  - Windows: `%LOCALAPPDATA%\orca-plugin-reinicios\pending.json`
  - macOS: `~/Library/Application Support/orca-plugin-reinicios/pending.json`
  - Linux: `$XDG_STATE_HOME/orca-plugin-reinicios/pending.json` (fallback `~/.local/state/orca-plugin-reinicios/pending.json`)
- **No external dependencies or private scripts:** relies only on Orca's own data/RPC (and the official `codex` CLI if you redeem a host Codex reset).

> **Compatibility note:** Because this plugin loads Orca's internal `RuntimeClient` file directly from the Orca installation directory, future Orca releases that move or change that file may require an update. If `RuntimeClient` cannot be found, the panel displays a clear error message instead of crashing.

## Requirements

- Orca `>= 1.4.314`
- Windows, macOS, or Linux
- (Optional) `codex` CLI on `PATH` to redeem manual resets on a host Codex account

## Validate & Test

```bash
node --check main.mjs
node --check limites.mjs
node --check prueba.mjs
node prueba.mjs
orca plugin validate .
```

## Install locally

1. Copy or clone this folder to a local directory.
2. Validate it with `orca plugin validate <path>`.
3. Load/install it in Orca as a local trusted-worker plugin (Orca will ask you to approve it).

## Resumen en español

Plugin de panel para **Orca** (`>= 1.4.314`) en Windows, macOS y Linux que muestra los límites de **Codex**, **Claude** y **Antigravity**, estima cuándo se agotaría la cuota al ritmo actual y añade botones con confirmación para gastar los reinicios manuales disponibles.

Funciona usando el cliente RPC local interno de Orca (`RuntimeClient` → `accounts.list` y `accounts.useClaudeResetGrant`), el archivo local `orca-usage-readings.json` de Orca y, solo si gastas un reinicio manual en una cuenta Codex del equipo, el comando local `codex app-server` con clave de idempotencia. No depende de scripts ni rutas privadas. Si no encuentra el `RuntimeClient` de Orca, muestra un aviso claro en el panel sin cerrarse ni fallar.

## License

MIT © 2026 gomez5757
