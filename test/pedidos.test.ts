import { describe, expect, it, vi } from 'vitest';
import { importarPedido, montarPedidoBling, pedidosModule } from '../src/modules/pedidos.js';
import type { DemanderPedido } from '../src/demander/client.js';
import { fakeCtx } from './helpers.js';

const pedidoDemander: DemanderPedido = {
  cabecalho: {
    idPedido: 555, codigo: 'P-555', codFilial: 'F1', dataEmissao: '2026-11-29 14:00:00', previsaoEntrega: '2026-12-05',
    codVendedor: 'V9', numOrdemCompra: 'OC-1', cliente: { codCliente: 'C1', cpfCNPJCliente: '12.345.678/0001-90' },
  },
  desconto: { valorDescontoDestacado: 5 },
  valores: { valorFrete: 20 },
  observacoes: { observacao: 'entregar cedo', observacaoCliente: 'obrigado' },
  itens: [
    { codProduto: 'SKU1', qtde: 3, valorTotalProdutosComDesconto: 30 },
    { codProduto: 'SKU2', qtde: 2, valorUnitarioSemDesconto: 7.5 },
  ],
};

function setup(over: { settings?: Record<string, unknown>; bling?: Record<string, unknown> } = {}) {
  const bling = {
    findContatoByDocumento: vi.fn(async () => ({ id: 900 })),
    findProdutoByCodigo: vi.fn(async (codigo: string) => ({ id: codigo === 'SKU1' ? 101 : 102, codigo })),
    findPedidoVendaByNumeroLoja: vi.fn(async () => undefined),
    createPedidoVenda: vi.fn(async () => ({ id: 7000 })),
    getPedidoVenda: vi.fn(async () => ({ id: 7000, situacao: { id: 9 } })),
    ...over.bling,
  };
  const listarPedidosPendentes = vi.fn(async () => [{ idPedido: 555, codigo: 'P-555' }]);
  const getPedido = vi.fn(async () => pedidoDemander);
  const t = fakeCtx({
    settings: over.settings ?? { statusIntegrado: 3, lojaId: 1 },
    mappings: { filial_loja: { F1: '204' }, vendedor: { V9: '33' }, situacao_status: { '9': '4' } },
    bling,
    demander: { listarPedidosPendentes, getPedido },
  });
  t.ctx.direction = 'both';
  return { ...t, bling, getPedido };
}

describe('montarPedidoBling', () => {
  it('monta o pedido com cliente, itens, loja da filial, vendedor, desconto e frete', async () => {
    const { ctx } = setup();
    expect(await montarPedidoBling(ctx, pedidoDemander)).toEqual({
      numeroLoja: '555',
      data: '2026-11-29',
      dataPrevista: '2026-12-05',
      numeroPedidoCompra: 'OC-1',
      contato: { id: 900 },
      itens: [
        { codigo: 'SKU1', quantidade: 3, valor: 10, produto: { id: 101 } },
        { codigo: 'SKU2', quantidade: 2, valor: 7.5, produto: { id: 102 } },
      ],
      loja: { id: 204 },
      vendedor: { id: 33 },
      desconto: { valor: 5, unidade: 'REAL' },
      transporte: { frete: 20 },
      observacoes: 'obrigado',
      observacoesInternas: 'Pedido Demander 555 (P-555) | entregar cedo',
    });
  });

  it('cliente que não existe no Bling é criado a partir do cadastro do Demander', async () => {
    const createContato = vi.fn(async () => ({ id: 4321 }));
    const { ctx } = setup({ bling: { findContatoByDocumento: vi.fn(async () => undefined), createContato } });
    (ctx.demander as unknown as { getCliente: unknown }).getCliente = vi.fn(async () => ({
      idCliente: 1, codigo: 'C1', nomeRazao: 'Novo', tipoPessoa: 'J', cpfCNPJ: '12345678000190', codCidade: '1',
    }));
    pedidoDemander.cabecalho.cliente.idCliente = 1;
    const body = await montarPedidoBling(ctx, pedidoDemander);
    delete pedidoDemander.cabecalho.cliente.idCliente;
    expect(createContato).toHaveBeenCalledTimes(1);
    expect(body.contato).toEqual({ id: 4321 });
  });

  it('cliente que não existe no Bling gera erro claro', async () => {
    const { ctx } = setup({ bling: { findContatoByDocumento: vi.fn(async () => undefined) } });
    await expect(montarPedidoBling(ctx, pedidoDemander)).rejects.toThrow(/não encontrado no Bling/);
  });
});

describe('importarPedido', () => {
  it('cria no Bling, grava o vínculo e marca como integrado no Demander', async () => {
    const { ctx, bling, demanderCalls, links } = setup();
    expect(await importarPedido(ctx, 555)).toBe('criado');
    expect(bling.createPedidoVenda).toHaveBeenCalledTimes(1);
    expect(links.get('pedido:7000')?.demanderKey).toBe('555');
    expect(demanderCalls).toContainEqual({ method: 'status', body: { idPedido: 555, codStatus: 3 } });
  });

  it('nunca duplica: rodando de novo não cria outro pedido', async () => {
    const { ctx, bling } = setup();
    await importarPedido(ctx, 555);
    expect(await importarPedido(ctx, 555)).toBe('ja-existia');
    expect(bling.createPedidoVenda).toHaveBeenCalledTimes(1);
  });

  it('se o vínculo se perdeu, acha o pedido no Bling pelo número e não duplica', async () => {
    const { ctx, bling } = setup({ bling: { findPedidoVendaByNumeroLoja: vi.fn(async () => ({ id: 7000 })) } });
    expect(await importarPedido(ctx, 555)).toBe('ja-existia');
    expect(bling.createPedidoVenda).not.toHaveBeenCalled();
  });

  it('sem statusIntegrado configurado, recusa antes de criar', async () => {
    const { ctx, bling } = setup({ settings: {} });
    await expect(importarPedido(ctx, 555)).rejects.toThrow(/statusIntegrado/);
    expect(bling.createPedidoVenda).not.toHaveBeenCalled();
  });
});

describe('polling de pedidos', () => {
  it('erro em um pedido vai para o log e marca status de erro, sem travar', async () => {
    const { ctx, logs, demanderCalls } = setup({
      settings: { statusIntegrado: 3, statusErro: 8 },
      bling: { findContatoByDocumento: vi.fn(async () => undefined) },
    });
    await pedidosModule.pollDemander!(ctx);
    expect(logs.at(-1)).toMatchObject({ status: 'error', reference: '555' });
    expect(demanderCalls).toContainEqual({ method: 'status', body: { idPedido: 555, codStatus: 8 } });
  });
});

describe('status do Bling para o Demander', () => {
  const job = { connectionId: 'c1', module: 'pedidos', key: '7000', event: 'order.updated' };

  it('envia o status mapeado uma vez só', async () => {
    const { ctx, demanderCalls } = setup();
    await importarPedido(ctx, 555);
    await pedidosModule.handleFromBling!(ctx, job);
    await pedidosModule.handleFromBling!(ctx, job);
    const status = demanderCalls.filter((c) => c.method === 'status');
    expect(status).toEqual([
      { method: 'status', body: { idPedido: 555, codStatus: 3 } },
      { method: 'status', body: { idPedido: 555, codStatus: 4 } },
    ]);
  });

  it('ignora pedidos do Bling que não vieram do Demander', async () => {
    const { ctx, bling } = setup();
    await pedidosModule.handleFromBling!(ctx, { ...job, key: '1234' });
    expect(bling.getPedidoVenda).not.toHaveBeenCalled();
  });
});
