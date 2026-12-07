import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { SignKeeperRepository } from '../db/repository.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { CryptoVault } from '../services/crypto.js';
import type { KeepAliveService } from '../services/keepalive.js';
import type { WebhookNotifier } from '../services/notifier.js';
import type { KeepAliveScheduler } from '../services/scheduler.js';

const providerEnum = z.enum(['aliyun', 'tencent', 'huawei', 'demo']);
const webhookTypeEnum = z.enum(['dingtalk', 'feishu', 'wecom', 'custom']);

const createAccountSchema = z.object({
  name: z.string().trim().min(1, '请填写账号备注名称').max(80),
  provider: providerEnum.default('aliyun'),
  accessKeyId: z.string().trim().min(1, '请填写 AccessKey ID').max(128),
  accessKeySecret: z.string().trim().min(1, '请填写 AccessKey Secret').max(256),
  region: z.string().trim().max(64).optional().default('cn-hangzhou'),
  defaultPhone: z.string().trim().max(32).optional().default(''),
  defaultTemplateCode: z.string().trim().max(64).optional().default(''),
  cycleDays: z.coerce.number().int().min(1).max(175).optional().default(150),
  autoDiscover: z.boolean().optional().default(true),
  enabled: z.boolean().optional().default(true),
  syncImmediately: z.boolean().optional().default(true),
});

const updateAccountSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  accessKeyId: z.string().trim().min(1).max(128).optional(),
  accessKeySecret: z.string().trim().max(256).optional(),
  region: z.string().trim().max(64).optional(),
  defaultPhone: z.string().trim().max(32).optional(),
  defaultTemplateCode: z.string().trim().max(64).optional(),
  cycleDays: z.coerce.number().int().min(1).max(175).optional(),
  autoDiscover: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

const testAccountSchema = z.object({
  accountId: z.coerce.number().int().positive().optional(),
  provider: providerEnum.optional(),
  accessKeyId: z.string().trim().optional(),
  accessKeySecret: z.string().trim().optional(),
  region: z.string().trim().optional(),
});

const updateSignSchema = z.object({
  enabled: z.boolean().optional(),
  phoneOverride: z.string().trim().max(32).nullable().optional(),
  templateCodeOverride: z.string().trim().max(64).nullable().optional(),
  templateParamsOverride: z.record(z.string(), z.string()).nullable().optional(),
  cycleDaysOverride: z.coerce.number().int().min(1).max(175).nullable().optional(),
});

const createWebhookSchema = z.object({
  name: z.string().trim().min(1, '请填写通知渠道名称').max(80),
  type: webhookTypeEnum,
  url: z.string().trim().url('请填写有效的 Webhook URL'),
  secret: z.string().trim().max(256).optional(),
  enabled: z.boolean().optional().default(true),
  notifyOnSuccess: z.boolean().optional().default(true),
  notifyOnFailure: z.boolean().optional().default(true),
  notifyOnWarning: z.boolean().optional().default(true),
});

const updateWebhookSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  type: webhookTypeEnum.optional(),
  url: z.string().trim().url().optional(),
  secret: z.string().trim().max(256).nullable().optional(),
  enabled: z.boolean().optional(),
  notifyOnSuccess: z.boolean().optional(),
  notifyOnFailure: z.boolean().optional(),
  notifyOnWarning: z.boolean().optional(),
});

const updateSettingsSchema = z.object({
  defaultCycleDays: z.coerce.number().int().min(1).max(175).optional(),
  warningThresholdDays: z.coerce.number().int().min(1).max(90).optional(),
  freezeWindowDays: z.coerce.number().int().min(30).max(365).optional(),
  autoSyncEnabled: z.boolean().optional(),
  schedulerEnabled: z.boolean().optional(),
  rateLimitMaxPerHour: z.coerce.number().int().min(0).max(100).optional(),
  rateLimitMaxPerDay: z.coerce.number().int().min(0).max(500).optional(),
  rateLimitMinIntervalSec: z.coerce.number().int().min(0).max(3600).optional(),
  staggerSpreadDays: z.coerce.number().int().min(0).max(60).optional(),
  detectCloudActivity: z.boolean().optional(),
  alertCooldownHours: z.coerce.number().int().min(0).max(168).optional(),
  monthlyDigestEnabled: z.boolean().optional(),
});

export interface ApiDependencies {
  repo: SignKeeperRepository;
  providers: ProviderRegistry;
  keepAlive: KeepAliveService;
  notifier: WebhookNotifier;
  scheduler: KeepAliveScheduler;
  vault: CryptoVault;
  authEnabled: boolean;
}

export function createApiRouter(deps: ApiDependencies): Router {
  const router = Router();
  const { repo, providers, keepAlive, notifier, scheduler, vault, authEnabled } = deps;

  router.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', service: 'SignKeeper', timestamp: new Date().toISOString() });
  });

  router.get('/providers', (_req: Request, res: Response) => {
    res.json({ providers: providers.listMeta() });
  });

  router.get('/overview', (_req: Request, res: Response) => {
    const accounts = repo.listAccounts();
    const signs = keepAlive.listEnrichedSigns();
    const logs = repo.listLogs(15);
    const settings = repo.getSettings();

    const approvedSigns = signs.filter((s) => s.auditStatus === 'APPROVED');
    const monitoredSigns = approvedSigns.filter((s) => s.enabled && s.accountEnabled);
    const configErrorCount = monitoredSigns.filter((s) => s.healthStatus === 'config_error').length;
    const attentionCount = monitoredSigns.filter(
      (s) =>
        s.healthStatus === 'due' ||
        s.healthStatus === 'warning' ||
        s.healthStatus === 'never_sent' ||
        s.healthStatus === 'config_error'
    ).length;
    const dueCount = monitoredSigns.filter(
      (s) => s.healthStatus === 'due' || s.healthStatus === 'never_sent'
    ).length;
    const healthyCount = monitoredSigns.filter((s) => s.healthStatus === 'healthy').length;

    const recentSuccess = logs.filter((l) => l.countsAsKeepalive).length;

    res.json({
      stats: {
        totalAccounts: accounts.length,
        enabledAccounts: accounts.filter((a) => a.enabled).length,
        totalSigns: signs.length,
        approvedSigns: approvedSigns.length,
        monitoredSigns: monitoredSigns.length,
        healthyCount,
        attentionCount,
        dueCount,
        configErrorCount,
        recentSuccessCount: recentSuccess,
      },
      scheduler: scheduler.getStatus(),
      security: {
        encryptionActive: true,
        encryptionKeySource: vault.source,
        authEnabled,
      },
      settings,
      hasDemoAccount: accounts.some((a) => a.provider === 'demo'),
    });
  });

  // ==================== Accounts ====================

  router.get('/accounts', (_req: Request, res: Response) => {
    res.json({ accounts: repo.listAccounts() });
  });

  router.post('/accounts/test', async (req: Request, res: Response) => {
    const parsed = testAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数无效' });
      return;
    }

    const data = parsed.data;
    let providerId = data.provider;
    let accessKeyId = data.accessKeyId;
    let accessKeySecret = data.accessKeySecret;
    let region = data.region || 'cn-hangzhou';

    if (data.accountId) {
      const existing = repo.getAccountWithSecret(data.accountId);
      if (!existing) {
        res.status(404).json({ error: '账号不存在' });
        return;
      }
      providerId = existing.provider;
      accessKeyId = accessKeyId || existing.accessKeyId;
      accessKeySecret = accessKeySecret || existing.accessKeySecret;
      region = data.region || existing.region;
    }

    if (!providerId || !accessKeyId || !accessKeySecret) {
      res.status(400).json({ error: '请填写完整的云厂商与 AccessKey 凭证' });
      return;
    }

    const provider = providers.get(providerId);
    const result = await provider.testConnection({ accessKeyId, accessKeySecret, region });
    res.json(result);
  });

  router.post('/accounts', async (req: Request, res: Response) => {
    const parsed = createAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数无效' });
      return;
    }

    const { syncImmediately, ...input } = parsed.data;
    const id = repo.createAccount(input);

    let syncResult = null;
    if (syncImmediately) {
      syncResult = await keepAlive.syncAccount(id);
    }

    const account = repo.listAccounts().find((a) => a.id === id);
    res.status(201).json({ account, syncResult });
  });

  router.patch('/accounts/:id', (req: Request, res: Response) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: '无效的账号 ID' });
      return;
    }
    const parsed = updateAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数无效' });
      return;
    }

    const updated = repo.updateAccount(id, parsed.data);
    if (!updated) {
      res.status(404).json({ error: '账号不存在' });
      return;
    }

    const account = repo.listAccounts().find((a) => a.id === id);
    res.json({ account });
  });

  router.delete('/accounts/:id', (req: Request, res: Response) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: '无效的账号 ID' });
      return;
    }
    const ok = repo.deleteAccount(id);
    if (!ok) {
      res.status(404).json({ error: '账号不存在' });
      return;
    }
    res.json({ ok: true });
  });

  router.post('/accounts/:id/sync', async (req: Request, res: Response) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: '无效的账号 ID' });
      return;
    }
    try {
      const result = await keepAlive.syncAccount(id);
      res.json(result);
    } catch (error) {
      res.status(404).json({ error: error instanceof Error ? error.message : '同步失败' });
    }
  });

  router.post('/sync-all', async (_req: Request, res: Response) => {
    const results = await keepAlive.syncAllEnabledAccounts();
    res.json({ results });
  });

  router.post('/accounts/:id/keepalive', async (req: Request, res: Response) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: '无效的账号 ID' });
      return;
    }
    const results = await keepAlive.keepAliveAccount(id, 'batch', { allowIntervalWait: false });
    const succeeded = results.filter((r) => r.result.countsAsKeepAlive).length;
    const deferred = results.filter((r) => r.deferred).length;
    res.json({
      results,
      summary: { total: results.length, succeeded, deferred, failed: results.length - succeeded - deferred },
    });
  });

  // ==================== Signs & Templates ====================

  router.get('/signs', (req: Request, res: Response) => {
    const accountIdRaw = req.query.accountId ? Number.parseInt(String(req.query.accountId), 10) : undefined;
    const accountId = accountIdRaw && Number.isFinite(accountIdRaw) ? accountIdRaw : undefined;
    res.json({ signs: keepAlive.listEnrichedSigns(accountId) });
  });

  router.patch('/signs/:id', (req: Request, res: Response) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: '无效的签名 ID' });
      return;
    }
    const parsed = updateSignSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数无效' });
      return;
    }

    const ok = repo.updateSignConfig(id, parsed.data);
    if (!ok) {
      res.status(404).json({ error: '签名不存在' });
      return;
    }
    const sign = keepAlive.listEnrichedSigns().find((s) => s.id === id);
    res.json({ sign });
  });

  router.post('/signs/:id/keepalive', async (req: Request, res: Response) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: '无效的签名 ID' });
      return;
    }
    try {
      const outcome = await keepAlive.keepAliveSign(id, 'manual');
      const sign = keepAlive.listEnrichedSigns().find((s) => s.id === id);
      res.json({ outcome, sign });
    } catch (error) {
      res.status(404).json({ error: error instanceof Error ? error.message : '保活执行失败' });
    }
  });

  router.post('/keepalive/due', async (_req: Request, res: Response) => {
    const results = await keepAlive.runDueKeepAlives('batch', { allowIntervalWait: false });
    const succeeded = results.filter((r) => r.result.countsAsKeepAlive).length;
    const deferred = results.filter((r) => r.deferred).length;
    res.json({
      results,
      summary: { total: results.length, succeeded, deferred, failed: results.length - succeeded - deferred },
    });
  });

  router.get('/templates', (req: Request, res: Response) => {
    const accountIdRaw = req.query.accountId ? Number.parseInt(String(req.query.accountId), 10) : undefined;
    const accountId = accountIdRaw && Number.isFinite(accountIdRaw) ? accountIdRaw : undefined;
    res.json({ templates: repo.listTemplates(accountId) });
  });

  // ==================== Logs ====================

  router.get('/logs', (req: Request, res: Response) => {
    const limit = req.query.limit ? Number.parseInt(String(req.query.limit), 10) : 100;
    const accountIdRaw = req.query.accountId ? Number.parseInt(String(req.query.accountId), 10) : undefined;
    const accountId = accountIdRaw && Number.isFinite(accountIdRaw) ? accountIdRaw : undefined;
    res.json({ logs: repo.listLogs(Number.isFinite(limit) ? limit : 100, accountId) });
  });

  router.post('/logs/:id/receipt', async (req: Request, res: Response) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: '无效的日志 ID' });
      return;
    }
    try {
      const outcome = await keepAlive.refreshLogReceipt(id);
      res.json(outcome);
    } catch (error) {
      res.status(404).json({ error: error instanceof Error ? error.message : '回执查询失败' });
    }
  });

  router.post('/logs/receipts/refresh', async (_req: Request, res: Response) => {
    const results = await keepAlive.refreshPendingReceipts(30);
    const delivered = results.filter((r) => r.receipt.status === 'delivered').length;
    const failed = results.filter((r) => r.receipt.status === 'failed').length;
    const pending = results.filter((r) => r.receipt.status === 'pending').length;
    res.json({
      results,
      summary: { total: results.length, delivered, failed, pending },
    });
  });

  // ==================== Webhooks ====================

  router.get('/webhooks', (_req: Request, res: Response) => {
    res.json({ webhooks: repo.listWebhooks(false) });
  });

  router.post('/webhooks', (req: Request, res: Response) => {
    const parsed = createWebhookSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数无效' });
      return;
    }
    const id = repo.createWebhook(parsed.data);
    const webhook = repo.listWebhooks(false).find((w) => w.id === id);
    res.status(201).json({ webhook });
  });

  router.patch('/webhooks/:id', (req: Request, res: Response) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: '无效的 Webhook ID' });
      return;
    }
    const parsed = updateWebhookSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数无效' });
      return;
    }
    const ok = repo.updateWebhook(id, parsed.data);
    if (!ok) {
      res.status(404).json({ error: 'Webhook 不存在' });
      return;
    }
    const webhook = repo.listWebhooks(false).find((w) => w.id === id);
    res.json({ webhook });
  });

  router.delete('/webhooks/:id', (req: Request, res: Response) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: '无效的 Webhook ID' });
      return;
    }
    const ok = repo.deleteWebhook(id);
    if (!ok) {
      res.status(404).json({ error: 'Webhook 不存在' });
      return;
    }
    res.json({ ok: true });
  });

  router.post('/webhooks/:id/test', async (req: Request, res: Response) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: '无效的 Webhook ID' });
      return;
    }
    const webhook = repo.getWebhookWithSecret(id);
    if (!webhook) {
      res.status(404).json({ error: 'Webhook 不存在' });
      return;
    }

    const result = await notifier.sendToWebhook(webhook, {
      event: 'test',
      title: 'SignKeeper 通知通道连通性测试',
      summary: '如果你收到了这条消息，说明 Webhook 通知已配置成功！',
      details: [
        { label: '通道名称', value: webhook.name },
        { label: '通道类型', value: webhook.type },
        { label: '状态', value: '正常' },
      ],
    });
    res.json(result);
  });

  // ==================== Settings & Demo ====================

  router.get('/settings', (_req: Request, res: Response) => {
    res.json({
      settings: repo.getSettings(),
      scheduler: scheduler.getStatus(),
    });
  });

  router.patch('/settings', (req: Request, res: Response) => {
    const parsed = updateSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || '参数无效' });
      return;
    }
    const settings = repo.updateSettings(parsed.data);
    res.json({ settings });
  });

  router.post('/digest/send', async (_req: Request, res: Response) => {
    const result = await keepAlive.sendHealthDigest('manual');
    res.json(result);
  });

  router.get('/backup/export', (_req: Request, res: Response) => {
    const backup = repo.exportSanitizedBackup();
    const dateTag = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Disposition', `attachment; filename="signkeeper-backup-${dateTag}.json"`);
    res.json(backup);
  });

  router.post('/backup/import', (req: Request, res: Response) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || body.schemaVersion !== 1) {
      res.status(400).json({ error: '备份文件格式不正确（需要 schemaVersion: 1 的 SignKeeper 备份 JSON）' });
      return;
    }
    const result = repo.importSanitizedBackup(body);
    res.json({ ok: true, ...result });
  });

  router.post('/demo/seed', async (_req: Request, res: Response) => {
    const summary = await keepAlive.seedDemoData();
    res.json({ ok: true, ...summary });
  });

  return router;
}
