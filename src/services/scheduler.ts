import cron, { type ScheduledTask } from 'node-cron';
import type { SignKeeperRepository } from '../db/repository.js';
import type { KeepAliveService } from './keepalive.js';

export interface SchedulerStatus {
  running: boolean;
  keepAliveCron: string;
  syncCron: string;
  lastKeepAliveRunAt: string | null;
  lastSyncRunAt: string | null;
  lastRunSummary: string | null;
}

export class KeepAliveScheduler {
  private keepAliveTask: ScheduledTask | null = null;
  private syncTask: ScheduledTask | null = null;
  private receiptTask: ScheduledTask | null = null;
  private digestTask: ScheduledTask | null = null;
  private lastKeepAliveRunAt: string | null = null;
  private lastSyncRunAt: string | null = null;
  private lastRunSummary: string | null = null;
  private isExecutingKeepAlive = false;
  private isExecutingSync = false;
  private isCheckingReceipts = false;

  constructor(
    private readonly repo: SignKeeperRepository,
    private readonly keepAlive: KeepAliveService,
    private readonly options: { keepAliveCron: string; syncCron: string }
  ) {}

  start(): void {
    if (this.keepAliveTask || this.syncTask) return;

    const keepAliveExpr = cron.validate(this.options.keepAliveCron)
      ? this.options.keepAliveCron
      : '0 * * * *';
    const syncExpr = cron.validate(this.options.syncCron)
      ? this.options.syncCron
      : '0 3 * * *';

    this.keepAliveTask = cron.schedule(keepAliveExpr, () => {
      void this.triggerKeepAliveCycle();
    });

    this.syncTask = cron.schedule(syncExpr, () => {
      void this.triggerSyncCycle();
    });

    // Automatically refresh pending carrier delivery receipts every 5 minutes
    this.receiptTask = cron.schedule('*/5 * * * *', () => {
      void this.triggerReceiptRefreshCycle();
    });

    // Monthly health heartbeat digest on the 1st of every month at 09:00
    this.digestTask = cron.schedule('0 9 1 * *', () => {
      void this.triggerMonthlyDigest();
    });
  }

  stop(): void {
    this.keepAliveTask?.stop();
    this.syncTask?.stop();
    this.receiptTask?.stop();
    this.digestTask?.stop();
    this.keepAliveTask = null;
    this.syncTask = null;
    this.receiptTask = null;
    this.digestTask = null;
  }

  async triggerMonthlyDigest(): Promise<void> {
    const settings = this.repo.getSettings();
    if (!settings.monthlyDigestEnabled) return;
    try {
      await this.keepAlive.sendHealthDigest('scheduled');
    } catch {
      // Non-fatal
    }
  }

  async triggerReceiptRefreshCycle(): Promise<void> {
    if (this.isCheckingReceipts) return;
    this.isCheckingReceipts = true;
    try {
      await this.keepAlive.refreshPendingReceipts(25);
    } catch {
      // Non-fatal background receipt check
    } finally {
      this.isCheckingReceipts = false;
    }
  }

  async triggerKeepAliveCycle(): Promise<void> {
    if (this.isExecutingKeepAlive) return;
    const settings = this.repo.getSettings();
    if (!settings.schedulerEnabled) return;

    this.isExecutingKeepAlive = true;
    try {
      const results = await this.keepAlive.runDueKeepAlives('scheduled', { allowIntervalWait: true });
      this.lastKeepAliveRunAt = new Date().toISOString();
      const succeeded = results.filter((r) => r.result.countsAsKeepAlive).length;
      const deferred = results.filter((r) => r.deferred).length;
      this.lastRunSummary =
        results.length === 0
          ? '定时巡检完成：当前无到期签名'
          : `定时保活完成：成功 ${succeeded} 个${deferred > 0 ? `，防流控错峰延后 ${deferred} 个` : ''}（共 ${results.length} 个）`;
    } catch (error) {
      this.lastKeepAliveRunAt = new Date().toISOString();
      this.lastRunSummary = `定时保活异常：${error instanceof Error ? error.message : '未知错误'}`;
    } finally {
      this.isExecutingKeepAlive = false;
    }
  }

  async triggerSyncCycle(): Promise<void> {
    if (this.isExecutingSync) return;
    const settings = this.repo.getSettings();
    if (!settings.autoSyncEnabled) return;

    this.isExecutingSync = true;
    try {
      await this.keepAlive.syncAllEnabledAccounts();
      await this.keepAlive.checkAndNotifyWarnings();
      this.lastSyncRunAt = new Date().toISOString();
    } catch {
      this.lastSyncRunAt = new Date().toISOString();
    } finally {
      this.isExecutingSync = false;
    }
  }

  getStatus(): SchedulerStatus {
    return {
      running: Boolean(this.keepAliveTask),
      keepAliveCron: this.options.keepAliveCron,
      syncCron: this.options.syncCron,
      lastKeepAliveRunAt: this.lastKeepAliveRunAt,
      lastSyncRunAt: this.lastSyncRunAt,
      lastRunSummary: this.lastRunSummary,
    };
  }
}
