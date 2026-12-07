import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../src/db/database.js';
import { SignKeeperRepository } from '../src/db/repository.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import type { SmsProvider, SendSmsResult } from '../src/providers/types.js';
import { CryptoVault } from '../src/services/crypto.js';
import { KeepAliveService } from '../src/services/keepalive.js';
import { WebhookNotifier } from '../src/services/notifier.js';
import { classifyFailureCode, evaluateRetryDecision } from '../src/services/retry-policy.js';

function createMockProvider(sendSmsImpl: () => Promise<SendSmsResult>): SmsProvider {
  return {
    meta: {
      id: 'aliyun',
      name: 'Mock Aliyun',
      implemented: true,
      freezeWindowDays: 180,
      recommendedCycleDays: 150,
      description: 'Mock provider for retry policy tests',
      requiredPermissions: [],
    },
    testConnection: async () => ({ ok: true, message: 'ok', signCount: 1, templateCount: 1 }),
    listSigns: async () => [
      {
        signName: '测试保活签名',
        auditStatus: 'APPROVED',
        rawStatus: 'AUDIT_STATE_PASS',
        businessType: '通用类型',
      },
    ],
    listTemplates: async () => [
      {
        templateCode: 'SMS_TEST_001',
        templateName: '测试通知模板',
        templateContent: '您的业务编码为 ${code}，有效期 ${time} 分钟。',
        templateType: '通知短信',
        auditStatus: 'APPROVED',
        associatedSignName: '测试保活签名',
        variables: ['code', 'time'],
      },
    ],
    sendSms: sendSmsImpl,
  };
}

describe('Retry policy classification and circuit breaker (Issue #1)', () => {
  it('classifies deterministic validation/auth errors as non_retryable and transient errors as transient', () => {
    expect(classifyFailureCode('isv.TEMPLATE_PARAMS_ILLEGAL')).toBe('non_retryable');
    expect(classifyFailureCode('isv.SMS_SIGNATURE_SCENE_ILLEGAL')).toBe('non_retryable');
    expect(classifyFailureCode('isv.MOBILE_NUMBER_ILLEGAL')).toBe('non_retryable');
    expect(classifyFailureCode('isv.SOME_UNKNOWN_ISV_VALIDATION')).toBe('non_retryable');
    expect(classifyFailureCode('InvalidAccessKeyId.NotFound')).toBe('non_retryable');
    expect(classifyFailureCode('PRECONDITION_FAILED')).toBe('non_retryable');

    expect(classifyFailureCode('NETWORK_ERROR')).toBe('transient');
    expect(classifyFailureCode('isv.BUSINESS_LIMIT_CONTROL')).toBe('transient');
    expect(classifyFailureCode('isv.AMOUNT_NOT_ENOUGH')).toBe('transient');
    expect(classifyFailureCode('isv.SYSTEM_ERROR')).toBe('transient');
    expect(classifyFailureCode('isv.DAY_LIMIT_CONTROL')).toBe('transient');
  });

  it('computes immediate pause for non-retryable errors and exponential backoff for transient errors', () => {
    const now = new Date('2026-12-07T01:00:00.000Z');

    const nonRetryable = evaluateRetryDecision('isv.TEMPLATE_PARAMS_ILLEGAL', 1, now);
    expect(nonRetryable.category).toBe('non_retryable');
    expect(nonRetryable.shouldPauseScheduled).toBe(true);
    expect(nonRetryable.retryAfterIso).toBeNull();

    const transient1 = evaluateRetryDecision('NETWORK_ERROR', 1, now);
    expect(transient1.shouldPauseScheduled).toBe(false);
    expect(transient1.retryAfterIso).toBe('2026-12-07T02:00:00.000Z'); // +1h

    const transient2 = evaluateRetryDecision('NETWORK_ERROR', 2, now);
    expect(transient2.retryAfterIso).toBe('2026-12-07T07:00:00.000Z'); // +6h

    const transient3 = evaluateRetryDecision('NETWORK_ERROR', 3, now);
    expect(transient3.retryAfterIso).toBe('2026-12-08T01:00:00.000Z'); // +24h

    const balance1 = evaluateRetryDecision('isv.AMOUNT_NOT_ENOUGH', 1, now);
    expect(balance1.shouldPauseScheduled).toBe(false);
    expect(balance1.retryAfterIso).toBe('2026-12-07T07:00:00.000Z'); // +6h

    const balance2 = evaluateRetryDecision('isv.AMOUNT_NOT_ENOUGH', 2, now);
    expect(balance2.retryAfterIso).toBe('2026-12-08T01:00:00.000Z'); // +24h
  });

  it('pauses scheduled retries immediately on isv.TEMPLATE_PARAMS_ILLEGAL and resumes after sign config update', async () => {
    const db = openDatabase(':memory:');
    const repo = new SignKeeperRepository(db, new CryptoVault({ envKey: 'test-key' }));

    let shouldSucceed = false;
    const sendSmsSpy = vi.fn(async (): Promise<SendSmsResult> => {
      if (!shouldSucceed) {
        return {
          success: false,
          countsAsKeepAlive: false,
          code: 'isv.TEMPLATE_PARAMS_ILLEGAL',
          message: '阿里云接口拒绝（isv.TEMPLATE_PARAMS_ILLEGAL）：模板变量不合法',
          durationMs: 42,
        };
      }
      return {
        success: true,
        countsAsKeepAlive: true,
        code: 'OK',
        message: '阿里云短信接口已受理',
        bizId: 'biz-recovered-1',
        durationMs: 38,
      };
    });

    const registry = new ProviderRegistry([createMockProvider(sendSmsSpy)]);

    const service = new KeepAliveService(repo, registry, new WebhookNotifier(repo));
    const accId = repo.createAccount({
      name: '主账号',
      provider: 'aliyun',
      accessKeyId: 'LTAI_TEST',
      accessKeySecret: 'SECRET_TEST',
      defaultPhone: '13800138000',
    });
    await service.syncAccount(accId);

    const t0 = new Date('2026-12-07T01:00:00.000Z');
    const firstRun = await service.runDueKeepAlives('scheduled', t0);
    expect(firstRun).toHaveLength(1);
    expect(firstRun[0].result.code).toBe('isv.TEMPLATE_PARAMS_ILLEGAL');
    expect(firstRun[0].retryDecision?.shouldPauseScheduled).toBe(true);
    expect(sendSmsSpy).toHaveBeenCalledTimes(1);

    const [signAfterFail] = service.listEnrichedSigns(accId, t0);
    expect(signAfterFail.retryPaused).toBe(true);
    expect(signAfterFail.consecutiveFailures).toBe(1);
    expect(signAfterFail.healthStatus).toBe('config_error');

    // Subsequent hourly cron runs must NOT retry the broken sign
    const t1 = new Date('2026-12-07T02:00:00.000Z');
    const secondRun = await service.runDueKeepAlives('scheduled', t1);
    expect(secondRun).toHaveLength(0);
    expect(sendSmsSpy).toHaveBeenCalledTimes(1);

    // Editing sign config clears the circuit breaker so scheduling resumes
    shouldSucceed = true;
    repo.updateSignConfig(signAfterFail.id, {
      templateParamsOverride: { code: '123456', time: '5' },
    });

    const [signAfterEdit] = service.listEnrichedSigns(accId, t1);
    expect(signAfterEdit.retryPaused).toBe(false);
    expect(signAfterEdit.consecutiveFailures).toBe(0);
    expect(signAfterEdit.healthStatus).toBe('never_sent');

    const thirdRun = await service.runDueKeepAlives('scheduled', new Date('2026-12-07T03:00:00.000Z'));
    expect(thirdRun).toHaveLength(1);
    expect(thirdRun[0].result.countsAsKeepAlive).toBe(true);
    expect(sendSmsSpy).toHaveBeenCalledTimes(2);

    const [signHealthy] = service.listEnrichedSigns(accId, new Date('2026-12-07T03:01:00.000Z'));
    expect(signHealthy.healthStatus).toBe('healthy');
    expect(signHealthy.retryPaused).toBe(false);

    db.close();
  });

  it('applies exponential backoff on transient NETWORK_ERROR during scheduled runs', async () => {
    const db = openDatabase(':memory:');
    const repo = new SignKeeperRepository(db, new CryptoVault({ envKey: 'test-key' }));

    const sendSmsSpy = vi.fn(async (): Promise<SendSmsResult> => ({
      success: false,
      countsAsKeepAlive: false,
      code: 'NETWORK_ERROR',
      message: '请求阿里云短信 API 失败：ETIMEDOUT',
      durationMs: 120,
    }));

    const registry = new ProviderRegistry([createMockProvider(sendSmsSpy)]);

    const service = new KeepAliveService(repo, registry, new WebhookNotifier(repo));
    const accId = repo.createAccount({
      name: '网络测试账号',
      provider: 'aliyun',
      accessKeyId: 'LTAI_NET',
      accessKeySecret: 'SECRET_NET',
      defaultPhone: '13800138000',
    });
    await service.syncAccount(accId);

    const t0 = new Date('2026-12-07T01:00:00.000Z');
    await service.runDueKeepAlives('scheduled', t0);
    expect(sendSmsSpy).toHaveBeenCalledTimes(1);

    const [after1] = service.listEnrichedSigns(accId, t0);
    expect(after1.retryPaused).toBe(false);
    expect(after1.consecutiveFailures).toBe(1);
    expect(after1.retryAfter).toBe('2026-12-07T02:00:00.000Z');

    // 30 minutes later: still within 1h backoff window -> skipped
    const skipped1 = await service.runDueKeepAlives('scheduled', new Date('2026-12-07T01:30:00.000Z'));
    expect(skipped1).toHaveLength(0);
    expect(sendSmsSpy).toHaveBeenCalledTimes(1);

    // 61 minutes later: backoff expired -> retried once, now enters 6h backoff
    const retry2 = await service.runDueKeepAlives('scheduled', new Date('2026-12-07T02:01:00.000Z'));
    expect(retry2).toHaveLength(1);
    expect(sendSmsSpy).toHaveBeenCalledTimes(2);

    const [after2] = service.listEnrichedSigns(accId, new Date('2026-12-07T02:01:00.000Z'));
    expect(after2.consecutiveFailures).toBe(2);
    expect(after2.retryAfter).toBe('2026-12-07T08:01:00.000Z');

    // 3 hours later: still inside 6h backoff -> skipped
    const skipped2 = await service.runDueKeepAlives('scheduled', new Date('2026-12-07T05:00:00.000Z'));
    expect(skipped2).toHaveLength(0);
    expect(sendSmsSpy).toHaveBeenCalledTimes(2);

    db.close();
  });

  it('retroactively pauses existing signs stuck on non-retryable errors during DB migration', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'signkeeper-migrate-'));
    const dbPath = path.join(tmpDir, 'legacy.sqlite');

    // Create a legacy v1.0.0 schema DB lacking retry_paused / consecutive_failures / retry_after
    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT 'aliyun',
        access_key_id TEXT NOT NULL,
        access_key_secret_enc TEXT NOT NULL,
        region TEXT NOT NULL DEFAULT 'cn-hangzhou',
        default_phone TEXT NOT NULL DEFAULT '',
        default_template_code TEXT NOT NULL DEFAULT '',
        cycle_days INTEGER NOT NULL DEFAULT 150,
        auto_discover INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_sync_at TEXT,
        last_sync_status TEXT,
        last_sync_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE signs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id INTEGER NOT NULL,
        sign_name TEXT NOT NULL,
        audit_status TEXT NOT NULL DEFAULT 'APPROVED',
        raw_status TEXT NOT NULL DEFAULT '',
        business_type TEXT NOT NULL DEFAULT '',
        remote_created_at TEXT,
        reject_reason TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        phone_override TEXT,
        template_code_override TEXT,
        template_params_override TEXT,
        cycle_days_override INTEGER,
        last_keepalive_at TEXT,
        next_keepalive_at TEXT,
        last_result_code TEXT,
        last_result_message TEXT,
        synced_at TEXT NOT NULL,
        UNIQUE(account_id, sign_name)
      );
      INSERT INTO accounts (name, access_key_id, access_key_secret_enc, created_at, updated_at)
      VALUES ('旧账号', 'AK_OLD', 'enc', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
      INSERT INTO signs (account_id, sign_name, last_result_code, last_result_message, synced_at)
      VALUES (1, '旧异常签名', 'isv.TEMPLATE_PARAMS_ILLEGAL', '模板变量不合法', '2026-12-06T00:00:00Z'),
             (1, '旧正常签名', 'OK', '已受理', '2026-12-06T00:00:00Z');
    `);
    legacyDb.close();

    // Open through openDatabase() to trigger safe additive migration
    const migratedDb = openDatabase(dbPath);
    const repo = new SignKeeperRepository(migratedDb, new CryptoVault({ envKey: 'test-key' }));
    const signs = repo.listSigns();
    const brokenSign = signs.find((s) => s.signName === '旧异常签名');
    const okSign = signs.find((s) => s.signName === '旧正常签名');

    expect(brokenSign?.retryPaused).toBe(true);
    expect(brokenSign?.consecutiveFailures).toBe(1);
    expect(okSign?.retryPaused).toBe(false);
    expect(okSign?.consecutiveFailures).toBe(0);

    migratedDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('self-heals isv.TEMPLATE_PARAMS_ILLEGAL by learning Aliyun variable rule and reusing it on future sends', async () => {
    const db = openDatabase(':memory:');
    const repo = new SignKeeperRepository(db, new CryptoVault({ envKey: 'test-key' }));

    const sentPayloads: Array<Record<string, string> | undefined> = [];
    const sendSmsSpy = vi.fn(async (_creds, req): Promise<SendSmsResult> => {
      sentPayloads.push(req.templateParams);
      const statusVal = req.templateParams?.status ?? '';
      if (!/^[A-Za-z0-9]+$/.test(statusVal)) {
        return {
          success: false,
          countsAsKeepAlive: false,
          code: 'isv.TEMPLATE_PARAMS_ILLEGAL',
          message: `模板变量值不符合阿里云变量属性规范 (isv.TEMPLATE_PARAMS_ILLEGAL: 模版中的变量status(${statusVal})不符合[其他号码]的变量规范!)`,
          durationMs: 35,
        };
      }
      return {
        success: true,
        countsAsKeepAlive: true,
        code: 'OK',
        message: '短信发送请求已受理（等待运营商回执）',
        bizId: `biz-healed-${sentPayloads.length}`,
        durationMs: 30,
      };
    });

    const provider: SmsProvider = {
      ...createMockProvider(async () => ({
        success: true,
        countsAsKeepAlive: true,
        code: 'OK',
        message: 'ok',
        durationMs: 1,
      })),
      listTemplates: async () => [
        {
          templateCode: 'SMS_STATUS_001',
          templateName: '状态通知',
          templateContent: '当前工单状态码为：${status}',
          templateType: '通知短信',
          auditStatus: 'APPROVED',
          associatedSignName: '测试保活签名',
          variables: ['status'],
        },
      ],
      sendSms: sendSmsSpy,
    };

    const service = new KeepAliveService(repo, new ProviderRegistry([provider]), new WebhookNotifier(repo));
    const accId = repo.createAccount({
      name: '自愈测试账号',
      provider: 'aliyun',
      accessKeyId: 'LTAI_HEAL',
      accessKeySecret: 'SECRET_HEAL',
      defaultPhone: '13800138000',
    });
    await service.syncAccount(accId);

    const [sign] = service.listEnrichedSigns(accId);
    const firstOutcome = await service.keepAliveSign(sign.id, 'manual', new Date('2026-12-07T01:00:00Z'));

    expect(firstOutcome.result.countsAsKeepAlive).toBe(true);
    expect(firstOutcome.result.message).toContain('已自动适配变量规范：status[其他号码]→2026');
    expect(sendSmsSpy).toHaveBeenCalledTimes(2);
    expect(sentPayloads[0]).toEqual({ status: '状态正常' });
    expect(sentPayloads[1]).toEqual({ status: '2026' });

    // Re-syncing templates without TemplateRule must preserve learned variableRules
    await service.syncAccount(accId);
    const [tpl] = repo.listTemplates(accId);
    expect(tpl.variableRules).toEqual({ status: '其他号码' });

    // Next keep-alive succeeds on the very first attempt using learned rule
    const secondOutcome = await service.keepAliveSign(sign.id, 'manual', new Date('2026-12-08T01:00:00Z'));
    expect(secondOutcome.result.countsAsKeepAlive).toBe(true);
    expect(sendSmsSpy).toHaveBeenCalledTimes(3);
    expect(sentPayloads[2]).toEqual({ status: '2026' });

    db.close();
  });
});
