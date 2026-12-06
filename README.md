# SignKeeper

**Open-source, self-hosted multi-account cloud SMS signature keep-alive platform.**

English | [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-0f766e.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.5-339933.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178c6.svg)](https://www.typescriptlang.org/)
[![Docker GHCR](https://img.shields.io/badge/Docker-GHCR%20amd64%2Farm64-0f766e.svg)](https://github.com/yuesh1/SignKeeper/pkgs/container/signkeeper)
[![Project Homepage](https://img.shields.io/badge/Homepage-GitHub%20Pages-0f766e.svg)](https://yuesh1.github.io/SignKeeper/)

> **Why SignKeeper?**
> Cloud SMS providers such as Alibaba Cloud (Aliyun) automatically freeze any SMS signature that has **zero send records for 180 consecutive days**, evaluated independently per signature. Once frozen, the signature becomes unavailable for sending SMS, filing, or template association.
>
> **SignKeeper** automatically discovers all signatures and approved templates across multiple cloud accounts via AccessKey, detects real business traffic to skip already-active signatures, and runs a built-in keep-alive scheduler (defaulting to every **150 days**, leaving a 30-day safety buffer) with carrier delivery receipt tracking, automatic staggering, and anti-rate-limit throttling.
>
> **中文简介**：SignKeeper 是一款开源自托管的多账号云短信签名自动保活管理平台。支持自动拉取全量签名与模板、云端业务活跃检测免发、运营商真实送达回执查询、自动错峰防流控、月度健康心跳报告与脱敏配置备份。完整中文文档请查看 [README.zh-CN.md](README.zh-CN.md)。

---

## Screenshots

| Signature Health & 180-Day Countdown | Delivery Logs & Carrier Receipts (`QuerySendDetails`) |
| :---: | :---: |
| ![SignKeeper Signatures Dashboard](docs/screenshots/console-signatures.png) | ![SignKeeper Delivery Receipts](docs/screenshots/console-logs.png) |

---

## Key Features

- **Multi-Account Auto-Discovery**: Manage unlimited cloud SMS accounts in one console. Daily auto-sync discovers newly approved signatures and enrolls them automatically.
- **Zero-Bloat Native Aliyun Integration**: Calls Alibaba Cloud Dysmsapi (`2017-05-25`) `QuerySmsSignList`, `QuerySmsTemplateList`, `SendSms`, `QuerySendDetails`, and `QuerySendStatistics` using native `node:crypto` (`HMAC-SHA1`) + `fetch`—no heavy SDK dependency tree.
- **Cloud Business Activity Detection**: Automatically checks `QuerySendStatistics` per signature during sync so actively-used production signatures refresh their activity clock without wasting keep-alive SMS.
- **Scene-Aware Template Matching & Variable Auto-Fill**: Matches signature scene types (`验证码类型` → verification templates, `通用类型` → notification templates) to prevent `SMS_SIGNATURE_SCENE_ILLEGAL`, parses `${code}`, `${time}`, `${name}`, etc., and supports per-signature overrides.
- **Real Carrier Delivery Receipts**: Automatically polls `QuerySendDetails` after sending (12s / 45s + 5-minute background sweep) and surfaces `DELIVERED` / carrier failure badges right on the main Signatures table and Logs view.
- **Automatic Staggering & Anti-Rate-Limit Throttling**:
  - Enforces per-`(account, phone)` protection below Aliyun's default domestic limits (`65s` min interval, `3/hour`, `8/day`) to avoid `isv.BUSINESS_LIMIT_CONTROL`.
  - Prioritizes the most urgent expiring signatures first and interleaves across different accounts/phones.
  - Deterministically spreads next keep-alive dates backward across a configurable window (default `14` days, never exceeding your configured cycle).
- **Smart Alerts & Monthly Heartbeat Digest**: Native **DingTalk** (with HMAC-SHA256 signing), **Feishu / Lark**, **WeCom**, and **Custom JSON** webhooks, featuring 24h failure alert cooldown deduplication and an optional monthly health heartbeat report.
- **Local Encryption & Sanitized Config Backup**: `AccessKeySecret`, phone numbers in logs, and Webhook URLs are encrypted at rest with **AES-256-GCM** in SQLite. Includes optional `ADMIN_PASSWORD` login and one-click sanitized JSON config export/import (no raw secrets exported).
- **Built-in Demo Sandbox (`DEMO_MODE=true`)**: Try every feature with zero cloud credentials or SMS spend.
- **Extensible Multi-Cloud Architecture**: Clean [`SmsProvider`](src/providers/types.ts) interface with Alibaba Cloud fully implemented and extensible scaffolds for Tencent Cloud and Huawei Cloud.

---

## Quick Start

### Option 1: Docker One-Liner (Prebuilt Multi-Arch GHCR Image — Recommended)

Supports `linux/amd64` and `linux/arm64` (cloud servers, Synology/fnOS NAS, Raspberry Pi):

```bash
docker run -d --name signkeeper \
  -p 3080:3080 \
  -v $(pwd)/data:/app/data \
  -e TZ=Asia/Shanghai \
  -e ADMIN_PASSWORD=replace-with-strong-password \
  --restart unless-stopped \
  ghcr.io/yuesh1/signkeeper:latest
```

### Option 2: Docker Compose (with Optional Auto-Update CD)

```bash
git clone https://github.com/yuesh1/SignKeeper.git
cd SignKeeper
docker compose up -d
```

Want zero-SSH automatic deployment whenever a new image is pushed to GHCR? Start with the built-in **Watchtower** profile (scoped strictly to SignKeeper via labels so your other containers are untouched):

```bash
docker compose --profile auto-update up -d
```

Open `http://<your-server-ip>:3080`. SQLite data and the auto-generated `.master.key` are persisted in `./data`.

### Option 3: Run Locally with Node.js

Requires **Node.js >= 22.5** (uses built-in `node:sqlite`, zero native C++ compilation).

```bash
git clone https://github.com/yuesh1/SignKeeper.git
cd SignKeeper
npm install
npm run build

# Start with simulated Demo Sandbox data
DEMO_MODE=true npm start
```

---

## Least-Privilege Aliyun RAM Policy (Recommended)

Never use a root account AccessKey. Create a dedicated RAM user in Alibaba Cloud and attach the following minimal custom policy:

```json
{
  "Version": "1",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "dysms:QuerySmsSignList",
        "dysms:QuerySmsTemplateList",
        "dysms:SendSms",
        "dysms:QuerySendDetails",
        "dysms:QuerySendStatistics"
      ],
      "Resource": "*"
    }
  ]
}
```

> `dysms:QuerySendDetails` enables carrier delivery receipt lookup; `dysms:QuerySendStatistics` enables automatic detection of active production signatures (gracefully skipped if not granted).

---

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3080` | HTTP server listening port |
| `DATA_DIR` | `./data` | Directory for SQLite database and auto-generated `.master.key` |
| `ENCRYPTION_KEY` | *(auto-generated)* | Master secret for AES-256-GCM vault; auto-created in `DATA_DIR/.master.key` (`0600`) if omitted |
| `ADMIN_PASSWORD` | *(empty)* | Optional password for Web Console authentication (recommended for public deployments) |
| `SCHEDULER_CRON` | `0 * * * *` | Cron schedule for checking due signatures (default: hourly) |
| `SYNC_CRON` | `0 3 * * *` | Cron schedule for syncing remote signs/templates & sending expiry warnings (default: daily at 03:00) |
| `DEMO_MODE` | `false` | Seed realistic demo sandbox accounts on first startup when `true` |
| `TZ` | `Asia/Shanghai` | Container and scheduler timezone |

---

## Project Structure

```text
SignKeeper/
├── src/
│   ├── providers/             # Multi-cloud SMS provider adapters
│   │   ├── types.ts           # Standard SmsProvider interface
│   │   ├── aliyun.ts          # Full Aliyun Dysmsapi 2017-05-25 RPC client (HMAC-SHA1)
│   │   ├── tencent.ts         # Extensible Tencent Cloud SMS scaffold
│   │   ├── huawei.ts          # Extensible Huawei Cloud SMS scaffold
│   │   └── demo.ts            # Built-in Demo Sandbox provider
│   ├── services/
│   │   ├── crypto.ts          # AES-256-GCM credential vault & masking
│   │   ├── template-params.ts # ${var} parser & compliant test param generator
│   │   ├── rate-limiter.ts    # Per-phone anti-throttling & deterministic staggering
│   │   ├── keepalive.ts       # Sync, activity check, receipts, digest & keep-alive engine
│   │   ├── notifier.ts        # DingTalk / Feishu / WeCom / Custom JSON webhooks
│   │   └── scheduler.ts       # Built-in node-cron scheduler (keep-alive, sync, receipts, digest)
│   ├── db/                    # Node 22 built-in node:sqlite storage layer
│   └── routes/                # REST API & optional cookie-session auth
├── public/                    # Self-hosted Web Console (Vanilla HTML/CSS/JS)
├── docs/                      # Open-source homepage (GitHub Pages) & screenshots
└── tests/                     # Unit & end-to-end API test suites
```

---

## Development & Tests

```bash
npm run typecheck
npm test
npm run build
```

---

## Roadmap & Contributing

- [x] Multi-account Alibaba Cloud SMS signature & template auto-sync
- [x] Cloud business activity detection (`QuerySendStatistics`) to skip active production signs
- [x] Scene-aware template matching & variable auto-generation
- [x] Carrier delivery receipt tracking (`QuerySendDetails`) with automatic polling & main-table badges
- [x] Automatic staggering & per-phone anti-rate-limit throttling
- [x] Webhook notifications with alert cooldown deduplication & monthly health heartbeat digest
- [x] Local AES-256-GCM encryption, optional password login, and sanitized config export/import
- [x] Prebuilt multi-arch (`amd64`/`arm64`) Docker images on GHCR & GitHub Pages homepage
- [ ] Tencent Cloud SMS adapter (`DescribeSmsSignList` / `SendSms`)
- [ ] Huawei Cloud SMS adapter
- [ ] Web Console English/Chinese UI language switcher (i18n)

Issues and Pull Requests are very welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for how to add new cloud SMS providers.

## License

[MIT License](LICENSE)
