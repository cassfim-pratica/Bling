import type { PgBoss } from 'pg-boss';
import type { BlingApp } from './bling/oauth.js';
import type { ConnectionRepo } from './connections/repo.js';
import { modules } from './modules/registry.js';
import { QUEUE_ERRORS } from './queue.js';
import { buildContext } from './worker.js';

export const QUEUE_POLL_TICK = 'poll-tick';
export const QUEUE_POLL = 'poll-demander';

export interface PollJob {
  connectionId: string;
  module: string;
}

/** A cada 3 minutos, enfileira uma rodada de polling por conexão e módulo que lê o Demander. */
export async function enqueuePollRound(boss: Pick<PgBoss, 'send'>, repo: Pick<ConnectionRepo, 'listConnectionsWithModule'>): Promise<number> {
  let count = 0;
  for (const mod of modules.filter((m) => m.pollDemander)) {
    for (const connectionId of await repo.listConnectionsWithModule(mod.name)) {
      // singletonKey: se a rodada anterior ainda não terminou, não empilha outra.
      await boss.send(QUEUE_POLL, { connectionId, module: mod.name } satisfies PollJob, {
        group: { id: connectionId },
        singletonKey: `${connectionId}:poll:${mod.name}`,
      });
      count++;
    }
  }
  return count;
}

export async function startPoller(boss: PgBoss, repo: ConnectionRepo, app: BlingApp): Promise<void> {
  await boss.createQueue(QUEUE_POLL_TICK);
  await boss.createQueue(QUEUE_POLL, { policy: 'singleton', retryLimit: 2, retryDelay: 60, deadLetter: QUEUE_ERRORS });
  await boss.schedule(QUEUE_POLL_TICK, '*/3 * * * *');
  await boss.work(QUEUE_POLL_TICK, async () => {
    await enqueuePollRound(boss, repo);
  });
  await boss.work<PollJob>(QUEUE_POLL, { batchSize: 1, localConcurrency: 2, groupConcurrency: 1 }, async ([job]) => {
    if (!job) return;
    const mod = modules.find((m) => m.name === job.data.module);
    const ctx = await buildContext(repo, app, job.data.connectionId, job.data.module);
    if (mod?.pollDemander && ctx) await mod.pollDemander(ctx);
  });
}
