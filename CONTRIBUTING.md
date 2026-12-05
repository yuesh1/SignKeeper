# Contributing to SignKeeper

感谢你关注并为 **SignKeeper** 做出贡献！无论是修复 Bug、完善文档、优化界面，还是扩展新的云短信厂商适配器，都非常欢迎提交 Pull Request。

## 本地开发环境

要求 **Node.js >= 22.5**。

```bash
git clone https://github.com/yuesh1/SignKeeper.git
cd SignKeeper
npm install

# 启动带演示数据的开发服务
DEMO_MODE=true npm run dev
```

提交 PR 前请确认所有检查通过：

```bash
npm run typecheck
npm test
npm run build
```

---

## 如何扩展新的云短信厂商适配器（例如腾讯云 / 华为云）

SignKeeper 采用标准化的多云适配接口 [`SmsProvider`](src/providers/types.ts)，新增一个云厂商只需要 3 步：

### 1. 实现 `SmsProvider` 接口

参考 [`src/providers/aliyun.ts`](src/providers/aliyun.ts) 与 [`src/providers/tencent.ts`](src/providers/tencent.ts)，实现以下 4 个方法：

- `testConnection(credentials)`: 校验密钥与权限是否可用
- `listSigns(credentials)`: 分页拉取该账号下所有签名，映射到统一 `RemoteSign[]`
- `listTemplates(credentials)`: 分页拉取该账号下所有模板，映射到统一 `RemoteTemplate[]`
- `sendSms(credentials, request)`: 发送单条保活短信并返回 `SendSmsResult`

并将 `meta.implemented` 设置为 `true`。

### 2. 注册到 `ProviderRegistry`

在 [`src/providers/registry.ts`](src/providers/registry.ts) 中注册新 Provider（腾讯云和华为云的骨架已预先注册）。

### 3. 编写单元测试

在 `tests/` 目录下为你的签名算法、分页拉取和发信逻辑编写使用 Mock `fetch` 的单元测试（参考 [`tests/aliyun.test.ts`](tests/aliyun.test.ts)），确保无需真实 AK 即可在 CI 中稳定通过。

---

## 安全注意事项

- 切勿在提交记录、测试或 Issue 中包含真实的 AccessKey ID / Secret、真实手机号或 Webhook Token。
- 所有敏感凭据在落盘前必须经过 `CryptoVault.encrypt()`，且不得在任何 API 响应中返回明文。
