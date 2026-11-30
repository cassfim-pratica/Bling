import { describe, expect, it, vi } from 'vitest';
import { produtosModule, toDemanderProduto } from '../src/modules/produtos.js';
import { fakeCtx } from './helpers.js';

const produto = {
  id: 1, codigo: 'SKU1', nome: 'Café 500g', preco: 19.9, situacao: 'A', unidade: 'PACOTE',
  gtin: '7891234567890', categoria: { id: 77 }, tributacao: { ncm: '0901.21.00' },
};
const job = (event = 'product.updated') => ({ connectionId: 'c1', module: 'produtos', key: '1', event });

describe('toDemanderProduto', () => {
  it('mapeia os campos e respeita os tamanhos do Demander', () => {
    expect(toDemanderProduto(produto, new Map([['77', 'G1']]))).toEqual({
      codigo: 'SKU1', descricao: 'Café 500g', ativo: 1, unidadeVenda: 'PACOT', codigoBarras: '7891234567890', codNCM: '09012100', codGrupoProduto: 'G1',
    });
  });
  it('inativo no Bling vira ativo 0; preço só vai se configurado', () => {
    const out = toDemanderProduto({ ...produto, situacao: 'I' }, new Map(), { enviarPrecoVenda: true });
    expect(out.ativo).toBe(0);
    expect(out.precoVenda).toBe(19.9);
    expect(out.codGrupoProduto).toBeUndefined();
  });
});

describe('módulo produtos', () => {
  it('envia o produto, guarda o vínculo e não reenvia se nada mudou', async () => {
    const { ctx, demanderCalls, links } = fakeCtx({ bling: { getProduto: vi.fn(async () => produto) }, mappings: { categoria_grupo: { '77': 'G1' } } });
    await produtosModule.handleFromBling!(ctx, job());
    await produtosModule.handleFromBling!(ctx, job());
    expect(demanderCalls).toHaveLength(1);
    expect(links.get('produto:1')?.demanderKey).toBe('SKU1');
  });

  it('produto excluído no Bling é inativado no Demander', async () => {
    const { ctx, demanderCalls } = fakeCtx({ bling: { getProduto: vi.fn(async () => produto) } });
    await produtosModule.handleFromBling!(ctx, job());
    await produtosModule.handleFromBling!(ctx, job('product.deleted'));
    expect(demanderCalls.at(-1)).toEqual({ method: 'produto', body: { codigo: 'SKU1', ativo: 0 } });
  });

  it('exclusão de produto nunca enviado é ignorada', async () => {
    const { ctx, demanderCalls, logs } = fakeCtx();
    await produtosModule.handleFromBling!(ctx, job('product.deleted'));
    expect(demanderCalls).toHaveLength(0);
    expect(logs[0]?.status).toBe('skipped');
  });

  it('produto sem SKU gera erro claro', async () => {
    const { ctx } = fakeCtx({ bling: { getProduto: vi.fn(async () => ({ ...produto, codigo: '' })) } });
    await expect(produtosModule.handleFromBling!(ctx, job())).rejects.toThrow(/sem código/);
  });
});
