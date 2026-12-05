# SignKeeper

**Open-source, self-hosted multi-account cloud SMS signature keep-alive platform.**

English | [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-0f766e.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.5-339933.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178c6.svg)](https://www.typescriptlang.org/)
[![Project Homepage](https://img.shields.io/badge/Homepage-GitHub%20Pages-0f766e.svg)](https://yuesh1.github.io/SignKeeper/)

> **Why SignKeeper?**
> Cloud SMS providers such as Alibaba Cloud (Aliyun) automatically freeze any SMS signature that has **zero send records for 180 consecutive days**, evaluated independently per signature. Once frozen, the signature becomes unavailable for sending SMS, filing, or template association.
>
> **SignKeeper** automatically discovers all signatures and approved templates across multiple cloud accounts via AccessKey, and runs a built-in keep-alive scheduler (defaulting to every **150 days**, leaving a 30-day safety buffer) with automatic staggering and anti-rate-limit throttling—so your signatures never go inactive.
>
> **中文简介**：SignKeeper 是一款开源自托管的多账号云短信签名自动保活管理平台。填入只读+发信 RAM AccessKey 即可自动同步名下全部签名与模板，默认每 150 天自动错峰发送保活短信，彻底告别阿里云等平台 180 天未活跃冻结。完整中文文档请查看 [README.zh-CN.md](README.zh-CN.md)。

---

## Key Features

- **Multi-Account Management**: Manage unlimited cloud SMS accounts in one console. Daily auto-sync discovers newly approved signatures and enrolls them automatically.
- **Zero-Bloat Native Aliyun Integration**: Calls Alibaba Cloud Dysmsapi (`2017-05-25`) `QuerySmsSignList`, `QuerySmsTemplateList` (with full auto-pagination), and `SendSms` using native `node:crypto` (`HMAC-SHA1`) + `fetch`—no heavy SDK dependency tree.
- **Smart Template Matching & Variable Auto-Fill**: Automatically matches templates associated with each signature, parses `${code}`, `${time}`, `${name}`, etc., and generates compliant test parameters. Supports per-signature overrides for phone number, template, JSON params, and cycle days.
- **180-Day Activity Countdown Dashboard**: Visual health progress bars showing days remaining until the 180-day freeze deadline, next scheduled keep-alive date, audit status, and full delivery receipts (`RequestId` / `BizId`).
- **Automatic Staggering & Anti-Rate-Limit Throttling**:
  - Enforces per-`(account, phone)` protection below Aliyun's default domestic limits (`65s` min interval, `3/hour`, `8/day`) to prevent `isv.BUSINESS_LIMIT_CONTROL`.
  - Prioritizes the most urgent expiring signatures first and interleaves across different accounts/phones.
  - Deterministically spreads next keep-alive dates backward across a configurable window (default `14` days, never exceeding your configured cycle) so multiple signatures don't expire on the same day.
- **Webhook Notifications**: Native support for **DingTalk** (with optional HMAC-SHA256 signing), **Feishu / Lark**, **WeCom**, and **Custom JSON Webhooks** on keep-alive success, failure, and expiring-soon warnings.
- **Local Encryption & Security**: All `AccessKeySecret` values and Webhook URLs are encrypted at rest in local SQLite using **AES-256-GCM** and never exposed in plaintext to the frontend. Optional Web UI login protection via `ADMIN_PASSWORD`.
- **Built-in Demo Sandbox (`DEMO_MODE=true`)**: Explore the full workflow—syncing, countdown bars, staggering, manual keep-alive, and logs—without entering real cloud keys or spending SMS credits.
- **Extensible Multi-Cloud Architecture**: Built on a clean [`SmsProvider`](src/providers/types.ts) interface with Alibaba Cloud fully implemented and extensible scaffolds included for Tencent Cloud and Huawei Cloud.

---

## Quick Start

### Option 1: Docker Compose (Recommended)

```bash
git clone https://github.com/yuesh1/SignKeeper.git
cd SignKeeper
docker compose up -d
```

Open `http://<your-server-ip>:3080`. SQLite data and the local encryption key are persisted in `./data`.

> Tip: Set `ADMIN_PASSWORD` and `ENCRYPTION_KEY` in `docker-compose.yml` for internet-facing deployments, or set `DEMO_MODE=true` to preload demo sandbox accounts on first boot.

### Option 2: Run Locally with Node.js

Requires **Node.js >= 22.5** (uses built-in `node:sqlite`, zero native C++ compilation required).

```bash
git clone https://github.com/yuesh1/SignKeeper.git
cd SignKeeper
npm install
npm run build

# Start the server (set DEMO_MODE=true to try with simulated sandbox accounts)
DEMO_MODE=true npm start
```

Development mode with live reload:

```bash
DEMO_MODE=true npm run dev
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
        "dysms:QuerySendDetails"
      ],
      "Resource": "*"
    }
  ]
}
```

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
│   │   ├── keepalive.ts       # Sync, matching, countdown & keep-alive engine
│   │   ├── notifier.ts        # DingTalk / Feishu / WeCom / Custom JSON webhooks
│   │   └── scheduler.ts       # Built-in node-cron scheduler
│   ├── db/                    # Node 22 built-in node:sqlite storage layer
│   └── routes/                # REST API & optional cookie-session auth
├── public/                    # Self-hosted Web Console (Vanilla HTML/CSS/JS)
├── docs/                      # Open-source homepage (GitHub Pages)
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
- [x] Smart template variable parsing, 180-day health countdown, and automated keep-alive
- [x] Automatic staggering & per-phone anti-rate-limit throttling
- [x] DingTalk / Feishu / WeCom / Custom Webhook notifications
- [x] Local AES-256-GCM encryption, optional password login, and Docker Compose deployment
- [x] Open-source homepage via GitHub Pages ([`docs/index.html`](docs/index.html))
- [ ] Tencent Cloud SMS adapter (`DescribeSmsSignList` / `SendSms`)
- [ ] Huawei Cloud SMS adapter
- [ ] Sanitized config import/export & Prometheus metrics endpoint

Issues and Pull Requests are very welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for how to add new cloud SMS providers.

## License

[MIT License](LICENSE)
