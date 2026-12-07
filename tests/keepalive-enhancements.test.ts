import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../src/db/database.js';
import { SignKeeperRepository } from '../src/db/repository.js';
import { AliyunSmsProvider, type FetchLike } from '../src/providers/aliyun.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import { CryptoVault } from '../src/services/crypto.js';
import { KeepAliveService } from '../src/services/keepalive.js';
import { WebhookNotifier } from '../src/services/notifier.js';

describe('KeepAlive enhancements (scene matching, cloud activity, alert cooldown, backup)', () => {
  it('matches sign businessType with corresponding templateType to prevent scene mismatch', () => {
    const db = openDatabase(':memory:');
    const repo = new SignKeeperRepository(db, new CryptoVault({ envKey: 'test-key' }));
    const service = new KeepAliveService(repo, new ProviderRegistry(), new WebhookNotifier(repo));

    const templates = [
      {
        id: 1,
        accountId: 1,
        templateCode: 'SMS_NOTICE_1',
        templateName: '通用通知',
        templateContent: '系统巡检正常',
        templateType: '通知短信',
        auditStatus: 'APPROVED' as const,
        associatedSignName: null,
        variables: [],
        remoteCreatedAt: null,
        syncedAt: new Date().toISOString(),
      },
      {
        id: 2,
        accountId: 1,
        templateCode: 'SMS_OTP_2',
        templateName: '登录验证码',
        templateContent: '验证码：${code}',
        templateType: '验证码短信',
        auditStatus: 'APPROVED' as const,
        associatedSignName: null,
        variables: ['code'],
        remoteCreatedAt: null,
        syncedAt: new Date().toISOString(),
      },
    ];

    const baseSign = {
      id: 1,
      accountId: 1,
      accountName: '主账号',
      provider: 'aliyun' as const,
      accountEnabled: true,
      accountDefaultPhone: '13800138000',
      accountDefaultTemplateCode: '',
      accountCycleDays: 150,
      signName: '未关联签名',
      auditStatus: 'APPROVED' as const,
      rawStatus: 'AUDIT_STATE_PASS',
      remoteCreatedAt: null,
      rejectReason: null,
      enabled: true,
      phoneOverride: null,
      templateCodeOverride: null,
      templateParamsOverride: null,
      cycleDaysOverride: null,
      lastKeepaliveAt: null,
      nextKeepaliveAt: null,
      lastResultCode: null,
      lastResultMessage: null,
      consecutiveFailures: 0,
      retryPaused: false,
      retryAfter: null,
      syncedAt: new Date().toISOString(),
    };

    const otpResolved = service.resolveTemplateForSign(
      { ...baseSign, businessType: '验证码类型' },
      templates
    );
    expect(otpResolved?.templateCode).toBe('SMS_OTP_2');
    expect(otpResolved?.source).toBe('scene_match');

    const generalResolved = service.resolveTemplateForSign(
      { ...baseSign, businessType: '通用类型' },
      templates
    );
    expect(generalResolved?.templateCode).toBe('SMS_NOTICE_1');
    expect(generalResolved?.source).toBe('scene_match');

    db.close();
  });

  it('deduplicates repeated failure alerts within cooldown window', () => {
    const db = openDatabase(':memory:');
    const repo = new SignKeeperRepository(db, new CryptoVault({ envKey: 'test-key' }));

    const t0 = new Date('2026-12-05T10:00:00Z');
    const t2h = new Date('2026-12-05T12:00:00Z');
    const t25h = new Date('2026-12-06T11:00:00Z');

    expect(repo.shouldSendAlert('fail:1:AMOUNT_NOT_ENOUGH', 24, t0)).toBe(true);
    repo.markAlertSent('fail:1:AMOUNT_NOT_ENOUGH', t0);

    expect(repo.shouldSendAlert('fail:1:AMOUNT_NOT_ENOUGH', 24, t2h)).toBe(false);
    expect(repo.shouldSendAlert('fail:1:AMOUNT_NOT_ENOUGH', 24, t25h)).toBe(true);
    expect(repo.shouldSendAlert('fail:1:AMOUNT_NOT_ENOUGH', 0, t2h)).toBe(true);

    db.close();
  });

  it('queries Aliyun QuerySendStatistics and handles Forbidden gracefully', async () => {
    const mockFetch = vi.fn<FetchLike>(async (_url, init) => {
      const params = new URLSearchParams(String(init?.body ?? ''));
      expect(params.get('Action')).toBe('QuerySendStatistics');
      const signName = params.get('SignName');

      if (signName === '活跃品牌') {
        return new Response(
          JSON.stringify({
            Code: 'OK',
            Message: 'OK',
            Data: {
              TotalSize: 2,
              TargetList: [
                { SendDate: '20261110', TotalCount: 5, RespondedSuccessCount: 5 },
                { SendDate: '20261202', TotalCount: 12, RespondedSuccessCount: 11, RespondedFailCount: 1 },
              ],
            },
          }),
          { status: 200 }
        );
      }

      return new Response(JSON.stringify({ Code: 'Forbidden', Message: 'No permission' }), {
        status: 403,
      });
    });

    const provider = new AliyunSmsProvider(mockFetch);
    const active = await provider.querySignRecentActivity(
      { accessKeyId: 'ak', accessKeySecret: 'sk' },
      '活跃品牌',
      90
    );
    expect(active.ok).toBe(true);
    expect(active.lastSendDateLabel).toBe('2026-12-02');
    expect(active.totalSentCount).toBe(17);

    const denied = await provider.querySignRecentActivity(
      { accessKeyId: 'ak', accessKeySecret: 'sk' },
      '无权限品牌',
      90
    );
    expect(denied.ok).toBe(false);
    expect(denied.permissionDenied).toBe(true);
  });
});
