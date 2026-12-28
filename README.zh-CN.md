[English](README.md) · 简体中文

# 额度限流与重置（Orca 插件）

在 Orca 面板中实时展示 **Codex**、**Claude** 和 **Antigravity** 的用量限额，并按当前消耗速率推算额度预计耗尽时间。本插件为**严格只读**模式——如需兑换可用的 Claude 或 Codex 重置次数，请直接从 Orca 原生底部状态栏操作。

## 预览

![预览](assets/preview.png)

## 功能亮点

- 显示各活动周期窗口（`Weekly`、`5 h`、`Fable · weekly`、`Month`，以及 Antigravity 的 `Gemini`、`Claude & GPT` 等模型分组）。
- 进度条附带时间进度刻度线，一眼就能看出当前消耗是超前还是落后于时间进度。
- 估算每周消耗节奏、预计耗尽时间以及可持续的每日额度预算。
- 将额外余额（extra credit）与手动重置次数分开展示。
- 当 **Claude** 或 **Codex** 有可用重置时，显示简短的只读提示，指引从 Orca 原生状态栏兑换。
- 遵守服务商的 `Retry-After` 冷却间隔，避免多余轮询。
- 适配窄版或紧凑型 Orca 面板布局。
- **支持 9 种语言**（`en`、`zh-CN`、`es`、`ja`、`ko`、`pt-BR`、`de`、`fr`、`ru`），默认 `auto` 自动检测系统语言。

## 工作原理（如实说明）

本插件以 **`trusted-worker`** 模式运行，因为它需要读取本地 Orca 状态并调用 Orca 的本地 RPC 客户端：

- **Orca 本地 RPC（`RuntimeClient`）：** 在 Windows、macOS 与 Linux 上自动定位 Orca 内置的 `resources/app.asar.unpacked/out/cli/runtime/client.js`，并仅发起**只读** `accounts.list` 调用以获取与 Orca 状态栏一致的快照。不会调用任何写操作 RPC 方法。
- **本地用量读取文件：** 以只读方式读取 Orca 数据目录下的 `orca-usage-readings.json`，以便在两次 RPC 轮询之间获取更新的本地读数：
  - Windows：`%APPDATA%\orca\orca-usage-readings.json`
  - macOS：`~/Library/Application Support/orca/orca-usage-readings.json`
  - Linux：`$XDG_CONFIG_HOME/orca/orca-usage-readings.json`（回退 `~/.config/orca/orca-usage-readings.json`）
- **快速打开：** 插件使用 Orca 的专属存储空间（`storage:own`）保存最近的本地配额数据，在获取实时数据时显示预览。托管账户、已过期的周期或超过 20 分钟的读数不会用于预览。预览不包含账户 ID、信用余额或重置选项。
- **账户只读：** 不启动外部进程，也不执行重置兑换。兑换 **Claude** 或 **Codex** 重置请使用 Orca 原生底部状态栏界面。
- **无外部依赖或私有脚本：** 仅依赖 Orca 自身的数据和只读 `accounts.list` RPC。

> **兼容性说明：** 由于本插件直接从 Orca 安装目录加载内部 `RuntimeClient` 文件，未来 Orca 若移动或调整该文件，插件可能需要随之更新。如果找不到 `RuntimeClient`，面板会显示清晰的错误提示而不会崩溃。

## 环境要求

- Orca `>= 1.4.314`
- Windows、macOS 或 Linux

## 验证与测试

```bash
node --check main.mjs
node --check limites.mjs
node --check i18n.mjs
node --check prueba.mjs
node prueba.mjs
orca plugin validate .
```

## 本地安装

1. 将本文件夹复制或克隆到本地目录。
2. 使用 `orca plugin validate <path>` 验证。
3. 在 Orca 中以本地 `trusted-worker` 插件方式加载/安装（Orca 会提示你批准授权）。

## 许可证

MIT © 2026 gomez5757
