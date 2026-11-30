import { vi } from 'vitest';
import type { EntityLink } from '../src/connections/repo.js';
import type { ModuleContext } from '../src/modules/types.js';

export function fakeCtx(opts: {
  settings?: Record<string, unknown>;
  mappings?: Record<string, Record<string, string>>;
  bling?: Record<string, unknown>;
  demander?: Record<string, unknown>;
} = {}) {
  const links = new Map<string, EntityLink>();
  const logs: { status: string; reference?: string; detail?: string }[] = [];
  const demanderCalls: { method: string; body: unknown }[] = [];
  const record = (method: string) => vi.fn(async (body: unknown) => { demanderCalls.push({ method, body }); });
  const ctx = {
    connection: { id: 'c1', name: 'Cliente', active: true, blingCompanyId: 'emp', demanderEmpresaId: '10', demanderToken: 't' },
    direction: 'bling_to_demander',
    settings: opts.settings ?? {},
    repo: {
      getMappings: async (_c: string, kind: string) => new Map(Object.entries(opts.mappings?.[kind] ?? {})),
      getLink: async (_c: string, e: string, id: string) => links.get(`${e}:${id}`),
      getLinkByDemanderKey: async (_c: string, e: string, key: string) =>
        [...links.entries()].find(([k, l]) => k.startsWith(`${e}:`) && l.demanderKey === key)?.[1],
      saveLink: async (_c: string, e: string, l: EntityLink) => { links.set(`${e}:${l.blingId}`, l); },
      log: async (l: { status: string; reference?: string; detail?: string }) => { logs.push(l); },
    },
    bling: { request: vi.fn(), ...opts.bling },
    demander: {
      upsertProduto: record('produto'),
      upsertPreco: record('preco'),
      upsertEstoqueFilial: record('estoque'),
      atualizarStatusPedido: vi.fn(async (idPedido: number, codStatus: number) => { demanderCalls.push({ method: 'status', body: { idPedido, codStatus } }); }),
      ...opts.demander,
    },
  } as unknown as ModuleContext;
  return { ctx, links, logs, demanderCalls };
}
