import { loadConfig } from './config.js';
import { ConnectionRepo } from './connections/repo.js';
import { getPool, closePool } from './db/pool.js';
import { migrate } from './db/migrate.js';
import { buildServer } from './http/server.js';
import { startQueue } from './queue.js';
import { startWorkers } from './worker.js';
import { startInitialLoadWorker } from './initialLoad.js';
import { startPoller } from './poller.js';

async function main() {
  const config = loadConfig();
  const pool = getPool(config.DATABASE_URL);
  await migrate(pool);

  const repo = new ConnectionRepo(pool, config.ENCRYPTION_KEY);
  const blingApp = { clientId: config.BLING_CLIENT_ID, clientSecret: config.BLING_CLIENT_SECRET };
  const boss = await startQueue(config.DATABASE_URL);
  await startWorkers(boss, repo, blingApp);
  await startInitialLoadWorker(boss, repo, blingApp);
  await startPoller(boss, repo, blingApp);

  const server = buildServer({ repo, boss, blingApp, adminToken: config.ADMIN_TOKEN, logLevel: config.LOG_LEVEL });
  await server.listen({ port: config.PORT, host: '0.0.0.0' });

  const shutdown = async () => {
    await server.close();
    await boss.stop();
    await closePool();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
