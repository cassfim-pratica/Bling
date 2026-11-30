import { describe, expect, it, vi } from 'vitest';
import { precosModule } from '../src/modules/precos.js';
import { fakeCtx } from './helpers.js';

const job = { connectionId: 'c1', module: 'precos', key: '1', event: 'product.updated' };
const bling = {
  getProduto: vi.fn(async () => ({ id: 1, codigo: 'SKU1', nome: 'X', preco: 10 })),
  getProdutoLojas: vi.fn(async () => [
    { id: 9, preco: 12, precoPromocional: 11, produto: { id: 1 }, loja: { id: 500 } },
    { id: 10, preco: 13, produto: { id: 1 }, loja: { id: 600 } },
    { id: 11, preco: 99, produto: { id: 1 }, loja: { id: 700 } },
  ]),
};

describe('módulo preços', () => {
  it('grava a lista padrão e uma lista por loja mapeada', async () => {
    const { ctx, demanderCalls } = fakeCtx({
      bling,
      settings: { listaPadrao: 'BLING', percentualDescontoMaximo: 5 },
      mappings: { loja_lista_preco: { '500': 'LOJA-A', '600': 'LOJA-B' } },
    });
    await precosModule.handleFromBling!(ctx, job);
    expect(demanderCalls.map((c) => c.body)).toEqual([
      { codProduto: 'SKU1', codListaPreco: 'BLING', valor: 10, percentualDescontoMaximo: 5 },
      { codProduto: 'SKU1', codListaPreco: 'LOJA-A', valor: 12, percentualDescontoMaximo: 5 },
      { codProduto: 'SKU1', codListaPreco: 'LOJA-B', valor: 13, percentualDescontoMaximo: 5 },
    ]);
  });

  it('não reenvia preço igual e só reenvia o que mudou', async () => {
    const lojas = vi.fn(async () => [{ id: 9, preco: 12, produto: { id: 1 }, loja: { id: 500 } }]);
    const { ctx, demanderCalls } = fakeCtx({ bling: { ...bling, getProdutoLojas: lojas }, settings: { listaPadrao: 'BLING' }, mappings: { loja_lista_preco: { '500': 'LOJA-A' } } });
    await precosModule.handleFromBling!(ctx, job);
    lojas.mockResolvedValueOnce([{ id: 9, preco: 15, produto: { id: 1 }, loja: { id: 500 } }]);
    await precosModule.handleFromBling!(ctx, job);
    expect(demanderCalls).toHaveLength(3);
    expect(demanderCalls.at(-1)?.body).toMatchObject({ codListaPreco: 'LOJA-A', valor: 15 });
  });

  it('sem lista configurada não chama nenhuma API', async () => {
    const getProduto = vi.fn();
    const { ctx, demanderCalls, logs } = fakeCtx({ bling: { getProduto } });
    await precosModule.handleFromBling!(ctx, job);
    expect(getProduto).not.toHaveBeenCalled();
    expect(demanderCalls).toHaveLength(0);
    expect(logs[0]?.status).toBe('skipped');
  });

  it('só lojas mapeadas: busca o SKU pelo vínculo ou pelo Bling', async () => {
    const { ctx, demanderCalls } = fakeCtx({ bling, mappings: { loja_lista_preco: { '600': 'LOJA-B' } } });
    await precosModule.handleFromBling!(ctx, job);
    expect(demanderCalls.map((c) => c.body)).toEqual([{ codProduto: 'SKU1', codListaPreco: 'LOJA-B', valor: 13, percentualDescontoMaximo: 0 }]);
  });
});
