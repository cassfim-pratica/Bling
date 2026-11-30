import { describe, expect, it, vi } from 'vitest';
import { PAGE_SIZE, QUEUE_INITIAL_LOAD, runInitialLoadPage } from '../src/initialLoad.js';

describe('carga inicial', () => {
  it('enfileira um job por produto e módulo e agenda a próxima página quando a página vem cheia', async () => {
    const send = vi.fn(async () => 'id');
    const page = Array.from({ length: PAGE_SIZE }, (_, i) => ({ id: i + 1 }));
    const r = await runInitialLoadPage({ send }, { listProdutos: async () => page, listContatos: async () => [] }, { connectionId: 'c1', modules: ['produtos', 'estoque'], pagina: 3 });
    expect(r).toEqual({ produtos: PAGE_SIZE, jobs: PAGE_SIZE * 2, proxima: 4 });
    expect(send).toHaveBeenNthCalledWith(1, 'bling-event', { connectionId: 'c1', module: 'produtos', key: '1', event: 'product.updated' }, expect.objectContaining({ group: { id: 'c1' } }));
    expect(send).toHaveBeenNthCalledWith(2, 'bling-event', { connectionId: 'c1', module: 'estoque', key: '1', event: 'stock.updated' }, expect.anything());
    expect(send).toHaveBeenLastCalledWith(QUEUE_INITIAL_LOAD, { connectionId: 'c1', modules: ['produtos', 'estoque'], pagina: 4 });
  });

  it('última página não agenda outra', async () => {
    const send = vi.fn(async () => 'id');
    const r = await runInitialLoadPage({ send }, { listProdutos: async () => [{ id: 1 }], listContatos: async () => [] }, { connectionId: 'c1', modules: ['precos'], pagina: 1 });
    expect(r.proxima).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('carga de clientes percorre os contatos do Bling', async () => {
    const send = vi.fn(async () => 'id');
    await runInitialLoadPage({ send }, { listProdutos: async () => [{ id: 1 }], listContatos: async () => [{ id: 900 }] }, { connectionId: 'c1', modules: ['clientes'], pagina: 1 });
    expect(send).toHaveBeenCalledWith('bling-event', { connectionId: 'c1', module: 'clientes', key: '900', event: 'contact.updated' }, expect.anything());
  });
});
