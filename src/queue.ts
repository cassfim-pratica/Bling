import { PgBoss } from 'pg-boss';
import type { BlingEvent } from './bling/webhook.js';
import type { BlingJob } from './modules/types.js';
import { modulesForBlingEvent } from './modules/registry.js';

export const QUEUE_BLING = 'bling-event';
export const QUEUE_ERRORS = 'sync-errors';

export async function startQueue(databaseUrl: string): Promise<PgBoss> {
  const boss = new PgBoss(databaseUrl);
  boss.on('error', (err) => console.error('[pg-boss]', err));
  await boss.start();
  await boss.createQueue(QUEUE_ERRORS);
  await boss.createQueue(QUEUE_BLING, {
    retryLimit: 5,
    retryDelay: 30,
    retryBackoff: true,
    deadLetter: QUEUE_ERRORS,
  });
  await boss.createQueue('initial-load', { retryLimit: 5, retryDelay: 60, retryBackoff: true, deadLetter: QUEUE_ERRORS });
  return boss;
}

/**
 * Enfileira o trabalho de cada módulo interessado no evento.
 * - group = conexão: os jobs de um cliente rodam em série e não atrasam os outros.
 * - singletonKey + singletonSeconds: vários eventos do mesmo produto em poucos segundos viram um job só.
 */
export async function enqueueBlingEvent(boss: Pick<PgBoss, 'send'>, connectionId: string, event: BlingEvent): Promise<number> {
  let count = 0;
  for (const mod of modulesForBlingEvent(event.event)) {
    const key = mod.keyFromBlingEvent(event);
    if (!key) continue;
    const job: BlingJob = { connectionId, module: mod.name, key, event: event.event };
    await boss.send(QUEUE_BLING, job, {
      group: { id: connectionId },
      singletonKey: `${connectionId}:${mod.name}:${key}`,
      singletonSeconds: 10,
    });
    count++;
  }
  return count;
}
