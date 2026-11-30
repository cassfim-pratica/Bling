import type { PgBoss } from 'pg-boss';
import type { BlingApp } from './bling/oauth.js';
import { BlingClient } from './bling/client.js';
import type { ConnectionRepo } from './connections/repo.js';
import type { BlingJob } from './modules/types.js';
import { QUEUE_BLING } from './queue.js';

export const QUEUE_INITIAL_LOAD = 'initial-load';
export const PAGE_SIZE = 100;

/** Módulos que a carga inicial sabe percorrer, e o evento simulado para cada um. */
export const INITIAL_LOAD_EVENTS: Record<string, string> = {
  produtos: 'product.updated',
  precos: 'product.updated',
  estoque: 'stock.updated',
  clientes: 'contact.updated',
};

export interface InitialLoadJob {
  connectionId: string;
  modules: string[];
  pagina: number;
}

/**
 * Percorre os produtos do Bling página por página e enfileira um job por produto e módulo,
 * como se cada um tivesse recebido um webhook. A ordem dos módulos garante produto antes de preço e estoque.
 * O ritmo real é ditado pela fila e pelo limite do Demander (30 req/min).
 */
export async function runInitialLoadPage(
  boss: Pick<PgBoss, 'send'>,
  bling: Pick<BlingClient, 'listProdutos' | 'listContatos'>,
  job: InitialLoadJob,
): Promise<{ produtos: number; jobs: number; proxima?: number }> {
  // Clientes percorrem a lista de contatos; os demais módulos, a de produtos. Por isso uma carga de cada vez.
  const produtos = job.modules.includes('clientes')
    ? await bling.listContatos(job.pagina, PAGE_SIZE)
    : await bling.listProdutos(job.pagina, PAGE_SIZE);
  let jobs = 0;
  for (const p of produtos) {
    for (const module of job.modules) {
      const event = INITIAL_LOAD_EVENTS[module];
      if (!event) continue;
      const data: BlingJob = { connectionId: job.connectionId, module, key: String(p.id), event };
      await boss.send(QUEUE_BLING, data, {
        group: { id: job.connectionId },
        singletonKey: `${job.connectionId}:${module}:${p.id}`,
        singletonSeconds: 10,
      });
      jobs++;
    }
  }
  let proxima: number | undefined;
  if (produtos.length === PAGE_SIZE) {
    proxima = job.pagina + 1;
    await boss.send(QUEUE_INITIAL_LOAD, { ...job, pagina: proxima } satisfies InitialLoadJob);
  }
  return { produtos: produtos.length, jobs, proxima };
}

export async function startInitialLoadWorker(boss: PgBoss, repo: ConnectionRepo, app: BlingApp): Promise<void> {
  await boss.work<InitialLoadJob>(QUEUE_INITIAL_LOAD, { batchSize: 1 }, async ([job]) => {
    if (!job) return;
    const bling = new BlingClient(job.data.connectionId, app, repo);
    const r = await runInitialLoadPage(boss, bling, job.data);
    await repo.log({
      connectionId: job.data.connectionId,
      module: 'carga-inicial',
      direction: 'bling_to_demander',
      reference: `pagina ${job.data.pagina}`,
      status: 'ok',
      detail: `${r.produtos} produtos, ${r.jobs} jobs`,
    });
  });
}
