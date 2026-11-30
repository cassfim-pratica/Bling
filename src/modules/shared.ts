import type { BlingProduto } from '../bling/client.js';
import type { ModuleContext } from './types.js';

/** O código (SKU) do produto no Bling é a chave do produto no Demander. */
export async function resolveCodigo(ctx: ModuleContext, productId: number, codigo?: string): Promise<string> {
  if (codigo) return codigo;
  const link = await ctx.repo.getLink(ctx.connection.id, 'produto', String(productId));
  if (link) return link.demanderKey;
  const produto = await ctx.bling.getProduto(productId);
  return rememberCodigo(ctx, produto);
}

export async function rememberCodigo(ctx: ModuleContext, produto: Pick<BlingProduto, 'id' | 'codigo'>): Promise<string> {
  if (!produto.codigo) throw new Error(`Produto ${produto.id} sem código (SKU) no Bling`);
  const link = await ctx.repo.getLink(ctx.connection.id, 'produto', String(produto.id));
  if (!link) {
    await ctx.repo.saveLink(ctx.connection.id, 'produto', { blingId: String(produto.id), demanderKey: produto.codigo, lastHash: null }, 'bling');
  }
  return produto.codigo;
}

/** id do produto em eventos product.* do Bling (data.id). */
export function productIdFromEvent(data: Record<string, unknown>): string | undefined {
  const id = (data as { id?: number | string }).id;
  return id !== undefined ? String(id) : undefined;
}

export function log(ctx: ModuleContext, module: string, reference: string, status: 'ok' | 'skipped' | 'error', detail?: string) {
  return ctx.repo.log({ connectionId: ctx.connection.id, module, direction: 'bling_to_demander', reference, status, detail });
}
