import { hashPayload } from '../lib/hash.js';
import { demanderDateTime } from '../lib/dates.js';
import type { BlingJob, ModuleContext, SyncModule } from './types.js';

export const MAPPING_DEPOSITO_FILIAL = 'deposito_filial';

/**
 * Estoque: Bling -> Demander.
 * Para cada depósito do Bling com de-para para uma filial do Demander, grava o saldo em /estoques-por-filial.
 * Configuração (connection_modules.settings):
 *   saldo: "virtual" (padrão, desconta reservas) ou "fisico"
 */
export const estoqueModule: SyncModule = {
  name: 'estoque',
  blingEvents: ['stock.created', 'stock.updated', 'stock.deleted', 'virtual_stock.updated'],

  keyFromBlingEvent(event) {
    const produto = event.data.produto as { id?: number | string } | undefined;
    return produto?.id !== undefined ? String(produto.id) : undefined;
  },

  async handleFromBling(ctx: ModuleContext, job: BlingJob) {
    const { connection, repo } = ctx;
    if (ctx.direction === 'demander_to_bling') return;

    const productId = Number(job.key);
    const filiais = await repo.getMappings(connection.id, MAPPING_DEPOSITO_FILIAL);
    if (filiais.size === 0) {
      await repo.log({ connectionId: connection.id, module: 'estoque', direction: 'bling_to_demander', reference: job.key, status: 'skipped', detail: 'Nenhum de-para depósito -> filial configurado' });
      return;
    }

    const [saldo] = await ctx.bling.getSaldos([productId]);
    if (!saldo) {
      await repo.log({ connectionId: connection.id, module: 'estoque', direction: 'bling_to_demander', reference: job.key, status: 'skipped', detail: 'Produto sem saldo no Bling' });
      return;
    }

    const codProduto = await resolveCodigo(ctx, productId, saldo.produto.codigo);
    const usarFisico = ctx.settings.saldo === 'fisico';

    for (const dep of saldo.depositos ?? []) {
      const codFilialUnidade = filiais.get(String(dep.id));
      if (!codFilialUnidade) continue;

      const saldoEstoque = usarFisico ? dep.saldoFisico : dep.saldoVirtual;
      const linkId = `${productId}:${dep.id}`;
      // O hash ignora a data, para que o mesmo saldo não seja reenviado (evita eco e economiza o limite do Demander).
      const hash = hashPayload({ codProduto, codFilialUnidade, saldoEstoque });
      const link = await repo.getLink(connection.id, 'estoque', linkId);
      if (link?.lastHash === hash) {
        await repo.log({ connectionId: connection.id, module: 'estoque', direction: 'bling_to_demander', reference: linkId, status: 'skipped', detail: 'Saldo sem alteração' });
        continue;
      }

      await ctx.demander.upsertEstoqueFilial({ codProduto, codFilialUnidade, saldoEstoque, dataEstoque: demanderDateTime() });
      await repo.saveLink(connection.id, 'estoque', { blingId: linkId, demanderKey: `${codProduto}:${codFilialUnidade}`, lastHash: hash }, 'bling');
      await repo.log({ connectionId: connection.id, module: 'estoque', direction: 'bling_to_demander', reference: linkId, status: 'ok', detail: `saldo ${saldoEstoque}` });
    }
  },
};

/** O código (SKU) do produto no Bling é a chave do produto no Demander. */
async function resolveCodigo(ctx: ModuleContext, productId: number, codigo?: string): Promise<string> {
  if (codigo) return codigo;
  const link = await ctx.repo.getLink(ctx.connection.id, 'produto', String(productId));
  if (link) return link.demanderKey;
  const produto = await ctx.bling.getProduto(productId);
  if (!produto.codigo) throw new Error(`Produto ${productId} sem código (SKU) no Bling`);
  await ctx.repo.saveLink(ctx.connection.id, 'produto', { blingId: String(productId), demanderKey: produto.codigo, lastHash: null }, 'bling');
  return produto.codigo;
}
