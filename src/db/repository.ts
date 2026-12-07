import type { DatabaseSync } from 'node:sqlite';
import type { AuditStatus, ProviderId, RemoteSign, RemoteTemplate } from '../providers/types.js';
import { CryptoVault, maskSecret } from '../services/crypto.js';

export interface AccountRecord {
  id: number;
  name: string;
  provider: ProviderId;
  accessKeyId: string;
  accessKeySecret: string;
  region: string;
  defaultPhone: string;
  defaultTemplateCode: string;
  cycleDays: number;
  autoDiscover: boolean;
  enabled: boolean;
  lastSyncAt: string | null;
  lastSyncStatus: string | null;
  lastSyncMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SafeAccountDTO extends Omit<AccountRecord, 'accessKeySecret'> {
  accessKeyIdMasked: string;
  hasSecret: boolean;
  signCount: number;
  approvedSignCount: number;
  templateCount: number;
}

export interface SignRecord {
  id: number;
  accountId: number;
  accountName: string;
  provider: ProviderId;
  accountEnabled: boolean;
  accountDefaultPhone: string;
  accountDefaultTemplateCode: string;
  accountCycleDays: number;
  signName: string;
  auditStatus: AuditStatus;
  rawStatus: string;
  businessType: string;
  remoteCreatedAt: string | null;
  rejectReason: string | null;
  enabled: boolean;
  phoneOverride: string | null;
  templateCodeOverride: string | null;
  templateParamsOverride: Record<string, string> | null;
  cycleDaysOverride: number | null;
  lastKeepaliveAt: string | null;
  nextKeepaliveAt: string | null;
  lastResultCode: string | null;
  lastResultMessage: string | null;
  consecutiveFailures: number;
  retryPaused: boolean;
  retryAfter: string | null;
  syncedAt: string;
}

export interface TemplateRecord {
  id: number;
  accountId: number;
  templateCode: string;
  templateName: string;
  templateContent: string;
  templateType: string;
  auditStatus: AuditStatus;
  associatedSignName: string | null;
  variables: string[];
  variableRules?: Record<string, string>;
  remoteCreatedAt: string | null;
  syncedAt: string;
}

export interface KeepAliveLogRecord {
  id: number;
  accountId: number;
  accountName: string;
  provider: ProviderId;
  signId: number | null;
  signName: string;
  templateCode: string;
  templateParams: Record<string, string>;
  phoneMasked: string;
  triggerType: 'scheduled' | 'manual' | 'batch';
  status: 'success' | 'failed' | 'simulated';
  countsAsKeepalive: boolean;
  code: string;
  message: string;
  requestId: string | null;
  bizId: string | null;
  durationMs: number;
  receiptStatus: '' | 'pending' | 'delivered' | 'failed' | 'unknown';
  receiptCode: string;
  receiptMessage: string;
  receiptReceiveDate: string | null;
  receiptCheckedAt: string | null;
  receiptContent: string | null;
  createdAt: string;
}

export type WebhookType = 'dingtalk' | 'feishu' | 'wecom' | 'custom';

export interface WebhookRecord {
  id: number;
  name: string;
  type: WebhookType;
  url: string;
  secret: string | null;
  enabled: boolean;
  notifyOnSuccess: boolean;
  notifyOnFailure: boolean;
  notifyOnWarning: boolean;
  lastStatus: string | null;
  lastSentAt: string | null;
  createdAt: string;
}

export interface SafeWebhookDTO extends Omit<WebhookRecord, 'url' | 'secret'> {
  urlMasked: string;
  hasSecret: boolean;
}

export interface LatestReceiptSummary {
  logId: number;
  status: KeepAliveLogRecord['receiptStatus'];
  code: string;
  message: string;
  receiveDate: string | null;
  sentAt: string;
}

export interface SanitizedBackupDTO {
  schemaVersion: 1;
  exportedAt: string;
  note: string;
  settings: GlobalSettings;
  accounts: Array<{
    name: string;
    provider: ProviderId;
    accessKeyId: string;
    region: string;
    defaultPhone: string;
    defaultTemplateCode: string;
    cycleDays: number;
    autoDiscover: boolean;
    enabled: boolean;
    signOverrides: Array<{
      signName: string;
      enabled: boolean;
      phoneOverride: string | null;
      templateCodeOverride: string | null;
      templateParamsOverride: Record<string, string> | null;
      cycleDaysOverride: number | null;
    }>;
  }>;
  webhooks: Array<{
    name: string;
    type: WebhookType;
    enabled: boolean;
    notifyOnSuccess: boolean;
    notifyOnFailure: boolean;
    notifyOnWarning: boolean;
  }>;
}

export interface GlobalSettings {
  defaultCycleDays: number;
  warningThresholdDays: number;
  freezeWindowDays: number;
  autoSyncEnabled: boolean;
  schedulerEnabled: boolean;
  rateLimitMaxPerHour: number;
  rateLimitMaxPerDay: number;
  rateLimitMinIntervalSec: number;
  staggerSpreadDays: number;
  detectCloudActivity: boolean;
  alertCooldownHours: number;
  monthlyDigestEnabled: boolean;
}

const DEFAULT_SETTINGS: GlobalSettings = {
  defaultCycleDays: 150,
  warningThresholdDays: 15,
  freezeWindowDays: 180,
  autoSyncEnabled: true,
  schedulerEnabled: true,
  rateLimitMaxPerHour: 3,
  rateLimitMaxPerDay: 8,
  rateLimitMinIntervalSec: 65,
  staggerSpreadDays: 14,
  detectCloudActivity: true,
  alertCooldownHours: 24,
  monthlyDigestEnabled: true,
};

export function addDaysIso(baseDate: Date, days: number): string {
  return new Date(baseDate.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
}

export class SignKeeperRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly vault: CryptoVault
  ) {}

  // ==================== Accounts ====================

  listAccounts(): SafeAccountDTO[] {
    const rows = this.db
      .prepare(`
        SELECT a.*,
          (SELECT COUNT(*) FROM signs s WHERE s.account_id = a.id) AS sign_count,
          (SELECT COUNT(*) FROM signs s WHERE s.account_id = a.id AND s.audit_status = 'APPROVED') AS approved_sign_count,
          (SELECT COUNT(*) FROM templates t WHERE t.account_id = a.id) AS template_count
        FROM accounts a
        ORDER BY a.id ASC
      `)
      .all() as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      id: Number(row.id),
      name: String(row.name),
      provider: String(row.provider) as ProviderId,
      accessKeyId: String(row.access_key_id),
      accessKeyIdMasked: maskSecret(String(row.access_key_id)),
      hasSecret: Boolean(row.access_key_secret_enc),
      region: String(row.region),
      defaultPhone: String(row.default_phone || ''),
      defaultTemplateCode: String(row.default_template_code || ''),
      cycleDays: Number(row.cycle_days),
      autoDiscover: Boolean(row.auto_discover),
      enabled: Boolean(row.enabled),
      lastSyncAt: row.last_sync_at ? String(row.last_sync_at) : null,
      lastSyncStatus: row.last_sync_status ? String(row.last_sync_status) : null,
      lastSyncMessage: row.last_sync_message ? String(row.last_sync_message) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      signCount: Number(row.sign_count || 0),
      approvedSignCount: Number(row.approved_sign_count || 0),
      templateCount: Number(row.template_count || 0),
    }));
  }

  getAccountWithSecret(id: number): AccountRecord | null {
    const row = this.db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;

    return {
      id: Number(row.id),
      name: String(row.name),
      provider: String(row.provider) as ProviderId,
      accessKeyId: String(row.access_key_id),
      accessKeySecret: this.vault.decrypt(String(row.access_key_secret_enc)),
      region: String(row.region),
      defaultPhone: String(row.default_phone || ''),
      defaultTemplateCode: String(row.default_template_code || ''),
      cycleDays: Number(row.cycle_days),
      autoDiscover: Boolean(row.auto_discover),
      enabled: Boolean(row.enabled),
      lastSyncAt: row.last_sync_at ? String(row.last_sync_at) : null,
      lastSyncStatus: row.last_sync_status ? String(row.last_sync_status) : null,
      lastSyncMessage: row.last_sync_message ? String(row.last_sync_message) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  createAccount(input: {
    name: string;
    provider: ProviderId;
    accessKeyId: string;
    accessKeySecret: string;
    region?: string;
    defaultPhone?: string;
    defaultTemplateCode?: string;
    cycleDays?: number;
    autoDiscover?: boolean;
    enabled?: boolean;
  }): number {
    const now = new Date().toISOString();
    const secretEnc = this.vault.encrypt(input.accessKeySecret.trim());
    const result = this.db
      .prepare(`
        INSERT INTO accounts (
          name, provider, access_key_id, access_key_secret_enc, region,
          default_phone, default_template_code, cycle_days, auto_discover,
          enabled, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.name.trim(),
        input.provider,
        input.accessKeyId.trim(),
        secretEnc,
        (input.region || 'cn-hangzhou').trim(),
        (input.defaultPhone || '').trim(),
        (input.defaultTemplateCode || '').trim(),
        input.cycleDays ?? 150,
        input.autoDiscover === false ? 0 : 1,
        input.enabled === false ? 0 : 1,
        now,
        now
      );

    return Number(result.lastInsertRowid);
  }

  updateAccount(
    id: number,
    input: Partial<{
      name: string;
      accessKeyId: string;
      accessKeySecret: string;
      region: string;
      defaultPhone: string;
      defaultTemplateCode: string;
      cycleDays: number;
      autoDiscover: boolean;
      enabled: boolean;
    }>
  ): boolean {
    const existing = this.getAccountWithSecret(id);
    if (!existing) return false;

    const now = new Date().toISOString();
    const secretEnc =
      input.accessKeySecret && input.accessKeySecret.trim().length > 0
        ? this.vault.encrypt(input.accessKeySecret.trim())
        : this.vault.encrypt(existing.accessKeySecret);

    this.db
      .prepare(`
        UPDATE accounts
        SET name = ?, access_key_id = ?, access_key_secret_enc = ?, region = ?,
            default_phone = ?, default_template_code = ?, cycle_days = ?,
            auto_discover = ?, enabled = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        input.name !== undefined ? input.name.trim() : existing.name,
        input.accessKeyId !== undefined ? input.accessKeyId.trim() : existing.accessKeyId,
        secretEnc,
        input.region !== undefined ? input.region.trim() : existing.region,
        input.defaultPhone !== undefined ? input.defaultPhone.trim() : existing.defaultPhone,
        input.defaultTemplateCode !== undefined ? input.defaultTemplateCode.trim() : existing.defaultTemplateCode,
        input.cycleDays !== undefined ? input.cycleDays : existing.cycleDays,
        input.autoDiscover !== undefined ? (input.autoDiscover ? 1 : 0) : existing.autoDiscover ? 1 : 0,
        input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        now,
        id
      );

    // Clear circuit-breaker / backoff on signs under this account when credentials or defaults are updated
    if (
      input.accessKeyId !== undefined ||
      (input.accessKeySecret && input.accessKeySecret.trim().length > 0) ||
      input.defaultPhone !== undefined ||
      input.defaultTemplateCode !== undefined
    ) {
      this.db
        .prepare('UPDATE signs SET consecutive_failures = 0, retry_paused = 0, retry_after = NULL WHERE account_id = ?')
        .run(id);
    }

    return true;
  }

  deleteAccount(id: number): boolean {
    const res = this.db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  updateAccountSyncStatus(id: number, status: 'ok' | 'error', message: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE accounts SET last_sync_at = ?, last_sync_status = ?, last_sync_message = ?, updated_at = ? WHERE id = ?')
      .run(now, status, message, now, id);
  }

  // ==================== Signs & Templates ====================

  upsertSyncedSigns(accountId: number, remoteSigns: RemoteSign[], autoDiscover: boolean): { added: number; updated: number; removed: number } {
    const now = new Date().toISOString();
    const existingRows = this.db
      .prepare('SELECT id, sign_name FROM signs WHERE account_id = ?')
      .all(accountId) as Array<{ id: number; sign_name: string }>;
    const existingNames = new Set(existingRows.map((r) => r.sign_name));
    const remoteNames = new Set(remoteSigns.map((s) => s.signName));

    let added = 0;
    let updated = 0;

    const insertStmt = this.db.prepare(`
      INSERT INTO signs (
        account_id, sign_name, audit_status, raw_status, business_type,
        remote_created_at, reject_reason, enabled, synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const updateStmt = this.db.prepare(`
      UPDATE signs
      SET audit_status = ?, raw_status = ?, business_type = ?,
          remote_created_at = ?, reject_reason = ?, synced_at = ?
      WHERE account_id = ? AND sign_name = ?
    `);

    for (const sign of remoteSigns) {
      if (existingNames.has(sign.signName)) {
        updateStmt.run(
          sign.auditStatus,
          sign.rawStatus,
          sign.businessType,
          sign.createdAt ?? null,
          sign.rejectReason ?? null,
          now,
          accountId,
          sign.signName
        );
        updated += 1;
      } else {
        const shouldEnable = autoDiscover && sign.auditStatus === 'APPROVED' ? 1 : 0;
        insertStmt.run(
          accountId,
          sign.signName,
          sign.auditStatus,
          sign.rawStatus,
          sign.businessType,
          sign.createdAt ?? null,
          sign.rejectReason ?? null,
          shouldEnable,
          now
        );
        added += 1;
      }
    }

    // Remove signs that no longer exist on the cloud platform
    let removed = 0;
    const deleteStmt = this.db.prepare('DELETE FROM signs WHERE id = ?');
    for (const row of existingRows) {
      if (!remoteNames.has(row.sign_name)) {
        deleteStmt.run(row.id);
        removed += 1;
      }
    }

    return { added, updated, removed };
  }

  upsertSyncedTemplates(accountId: number, remoteTemplates: RemoteTemplate[]): number {
    const now = new Date().toISOString();
    const remoteCodes = new Set(remoteTemplates.map((t) => t.templateCode));

    const upsertStmt = this.db.prepare(`
      INSERT INTO templates (
        account_id, template_code, template_name, template_content, template_type,
        audit_status, associated_sign_name, variables_json, variable_rules_json, remote_created_at, synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(account_id, template_code) DO UPDATE SET
        template_name = excluded.template_name,
        template_content = excluded.template_content,
        template_type = excluded.template_type,
        audit_status = excluded.audit_status,
        associated_sign_name = excluded.associated_sign_name,
        variables_json = excluded.variables_json,
        variable_rules_json = CASE
          WHEN excluded.variable_rules_json != '{}' THEN excluded.variable_rules_json
          ELSE templates.variable_rules_json
        END,
        remote_created_at = excluded.remote_created_at,
        synced_at = excluded.synced_at
    `);

    for (const tpl of remoteTemplates) {
      upsertStmt.run(
        accountId,
        tpl.templateCode,
        tpl.templateName,
        tpl.templateContent,
        tpl.templateType,
        tpl.auditStatus,
        tpl.associatedSignName ?? null,
        JSON.stringify(tpl.variables),
        JSON.stringify(tpl.variableRules ?? {}),
        tpl.createdAt ?? null,
        now
      );
    }

    const existing = this.db
      .prepare('SELECT id, template_code FROM templates WHERE account_id = ?')
      .all(accountId) as Array<{ id: number; template_code: string }>;
    const delStmt = this.db.prepare('DELETE FROM templates WHERE id = ?');
    for (const row of existing) {
      if (!remoteCodes.has(row.template_code)) {
        delStmt.run(row.id);
      }
    }

    return remoteTemplates.length;
  }

  listSigns(accountId?: number): SignRecord[] {
    const sql = `
      SELECT s.*,
        a.name AS account_name,
        a.provider AS provider,
        a.enabled AS account_enabled,
        a.default_phone AS account_default_phone,
        a.default_template_code AS account_default_template_code,
        a.cycle_days AS account_cycle_days
      FROM signs s
      JOIN accounts a ON a.id = s.account_id
      ${accountId !== undefined ? 'WHERE s.account_id = ?' : ''}
      ORDER BY a.id ASC, s.audit_status ASC, s.sign_name ASC
    `;

    const rows = (
      accountId !== undefined ? this.db.prepare(sql).all(accountId) : this.db.prepare(sql).all()
    ) as Array<Record<string, unknown>>;

    return rows.map(mapSignRow);
  }

  getSignById(id: number): SignRecord | null {
    const row = this.db
      .prepare(`
        SELECT s.*,
          a.name AS account_name,
          a.provider AS provider,
          a.enabled AS account_enabled,
          a.default_phone AS account_default_phone,
          a.default_template_code AS account_default_template_code,
          a.cycle_days AS account_cycle_days
        FROM signs s
        JOIN accounts a ON a.id = s.account_id
        WHERE s.id = ?
      `)
      .get(id) as Record<string, unknown> | undefined;

    return row ? mapSignRow(row) : null;
  }

  updateSignConfig(
    id: number,
    input: Partial<{
      enabled: boolean;
      phoneOverride: string | null;
      templateCodeOverride: string | null;
      templateParamsOverride: Record<string, string> | null;
      cycleDaysOverride: number | null;
      lastKeepaliveAt: string | null;
      nextKeepaliveAt: string | null;
    }>
  ): boolean {
    const existing = this.getSignById(id);
    if (!existing) return false;

    const enabled = input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled ? 1 : 0;
    const phoneOverride =
      input.phoneOverride !== undefined ? (input.phoneOverride?.trim() || null) : existing.phoneOverride;
    const templateCodeOverride =
      input.templateCodeOverride !== undefined
        ? (input.templateCodeOverride?.trim() || null)
        : existing.templateCodeOverride;
    const templateParamsOverride =
      input.templateParamsOverride !== undefined
        ? input.templateParamsOverride
          ? JSON.stringify(input.templateParamsOverride)
          : null
        : existing.templateParamsOverride
          ? JSON.stringify(existing.templateParamsOverride)
          : null;
    const cycleDaysOverride =
      input.cycleDaysOverride !== undefined ? input.cycleDaysOverride : existing.cycleDaysOverride;

    let lastKeepaliveAt = input.lastKeepaliveAt !== undefined ? input.lastKeepaliveAt : existing.lastKeepaliveAt;
    let nextKeepaliveAt = input.nextKeepaliveAt !== undefined ? input.nextKeepaliveAt : existing.nextKeepaliveAt;

    // Recompute next_keepalive_at when cycle changes and a previous keepalive timestamp exists
    if (input.cycleDaysOverride !== undefined && input.nextKeepaliveAt === undefined && lastKeepaliveAt) {
      const effectiveCycle = cycleDaysOverride ?? existing.accountCycleDays;
      nextKeepaliveAt = addDaysIso(new Date(lastKeepaliveAt), effectiveCycle);
    }

    const isConfigChange =
      input.enabled !== undefined ||
      input.phoneOverride !== undefined ||
      input.templateCodeOverride !== undefined ||
      input.templateParamsOverride !== undefined ||
      input.cycleDaysOverride !== undefined;

    if (isConfigChange) {
      this.db
        .prepare(`
          UPDATE signs
          SET enabled = ?, phone_override = ?, template_code_override = ?,
              template_params_override = ?, cycle_days_override = ?,
              last_keepalive_at = ?, next_keepalive_at = ?,
              consecutive_failures = 0, retry_paused = 0, retry_after = NULL
          WHERE id = ?
        `)
        .run(
          enabled,
          phoneOverride,
          templateCodeOverride,
          templateParamsOverride,
          cycleDaysOverride,
          lastKeepaliveAt,
          nextKeepaliveAt,
          id
        );
    } else {
      this.db
        .prepare(`
          UPDATE signs
          SET enabled = ?, phone_override = ?, template_code_override = ?,
              template_params_override = ?, cycle_days_override = ?,
              last_keepalive_at = ?, next_keepalive_at = ?
          WHERE id = ?
        `)
        .run(
          enabled,
          phoneOverride,
          templateCodeOverride,
          templateParamsOverride,
          cycleDaysOverride,
          lastKeepaliveAt,
          nextKeepaliveAt,
          id
        );
    }

    return true;
  }

  recordSignKeepAliveOutcome(
    signId: number,
    options: {
      countsAsKeepAlive: boolean;
      code: string;
      message: string;
      cycleDays: number;
      nextKeepAliveAt?: string;
      now?: Date;
      consecutiveFailures?: number;
      retryPaused?: boolean;
      retryAfter?: string | null;
    }
  ): void {
    const now = options.now ?? new Date();
    const nowIso = now.toISOString();

    if (options.countsAsKeepAlive) {
      const nextIso = options.nextKeepAliveAt ?? addDaysIso(now, options.cycleDays);
      this.db
        .prepare(`
          UPDATE signs
          SET last_keepalive_at = ?, next_keepalive_at = ?, last_result_code = ?, last_result_message = ?,
              consecutive_failures = 0, retry_paused = 0, retry_after = NULL
          WHERE id = ?
        `)
        .run(nowIso, nextIso, options.code, options.message, signId);
    } else {
      const consecutiveFailures = options.consecutiveFailures ?? 1;
      const retryPaused = options.retryPaused ? 1 : 0;
      const retryAfter = options.retryAfter ?? null;
      this.db
        .prepare(`
          UPDATE signs
          SET last_result_code = ?, last_result_message = ?,
              consecutive_failures = ?, retry_paused = ?, retry_after = ?
          WHERE id = ?
        `)
        .run(options.code, options.message, consecutiveFailures, retryPaused, retryAfter, signId);
    }
  }

  listTemplates(accountId?: number): TemplateRecord[] {
    const sql = `
      SELECT * FROM templates
      ${accountId !== undefined ? 'WHERE account_id = ?' : ''}
      ORDER BY audit_status ASC, template_code ASC
    `;
    const rows = (
      accountId !== undefined ? this.db.prepare(sql).all(accountId) : this.db.prepare(sql).all()
    ) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      id: Number(row.id),
      accountId: Number(row.account_id),
      templateCode: String(row.template_code),
      templateName: String(row.template_name || ''),
      templateContent: String(row.template_content || ''),
      templateType: String(row.template_type || ''),
      auditStatus: String(row.audit_status) as AuditStatus,
      associatedSignName: row.associated_sign_name ? String(row.associated_sign_name) : null,
      variables: safeParseStringArray(String(row.variables_json || '[]')),
      variableRules: safeParseRecord(String(row.variable_rules_json || '{}')) ?? {},
      remoteCreatedAt: row.remote_created_at ? String(row.remote_created_at) : null,
      syncedAt: String(row.synced_at),
    }));
  }

  mergeTemplateVariableRules(
    accountId: number,
    templateCode: string,
    rules: Record<string, string>
  ): boolean {
    if (!templateCode || Object.keys(rules).length === 0) return false;
    const row = this.db
      .prepare('SELECT id, variable_rules_json FROM templates WHERE account_id = ? AND template_code = ?')
      .get(accountId, templateCode) as { id: number; variable_rules_json: string } | undefined;
    if (!row) return false;

    const existing = safeParseRecord(String(row.variable_rules_json || '{}')) ?? {};
    const merged = { ...existing, ...rules };
    this.db
      .prepare('UPDATE templates SET variable_rules_json = ? WHERE id = ?')
      .run(JSON.stringify(merged), row.id);
    return true;
  }

  // ==================== Keep-Alive Logs ====================

  insertKeepAliveLog(
    entry: Omit<
      KeepAliveLogRecord,
      | 'id'
      | 'createdAt'
      | 'receiptStatus'
      | 'receiptCode'
      | 'receiptMessage'
      | 'receiptReceiveDate'
      | 'receiptCheckedAt'
      | 'receiptContent'
    > & {
      phoneHash?: string;
      phoneNumber?: string;
      receiptStatus?: KeepAliveLogRecord['receiptStatus'];
      receiptCode?: string;
      receiptMessage?: string;
      receiptReceiveDate?: string | null;
      receiptCheckedAt?: string | null;
      receiptContent?: string | null;
      createdAt?: string;
    }
  ): number {
    const createdAt = entry.createdAt ?? new Date().toISOString();
    const phoneEnc = entry.phoneNumber?.trim() ? this.vault.encrypt(entry.phoneNumber.trim()) : '';

    const res = this.db
      .prepare(`
        INSERT INTO keepalive_logs (
          account_id, account_name, provider, sign_id, sign_name, template_code,
          template_params_json, phone_masked, phone_hash, phone_enc, trigger_type, status, counts_as_keepalive,
          code, message, request_id, biz_id, duration_ms,
          receipt_status, receipt_code, receipt_message, receipt_receive_date, receipt_checked_at, receipt_content,
          created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        entry.accountId,
        entry.accountName,
        entry.provider,
        entry.signId,
        entry.signName,
        entry.templateCode,
        JSON.stringify(entry.templateParams ?? {}),
        entry.phoneMasked,
        entry.phoneHash ?? '',
        phoneEnc,
        entry.triggerType,
        entry.status,
        entry.countsAsKeepalive ? 1 : 0,
        entry.code,
        entry.message,
        entry.requestId ?? null,
        entry.bizId ?? null,
        entry.durationMs,
        entry.receiptStatus ?? '',
        entry.receiptCode ?? '',
        entry.receiptMessage ?? '',
        entry.receiptReceiveDate ?? null,
        entry.receiptCheckedAt ?? null,
        entry.receiptContent ?? null,
        createdAt
      );
    return Number(res.lastInsertRowid);
  }

  getLogWithPhone(id: number): (KeepAliveLogRecord & { phoneNumber: string | null }) | null {
    const row = this.db.prepare('SELECT * FROM keepalive_logs WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;

    let phoneNumber: string | null = null;
    if (row.phone_enc && String(row.phone_enc).length > 0) {
      try {
        phoneNumber = this.vault.decrypt(String(row.phone_enc));
      } catch {
        phoneNumber = null;
      }
    }

    return {
      ...mapLogRow(row),
      phoneNumber,
    };
  }

  updateLogReceipt(
    id: number,
    receipt: {
      receiptStatus: KeepAliveLogRecord['receiptStatus'];
      receiptCode: string;
      receiptMessage: string;
      receiptReceiveDate?: string | null;
      receiptContent?: string | null;
      checkedAt?: string;
    }
  ): boolean {
    const checkedAt = receipt.checkedAt ?? new Date().toISOString();
    const res = this.db
      .prepare(`
        UPDATE keepalive_logs
        SET receipt_status = ?,
            receipt_code = ?,
            receipt_message = ?,
            receipt_receive_date = COALESCE(?, receipt_receive_date),
            receipt_content = COALESCE(?, receipt_content),
            receipt_checked_at = ?
        WHERE id = ?
      `)
      .run(
        receipt.receiptStatus,
        receipt.receiptCode,
        receipt.receiptMessage,
        receipt.receiptReceiveDate ?? null,
        receipt.receiptContent ?? null,
        checkedAt,
        id
      );
    return Number(res.changes) > 0;
  }

  listPendingReceiptLogIds(limit = 30, maxAgeHours = 72, now: Date = new Date()): number[] {
    const cutoff = new Date(now.getTime() - maxAgeHours * 60 * 60 * 1000).toISOString();
    const rows = this.db
      .prepare(`
        SELECT id FROM keepalive_logs
        WHERE biz_id IS NOT NULL
          AND biz_id != ''
          AND created_at >= ?
          AND (receipt_status = 'pending' OR (receipt_status = '' AND counts_as_keepalive = 1))
        ORDER BY created_at DESC
        LIMIT ?
      `)
      .all(cutoff, limit) as Array<{ id: number }>;

    return rows.map((r) => Number(r.id));
  }

  getPhoneSendUsage(
    accountId: number,
    phoneHash: string,
    now: Date = new Date()
  ): { sentInLastHour: number; sentInLastDay: number; lastSentAt: string | null } {
    if (!phoneHash) {
      return { sentInLastHour: 0, sentInLastDay: 0, lastSentAt: null };
    }

    const hourAgo = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
    const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();

    const row = this.db
      .prepare(`
        SELECT
          SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS hour_count,
          COUNT(*) AS day_count,
          MAX(created_at) AS last_sent_at
        FROM keepalive_logs
        WHERE account_id = ?
          AND phone_hash = ?
          AND created_at >= ?
          AND code NOT IN ('PRECONDITION_FAILED', 'RATE_LIMIT_DEFERRED')
      `)
      .get(hourAgo, accountId, phoneHash, dayAgo) as Record<string, unknown> | undefined;

    return {
      sentInLastHour: Number(row?.hour_count || 0),
      sentInLastDay: Number(row?.day_count || 0),
      lastSentAt: row?.last_sent_at ? String(row.last_sent_at) : null,
    };
  }

  listLogs(limit = 100, accountId?: number): KeepAliveLogRecord[] {
    const safeLimit = Math.min(Math.max(1, limit), 500);
    const sql = `
      SELECT * FROM keepalive_logs
      ${accountId !== undefined ? 'WHERE account_id = ?' : ''}
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `;
    const rows = (
      accountId !== undefined
        ? this.db.prepare(sql).all(accountId, safeLimit)
        : this.db.prepare(sql).all(safeLimit)
    ) as Array<Record<string, unknown>>;

    return rows.map(mapLogRow);
  }

  // ==================== Webhooks ====================

  listWebhooks(includeSecrets = false): Array<WebhookRecord | SafeWebhookDTO> {
    const rows = this.db.prepare('SELECT * FROM webhooks ORDER BY id ASC').all() as Array<Record<string, unknown>>;
    return rows.map((row) => {
      const url = this.vault.decrypt(String(row.url_enc));
      const secret = row.secret_enc ? this.vault.decrypt(String(row.secret_enc)) : null;

      const base = {
        id: Number(row.id),
        name: String(row.name),
        type: String(row.type) as WebhookType,
        enabled: Boolean(row.enabled),
        notifyOnSuccess: Boolean(row.notify_on_success),
        notifyOnFailure: Boolean(row.notify_on_failure),
        notifyOnWarning: Boolean(row.notify_on_warning),
        lastStatus: row.last_status ? String(row.last_status) : null,
        lastSentAt: row.last_sent_at ? String(row.last_sent_at) : null,
        createdAt: String(row.created_at),
      };

      if (includeSecrets) {
        return { ...base, url, secret } satisfies WebhookRecord;
      }

      return {
        ...base,
        urlMasked: maskWebhookUrl(url),
        hasSecret: Boolean(secret),
      } satisfies SafeWebhookDTO;
    });
  }

  getWebhookWithSecret(id: number): WebhookRecord | null {
    const row = this.db.prepare('SELECT * FROM webhooks WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;

    return {
      id: Number(row.id),
      name: String(row.name),
      type: String(row.type) as WebhookType,
      url: this.vault.decrypt(String(row.url_enc)),
      secret: row.secret_enc ? this.vault.decrypt(String(row.secret_enc)) : null,
      enabled: Boolean(row.enabled),
      notifyOnSuccess: Boolean(row.notify_on_success),
      notifyOnFailure: Boolean(row.notify_on_failure),
      notifyOnWarning: Boolean(row.notify_on_warning),
      lastStatus: row.last_status ? String(row.last_status) : null,
      lastSentAt: row.last_sent_at ? String(row.last_sent_at) : null,
      createdAt: String(row.created_at),
    };
  }

  createWebhook(input: {
    name: string;
    type: WebhookType;
    url: string;
    secret?: string;
    enabled?: boolean;
    notifyOnSuccess?: boolean;
    notifyOnFailure?: boolean;
    notifyOnWarning?: boolean;
  }): number {
    const now = new Date().toISOString();
    const urlEnc = this.vault.encrypt(input.url.trim());
    const secretEnc = input.secret?.trim() ? this.vault.encrypt(input.secret.trim()) : null;

    const res = this.db
      .prepare(`
        INSERT INTO webhooks (
          name, type, url_enc, secret_enc, enabled,
          notify_on_success, notify_on_failure, notify_on_warning, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.name.trim(),
        input.type,
        urlEnc,
        secretEnc,
        input.enabled === false ? 0 : 1,
        input.notifyOnSuccess === false ? 0 : 1,
        input.notifyOnFailure === false ? 0 : 1,
        input.notifyOnWarning === false ? 0 : 1,
        now
      );

    return Number(res.lastInsertRowid);
  }

  updateWebhook(
    id: number,
    input: Partial<{
      name: string;
      type: WebhookType;
      url: string;
      secret: string | null;
      enabled: boolean;
      notifyOnSuccess: boolean;
      notifyOnFailure: boolean;
      notifyOnWarning: boolean;
    }>
  ): boolean {
    const existing = this.getWebhookWithSecret(id);
    if (!existing) return false;

    const urlEnc = input.url?.trim()
      ? this.vault.encrypt(input.url.trim())
      : this.vault.encrypt(existing.url);

    let secretEnc: string | null;
    if (input.secret === null) {
      secretEnc = null;
    } else if (input.secret && input.secret.trim()) {
      secretEnc = this.vault.encrypt(input.secret.trim());
    } else {
      secretEnc = existing.secret ? this.vault.encrypt(existing.secret) : null;
    }

    this.db
      .prepare(`
        UPDATE webhooks
        SET name = ?, type = ?, url_enc = ?, secret_enc = ?, enabled = ?,
            notify_on_success = ?, notify_on_failure = ?, notify_on_warning = ?
        WHERE id = ?
      `)
      .run(
        input.name !== undefined ? input.name.trim() : existing.name,
        input.type !== undefined ? input.type : existing.type,
        urlEnc,
        secretEnc,
        input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        input.notifyOnSuccess !== undefined ? (input.notifyOnSuccess ? 1 : 0) : existing.notifyOnSuccess ? 1 : 0,
        input.notifyOnFailure !== undefined ? (input.notifyOnFailure ? 1 : 0) : existing.notifyOnFailure ? 1 : 0,
        input.notifyOnWarning !== undefined ? (input.notifyOnWarning ? 1 : 0) : existing.notifyOnWarning ? 1 : 0,
        id
      );

    return true;
  }

  deleteWebhook(id: number): boolean {
    const res = this.db.prepare('DELETE FROM webhooks WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  updateWebhookStatus(id: number, status: string): void {
    this.db
      .prepare('UPDATE webhooks SET last_status = ?, last_sent_at = ? WHERE id = ?')
      .run(status, new Date().toISOString(), id);
  }

  // ==================== Global Settings ====================

  getSettings(): GlobalSettings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
    const map = new Map(rows.map((r) => [r.key, r.value]));

    return {
      defaultCycleDays: parseIntOr(map.get('defaultCycleDays'), DEFAULT_SETTINGS.defaultCycleDays),
      warningThresholdDays: parseIntOr(map.get('warningThresholdDays'), DEFAULT_SETTINGS.warningThresholdDays),
      freezeWindowDays: parseIntOr(map.get('freezeWindowDays'), DEFAULT_SETTINGS.freezeWindowDays),
      autoSyncEnabled: parseBoolOr(map.get('autoSyncEnabled'), DEFAULT_SETTINGS.autoSyncEnabled),
      schedulerEnabled: parseBoolOr(map.get('schedulerEnabled'), DEFAULT_SETTINGS.schedulerEnabled),
      rateLimitMaxPerHour: parseIntOr(map.get('rateLimitMaxPerHour'), DEFAULT_SETTINGS.rateLimitMaxPerHour),
      rateLimitMaxPerDay: parseIntOr(map.get('rateLimitMaxPerDay'), DEFAULT_SETTINGS.rateLimitMaxPerDay),
      rateLimitMinIntervalSec: parseIntOr(
        map.get('rateLimitMinIntervalSec'),
        DEFAULT_SETTINGS.rateLimitMinIntervalSec
      ),
      staggerSpreadDays: parseIntOr(map.get('staggerSpreadDays'), DEFAULT_SETTINGS.staggerSpreadDays),
      detectCloudActivity: parseBoolOr(map.get('detectCloudActivity'), DEFAULT_SETTINGS.detectCloudActivity),
      alertCooldownHours: parseIntOr(map.get('alertCooldownHours'), DEFAULT_SETTINGS.alertCooldownHours),
      monthlyDigestEnabled: parseBoolOr(map.get('monthlyDigestEnabled'), DEFAULT_SETTINGS.monthlyDigestEnabled),
    };
  }

  updateSettings(patch: Partial<GlobalSettings>): GlobalSettings {
    const upsert = this.db.prepare(
      'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) {
        upsert.run(k, String(v));
      }
    }
    return this.getSettings();
  }

  // ==================== Latest Receipt Lookup ====================

  getLatestReceiptsBySignIds(): Map<number, LatestReceiptSummary> {
    const rows = this.db
      .prepare(`
        SELECT l.id, l.sign_id, l.receipt_status, l.receipt_code, l.receipt_message,
               l.receipt_receive_date, l.created_at
        FROM keepalive_logs l
        INNER JOIN (
          SELECT sign_id, MAX(id) AS max_id
          FROM keepalive_logs
          WHERE sign_id IS NOT NULL AND receipt_status != ''
          GROUP BY sign_id
        ) latest ON latest.max_id = l.id
      `)
      .all() as Array<Record<string, unknown>>;

    const map = new Map<number, LatestReceiptSummary>();
    for (const row of rows) {
      map.set(Number(row.sign_id), {
        logId: Number(row.id),
        status: String(row.receipt_status || '') as KeepAliveLogRecord['receiptStatus'],
        code: String(row.receipt_code || ''),
        message: String(row.receipt_message || ''),
        receiveDate: row.receipt_receive_date ? String(row.receipt_receive_date) : null,
        sentAt: String(row.created_at),
      });
    }
    return map;
  }

  // ==================== Alert Cooldown Deduplication ====================

  shouldSendAlert(alertKey: string, cooldownHours: number, now: Date = new Date()): boolean {
    if (cooldownHours <= 0) return true;
    const row = this.db
      .prepare('SELECT last_sent_at FROM alert_cooldowns WHERE alert_key = ?')
      .get(alertKey) as { last_sent_at: string } | undefined;
    if (!row) return true;

    const lastMs = new Date(row.last_sent_at).getTime();
    if (!Number.isFinite(lastMs)) return true;
    return now.getTime() - lastMs >= cooldownHours * 60 * 60 * 1000;
  }

  markAlertSent(alertKey: string, now: Date = new Date()): void {
    this.db
      .prepare(
        'INSERT INTO alert_cooldowns(alert_key, last_sent_at) VALUES (?, ?) ON CONFLICT(alert_key) DO UPDATE SET last_sent_at = excluded.last_sent_at'
      )
      .run(alertKey, now.toISOString());
  }

  // ==================== Sanitized Config Backup Export / Import ====================

  exportSanitizedBackup(): SanitizedBackupDTO {
    const accounts = this.listAccounts();
    const allSigns = this.listSigns();
    const webhooks = this.listWebhooks(false) as SafeWebhookDTO[];

    return {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      note: '脱敏配置文件：不包含 AccessKeySecret 与 Webhook 密钥/Token；迁移至新实例后请在控制台补填对应密钥。',
      settings: this.getSettings(),
      accounts: accounts.map((acc) => ({
        name: acc.name,
        provider: acc.provider,
        accessKeyId: acc.accessKeyId,
        region: acc.region,
        defaultPhone: acc.defaultPhone,
        defaultTemplateCode: acc.defaultTemplateCode,
        cycleDays: acc.cycleDays,
        autoDiscover: acc.autoDiscover,
        enabled: acc.enabled,
        signOverrides: allSigns
          .filter((s) => s.accountId === acc.id)
          .filter(
            (s) =>
              !s.enabled ||
              s.phoneOverride ||
              s.templateCodeOverride ||
              s.templateParamsOverride ||
              s.cycleDaysOverride !== null
          )
          .map((s) => ({
            signName: s.signName,
            enabled: s.enabled,
            phoneOverride: s.phoneOverride,
            templateCodeOverride: s.templateCodeOverride,
            templateParamsOverride: s.templateParamsOverride,
            cycleDaysOverride: s.cycleDaysOverride,
          })),
      })),
      webhooks: webhooks.map((w) => ({
        name: w.name,
        type: w.type,
        enabled: w.enabled,
        notifyOnSuccess: w.notifyOnSuccess,
        notifyOnFailure: w.notifyOnFailure,
        notifyOnWarning: w.notifyOnWarning,
      })),
    };
  }

  importSanitizedBackup(backup: Partial<SanitizedBackupDTO>): {
    settingsUpdated: boolean;
    accountsMatched: number;
    accountsSkipped: number;
    signOverridesApplied: number;
  } {
    let settingsUpdated = false;
    if (backup.settings && typeof backup.settings === 'object') {
      this.updateSettings(backup.settings);
      settingsUpdated = true;
    }

    let accountsMatched = 0;
    let accountsSkipped = 0;
    let signOverridesApplied = 0;

    if (Array.isArray(backup.accounts)) {
      const existingAccounts = this.listAccounts();
      for (const item of backup.accounts) {
        const match = existingAccounts.find(
          (a) => a.provider === item.provider && a.accessKeyId === item.accessKeyId
        );
        if (!match) {
          accountsSkipped += 1;
          continue;
        }
        this.updateAccount(match.id, {
          name: item.name,
          region: item.region,
          defaultPhone: item.defaultPhone,
          defaultTemplateCode: item.defaultTemplateCode,
          cycleDays: item.cycleDays,
          autoDiscover: item.autoDiscover,
          enabled: item.enabled,
        });
        accountsMatched += 1;

        if (Array.isArray(item.signOverrides) && item.signOverrides.length > 0) {
          const accountSigns = this.listSigns(match.id);
          for (const ov of item.signOverrides) {
            const sign = accountSigns.find((s) => s.signName === ov.signName);
            if (sign) {
              this.updateSignConfig(sign.id, {
                enabled: ov.enabled,
                phoneOverride: ov.phoneOverride ?? null,
                templateCodeOverride: ov.templateCodeOverride ?? null,
                templateParamsOverride: ov.templateParamsOverride ?? null,
                cycleDaysOverride: ov.cycleDaysOverride ?? null,
              });
              signOverridesApplied += 1;
            }
          }
        }
      }
    }

    return {
      settingsUpdated,
      accountsMatched,
      accountsSkipped,
      signOverridesApplied,
    };
  }
}

function mapSignRow(row: Record<string, unknown>): SignRecord {
  return {
    id: Number(row.id),
    accountId: Number(row.account_id),
    accountName: String(row.account_name),
    provider: String(row.provider) as ProviderId,
    accountEnabled: Boolean(row.account_enabled),
    accountDefaultPhone: String(row.account_default_phone || ''),
    accountDefaultTemplateCode: String(row.account_default_template_code || ''),
    accountCycleDays: Number(row.account_cycle_days),
    signName: String(row.sign_name),
    auditStatus: String(row.audit_status) as AuditStatus,
    rawStatus: String(row.raw_status || ''),
    businessType: String(row.business_type || ''),
    remoteCreatedAt: row.remote_created_at ? String(row.remote_created_at) : null,
    rejectReason: row.reject_reason ? String(row.reject_reason) : null,
    enabled: Boolean(row.enabled),
    phoneOverride: row.phone_override ? String(row.phone_override) : null,
    templateCodeOverride: row.template_code_override ? String(row.template_code_override) : null,
    templateParamsOverride: row.template_params_override
      ? safeParseRecord(String(row.template_params_override))
      : null,
    cycleDaysOverride:
      row.cycle_days_override !== null && row.cycle_days_override !== undefined
        ? Number(row.cycle_days_override)
        : null,
    lastKeepaliveAt: row.last_keepalive_at ? String(row.last_keepalive_at) : null,
    nextKeepaliveAt: row.next_keepalive_at ? String(row.next_keepalive_at) : null,
    lastResultCode: row.last_result_code ? String(row.last_result_code) : null,
    lastResultMessage: row.last_result_message ? String(row.last_result_message) : null,
    consecutiveFailures: Number(row.consecutive_failures || 0),
    retryPaused: Boolean(row.retry_paused),
    retryAfter: row.retry_after ? String(row.retry_after) : null,
    syncedAt: String(row.synced_at),
  };
}

function mapLogRow(row: Record<string, unknown>): KeepAliveLogRecord {
  return {
    id: Number(row.id),
    accountId: Number(row.account_id),
    accountName: String(row.account_name),
    provider: String(row.provider) as ProviderId,
    signId: row.sign_id !== null && row.sign_id !== undefined ? Number(row.sign_id) : null,
    signName: String(row.sign_name),
    templateCode: String(row.template_code || ''),
    templateParams: safeParseRecord(String(row.template_params_json || '{}')) ?? {},
    phoneMasked: String(row.phone_masked || ''),
    triggerType: String(row.trigger_type) as KeepAliveLogRecord['triggerType'],
    status: String(row.status) as KeepAliveLogRecord['status'],
    countsAsKeepalive: Boolean(row.counts_as_keepalive),
    code: String(row.code || ''),
    message: String(row.message || ''),
    requestId: row.request_id ? String(row.request_id) : null,
    bizId: row.biz_id ? String(row.biz_id) : null,
    durationMs: Number(row.duration_ms || 0),
    receiptStatus: String(row.receipt_status || '') as KeepAliveLogRecord['receiptStatus'],
    receiptCode: String(row.receipt_code || ''),
    receiptMessage: String(row.receipt_message || ''),
    receiptReceiveDate: row.receipt_receive_date ? String(row.receipt_receive_date) : null,
    receiptCheckedAt: row.receipt_checked_at ? String(row.receipt_checked_at) : null,
    receiptContent: row.receipt_content ? String(row.receipt_content) : null,
    createdAt: String(row.created_at),
  };
}

function safeParseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function safeParseRecord(raw: string): Record<string, string> | null {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        out[k] = String(v);
      }
      return out;
    }
    return null;
  } catch {
    return null;
  }
}

function maskWebhookUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const pathPart = parsed.pathname.length > 16 ? `${parsed.pathname.slice(0, 12)}...` : parsed.pathname;
    const hasQuery = parsed.search ? '?***' : '';
    return `${parsed.origin}${pathPart}${hasQuery}`;
  } catch {
    return maskSecret(rawUrl);
  }
}

function parseIntOr(val: string | undefined, fallback: number): number {
  if (val === undefined) return fallback;
  const parsed = Number.parseInt(val, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseBoolOr(val: string | undefined, fallback: boolean): boolean {
  if (val === undefined) return fallback;
  return val === 'true' || val === '1';
}
