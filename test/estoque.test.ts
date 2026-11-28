import { describe, expect, it, vi } from 'vitest';
import { estoqueModule } from '../src/modules/estoque.js';
import type { ModuleContext } from '../src/modules/types.js';
import type { EntityLink } from '../src/connections/repo.js';

function makeCtx(opts: { settings?: Record<string, unknown>; saldos?: unknown[]; mappings?: Record<string, string> } = {}) {
  const links = new Map<string, EntityLink>();
  const logs: { status: string; detail?: string }[] = [];
  const upserts: unknown[] = [];
  const ctx = {
    connection: { id: 'c1', name: 'Cliente', active: true, blingCompanyId: 'emp', demanderEmpresaId: '10', demanderToken: 't' },
    direction: 'bling_to_demander',
    settings: opts.settings ?? {},
    repo: {
      getMappings: async () => new Map(Object.entries(opts.mappings ?? { '100': 'F1', '200': 'F2' })),
      getLink: async (_c: string, e: string, id: string) => links.get(`${e}:${id}`),
      saveLink: async (_c: string, e: string, l: EntityLink) => { links.set(`${e}:${l.blingId}`, l); },
      log: async (l: { status: string; detail?: string }) => { logs.push(l); },
    },
    bling: {
      getSaldos: vi.fn(async () =>
        opts.saldos ?? [
          {
            produto: { id: 1, codigo: 'SKU1' },
            saldoFisicoTotal: 15,
            saldoVirtualTotal: 12,
            depositos: [
              { id: 100, saldoFisico: 10, saldoVirtual: 8 },
              { id: 200, saldoFisico: 5, saldoVirtual: 4 },
              { id: 300, saldoFisico: 99, saldoVirtual: 99 },
            ],
          },
        ],
      ),
      getProduto: vi.fn(async () => ({ id: 1, codigo: 'SKU-API', nome: 'X' })),
      request: vi.fn(),
    },
    demander: { upsertEstoqueFilial: vi.fn(async (e: unknown) => { upserts.push(e); }) },
  } as unknown as ModuleContext;
  return { ctx, links, logs, upserts };
}

const job = { connectionId: 'c1', module: 'estoque', key: '1', event: 'stock.updated' };

describe('módulo estoque', () => {
  it('extrai o id do produto do evento', () => {
    expect(estoqueModule.keyFromBlingEvent({ eventId: 'e', event: 'stock.updated', companyId: 'x', data: { produto: { id: 42 } } })).toBe('42');
  });

  it('envia saldo virtual só dos depósitos mapeados', async () => {
    const { ctx, upserts } = makeCtx();
    await estoqueModule.handleFromBling!(ctx, job);
    expect(upserts).toHaveLength(2);
    expect(upserts[0]).toMatchObject({ codProduto: 'SKU1', codFilialUnidade: 'F1', saldoEstoque: 8 });
    expect(upserts[1]).toMatchObject({ codProduto: 'SKU1', codFilialUnidade: 'F2', saldoEstoque: 4 });
  });

  it('usa saldo físico quando configurado', async () => {
    const { ctx, upserts } = makeCtx({ settings: { saldo: 'fisico' } });
    await estoqueModule.handleFromBling!(ctx, job);
    expect(upserts[0]).toMatchObject({ saldoEstoque: 10 });
  });

  it('não reenvia saldo igual (evita eco e poupa o limite do Demander)', async () => {
    const { ctx, upserts, logs } = makeCtx();
    await estoqueModule.handleFromBling!(ctx, job);
    await estoqueModule.handleFromBling!(ctx, job);
    expect(upserts).toHaveLength(2);
    expect(logs.filter((l) => l.status === 'skipped')).toHaveLength(2);
  });

  it('busca o SKU no Bling quando o saldo não traz o código, e guarda o vínculo', async () => {
    const { ctx, upserts, links } = makeCtx({
      saldos: [{ produto: { id: 1 }, saldoFisicoTotal: 1, saldoVirtualTotal: 1, depositos: [{ id: 100, saldoFisico: 1, saldoVirtual: 1 }] }],
    });
    await estoqueModule.handleFromBling!(ctx, job);
    expect(upserts[0]).toMatchObject({ codProduto: 'SKU-API' });
    expect(links.get('produto:1')?.demanderKey).toBe('SKU-API');
  });

  it('não faz nada sem de-para de depósitos', async () => {
    const { ctx, upserts, logs } = makeCtx({ mappings: {} });
    await estoqueModule.handleFromBling!(ctx, job);
    expect(upserts).toHaveLength(0);
    expect(logs[0]?.status).toBe('skipped');
  });

  it('respeita o sentido configurado', async () => {
    const { ctx, upserts } = makeCtx();
    ctx.direction = 'demander_to_bling';
    await estoqueModule.handleFromBling!(ctx, job);
    expect(upserts).toHaveLength(0);
  });
});
