import { hashPayload } from '../lib/hash.js';
import { log, productIdFromEvent, resolveCodigo } from './shared.js';
import type { BlingJob, ModuleContext, SyncModule } from './types.js';

export const MAPPING_LOJA_LISTA = 'loja_lista_preco';

/**
 * Preços: Bling -> Demander.
 * - Preço do cadastro do produto -> lista de preço `settings.listaPadrao` (se configurada).
 * - Preço de cada loja do Bling (multilojas) -> lista de preço mapeada em `loja_lista_preco`.
 * O middleware só grava nessas listas; listas criadas pelo cliente no Demander nunca são tocadas.
 * settings: { listaPadrao?: string, percentualDescontoMaximo?: number }
 */
export const precosModule: SyncModule = {
  name: 'precos',
  blingEvents: ['product.created', 'product.updated'],
  keyFromBlingEvent: (event) => productIdFromEvent(event.data),

  async handleFromBling(ctx: ModuleContext, job: BlingJob) {
    if (ctx.direction === 'demander_to_bling') return;
    const productId = Number(job.key);
    const listaPadrao = typeof ctx.settings.listaPadrao === 'string' ? ctx.settings.listaPadrao : undefined;
    const lojas = await ctx.repo.getMappings(ctx.connection.id, MAPPING_LOJA_LISTA);
    if (!listaPadrao && lojas.size === 0) {
      return log(ctx, 'precos', job.key, 'skipped', 'Nenhuma lista de preço configurada (listaPadrao ou loja_lista_preco)');
    }
    const desconto = Number(ctx.settings.percentualDescontoMaximo ?? 0);

    const alvos: { lista: string; valor: number; origem: string }[] = [];
    let codigo: string | undefined;

    if (listaPadrao) {
      const produto = await ctx.bling.getProduto(productId);
      codigo = produto.codigo;
      if (typeof produto.preco === 'number') alvos.push({ lista: listaPadrao, valor: produto.preco, origem: 'cadastro' });
    }
    if (lojas.size > 0) {
      for (const pl of await ctx.bling.getProdutoLojas(productId)) {
        const lista = lojas.get(String(pl.loja.id));
        if (!lista) continue;
        // Preço promocional ainda não é enviado: o Demander pede datas de início e fim da promoção.
        alvos.push({ lista, valor: pl.preco, origem: `loja ${pl.loja.id}` });
      }
    }
    if (alvos.length === 0) return log(ctx, 'precos', job.key, 'skipped', 'Produto sem preço nas listas configuradas');

    const codProduto = await resolveCodigo(ctx, productId, codigo);
    for (const alvo of alvos) {
      const payload = { codProduto, codListaPreco: alvo.lista, valor: alvo.valor, percentualDescontoMaximo: desconto };
      const linkId = `${productId}:${alvo.lista}`;
      const hash = hashPayload(payload);
      const link = await ctx.repo.getLink(ctx.connection.id, 'preco', linkId);
      if (link?.lastHash === hash) {
        await log(ctx, 'precos', linkId, 'skipped', 'Sem alteração');
        continue;
      }
      await ctx.demander.upsertPreco(payload);
      await ctx.repo.saveLink(ctx.connection.id, 'preco', { blingId: linkId, demanderKey: `${codProduto}:${alvo.lista}`, lastHash: hash }, 'bling');
      await log(ctx, 'precos', linkId, 'ok', `${alvo.origem}: ${alvo.valor}`);
    }
  },
};
