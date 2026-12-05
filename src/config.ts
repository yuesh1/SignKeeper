import path from 'node:path';

export interface AppConfig {
  port: number;
  dataDir: string;
  dbPath: string;
  encryptionKey?: string;
  adminPassword?: string;
  schedulerCron: string;
  syncCron: string;
  demoMode: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const dataDir = path.resolve(env.DATA_DIR || './data');
  const port = Number.parseInt(env.PORT || '3080', 10);

  return {
    port: Number.isFinite(port) && port > 0 ? port : 3080,
    dataDir,
    dbPath: path.join(dataDir, 'signkeeper.db'),
    encryptionKey: env.ENCRYPTION_KEY?.trim() || undefined,
    adminPassword: env.ADMIN_PASSWORD?.trim() || undefined,
    schedulerCron: env.SCHEDULER_CRON?.trim() || '0 * * * *',
    syncCron: env.SYNC_CRON?.trim() || '0 3 * * *',
    demoMode: env.DEMO_MODE === 'true' || env.DEMO_MODE === '1',
  };
}
