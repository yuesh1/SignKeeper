import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express } from 'express';
import type { AppConfig } from './config.js';
import { openDatabase } from './db/database.js';
import { SignKeeperRepository } from './db/repository.js';
import { ProviderRegistry } from './providers/registry.js';
import { createApiRouter } from './routes/api.js';
import { createAuthLayer } from './routes/auth.js';
import { CryptoVault } from './services/crypto.js';
import { KeepAliveService } from './services/keepalive.js';
import { WebhookNotifier } from './services/notifier.js';
import { KeepAliveScheduler } from './services/scheduler.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface AppRuntime {
  app: Express;
  repo: SignKeeperRepository;
  keepAlive: KeepAliveService;
  scheduler: KeepAliveScheduler;
  close: () => void;
}

export function createApp(
  config: AppConfig,
  overrides?: {
    dbPath?: string;
    providers?: ProviderRegistry;
  }
): AppRuntime {
  const dbPath = overrides?.dbPath ?? config.dbPath;
  const db = openDatabase(dbPath);
  const vault = new CryptoVault({
    envKey: config.encryptionKey,
    dataDir: dbPath === ':memory:' ? undefined : config.dataDir,
  });
  const repo = new SignKeeperRepository(db, vault);
  const providers = overrides?.providers ?? new ProviderRegistry();
  const notifier = new WebhookNotifier(repo);
  const keepAlive = new KeepAliveService(repo, providers, notifier);
  const scheduler = new KeepAliveScheduler(repo, keepAlive, {
    keepAliveCron: config.schedulerCron,
    syncCron: config.syncCron,
  });

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  const auth = createAuthLayer(config.adminPassword);
  app.use('/api', auth.router);
  app.use('/api', auth.requireAuth);
  app.use(
    '/api',
    createApiRouter({
      repo,
      providers,
      keepAlive,
      notifier,
      scheduler,
      vault,
      authEnabled: auth.authEnabled,
    })
  );

  // Serve Web UI static assets
  const publicDir = path.resolve(__dirname, '..', 'public');
  app.use(express.static(publicDir));

  // SPA fallback for client routes
  app.get(/^\/(?!api\/).*/, (_req, res) => {
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  return {
    app,
    repo,
    keepAlive,
    scheduler,
    close: () => {
      scheduler.stop();
      db.close();
    },
  };
}
