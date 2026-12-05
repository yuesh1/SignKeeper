import { createApp } from './app.js';
import { loadConfig } from './config.js';

async function main() {
  const config = loadConfig();
  const runtime = createApp(config);

  if (config.demoMode) {
    const seeded = await runtime.keepAlive.seedDemoData();
    if (seeded.accountsCreated > 0) {
      console.log(
        `[SignKeeper] DEMO_MODE enabled — seeded ${seeded.accountsCreated} demo accounts (${seeded.signsSynced} signs)`
      );
    }
  }

  runtime.scheduler.start();

  const server = runtime.app.listen(config.port, '0.0.0.0', () => {
    console.log(`[SignKeeper] Server running at http://0.0.0.0:${config.port}`);
    console.log(`[SignKeeper] Database: ${config.dbPath}`);
    console.log(`[SignKeeper] Keep-Alive Cron: ${config.schedulerCron} | Sync Cron: ${config.syncCron}`);
    console.log(
      `[SignKeeper] Web Auth: ${config.adminPassword ? 'Enabled (ADMIN_PASSWORD)' : 'Disabled (open access)'}`
    );
  });

  const shutdown = (signal: string) => {
    console.log(`[SignKeeper] Received ${signal}, shutting down gracefully...`);
    server.close(() => {
      runtime.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[SignKeeper] Fatal startup error:', err);
  process.exit(1);
});
