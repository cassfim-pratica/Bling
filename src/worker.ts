import type { PgBoss } from 'pg-boss';
import { BlingClient } from './bling/client.js';
import type { BlingApp } from './bling/oauth.js';
import type { ConnectionRepo } from './connections/repo.js';
import { DemanderClient } from './demander/client.js';
import { getModule } from './modules/registry.js';
import type { BlingJob, ModuleContext } from './modules/types.js';
import { QUEUE_BLING } from './queue.js';

export async function buildContext(repo: ConnectionRepo, app: BlingApp, connectionId: string, moduleName: string): Promise<ModuleContext | undefined> {
  const connection = await repo.get(connectionId);
  if (!connection?.active) return undefined;
  const mod = await repo.getModule(connectionId, moduleName);
  if (!mod) return undefined;
  return {
    connection,
    direction: mod.direction,
    settings: mod.settings,
    repo,
    bling: new BlingClient(connectionId, app, repo),
    demander: new DemanderClient(connection.demanderEmpresaId, connection.demanderToken, connectionId),
  };
}

export async function handleBlingJob(repo: ConnectionRepo, app: BlingApp, job: BlingJob): Promise<void> {
  const mod = getModule(job.module);
  if (!mod?.handleFromBling) return;
  const ctx = await buildContext(repo, app, job.connectionId, job.module);
  if (!ctx) return; // conexão inativa ou módulo desligado
  try {
    await mod.handleFromBling(ctx, job);
  } catch (err) {
    await repo.log({
      connectionId: job.connectionId,
      module: job.module,
      direction: 'bling_to_demander',
      reference: job.key,
      status: 'error',
      detail: err instanceof Error ? `${err.message}${'body' in err ? ` | ${String((err as { body: unknown }).body)}` : ''}` : String(err),
    });
    throw err; // o pg-boss refaz com espera crescente e, no fim, manda para a fila de erros
  }
}

export async function startWorkers(boss: PgBoss, repo: ConnectionRepo, app: BlingApp): Promise<void> {
  await boss.work<BlingJob>(QUEUE_BLING, { batchSize: 1, localConcurrency: 4, groupConcurrency: 1 }, async ([job]) => {
    if (job) await handleBlingJob(repo, app, job.data);
  });
}
