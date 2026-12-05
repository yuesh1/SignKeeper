# SignKeeper

**开源多账号云短信签名自动保活管理平台**

[English](README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/License-MIT-0f766e.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.5-339933.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178c6.svg)](https://www.typescriptlang.org/)
[![项目主页](https://img.shields.io/badge/Homepage-GitHub%20Pages-0f766e.svg)](https://yuesh1.github.io/SignKeeper/)

> **背景痛点**：阿里云等云短信平台规定，短信签名在近 **180 天** 内没有任何发送记录时将被自动冻结为「不可用」，且冻结按签名维度独立执行。对于拥有多个主体账号、多个备用/低频签名的开发者和企业而言，人工记住每半年逐个发短信几乎必然遗漏。
>
> **SignKeeper** 通过 AccessKey 自动拉取您多个账号下的全部签名与已过审模板，内置定时调度器（默认每 **150 天** 保活一次，留出 30 天安全缓冲）与自动错峰防流控机制，彻底告别签名被冻结的烦恼。

---

## 核心特性

- **多账号集中纳管**：同时管理多个阿里云账号（以及扩展其他云厂商），支持每日自动同步，新申请通过的签名自动纳入保活监控。
- **自动拉取全部签名与模板**：原生对接阿里云 Dysmsapi `QuerySmsSignList` 与 `QuerySmsTemplateList`（自动分页，零重型 SDK 依赖）。
- **智能模板匹配与变量自动生成**：优先匹配签名关联模板，自动解析模板中的 `${code}`、`${time}`、`${name}` 等变量并生成合规测试参数；也支持单签名独立覆盖模板、手机号、参数与周期。
- **180 天活跃度可视化倒计时**：直观展示每个签名距离 180 天冻结红线的剩余天数、下次自动保活日期、审核状态与历史发送回执。
- **内置定时调度 + 一键手动保活**：支持按 Cron 自动巡检到期签名，也支持单签名、单账号或全局批量一键保活测试。
- **自动错峰与防流控限速**：按「账号 + 接收号码」维度实施同号码分钟间隔（默认 65 秒）、小时上限（默认 3 条）与每日上限（默认 8 条）保护，避免触发阿里云 `isv.BUSINESS_LIMIT_CONTROL`；自动优先保活最临期签名、多账号轮询错峰，并将多签名下次保活日期自动向前均匀打散（默认 14 天跨度，绝不超过 180 天红线）。
- **多通道 Webhook 通知**：原生支持 **钉钉机器人（含加签）**、**飞书机器人**、**企业微信** 及 **自定义 JSON Webhook**，覆盖保活成功、失败与临期预警。
- **本地加密与最小权限安全**：所有 `AccessKeySecret` 与 Webhook URL 均使用 **AES-256-GCM** 加密存储于本地 SQLite；支持 `ADMIN_PASSWORD` 控制台登录保护。
- **内置演示沙盒 (Demo Mode)**：无需填写真实 AccessKey，一键加载模拟数据即可体验同步、倒计时、保活发送与日志全流程。
- **多云可扩展架构**：定义标准 [`SmsProvider`](src/providers/types.ts) 接口，首版完整实现 **阿里云短信**，并预留 **腾讯云 / 华为云** 适配层。

---

## 快速开始

### 方式一：Docker Compose 一键部署（推荐）

```bash
git clone https://github.com/yuesh1/SignKeeper.git
cd SignKeeper
docker compose up -d
```

启动后访问 `http://<你的服务器IP>:3080`。数据与加密密钥保存在 `./data` 目录。

> 若希望公网访问或首次即体验演示数据，可在 `docker-compose.yml` 中配置 `ADMIN_PASSWORD`、`ENCRYPTION_KEY` 或 `DEMO_MODE=true`。

### 方式二：Node.js 本地运行

要求 **Node.js >= 22.5**（直接使用 Node 内置 `node:sqlite`，无需任何 C++ 原生编译）。

```bash
git clone https://github.com/yuesh1/SignKeeper.git
cd SignKeeper
npm install
npm run build

# 启动服务（加上 DEMO_MODE=true 可自动注入演示账号）
DEMO_MODE=true npm start
```

开发模式热重载：

```bash
DEMO_MODE=true npm run dev
```

---

## 阿里云 RAM 最小权限配置（强烈推荐）

切勿直接使用主账号 AccessKey。建议在阿里云 RAM 访问控制中创建独立子账号，并授予以下最小自定义权限策略：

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

## 环境变量说明

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3080` | Web 服务监听端口 |
| `DATA_DIR` | `./data` | SQLite 数据库与自动主密钥存储目录 |
| `ENCRYPTION_KEY` | *(自动生成)* | 凭证加密主密钥；不填时自动生成并保存至 `DATA_DIR/.master.key` (`0600`) |
| `ADMIN_PASSWORD` | *(空)* | 控制台登录密码；留空免密访问，公网部署强烈建议开启 |
| `SCHEDULER_CRON` | `0 * * * *` | 定时检查到期签名的 Cron 表达式（默认每小时整点） |
| `SYNC_CRON` | `0 3 * * *` | 自动同步云端签名/模板及临期预警的 Cron 表达式（默认每日 03:00） |
| `DEMO_MODE` | `false` | 设为 `true` 时首次启动自动加载演示沙盒账号 |
| `TZ` | `Asia/Shanghai` | 容器与调度时区 |

---

## 架构概览

```text
SignKeeper/
├── src/
│   ├── providers/             # 多云短信适配器层
│   │   ├── types.ts           # 标准 SmsProvider 接口
│   │   ├── aliyun.ts          # 阿里云 Dysmsapi 2017-05-25 完整实现（原生 RPC HMAC-SHA1）
│   │   ├── tencent.ts         # 腾讯云短信适配层预留
│   │   ├── huawei.ts          # 华为云短信适配层预留
│   │   └── demo.ts            # 本地演示沙盒适配器
│   ├── services/
│   │   ├── crypto.ts          # AES-256-GCM 凭证加密保险库
│   │   ├── template-params.ts # ${var} 变量解析与合规测试参数生成
│   │   ├── rate-limiter.ts    # 同号码防流控限速与多签名自动错峰引擎
│   │   ├── keepalive.ts       # 同步、模板匹配、180 天倒计时与保活执行引擎
│   │   ├── notifier.ts        # 钉钉 / 飞书 / 企微 / 自定义 Webhook 通知
│   │   └── scheduler.ts       # 内置 node-cron 调度器
│   ├── db/                    # Node 22 内置 node:sqlite 持久化层
│   └── routes/                # REST API 与可选鉴权中间件
├── public/                    # 自托管 Web 管理控制台（原生 HTML/CSS/JS）
├── docs/                      # 开源项目官网（支持 GitHub Pages 一键发布）
└── tests/                     # 单元测试与端到端 API 测试
```

---

## 运行测试

```bash
npm run typecheck
npm test
```

---

## Roadmap & 贡献

- [x] 阿里云短信多账号自动拉取全量签名与模板
- [x] 智能模板变量识别、自动保活调度与 180 天健康度倒计时
- [x] 自动错峰打散与同号码防流控限速
- [x] 钉钉 / 飞书 / 企业微信 / 自定义 Webhook 通知
- [x] 本地 AES-256-GCM 加密 + 可选密码认证 + Docker Compose 一键部署
- [x] 开源项目官网（[`docs/index.html`](docs/index.html) + GitHub Pages 自动部署）
- [ ] 腾讯云短信适配器实现（`DescribeSmsSignList` / `SendSms`）
- [ ] 华为云短信适配器实现
- [ ] 配置导入/导出与 Prometheus 指标端点

欢迎提交 Issue 和 Pull Request！新增云厂商适配器请参考 [CONTRIBUTING.md](CONTRIBUTING.md)。

## License

[MIT License](LICENSE)
