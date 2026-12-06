import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type AppRuntime } from '../src/app.js';
import type { AppConfig } from '../src/config.js';

function makeConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    port: 0,
    dataDir: '/tmp/signkeeper-test',
    dbPath: ':memory:',
    encryptionKey: 'test-encryption-key-for-api-suite',
    schedulerCron: '0 * * * *',
    syncCron: '0 3 * * *',
    demoMode: false,
    ...overrides,
  };
}

describe('SignKeeper REST API end-to-end', () => {
  let runtime: AppRuntime | null = null;
  let server: ReturnType<AppRuntime['app']['listen']> | null = null;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
    runtime?.close();
    runtime = null;
  });

  async function startServer(configOverrides: Partial<AppConfig> = {}): Promise<string> {
    runtime = createApp(makeConfig(configOverrides), { dbPath: ':memory:' });
    server = runtime.app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const addr = server.address() as AddressInfo;
    return `http://127.0.0.1:${addr.port}`;
  }

  it('seeds demo data, executes keep-alive on due signs, and records audit logs', async () => {
    const baseUrl = await startServer();

    // Seed demo accounts
    const seedRes = await fetch(`${baseUrl}/api/demo/seed`, { method: 'POST' });
    expect(seedRes.status).toBe(200);
    const seedJson = (await seedRes.json()) as { accountsCreated: number; signsSynced: number };
    expect(seedJson.accountsCreated).toBe(2);
    expect(seedJson.signsSynced).toBeGreaterThanOrEqual(5);

    // Fetch overview & signs
    const overview = (await fetch(`${baseUrl}/api/overview`).then((r) => r.json())) as {
      stats: { totalAccounts: number; dueCount: number };
      hasDemoAccount: boolean;
    };
    expect(overview.stats.totalAccounts).toBe(2);
    expect(overview.stats.dueCount).toBeGreaterThanOrEqual(2);
    expect(overview.hasDemoAccount).toBe(true);

    // Test single-sign configuration update & manual keep-alive
    const signsList = (await fetch(`${baseUrl}/api/signs`).then((r) => r.json())) as {
      signs: Array<{ id: number; accountId: number; signName: string; auditStatus: string; healthStatus: string }>;
    };
    const healthySign = signsList.signs.find(
      (s) => s.auditStatus === 'APPROVED' && s.healthStatus === 'healthy'
    );
    expect(healthySign).toBeDefined();

    const patchSignRes = await fetch(`${baseUrl}/api/signs/${healthySign!.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cycleDaysOverride: 120 }),
    });
    expect(patchSignRes.status).toBe(200);

    // Send one manual keep-alive on Account A's phone (starts 65s cooldown for Account A's phone)
    const singleKeepAliveRes = await fetch(`${baseUrl}/api/signs/${healthySign!.id}/keepalive`, {
      method: 'POST',
    });
    expect(singleKeepAliveRes.status).toBe(200);
    const singleJson = (await singleKeepAliveRes.json()) as {
      outcome: { result: { countsAsKeepAlive: boolean } };
      sign: { effectiveCycleDays: number; healthStatus: string };
    };
    expect(singleJson.outcome.result.countsAsKeepAlive).toBe(true);
    expect(singleJson.sign.effectiveCycleDays).toBe(120);
    expect(singleJson.sign.healthStatus).toBe('healthy');

    // Immediately running due keep-alives under default 65s min-interval:
    // Account B's due sign (different phone) succeeds, while Account A's due sign (same phone) is cleanly deferred!
    const dueWithLimitRes = (await fetch(`${baseUrl}/api/keepalive/due`, { method: 'POST' }).then((r) =>
      r.json()
    )) as {
      results: Array<{ deferred?: boolean; result: { countsAsKeepAlive: boolean; code: string } }>;
      summary: { total: number; succeeded: number; deferred: number };
    };
    expect(dueWithLimitRes.summary.succeeded).toBe(1);
    expect(dueWithLimitRes.summary.deferred).toBe(1);
    expect(dueWithLimitRes.results.some((r) => r.deferred && r.result.code === 'RATE_LIMIT_DEFERRED')).toBe(true);

    // Relax min-interval to 0 and set hourly cap to 2, then verify remaining due sign completes
    const updateSettingsRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rateLimitMinIntervalSec: 0, rateLimitMaxPerHour: 2 }),
    });
    expect(updateSettingsRes.status).toBe(200);

    const dueRemainingRes = (await fetch(`${baseUrl}/api/keepalive/due`, { method: 'POST' }).then((r) =>
      r.json()
    )) as {
      summary: { succeeded: number; deferred: number };
    };
    expect(dueRemainingRes.summary.succeeded).toBe(1);
    expect(dueRemainingRes.summary.deferred).toBe(0);

    // Now Account A has used 2/2 hourly quota — batch keep-alive on Account A must defer all 3 signs!
    const accBatchRes = (await fetch(`${baseUrl}/api/accounts/${healthySign!.accountId}/keepalive`, {
      method: 'POST',
    }).then((r) => r.json())) as {
      summary: { total: number; succeeded: number; deferred: number };
    };
    expect(accBatchRes.summary.total).toBe(3);
    expect(accBatchRes.summary.succeeded).toBe(0);
    expect(accBatchRes.summary.deferred).toBe(3);

    // Verify due count dropped to 0 and logs recorded
    const overviewAfter = (await fetch(`${baseUrl}/api/overview`).then((r) => r.json())) as {
      stats: { dueCount: number };
    };
    expect(overviewAfter.stats.dueCount).toBe(0);

    const logs = (await fetch(`${baseUrl}/api/logs`).then((r) => r.json())) as {
      logs: Array<{ id: number; signName: string; countsAsKeepalive: boolean; receiptStatus: string }>;
    };
    expect(logs.logs.length).toBeGreaterThanOrEqual(3);

    // Newly sent logs start as 'pending' receipt and transition to 'delivered' upon querying receipt
    const pendingLog = logs.logs.find((l) => l.receiptStatus === 'pending');
    expect(pendingLog).toBeDefined();

    const singleReceiptRes = await fetch(`${baseUrl}/api/logs/${pendingLog!.id}/receipt`, {
      method: 'POST',
    });
    expect(singleReceiptRes.status).toBe(200);
    const singleReceiptJson = (await singleReceiptRes.json()) as {
      ok: boolean;
      log: { receiptStatus: string; receiptCode: string };
    };
    expect(singleReceiptJson.ok).toBe(true);
    expect(singleReceiptJson.log.receiptStatus).toBe('delivered');
    expect(singleReceiptJson.log.receiptCode).toBe('DELIVERED');

    // Batch refresh remaining pending receipts
    const batchReceiptRes = (await fetch(`${baseUrl}/api/logs/receipts/refresh`, {
      method: 'POST',
    }).then((r) => r.json())) as { summary: { total: number; delivered: number } };
    expect(batchReceiptRes.summary.total).toBeGreaterThanOrEqual(1);
    expect(batchReceiptRes.summary.delivered).toBe(batchReceiptRes.summary.total);

    // Verify latestReceipt is surfaced directly on /api/signs
    const signsAfter = (await fetch(`${baseUrl}/api/signs`).then((r) => r.json())) as {
      signs: Array<{ latestReceipt: { status: string } | null }>;
    };
    expect(signsAfter.signs.some((s) => s.latestReceipt?.status === 'delivered')).toBe(true);

    // Verify Health Digest endpoint
    const digestRes = await fetch(`${baseUrl}/api/digest/send`, { method: 'POST' });
    expect(digestRes.status).toBe(200);
    const digestJson = (await digestRes.json()) as { summary: string; sentWebhooks: number };
    expect(digestJson.summary).toContain('SignKeeper');

    // Verify Sanitized Backup Export & Import (no raw secrets leaked)
    const backup = (await fetch(`${baseUrl}/api/backup/export`).then((r) => r.json())) as {
      schemaVersion: number;
      settings: Record<string, unknown>;
      accounts: Array<Record<string, unknown>>;
    };
    expect(backup.schemaVersion).toBe(1);
    expect(backup.accounts.length).toBe(2);
    expect(JSON.stringify(backup)).not.toContain('demo-secret-main-01');

    // Mutate settings & restore via backup import
    backup.settings.alertCooldownHours = 12;
    const importRes = await fetch(`${baseUrl}/api/backup/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(backup),
    });
    expect(importRes.status).toBe(200);
    const importJson = (await importRes.json()) as {
      ok: boolean;
      settingsUpdated: boolean;
      accountsMatched: number;
      signOverridesApplied: number;
    };
    expect(importJson.ok).toBe(true);
    expect(importJson.settingsUpdated).toBe(true);
    expect(importJson.accountsMatched).toBe(2);
    expect(importJson.signOverridesApplied).toBeGreaterThanOrEqual(1);

    const settingsAfterImport = (await fetch(`${baseUrl}/api/settings`).then((r) => r.json())) as {
      settings: { alertCooldownHours: number };
    };
    expect(settingsAfterImport.settings.alertCooldownHours).toBe(12);

    // Verify Webhook CRUD hides raw secret/URL
    const whCreate = await fetch(`${baseUrl}/api/webhooks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '运维群',
        type: 'dingtalk',
        url: 'https://oapi.dingtalk.com/robot/send?access_token=secret_token_xyz',
        secret: 'SEC_my_secret',
      }),
    });
    expect(whCreate.status).toBe(201);
    const whJson = (await whCreate.json()) as { webhook: { id: number; urlMasked: string; hasSecret: boolean } };
    expect(whJson.webhook.hasSecret).toBe(true);
    expect(whJson.webhook.urlMasked).not.toContain('secret_token_xyz');

    const whDel = await fetch(`${baseUrl}/api/webhooks/${whJson.webhook.id}`, { method: 'DELETE' });
    expect(whDel.status).toBe(200);

    // Verify raw secrets are never exposed by /api/accounts
    const accountsRes = (await fetch(`${baseUrl}/api/accounts`).then((r) => r.json())) as {
      accounts: Array<Record<string, unknown>>;
    };
    for (const acc of accountsRes.accounts) {
      expect(acc.accessKeySecret).toBeUndefined();
      expect(acc.hasSecret).toBe(true);
    }
  });

  it('enforces ADMIN_PASSWORD when configured', async () => {
    const baseUrl = await startServer({ adminPassword: 'top-secret-password' });

    // Health endpoint stays accessible
    const health = await fetch(`${baseUrl}/api/health`);
    expect(health.status).toBe(200);

    // Protected endpoint rejects unauthenticated request
    const unauth = await fetch(`${baseUrl}/api/overview`);
    expect(unauth.status).toBe(401);

    // Wrong password rejected
    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong' }),
    });
    expect(badLogin.status).toBe(401);

    // Correct password sets cookie and unlocks API
    const goodLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'top-secret-password' }),
    });
    expect(goodLogin.status).toBe(200);
    const cookie = goodLogin.headers.get('set-cookie')?.split(';')[0] ?? '';

    const authed = await fetch(`${baseUrl}/api/overview`, {
      headers: { Cookie: cookie },
    });
    expect(authed.status).toBe(200);
  });
});
