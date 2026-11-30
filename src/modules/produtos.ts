import type { BlingProduto } from '../bling/client.js';
import { hashPayload } from '../lib/hash.js';
import { log, productIdFromEvent, rememberCodigo } from './shared.js';
import type { BlingJob, ModuleContext, SyncModule } from './types.js';

export const MAPPING_CATEGORIA_GRUPO = 'categoria_grupo';

/**
 * Produtos: Bling -> Demander. Chave: SKU do Bling = `codigo` no Demander.
 * Produto excluído ou inativo no Bling fica inativo no Demander (não é apagado, para não quebrar pedidos antigos).
 * De-para opcional: categoria do Bling -> codGrupoProduto do Demander.
 */
export const produtosModule: SyncModule = {
  name: 'produtos',
  blingEvents: ['product.created', 'product.updated', 'product.deleted'],
  keyFromBlingEvent: (event) => productIdFromEvent(event.data),

  async handleFromBling(ctx: ModuleContext, job: BlingJob) {
    if (ctx.direction === 'demander_to_bling') return;
    const productId = Number(job.key);

    if (job.event === 'product.deleted') {
      const link = await ctx.repo.getLink(ctx.connection.id, 'produto', job.key);
      if (!link) return log(ctx, 'produtos', job.key, 'skipped', 'Produto excluído nunca foi enviado ao Demander');
      await ctx.demander.upsertProduto({ codigo: link.demanderKey, ativo: 0 });
      await ctx.repo.saveLink(ctx.connection.id, 'produto', { ...link, lastHash: null }, 'bling');
      return log(ctx, 'produtos', job.key, 'ok', 'inativado (excluído no Bling)');
    }

    const produto = await ctx.bling.getProduto(productId);
    const codigo = await rememberCodigo(ctx, produto);
    const grupos = await ctx.repo.getMappings(ctx.connection.id, MAPPING_CATEGORIA_GRUPO);
    const payload = toDemanderProduto(produto, grupos, ctx.settings);

    const link = await ctx.repo.getLink(ctx.connection.id, 'produto', job.key);
    const hash = hashPayload(payload);
    if (link?.lastHash === hash) return log(ctx, 'produtos', job.key, 'skipped', 'Sem alteração');

    await ctx.demander.upsertProduto(payload);
    await ctx.repo.saveLink(ctx.connection.id, 'produto', { blingId: job.key, demanderKey: codigo, lastHash: hash }, 'bling');
    return log(ctx, 'produtos', job.key, 'ok', codigo);
  },
};

export function toDemanderProduto(p: BlingProduto, grupos: Map<string, string>, settings: Record<string, unknown> = {}) {
  const grupo = p.categoria?.id !== undefined ? grupos.get(String(p.categoria.id)) : undefined;
  const out: Record<string, unknown> & { codigo: string } = {
    codigo: p.codigo.slice(0, 30),
    descricao: p.nome,
    ativo: p.situacao === undefined || p.situacao === 'A' ? 1 : 0,
  };
  if (p.unidade) out.unidadeVenda = p.unidade.slice(0, 5);
  if (p.gtin) out.codigoBarras = p.gtin.slice(0, 20);
  if (p.gtinEmbalagem) out.codigoBarrasEmbalagem = p.gtinEmbalagem.slice(0, 20);
  if (p.tributacao?.ncm) out.codNCM = p.tributacao.ncm.replace(/\D/g, '');
  if (grupo) out.codGrupoProduto = grupo;
  // O preço de venda do cadastro só vai junto se a conexão pedir; o normal é usar listas de preço (módulo preços).
  if (settings.enviarPrecoVenda === true && typeof p.preco === 'number') out.precoVenda = p.preco;
  return out;
}
