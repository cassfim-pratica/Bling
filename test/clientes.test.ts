import { describe, expect, it, vi } from 'vitest';
import { cidadeKey, clientesModule, garantirClienteNoBling, toBlingContato, toDemanderCliente } from '../src/modules/clientes.js';
import type { DemanderCliente } from '../src/demander/client.js';
import { fakeCtx } from './helpers.js';

const contato = {
  id: 900, nome: 'Mercado São João Ltda', fantasia: 'Mercado SJ', tipo: 'J', situacao: 'A', numeroDocumento: '12.345.678/0001-90',
  telefone: '(11) 4000-0000', celular: '(11) 90000-0000', email: 'compras@sj.com.br',
  endereco: { geral: { endereco: 'Rua A', numero: '10', bairro: 'Centro', cep: '01000-000', municipio: 'São Paulo', uf: 'SP' } },
};
const cidades = [{ codigo: '3550308', nome: 'SAO PAULO', uf: 'SP' }, { codigo: '3304557', nome: 'Rio de Janeiro', uf: 'RJ' }];
const job = { connectionId: 'c1', module: 'clientes', key: '900', event: 'contact.updated' };

const clienteDemander: DemanderCliente = {
  idCliente: 77, codigo: 'APP-77', nomeRazao: 'Padaria Boa', tipoPessoa: 'J', cpfCNPJ: '98.765.432/0001-10', codCidade: '3550308',
  endereco: 'Rua B', numero: '5', bairro: 'Vila', cep: '02000-000', uf: 'SP', telefone1: '1130000000', email: 'p@b.com', dataAlteracao: '2026-11-30 10:00:00',
};

function setup(over: { bling?: Record<string, unknown>; demander?: Record<string, unknown> } = {}) {
  const bling = {
    getContato: vi.fn(async () => contato),
    findContatoByDocumento: vi.fn(async () => undefined),
    createContato: vi.fn(async () => ({ id: 1234 })),
    ...over.bling,
  };
  const demander = {
    listCidades: vi.fn(async () => cidades),
    listClientesAlterados: vi.fn(async () => [clienteDemander]),
    ...over.demander,
  };
  const t = fakeCtx({ bling, demander });
  t.ctx.direction = 'both';
  return { ...t, bling, demander };
}

describe('mapeamentos', () => {
  it('Bling -> Demander', () => {
    expect(toDemanderCliente(contato, '12345678000190', '3550308')).toEqual({
      codigo: '12345678000190', nomeRazao: 'Mercado São João Ltda', nomeFantasia: 'Mercado SJ', tipoPessoa: 'J', cpfCNPJ: '12345678000190',
      codCidade: '3550308', ativo: 1, endereco: 'Rua A', numero: '10', bairro: 'Centro', cep: '01000000', uf: 'SP',
      telefone1: '(11) 4000-0000', telefone2: '(11) 90000-0000', email: 'compras@sj.com.br',
    });
  });
  it('Demander -> Bling, tipo pelo tamanho do documento', () => {
    expect(toBlingContato(clienteDemander)).toMatchObject({ nome: 'Padaria Boa', numeroDocumento: '98765432000110', tipo: 'J', situacao: 'A', endereco: { geral: { cep: '02000000', uf: 'SP' } } });
    expect(toBlingContato({ ...clienteDemander, cpfCNPJ: '123.456.789-01' }).tipo).toBe('F');
  });
  it('cidade sem acento e sem diferença de maiúsculas', () => {
    expect(cidadeKey(' São Paulo ', 'sp')).toBe('SAO PAULO|SP');
  });
});

describe('Bling -> Demander', () => {
  it('grava o cliente com o código da cidade e baixa a tabela de cidades uma vez só', async () => {
    const { ctx, demanderCalls, demander, links } = setup();
    await clientesModule.handleFromBling!(ctx, job);
    await clientesModule.handleFromBling!(ctx, job);
    expect(demanderCalls).toHaveLength(1);
    expect(demanderCalls[0]?.body).toMatchObject({ codigo: '12345678000190', codCidade: '3550308' });
    expect(demander.listCidades).toHaveBeenCalledTimes(1);
    expect(links.get('cliente:900')?.demanderKey).toBe('12345678000190');
  });

  it('cidade desconhecida gera erro no log sem gravar', async () => {
    const { ctx, demanderCalls, logs } = setup({ bling: { getContato: vi.fn(async () => ({ ...contato, endereco: { geral: { municipio: 'Atlântida', uf: 'XX' } } })) } });
    await clientesModule.handleFromBling!(ctx, job);
    expect(demanderCalls).toHaveLength(0);
    expect(logs.at(-1)).toMatchObject({ status: 'error' });
  });
});

describe('Demander -> Bling', () => {
  it('cria no Bling o cliente novo do Demander e avança o cursor', async () => {
    const { ctx, bling, links, cursors } = setup();
    await clientesModule.pollDemander!(ctx);
    expect(bling.createContato).toHaveBeenCalledTimes(1);
    expect(links.get('cliente:1234')?.demanderKey).toBe('APP-77');
    expect(cursors.get('clientes')! >= '2026-11-30 10:00:00').toBe(true);
  });

  it('não duplica: se o CPF/CNPJ já existe no Bling, só vincula', async () => {
    const { ctx, bling, links } = setup({ bling: { findContatoByDocumento: vi.fn(async () => ({ id: 555 })) } });
    await clientesModule.pollDemander!(ctx);
    expect(bling.createContato).not.toHaveBeenCalled();
    expect(links.get('cliente:555')?.demanderKey).toBe('APP-77');
  });

  it('sem loop: o eco do Bling depois de criar não regrava o Demander', async () => {
    const criado = { id: 1234, ...toBlingContato(clienteDemander) };
    const { ctx, demanderCalls } = setup({
      bling: { getContato: vi.fn(async () => ({ ...criado, endereco: { geral: { ...criado.endereco!.geral, municipio: 'São Paulo' } } })) },
    });
    await clientesModule.pollDemander!(ctx);
    await clientesModule.handleFromBling!(ctx, { ...job, key: '1234' });
    expect(demanderCalls).toHaveLength(0);
  });

  it('cliente já vinculado não volta para o Bling (o Bling manda no cadastro)', async () => {
    const { ctx, bling } = setup();
    await clientesModule.pollDemander!(ctx);
    await clientesModule.pollDemander!(ctx);
    expect(bling.createContato).toHaveBeenCalledTimes(1);
    expect(bling.findContatoByDocumento).toHaveBeenCalledTimes(1);
  });

  it('cliente sem CPF/CNPJ fica no log com erro', async () => {
    const { ctx, logs } = setup({ demander: { listClientesAlterados: vi.fn(async () => [{ ...clienteDemander, cpfCNPJ: '' }]) } });
    await clientesModule.pollDemander!(ctx);
    expect(logs.at(-1)).toMatchObject({ status: 'error', reference: 'APP-77' });
  });

  it('garantirClienteNoBling devolve o id do vínculo sem chamar o Bling', async () => {
    const { ctx, bling } = setup();
    await garantirClienteNoBling(ctx, clienteDemander);
    expect(await garantirClienteNoBling(ctx, clienteDemander)).toBe(1234);
    expect(bling.findContatoByDocumento).toHaveBeenCalledTimes(1);
  });
});
