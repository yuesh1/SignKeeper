# SignKeeper

**开源多账号云短信签名自动保活管理平台**

[English](README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/License-MIT-0f766e.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.5-339933.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178c6.svg)](https://www.typescriptlang.org/)
[![Docker GHCR](https://img.shields.io/badge/Docker-GHCR%20amd64%2Farm64-0f766e.svg)](https://github.com/yuesh1/SignKeeper/pkgs/container/signkeeper)
[![项目主页](https://img.shields.io/badge/Homepage-GitHub%20Pages-0f766e.svg)](https://yuesh1.github.io/SignKeeper/)

> **背景痛点**：阿里云等云短信平台规定，短信签名在近 **180 天** 内没有任何发送记录时将被自动冻结为「不可用」，且冻结按签名维度独立执行。对于拥有多个主体账号、多个备用/低频签名的开发者和企业而言，人工记住每半年逐个发短信几乎必然遗漏。
>
> **SignKeeper** 通过 AccessKey 自动拉取您多个账号下的全部签名与已过审模板，自动识别云端已有业务的活跃签名免发保活，并内置定时调度器（默认每 **150 天** 自动错峰保活一次）、运营商真实送达回执追踪与防流控限速，彻底告别签名被冻结的烦恼。

---

## 界面预览

| 签名活跃度总览与 180 天倒计时 | 发送日志与运营商真实回执 (`QuerySendDetails`) |
| :---: | :---: |
| ![SignKeeper 签名保活监控](docs/screenshots/console-signatures.png) | ![SignKeeper 运营商回执日志](docs/screenshots/console-logs.png) |

---

## 核心特性

- **多账号集中纳管**：同时管理多个阿里云账号（以及扩展其他云厂商），支持每日自动同步，新申请通过的签名自动纳入保活监控。
- **零重型依赖原生对接阿里云**：基于 Node 原生 `node:crypto` + `fetch` 直接实现 Dysmsapi (`2017-05-25`) `QuerySmsSignList`、`QuerySmsTemplateList`、`SendSms`、`QuerySendDetails` 与 `QuerySendStatistics`。
- **云端业务活跃自动检测**：同步时自动调用 `QuerySendStatistics` 检查每个签名近 90 天是否已有真实业务发送记录，活跃业务签名自动刷新活跃时间、免发保活短信。
- **场景智能匹配与变量自动生成**：按签名场景自动匹配模板（`验证码类型` 优先匹配 `验证码短信`，`通用类型` 优先匹配 `通知短信`），避免触发 `SMS_SIGNATURE_SCENE_ILLEGAL`，自动解析 `${code}`、`${time}` 等变量并支持单签名独立覆盖。
- **运营商真实送达回执查询**：发信后自动在 12 秒 / 45 秒及每 5 分钟后台轮询 `QuerySendDetails`，实时透出 `已送达手机 (DELIVERED)` 或运营商投递失败原因，并直接展示在「签名保活」主列表和「保活日志」页。
- **自动错峰与防流控限速**：按「账号 + 接收号码」实施分钟间隔（默认 65 秒）、小时上限（默认 3 条）与每日上限（默认 8 条）保护，避免 `isv.BUSINESS_LIMIT_CONTROL`；优先保活最临期签名、多账号轮询错峰，并将下次保活日期向前均匀打散（默认 14 天跨度，绝不超过 180 天红线）。
- **告警去重冷却与月度健康心跳**：支持钉钉（含加签）、飞书、企业微信及自定义 JSON Webhook；同类失败默认 24 小时冷却防刷屏，支持每月 1 日推送健康心跳报告确认服务持续在线。
- **本地加密与一键脱敏备份迁移**：所有密钥与日志手机号均采用 **AES-256-GCM** 加密存入本地 SQLite；支持 `ADMIN_PASSWORD` 登录保护，以及一键导出/导入脱敏 JSON 配置备份（不含明文密钥）。
- **内置演示沙盒 (Demo Mode)**：零凭证体验完整交互流程。

---

## 快速开始

### 方式一：Docker 一条命令启动（官方 GHCR 多架构镜像，推荐）

已自动构建 `linux/amd64` 与 `linux/arm64` 镜像，支持云服务器、群晖/飞牛 NAS 与树莓派：

```bash
docker run -d --name signkeeper \
  -p 3080:3080 \
  -v $(pwd)/data:/app/data \
  -e TZ=Asia/Shanghai \
  -e ADMIN_PASSWORD=你的强密码 \
  --restart unless-stopped \
  ghcr.io/yuesh1/signkeeper:latest
```

### 方式二：Docker Compose 部署（支持免 SSH 自动更新）

```bash
git clone https://github.com/yuesh1/SignKeeper.git
cd SignKeeper
docker compose up -d
```

如需在每次新镜像推送至 GHCR 后**免开放 SSH 自动更新服务器容器**，启用内置的 **Watchtower** Profile 即可（已开启 `WATCHTOWER_LABEL_ENABLE=true`，仅更新 SignKeeper，绝不影响宿主机其他容器）：

```bash
docker compose --profile auto-update up -d
```

启动后访问 `http://<你的服务器IP>:3080`。数据与加密主密钥保存在 `./data` 目录。

### 方式三：Node.js 本地运行

要求 **Node.js >= 22.5**（直接使用 Node 内置 `node:sqlite`，无需 C++ 原生编译）。

```bash
git clone https://github.com/yuesh1/SignKeeper.git
cd SignKeeper
npm install
npm run build

# 启动服务（加上 DEMO_MODE=true 可自动注入演示账号）
DEMO_MODE=true npm start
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
        "dysms:QuerySendDetails",
        "dysms:QuerySendStatistics"
      ],
      "Resource": "*"
    }
  ]
}
```

> `dysms:QuerySendDetails` 用于查询运营商真实送达回执；`dysms:QuerySendStatistics` 用于同步时自动检测云端已有业务发送的活跃签名（未授权时自动跳过，不影响正常同步与保活）。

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

## 运行测试

```bash
npm run typecheck
npm test
```

---

## Roadmap & 贡献

- [x] 阿里云短信多账号自动拉取全量签名与模板
- [x] 云端业务活跃检测（`QuerySendStatistics`）免发活跃签名
- [x] 签名场景 × 模板类型智能匹配与变量自动生成
- [x] 运营商真实送达回执查询（`QuerySendDetails`）与主列表透出
- [x] 自动错峰打散与同号码防流控限速
- [x] 钉钉 / 飞书 / 企微 / 自定义 Webhook 通知、失败冷却去重与月度健康心跳
- [x] 本地 AES-256-GCM 加密、密码认证与脱敏配置导出/导入备份
- [x] GHCR 多架构 Docker 镜像自动发布与 GitHub Pages 开源主页
- [ ] 腾讯云短信适配器实现（`DescribeSmsSignList` / `SendSms`）
- [ ] 华为云短信适配器实现
- [ ] 控制台界面中英文切换（i18n）

欢迎提交 Issue 和 Pull Request！新增云厂商适配器请参考 [CONTRIBUTING.md](CONTRIBUTING.md)。

## License

[MIT License](LICENSE)
