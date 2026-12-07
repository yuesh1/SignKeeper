import {
  addDaysIso,
  type KeepAliveLogRecord,
  type LatestReceiptSummary,
  type SignKeeperRepository,
  type SignRecord,
  type TemplateRecord,
} from '../db/repository.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { DeliveryReceiptResult, SendSmsResult } from '../providers/types.js';
import { maskPhone } from './crypto.js';
import type { WebhookNotifier } from './notifier.js';
import {
  computeStaggeredNextKeepAliveAt,
  evaluateRateLimit,
  hashPhone,
} from './rate-limiter.js';
import { evaluateRetryDecision, type RetryDecision } from './retry-policy.js';
import {
  buildAutoTemplateParams,
  parseAliyunParamIllegalError,
  renderTemplatePreview,
  suggestValueForAliyunRule,
} from './template-params.js';

export type SignHealthStatus =
  | 'healthy'
  | 'warning'
  | 'due'
  | 'never_sent'
  | 'config_error'
  | 'paused'
  | 'not_approved';

export interface EnrichedSignDTO extends SignRecord {
  effectivePhone: string;
  effectivePhoneMasked: string;
  effectiveCycleDays: number;
  resolvedTemplate: {
    templateCode: string;
    templateName: string;
    templateContent: string;
    variables: string[];
    variableRules: Record<string, string>;
    source: 'sign_override' | 'associated' | 'account_default' | 'scene_match' | 'auto_first';
  } | null;
  previewParams: Record<string, string>;
  previewText: string | null;
  healthStatus: SignHealthStatus;
  daysSinceLastSend: number | null;
  daysUntilFreeze: number | null;
  daysUntilNextKeepAlive: number | null;
  freezeDeadlineAt: string | null;
  readyForKeepAlive: boolean;
  readinessIssue: string | null;
  latestReceipt: LatestReceiptSummary | null;
}

export interface SyncAccountResult {
  accountId: number;
  accountName: string;
  ok: boolean;
  message: string;
  signsTotal: number;
  signsAdded: number;
  signsUpdated: number;
  signsRemoved: number;
  templatesTotal: number;
  activityRefreshed: number;
}

export interface KeepAliveExecutionResult {
  signId: number;
  signName: string;
  accountName: string;
  result: SendSmsResult;
  logId: number;
  deferred?: boolean;
  nextKeepAliveAt?: string;
  retryDecision?: RetryDecision;
}

export interface BatchKeepAliveOptions {
  /**
   * When true (used by background cron scheduler), sleeps across the short
   * minIntervalSec cooldown if hourly/daily quotas still have capacity.
   * When false (HTTP requests), immediately defers instead of blocking the request.
   */
  allowIntervalWait?: boolean;
  now?: Date;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export class KeepAliveService {
  constructor(
    private readonly repo: SignKeeperRepository,
    private readonly providers: ProviderRegistry,
    private readonly notifier: WebhookNotifier
  ) {}

  resolveTemplateForSign(
    sign: SignRecord,
    accountTemplates: TemplateRecord[]
  ): EnrichedSignDTO['resolvedTemplate'] {
    const approved = accountTemplates.filter((t) => t.auditStatus === 'APPROVED');
    const isVerificationSign = (sign.businessType || '').includes('验证码');

    if (sign.templateCodeOverride) {
      const match = accountTemplates.find((t) => t.templateCode === sign.templateCodeOverride);
      return {
        templateCode: sign.templateCodeOverride,
        templateName: match?.templateName || sign.templateCodeOverride,
        templateContent: match?.templateContent || '',
        variables: match?.variables || [],
        variableRules: match?.variableRules ?? {},
        source: 'sign_override',
      };
    }

    // Prefer an approved template explicitly associated with this signature (and matching scene type if multiple)
    const associatedList = approved.filter((t) => t.associatedSignName === sign.signName);
    const associated =
      associatedList.find((t) =>
        isVerificationSign ? t.templateType.includes('验证码') : t.templateType.includes('通知')
      ) ?? associatedList[0];

    if (associated) {
      return {
        templateCode: associated.templateCode,
        templateName: associated.templateName,
        templateContent: associated.templateContent,
        variables: associated.variables,
        variableRules: associated.variableRules ?? {},
        source: 'associated',
      };
    }

    // Fall back to account default template
    if (sign.accountDefaultTemplateCode) {
      const match = accountTemplates.find((t) => t.templateCode === sign.accountDefaultTemplateCode);
      return {
        templateCode: sign.accountDefaultTemplateCode,
        templateName: match?.templateName || sign.accountDefaultTemplateCode,
        templateContent: match?.templateContent || '',
        variables: match?.variables || [],
        variableRules: match?.variableRules ?? {},
        source: 'account_default',
      };
    }

    // Match sign scene type (验证码类型 -> 验证码短信, 通用类型 -> 通知短信) to prevent SMS_SIGNATURE_SCENE_ILLEGAL
    const sceneMatch = isVerificationSign
      ? approved.find((t) => t.templateType.includes('验证码'))
      : approved.find((t) => t.templateType.includes('通知'));

    if (sceneMatch) {
      return {
        templateCode: sceneMatch.templateCode,
        templateName: sceneMatch.templateName,
        templateContent: sceneMatch.templateContent,
        variables: sceneMatch.variables,
        variableRules: sceneMatch.variableRules ?? {},
        source: 'scene_match',
      };
    }

    // Final fallback: any verification/notification template, then first approved template
    const preferred =
      approved.find((t) => t.templateType.includes('验证码') || t.templateType.includes('通知')) ??
      approved[0];

    if (preferred) {
      return {
        templateCode: preferred.templateCode,
        templateName: preferred.templateName,
        templateContent: preferred.templateContent,
        variables: preferred.variables,
        variableRules: preferred.variableRules ?? {},
        source: 'auto_first',
      };
    }

    return null;
  }

  enrichSign(
    sign: SignRecord,
    accountTemplates: TemplateRecord[],
    now: Date = new Date(),
    latestReceipt: LatestReceiptSummary | null = null
  ): EnrichedSignDTO {
    const settings = this.repo.getSettings();
    const freezeWindowDays = settings.freezeWindowDays || 180;
    const warningThresholdDays = settings.warningThresholdDays || 15;

    const effectivePhone = (sign.phoneOverride || sign.accountDefaultPhone || '').trim();
    const effectiveCycleDays = sign.cycleDaysOverride ?? sign.accountCycleDays ?? settings.defaultCycleDays;
    const resolvedTemplate = this.resolveTemplateForSign(sign, accountTemplates);

    const previewParams = resolvedTemplate
      ? buildAutoTemplateParams(
          resolvedTemplate.templateContent,
          sign.templateParamsOverride,
          now,
          resolvedTemplate.variableRules
        )
      : sign.templateParamsOverride ?? {};

    const previewText =
      resolvedTemplate && resolvedTemplate.templateContent
        ? renderTemplatePreview(sign.signName, resolvedTemplate.templateContent, previewParams)
        : null;

    let daysSinceLastSend: number | null = null;
    let daysUntilFreeze: number | null = null;
    let daysUntilNextKeepAlive: number | null = null;
    let freezeDeadlineAt: string | null = null;

    if (sign.lastKeepaliveAt) {
      const lastDate = new Date(sign.lastKeepaliveAt);
      const elapsedDays = (now.getTime() - lastDate.getTime()) / MS_PER_DAY;
      daysSinceLastSend = Math.max(0, Math.floor(elapsedDays));
      daysUntilFreeze = Math.ceil(freezeWindowDays - elapsedDays);
      freezeDeadlineAt = addDaysIso(lastDate, freezeWindowDays);
    }

    if (sign.nextKeepaliveAt) {
      const nextDate = new Date(sign.nextKeepaliveAt);
      daysUntilNextKeepAlive = Math.ceil((nextDate.getTime() - now.getTime()) / MS_PER_DAY);
    }

    let healthStatus: SignHealthStatus;
    if (sign.auditStatus !== 'APPROVED') {
      healthStatus = 'not_approved';
    } else if (!sign.enabled || !sign.accountEnabled) {
      healthStatus = 'paused';
    } else if (sign.retryPaused) {
      healthStatus = 'config_error';
    } else if (!sign.lastKeepaliveAt) {
      healthStatus = 'never_sent';
    } else if (
      (daysUntilNextKeepAlive !== null && daysUntilNextKeepAlive <= 0) ||
      (daysUntilFreeze !== null && daysUntilFreeze <= 0)
    ) {
      healthStatus = 'due';
    } else if (
      (daysUntilNextKeepAlive !== null && daysUntilNextKeepAlive <= warningThresholdDays) ||
      (daysUntilFreeze !== null && daysUntilFreeze <= warningThresholdDays + 15)
    ) {
      healthStatus = 'warning';
    } else {
      healthStatus = 'healthy';
    }

    let readinessIssue: string | null = null;
    if (sign.auditStatus !== 'APPROVED') {
      readinessIssue = '签名未通过审核，暂不可发送';
    } else if (!effectivePhone) {
      readinessIssue = '未配置接收手机号';
    } else if (!resolvedTemplate) {
      readinessIssue = '账号下未找到已过审模板，请先同步或手动指定 TemplateCode';
    }

    return {
      ...sign,
      effectivePhone,
      effectivePhoneMasked: effectivePhone ? maskPhone(effectivePhone) : '',
      effectiveCycleDays,
      resolvedTemplate,
      previewParams,
      previewText,
      healthStatus,
      daysSinceLastSend,
      daysUntilFreeze,
      daysUntilNextKeepAlive,
      freezeDeadlineAt,
      readyForKeepAlive: readinessIssue === null,
      readinessIssue,
      latestReceipt,
    };
  }

  listEnrichedSigns(accountId?: number, now: Date = new Date()): EnrichedSignDTO[] {
    const signs = this.repo.listSigns(accountId);
    const templates = this.repo.listTemplates(accountId);
    const latestReceipts = this.repo.getLatestReceiptsBySignIds();
    const templatesByAccount = new Map<number, TemplateRecord[]>();
    for (const tpl of templates) {
      const list = templatesByAccount.get(tpl.accountId) ?? [];
      list.push(tpl);
      templatesByAccount.set(tpl.accountId, list);
    }

    return signs.map((sign) =>
      this.enrichSign(sign, templatesByAccount.get(sign.accountId) ?? [], now, latestReceipts.get(sign.id) ?? null)
    );
  }

  async syncAccount(accountId: number): Promise<SyncAccountResult> {
    const account = this.repo.getAccountWithSecret(accountId);
    if (!account) {
      throw new Error(`账号不存在 (id=${accountId})`);
    }

    const provider = this.providers.get(account.provider);
    if (!provider.meta.implemented) {
      const msg = `${provider.meta.name} 适配器尚未实现，无法同步`;
      this.repo.updateAccountSyncStatus(account.id, 'error', msg);
      return {
        accountId: account.id,
        accountName: account.name,
        ok: false,
        message: msg,
        signsTotal: 0,
        signsAdded: 0,
        signsUpdated: 0,
        signsRemoved: 0,
        templatesTotal: 0,
        activityRefreshed: 0,
      };
    }

    const credentials = {
      accessKeyId: account.accessKeyId,
      accessKeySecret: account.accessKeySecret,
      region: account.region,
    };

    try {
      const [remoteSigns, remoteTemplates] = await Promise.all([
        provider.listSigns(credentials),
        provider.listTemplates(credentials),
      ]);

      const signDiff = this.repo.upsertSyncedSigns(account.id, remoteSigns, account.autoDiscover);
      const templatesTotal = this.repo.upsertSyncedTemplates(account.id, remoteTemplates);

      // Optionally detect recent real business SMS activity via QuerySendStatistics
      let activityRefreshed = 0;
      const settings = this.repo.getSettings();
      if (settings.detectCloudActivity && provider.querySignRecentActivity) {
        const syncedSigns = this.repo.listSigns(account.id).filter((s) => s.auditStatus === 'APPROVED');
        for (const sign of syncedSigns) {
          const activity = await provider.querySignRecentActivity(credentials, sign.signName, 90);
          if (activity.permissionDenied) {
            // Gracefully skip remaining signs if RAM lacks dysms:QuerySendStatistics
            break;
          }
          if (activity.ok && activity.lastSendAt) {
            const detectedMs = new Date(activity.lastSendAt).getTime();
            const existingMs = sign.lastKeepaliveAt ? new Date(sign.lastKeepaliveAt).getTime() : 0;
            if (Number.isFinite(detectedMs) && detectedMs > existingMs) {
              const effectiveCycle = sign.cycleDaysOverride ?? sign.accountCycleDays ?? settings.defaultCycleDays;
              const staggered = computeStaggeredNextKeepAliveAt(
                new Date(activity.lastSendAt),
                effectiveCycle,
                settings.staggerSpreadDays,
                account.id,
                sign.signName
              );
              this.repo.recordSignKeepAliveOutcome(sign.id, {
                countsAsKeepAlive: true,
                code: 'CLOUD_ACTIVITY',
                message:
                  activity.message ||
                  `检测到云端已有业务发送记录（最近 ${activity.lastSendDateLabel || activity.lastSendAt.slice(0, 10)}），自动免发保活`,
                cycleDays: effectiveCycle,
                nextKeepAliveAt: staggered.nextKeepAliveAt,
                now: new Date(activity.lastSendAt),
              });
              activityRefreshed += 1;
            }
          }
        }
      }

      const activityNote = activityRefreshed > 0 ? `，自动识别 ${activityRefreshed} 个活跃业务签名` : '';
      const msg = `同步成功：共 ${remoteSigns.length} 个签名（新增 ${signDiff.added}），${templatesTotal} 个模板${activityNote}`;
      this.repo.updateAccountSyncStatus(account.id, 'ok', msg);

      return {
        accountId: account.id,
        accountName: account.name,
        ok: true,
        message: msg,
        signsTotal: remoteSigns.length,
        signsAdded: signDiff.added,
        signsUpdated: signDiff.updated,
        signsRemoved: signDiff.removed,
        templatesTotal,
        activityRefreshed,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : '同步失败';
      this.repo.updateAccountSyncStatus(account.id, 'error', msg);
      return {
        accountId: account.id,
        accountName: account.name,
        ok: false,
        message: msg,
        signsTotal: 0,
        signsAdded: 0,
        signsUpdated: 0,
        signsRemoved: 0,
        templatesTotal: 0,
        activityRefreshed: 0,
      };
    }
  }

  async syncAllEnabledAccounts(): Promise<SyncAccountResult[]> {
    const accounts = this.repo.listAccounts().filter((a) => a.enabled);
    const results: SyncAccountResult[] = [];
    for (const acc of accounts) {
      results.push(await this.syncAccount(acc.id));
    }
    return results;
  }

  async keepAliveSign(
    signId: number,
    triggerType: KeepAliveLogRecord['triggerType'] = 'manual',
    now: Date = new Date()
  ): Promise<KeepAliveExecutionResult> {
    const sign = this.repo.getSignById(signId);
    if (!sign) {
      throw new Error(`签名不存在 (id=${signId})`);
    }
    const account = this.repo.getAccountWithSecret(sign.accountId);
    if (!account) {
      throw new Error(`关联账号不存在 (accountId=${sign.accountId})`);
    }

    const accountTemplates = this.repo.listTemplates(account.id);
    const enriched = this.enrichSign(sign, accountTemplates, now);
    const provider = this.providers.get(account.provider);

    let result: SendSmsResult;
    const templateCode = enriched.resolvedTemplate?.templateCode ?? '';
    let templateParams = enriched.resolvedTemplate
      ? buildAutoTemplateParams(
          enriched.resolvedTemplate.templateContent,
          sign.templateParamsOverride,
          now,
          enriched.resolvedTemplate.variableRules
        )
      : sign.templateParamsOverride ?? {};

    if (!enriched.readyForKeepAlive) {
      result = {
        success: false,
        countsAsKeepAlive: false,
        code: 'PRECONDITION_FAILED',
        message: enriched.readinessIssue || '保活前置条件未满足',
        durationMs: 0,
      };
    } else {
      const credentials = {
        accessKeyId: account.accessKeyId,
        accessKeySecret: account.accessKeySecret,
        region: account.region,
      };

      result = await provider.sendSms(credentials, {
        phoneNumber: enriched.effectivePhone,
        signName: sign.signName,
        templateCode,
        templateParams,
      });

      // Self-heal Aliyun template variable rule mismatches (e.g. 变量status(状态正常)不符合[其他号码]的变量规范)
      const MAX_PARAM_ADAPT_ATTEMPTS = 3;
      const learnedRules: Record<string, string> = {};
      const learnedValues: Record<string, string> = {};
      const adaptedVars = new Set<string>();
      const adaptNotes: string[] = [];

      for (let attempt = 0; attempt < MAX_PARAM_ADAPT_ATTEMPTS; attempt++) {
        if (result.countsAsKeepAlive || result.code !== 'isv.TEMPLATE_PARAMS_ILLEGAL') {
          break;
        }
        const violation = parseAliyunParamIllegalError(result.message);
        if (!violation) break;

        // Never override values explicitly customized by the user
        if (
          sign.templateParamsOverride &&
          Object.prototype.hasOwnProperty.call(sign.templateParamsOverride, violation.varName)
        ) {
          break;
        }

        // Prevent looping on the same variable if our suggestion was also rejected
        if (adaptedVars.has(violation.varName)) {
          break;
        }

        const suggested = suggestValueForAliyunRule(violation.ruleLabel, violation.varName, now);
        if (!suggested || suggested === templateParams[violation.varName]) {
          break;
        }

        adaptedVars.add(violation.varName);
        templateParams = { ...templateParams, [violation.varName]: suggested };
        learnedRules[violation.varName] = violation.ruleLabel;
        learnedValues[violation.varName] = suggested;
        adaptNotes.push(`${violation.varName}[${violation.ruleLabel}]→${suggested}`);

        const retryResult = await provider.sendSms(credentials, {
          phoneNumber: enriched.effectivePhone,
          signName: sign.signName,
          templateCode,
          templateParams,
        });
        result = {
          ...retryResult,
          durationMs: result.durationMs + retryResult.durationMs,
        };
      }

      if (Object.keys(learnedRules).length > 0 && result.countsAsKeepAlive) {
        const savedOnTemplate = templateCode
          ? this.repo.mergeTemplateVariableRules(account.id, templateCode, learnedRules)
          : false;
        if (!savedOnTemplate) {
          this.repo.updateSignConfig(sign.id, {
            templateParamsOverride: {
              ...(sign.templateParamsOverride ?? {}),
              ...learnedValues,
            },
          });
        }
        result = {
          ...result,
          message: `${result.message}（已自动适配变量规范：${adaptNotes.join('，')}）`,
        };
      }
    }

    const settings = this.repo.getSettings();
    const staggered = computeStaggeredNextKeepAliveAt(
      now,
      enriched.effectiveCycleDays,
      settings.staggerSpreadDays,
      account.id,
      sign.signName
    );

    const nextFailures = result.countsAsKeepAlive ? 0 : sign.consecutiveFailures + 1;
    const retryDecision = result.countsAsKeepAlive
      ? undefined
      : evaluateRetryDecision(result.code, nextFailures, now);

    this.repo.recordSignKeepAliveOutcome(sign.id, {
      countsAsKeepAlive: result.countsAsKeepAlive,
      code: result.code,
      message: result.message,
      cycleDays: enriched.effectiveCycleDays,
      nextKeepAliveAt: result.countsAsKeepAlive ? staggered.nextKeepAliveAt : undefined,
      now,
      consecutiveFailures: nextFailures,
      retryPaused: retryDecision?.shouldPauseScheduled ?? false,
      retryAfter: retryDecision?.retryAfterIso ?? null,
    });

    const status: KeepAliveLogRecord['status'] = result.simulated
      ? 'simulated'
      : result.success
        ? 'success'
        : 'failed';

    const hasReceiptTracking = Boolean(result.countsAsKeepAlive && result.bizId);
    const logId = this.repo.insertKeepAliveLog({
      accountId: account.id,
      accountName: account.name,
      provider: account.provider,
      signId: sign.id,
      signName: sign.signName,
      templateCode,
      templateParams,
      phoneMasked: enriched.effectivePhoneMasked || '未配置',
      phoneHash: enriched.effectivePhone ? hashPhone(enriched.effectivePhone) : '',
      phoneNumber: enriched.effectivePhone || undefined,
      triggerType,
      status,
      countsAsKeepalive: result.countsAsKeepAlive,
      code: result.code,
      message: result.message,
      requestId: result.requestId ?? null,
      bizId: result.bizId ?? null,
      durationMs: result.durationMs,
      receiptStatus: hasReceiptTracking ? 'pending' : '',
      receiptMessage: hasReceiptTracking ? '等待运营商返回送达回执' : '',
      createdAt: now.toISOString(),
    });

    if (hasReceiptTracking && !result.simulated) {
      this.scheduleAutoReceiptCheck(logId);
    }

    // Fire webhook notification asynchronously with cooldown deduplication on repeated failures
    const alertKey = `fail:${sign.id}:${result.code}`;
    const shouldNotify =
      result.countsAsKeepAlive ||
      triggerType === 'manual' ||
      this.repo.shouldSendAlert(alertKey, settings.alertCooldownHours, now);

    if (shouldNotify) {
      if (!result.countsAsKeepAlive) {
        this.repo.markAlertSent(alertKey, now);
      }
      await this.notifier
        .dispatch({
          event: result.countsAsKeepAlive ? 'success' : 'failure',
          title: result.countsAsKeepAlive
            ? `签名保活提交成功：【${sign.signName}】`
            : retryDecision?.shouldPauseScheduled
              ? `签名保活失败（已自动熔断）：【${sign.signName}】`
              : `签名保活失败：【${sign.signName}】`,
          summary: result.message,
          details: [
            { label: '云账号', value: `${account.name} (${account.provider})` },
            { label: '短信签名', value: `【${sign.signName}】` },
            { label: '使用模板', value: templateCode || '无' },
            { label: '接收号码', value: enriched.effectivePhoneMasked || '未配置' },
            { label: '触发方式', value: triggerType === 'scheduled' ? '定时任务' : triggerType === 'batch' ? '批量保活' : '手动触发' },
            { label: '响应码', value: result.code },
            ...(result.countsAsKeepAlive
              ? [{ label: '下次保活', value: staggered.nextKeepAliveAt.slice(0, 10) }]
              : retryDecision
                ? [{ label: '重试策略', value: retryDecision.reason }]
                : []),
            ...(result.requestId ? [{ label: 'RequestId', value: result.requestId }] : []),
          ],
          timestamp: now.toISOString(),
        })
        .catch(() => {
          // Webhook failure is recorded inside WebhookNotifier
        });
    }

    return {
      signId: sign.id,
      signName: sign.signName,
      accountName: account.name,
      result,
      logId,
      deferred: false,
      nextKeepAliveAt: result.countsAsKeepAlive ? staggered.nextKeepAliveAt : undefined,
      retryDecision,
    };
  }

  /**
   * Executes a batch of signatures with per-(account, phone) anti-rate-limit throttling.
   * - Sorts by freeze urgency so expiring signs always receive quota first.
   * - Interleaves across different (account, phone) buckets so unrelated accounts don't wait on each other.
   * - Respects hourly/daily quotas and minimum send interval; defers overflow signs safely for the next cron cycle.
   * - Immediately pauses a bucket if the cloud API returns BUSINESS_LIMIT_CONTROL.
   */
  private async executeBatchWithRateLimit(
    candidates: EnrichedSignDTO[],
    triggerType: KeepAliveLogRecord['triggerType'],
    options: BatchKeepAliveOptions = {}
  ): Promise<KeepAliveExecutionResult[]> {
    if (candidates.length === 0) return [];

    const settings = this.repo.getSettings();
    const policy = {
      maxPerHour: settings.rateLimitMaxPerHour,
      maxPerDay: settings.rateLimitMaxPerDay,
      minIntervalSec: settings.rateLimitMinIntervalSec,
    };
    const allowIntervalWait = options.allowIntervalWait === true;
    const fixedNow = options.now;

    // Prioritize most urgent signs first (smallest daysUntilFreeze, then never_sent)
    const prioritized = [...candidates].sort((a, b) => {
      const aUrgency = a.daysUntilFreeze ?? 9999;
      const bUrgency = b.daysUntilFreeze ?? 9999;
      if (aUrgency !== bUrgency) return aUrgency - bUrgency;
      return a.id - b.id;
    });

    // Interleave across distinct (accountId, phoneHash) buckets (round-robin)
    const buckets = new Map<string, EnrichedSignDTO[]>();
    for (const sign of prioritized) {
      const bucketKey = `${sign.accountId}:${hashPhone(sign.effectivePhone)}`;
      const queue = buckets.get(bucketKey) ?? [];
      queue.push(sign);
      buckets.set(bucketKey, queue);
    }

    const interleaved: EnrichedSignDTO[] = [];
    let addedInRound = true;
    while (addedInRound) {
      addedInRound = false;
      for (const queue of buckets.values()) {
        const next = queue.shift();
        if (next) {
          interleaved.push(next);
          addedInRound = true;
        }
      }
    }

    const results: KeepAliveExecutionResult[] = [];
    const upstreamThrottledBuckets = new Set<string>();

    for (const sign of interleaved) {
      const currentNow = fixedNow ?? new Date();
      const phoneHash = sign.effectivePhone ? hashPhone(sign.effectivePhone) : '';
      const bucketKey = `${sign.accountId}:${phoneHash}`;

      if (phoneHash && upstreamThrottledBuckets.has(bucketKey)) {
        results.push({
          signId: sign.id,
          signName: sign.signName,
          accountName: sign.accountName,
          deferred: true,
          logId: 0,
          result: {
            success: false,
            countsAsKeepAlive: false,
            code: 'RATE_LIMIT_DEFERRED',
            message: '防流控延后：同号码本轮已触发云端流控，自动顺延至下个调度窗口重试',
            durationMs: 0,
          },
        });
        continue;
      }

      if (phoneHash && sign.readyForKeepAlive) {
        const usage = this.repo.getPhoneSendUsage(sign.accountId, phoneHash, currentNow);
        const decision = evaluateRateLimit(usage, policy, currentNow);

        if (!decision.allowed) {
          if (decision.reason === 'min_interval' && allowIntervalWait && !fixedNow) {
            await sleep(decision.waitMs);
          } else {
            results.push({
              signId: sign.id,
              signName: sign.signName,
              accountName: sign.accountName,
              deferred: true,
              logId: 0,
              result: {
                success: false,
                countsAsKeepAlive: false,
                code: 'RATE_LIMIT_DEFERRED',
                message: decision.message,
                durationMs: 0,
              },
            });
            continue;
          }
        }
      }

      const executionTime = fixedNow ?? new Date();
      const outcome = await this.keepAliveSign(sign.id, triggerType, executionTime);
      results.push(outcome);

      if (phoneHash && outcome.result.code.includes('BUSINESS_LIMIT_CONTROL')) {
        upstreamThrottledBuckets.add(bucketKey);
      }
    }

    return results;
  }

  async keepAliveAccount(
    accountId: number,
    triggerType: KeepAliveLogRecord['triggerType'] = 'batch',
    options: BatchKeepAliveOptions = {}
  ): Promise<KeepAliveExecutionResult[]> {
    const signs = this.listEnrichedSigns(accountId, options.now).filter(
      (s) => s.enabled && s.auditStatus === 'APPROVED'
    );
    return this.executeBatchWithRateLimit(signs, triggerType, options);
  }

  async runDueKeepAlives(
    triggerType: KeepAliveLogRecord['triggerType'] = 'scheduled',
    optionsOrNow: Date | BatchKeepAliveOptions = {}
  ): Promise<KeepAliveExecutionResult[]> {
    const options: BatchKeepAliveOptions =
      optionsOrNow instanceof Date
        ? { now: optionsOrNow, allowIntervalWait: triggerType === 'scheduled' }
        : { allowIntervalWait: triggerType === 'scheduled', ...optionsOrNow };

    const checkNow = options.now ?? new Date();
    const signs = this.listEnrichedSigns(undefined, checkNow);
    const dueSigns = signs.filter((s) => {
      if (!s.enabled || !s.accountEnabled || s.auditStatus !== 'APPROVED') return false;
      if (s.retryPaused) return false;
      if (s.healthStatus !== 'due' && s.healthStatus !== 'never_sent') return false;
      if (triggerType === 'scheduled' && s.retryAfter) {
        const retryAtMs = new Date(s.retryAfter).getTime();
        if (Number.isFinite(retryAtMs) && retryAtMs > checkNow.getTime()) {
          return false;
        }
      }
      return true;
    });

    return this.executeBatchWithRateLimit(dueSigns, triggerType, options);
  }

  async checkAndNotifyWarnings(now: Date = new Date()): Promise<number> {
    const warningSigns = this.listEnrichedSigns(undefined, now).filter((s) => s.healthStatus === 'warning');
    if (warningSigns.length === 0) return 0;

    await this.notifier.dispatch({
      event: 'warning',
      title: `签名保活预警：${warningSigns.length} 个签名临近保活周期`,
      summary: '以下短信签名即将进入保活窗口或接近 180 天未活跃冻结线，系统将按计划自动保活。',
      details: warningSigns.slice(0, 10).map((s) => ({
        label: `${s.accountName} / 【${s.signName}】`,
        value: `距 180 天冻结剩 ${s.daysUntilFreeze ?? '?'} 天（距下次自动保活 ${s.daysUntilNextKeepAlive ?? '?'} 天）`,
      })),
      timestamp: now.toISOString(),
    });
    return warningSigns.length;
  }

  /**
   * Sends a heartbeat health digest to all enabled webhooks summarizing
   * monitored accounts, healthy/warning/due signatures, and nearest freeze deadline.
   */
  async sendHealthDigest(
    trigger: 'scheduled' | 'manual' = 'scheduled',
    now: Date = new Date()
  ): Promise<{
    sentWebhooks: number;
    succeededWebhooks: number;
    summary: string;
  }> {
    const accounts = this.repo.listAccounts();
    const signs = this.listEnrichedSigns(undefined, now);
    const monitored = signs.filter((s) => s.auditStatus === 'APPROVED' && s.enabled && s.accountEnabled);
    const healthy = monitored.filter((s) => s.healthStatus === 'healthy');
    const warning = monitored.filter((s) => s.healthStatus === 'warning');
    const configError = monitored.filter((s) => s.healthStatus === 'config_error');
    const due = monitored.filter((s) => s.healthStatus === 'due' || s.healthStatus === 'never_sent');

    const withDeadline = monitored
      .filter((s) => s.daysUntilFreeze !== null)
      .sort((a, b) => (a.daysUntilFreeze ?? 999) - (b.daysUntilFreeze ?? 999));
    const nearest = withDeadline[0];

    const configErrorPart = configError.length > 0 ? ` / 配置异常熔断 ${configError.length}` : '';
    const summary =
      `SignKeeper 运行正常（${trigger === 'scheduled' ? '月度例行健康心跳' : '手动触发报告'}）：` +
      `共纳管 ${accounts.length} 个云账号、${monitored.length} 个签名` +
      `（健康 ${healthy.length} / 即将到期 ${warning.length} / 待处理 ${due.length}${configErrorPart}）。`;

    const results = await this.notifier.dispatch({
      event: due.length > 0 || configError.length > 0 ? 'warning' : 'test',
      title: 'SignKeeper 短信签名健康心跳报告',
      summary,
      details: [
        { label: '已接入云账号', value: `${accounts.length} 个（启用 ${accounts.filter((a) => a.enabled).length} 个）` },
        {
          label: '监控中签名',
          value: `${monitored.length} 个（健康 ${healthy.length} · 临期 ${warning.length} · 待处理 ${due.length}${configError.length > 0 ? ` · 熔断 ${configError.length}` : ''}）`,
        },
        {
          label: '最近冻结预警',
          value: nearest
            ? `【${nearest.signName}】（${nearest.accountName}）距 180 天冻结剩 ${nearest.daysUntilFreeze} 天`
            : '暂无活跃基线记录',
        },
      ],
      timestamp: now.toISOString(),
    });

    return {
      sentWebhooks: results.length,
      succeededWebhooks: results.filter((r) => r.ok).length,
      summary,
    };
  }

  /**
   * Seeds realistic demo accounts & historical keep-alive timelines so open-source
   * users can preview all UI states (healthy, warning, due, pending) in one click.
   */
  async seedDemoData(now: Date = new Date()): Promise<{ accountsCreated: number; signsSynced: number }> {
    const existing = this.repo.listAccounts().filter((a) => a.provider === 'demo');
    if (existing.length > 0) {
      return { accountsCreated: 0, signsSynced: 0 };
    }

    const acc1Id = this.repo.createAccount({
      name: '演示账号 A（主业务线 · 阿里云模拟）',
      provider: 'demo',
      accessKeyId: 'DEMO_AK_MAIN_01',
      accessKeySecret: 'demo-secret-main-01',
      region: 'cn-hangzhou',
      defaultPhone: '13800138000',
      cycleDays: 150,
      autoDiscover: true,
      enabled: true,
    });

    const acc2Id = this.repo.createAccount({
      name: '演示账号 B（子品牌 · 阿里云模拟）',
      provider: 'demo',
      accessKeyId: 'DEMO_AK_SUB_02',
      accessKeySecret: 'demo-secret-sub-02',
      region: 'cn-hangzhou',
      defaultPhone: '13900139000',
      cycleDays: 150,
      autoDiscover: true,
      enabled: true,
    });

    const r1 = await this.syncAccount(acc1Id);
    const r2 = await this.syncAccount(acc2Id);

    // Populate realistic staggered timelines across the synced demo signs
    const signs = this.repo.listSigns();
    const timelineOffsets: Record<string, number | null> = {
      '示例科技主品牌': 142, // Warning: 8 days until next auto keepalive, 38 days until 180-day freeze
      '示例科技验证码': 24,  // Healthy: recently sent
      '星辰云运维平台': 168, // Due! Past 150-day cycle, only 12 days left before 180-day freeze
      '云帆开发者社区': 65,  // Healthy
      '极光通知助手': null,  // Never sent yet (newly discovered)
    };

    for (const sign of signs) {
      if (sign.auditStatus !== 'APPROVED') continue;
      const daysAgo = timelineOffsets[sign.signName];
      if (daysAgo === undefined || daysAgo === null) continue;

      const lastDate = new Date(now.getTime() - daysAgo * MS_PER_DAY);
      const nextDate = addDaysIso(lastDate, sign.accountCycleDays);

      this.repo.updateSignConfig(sign.id, {
        lastKeepaliveAt: lastDate.toISOString(),
        nextKeepaliveAt: nextDate,
      });

      this.repo.insertKeepAliveLog({
        accountId: sign.accountId,
        accountName: sign.accountName,
        provider: sign.provider,
        signId: sign.id,
        signName: sign.signName,
        templateCode: sign.signName === '示例科技验证码' ? 'SMS_DEMO_10001' : 'SMS_DEMO_10002',
        templateParams: sign.signName === '示例科技验证码' ? { code: '639204', minute: '5' } : { name: '管理员', product: 'SignKeeper', time: '03:00' },
        phoneMasked: maskPhone(sign.accountDefaultPhone),
        phoneHash: hashPhone(sign.accountDefaultPhone),
        phoneNumber: sign.accountDefaultPhone,
        triggerType: 'scheduled',
        status: 'simulated',
        countsAsKeepalive: true,
        code: 'OK',
        message: `[演示历史记录] 签名【${sign.signName}】例行保活成功`,
        requestId: `DEMO-HIST-${sign.id}`,
        bizId: `${lastDate.getTime()}001^0`,
        durationMs: 118,
        receiptStatus: 'delivered',
        receiptCode: 'DELIVERED',
        receiptMessage: '[演示模式] 运营商回执：已成功送达手机 (DELIVERED)',
        receiptReceiveDate: lastDate.toISOString().replace('T', ' ').slice(0, 19),
        receiptCheckedAt: lastDate.toISOString(),
        createdAt: lastDate.toISOString(),
      });
    }

    return {
      accountsCreated: 2,
      signsSynced: r1.signsTotal + r2.signsTotal,
    };
  }

  /**
   * Queries the carrier delivery receipt for a single keep-alive log via the cloud provider
   * (e.g. Aliyun QuerySendDetails) and persists the latest status.
   */
  async refreshLogReceipt(logId: number): Promise<{
    ok: boolean;
    log: KeepAliveLogRecord;
    receipt: DeliveryReceiptResult;
  }> {
    const logWithPhone = this.repo.getLogWithPhone(logId);
    if (!logWithPhone) {
      throw new Error(`日志记录不存在 (id=${logId})`);
    }

    const account = this.repo.getAccountWithSecret(logWithPhone.accountId);
    if (!account) {
      throw new Error(`关联云账号不存在或已删除 (accountId=${logWithPhone.accountId})`);
    }

    const provider = this.providers.get(account.provider);
    if (!provider.queryDeliveryReceipt) {
      const receipt: DeliveryReceiptResult = {
        ok: false,
        status: 'unknown',
        errCode: 'NOT_SUPPORTED',
        message: `${provider.meta.name} 暂未实现回执查询接口`,
      };
      return { ok: false, log: logWithPhone, receipt };
    }

    if (!logWithPhone.bizId) {
      const receipt: DeliveryReceiptResult = {
        ok: false,
        status: 'unknown',
        errCode: 'NO_BIZ_ID',
        message: '该条记录没有回执流水号 (BizId)，无法查询运营商回执',
      };
      return { ok: false, log: logWithPhone, receipt };
    }

    // Use encrypted phone saved with log, or fall back to sign/account phone for legacy logs
    let phoneNumber = logWithPhone.phoneNumber;
    if (!phoneNumber && logWithPhone.signId) {
      const sign = this.repo.getSignById(logWithPhone.signId);
      phoneNumber = sign?.phoneOverride || account.defaultPhone || null;
    }
    if (!phoneNumber) {
      phoneNumber = account.defaultPhone || null;
    }

    if (!phoneNumber) {
      const receipt: DeliveryReceiptResult = {
        ok: false,
        status: 'unknown',
        errCode: 'NO_PHONE',
        message: '缺少完整接收手机号，无法向阿里云查询该条回执',
      };
      return { ok: false, log: logWithPhone, receipt };
    }

    const sendDate = formatCstDateYmd(new Date(logWithPhone.createdAt));
    const previousStatus = logWithPhone.receiptStatus;

    const receipt = await provider.queryDeliveryReceipt(
      {
        accessKeyId: account.accessKeyId,
        accessKeySecret: account.accessKeySecret,
        region: account.region,
      },
      {
        phoneNumber,
        bizId: logWithPhone.bizId,
        sendDate,
      }
    );

    if (receipt.ok) {
      this.repo.updateLogReceipt(logId, {
        receiptStatus: receipt.status,
        receiptCode: receipt.errCode || '',
        receiptMessage: receipt.message,
        receiptReceiveDate: receipt.receiveDate ?? null,
        receiptContent: receipt.content ?? null,
      });

      // Notify via webhook when carrier delivery definitively fails
      if (receipt.status === 'failed' && previousStatus !== 'failed') {
        await this.notifier
          .dispatch({
            event: 'failure',
            title: `短信运营商回执失败：【${logWithPhone.signName}】`,
            summary: `${receipt.message}（注：阿里云规则下发送失败通常仍计入 180 天保活，但建议排查签名/模板或号码状态）`,
            details: [
              { label: '云账号', value: `${account.name} (${account.provider})` },
              { label: '短信签名', value: `【${logWithPhone.signName}】` },
              { label: '接收号码', value: logWithPhone.phoneMasked },
              { label: 'BizId', value: logWithPhone.bizId },
              { label: '运营商错误码', value: receipt.errCode || 'UNKNOWN' },
            ],
          })
          .catch(() => {
            // Non-fatal
          });
      }
    } else {
      // Persist query error message while keeping status pending if it was previously pending
      this.repo.updateLogReceipt(logId, {
        receiptStatus: previousStatus === 'pending' ? 'pending' : 'unknown',
        receiptCode: receipt.errCode || 'QUERY_ERROR',
        receiptMessage: receipt.message,
      });
    }

    const updated = this.repo.getLogWithPhone(logId) ?? logWithPhone;
    const { phoneNumber: _omit, ...safeLog } = updated;
    return { ok: receipt.ok, log: safeLog, receipt };
  }

  async refreshPendingReceipts(limit = 30): Promise<
    Array<{
      logId: number;
      ok: boolean;
      receipt: DeliveryReceiptResult;
    }>
  > {
    const ids = this.repo.listPendingReceiptLogIds(limit);
    const results: Array<{ logId: number; ok: boolean; receipt: DeliveryReceiptResult }> = [];
    for (const id of ids) {
      try {
        const res = await this.refreshLogReceipt(id);
        results.push({ logId: id, ok: res.ok, receipt: res.receipt });
      } catch (error) {
        results.push({
          logId: id,
          ok: false,
          receipt: {
            ok: false,
            status: 'unknown',
            errCode: 'ERROR',
            message: error instanceof Error ? error.message : '回执查询失败',
          },
        });
      }
    }
    return results;
  }

  private scheduleAutoReceiptCheck(logId: number): void {
    const firstTimer = setTimeout(() => {
      void this.refreshLogReceipt(logId)
        .then((res) => {
          if (res.receipt.status === 'pending') {
            const secondTimer = setTimeout(() => {
              void this.refreshLogReceipt(logId).catch(() => {});
            }, 35_000);
            secondTimer.unref();
          }
        })
        .catch(() => {});
    }, 12_000);
    firstTimer.unref();
  }
}

/**
 * Formats a Date into China Standard Time (UTC+8) `yyyyMMdd` string
 * required by Aliyun Dysmsapi QuerySendDetails SendDate parameter.
 */
export function formatCstDateYmd(date: Date): string {
  const cstMs = date.getTime() + 8 * 60 * 60 * 1000;
  const cst = new Date(cstMs);
  const y = cst.getUTCFullYear();
  const m = String(cst.getUTCMonth() + 1).padStart(2, '0');
  const d = String(cst.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
