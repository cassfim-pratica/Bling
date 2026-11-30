import { describe, expect, it, vi } from 'vitest';
import { contasReceberModule, toDemanderTitulo } from '../src/modules/contasReceber.js';
import type { BlingContaReceber } from '../src/bling/client.js';
import { fakeCtx } from './helpers.js';

const aberta: BlingContaReceber = {
  id: 10, situacao: 1, vencimento: '2026-12-10', valor: 100, saldo: 100, dataEmissao: '2026-11-10',
  numeroDocumento: 'NF 123', contato: { id: 900 }, formaPagamento: { id: 5 },
};

function setup(listas: BlingContaReceber[][], detalhes: Record<number, BlingContaReceber> = {}, settings: Record<string, unknown> = {}) {
  let rodada = 0;
  const bling = {
    listContasReceber: vi.fn(async (_s: number[], pagina: number) => (pagina === 1 ? listas[Math.min(rodada, listas.length - 1)] ?? [] : [])),
    getContaReceber: vi.fn(async (id: number) => detalhes[id]!),
    getContato: vi.fn(async () => ({ id: 900, nome: 'X', numeroDocumento: '12.345.678/0001-90' })),
  };
  const t = fakeCtx({ bling, settings: { intervaloMinutos: 0, ...settings }, mappings: { forma_pagamento_tipo: { '5': 'Boleto' } } });
  const proximaRodada = async () => { await contasReceberModule.pollDemander!(t.ctx); rodada++; };
  return { ...t, bling, proximaRodada };
}

describe('toDemanderTitulo', () => {
  it('conta aberta parcialmente recebida mostra o saldo restante', () => {
    expect(toDemanderTitulo({ ...aberta, situacao: 3, saldo: 40 }, '123', new Map([['5', 'Boleto']]), 'Duplicata')).toEqual({
      codigo: '10', numParcela: '1', cpfCNPJCliente: '123', dataEmissao: '2026-11-10', dataVencimento: '2026-12-10',
      tipoTitulo: 'Boleto', valor: 40, quitado: 0, ativo: 1, numeroDocumento: 'NF 123',
    });
  });
  it('recebida vira quitada com data; cancelada vira inativa; tipo padrão sem de-para', () => {
    const paga = toDemanderTitulo({ ...aberta, situacao: 2, dataPagamento: '2026-11-29' }, '1', new Map(), 'Duplicata');
    expect(paga).toMatchObject({ quitado: 1, ativo: 1, dataPagamento: '2026-11-29', tipoTitulo: 'Duplicata', valor: 100 });
    expect(toDemanderTitulo({ ...aberta, situacao: 5 }, '1', new Map(), 'B')).toMatchObject({ quitado: 0, ativo: 0 });
  });
});

describe('módulo contas a receber', () => {
  it('envia as abertas uma vez só e busca o CPF/CNPJ do cliente uma vez por rodada', async () => {
    const { proximaRodada, demanderCalls, bling } = setup([[aberta, { ...aberta, id: 11 }]]);
    await proximaRodada();
    await proximaRodada();
    expect(demanderCalls).toHaveLength(2);
    expect(demanderCalls[0]?.body).toMatchObject({ codigo: '10', cpfCNPJCliente: '12345678000190', tipoTitulo: 'Boleto' });
    expect(bling.getContato).toHaveBeenCalledTimes(2); // uma vez em cada rodada
  });

  it('conta que saiu da lista de abertas e foi recebida vira quitada no Demander', async () => {
    const { proximaRodada, demanderCalls, links } = setup([[aberta], []], { 10: { ...aberta, situacao: 2, saldo: 0, dataPagamento: '2026-11-30' } });
    await proximaRodada();
    await proximaRodada();
    expect(demanderCalls.at(-1)?.body).toMatchObject({ codigo: '10', quitado: 1, dataPagamento: '2026-11-30' });
    expect(links.get('titulo:10')?.state).toBe('final');
  });

  it('cancelada vira inativa e deixa de ser acompanhada', async () => {
    const { proximaRodada, demanderCalls, bling } = setup([[aberta], [], []], { 10: { ...aberta, situacao: 5 } });
    await proximaRodada();
    await proximaRodada();
    await proximaRodada();
    expect(demanderCalls.at(-1)?.body).toMatchObject({ ativo: 0 });
    expect(bling.getContaReceber).toHaveBeenCalledTimes(1);
  });

  it('valor muda quando há recebimento parcial', async () => {
    const { proximaRodada, demanderCalls } = setup([[aberta], [{ ...aberta, situacao: 3, saldo: 30 }]]);
    await proximaRodada();
    await proximaRodada();
    expect(demanderCalls.map((c) => (c.body as { valor: number }).valor)).toEqual([100, 30]);
  });

  it('respeita o intervalo entre rodadas', async () => {
    const { ctx, bling } = setup([[aberta]], {}, { intervaloMinutos: 30 });
    await contasReceberModule.pollDemander!(ctx);
    await contasReceberModule.pollDemander!(ctx);
    expect(bling.listContasReceber).toHaveBeenCalledTimes(1);
  });

  it('erro em um título não impede os outros', async () => {
    const { proximaRodada, demanderCalls, logs, bling } = setup([[{ ...aberta, contato: { id: 1 } }, { ...aberta, id: 11 }]]);
    bling.getContato.mockImplementationOnce(async () => ({ id: 1, nome: 'Sem doc', numeroDocumento: '' }));
    await proximaRodada();
    expect(logs.some((l) => l.status === 'error')).toBe(true);
    expect(demanderCalls).toHaveLength(1);
  });
});
