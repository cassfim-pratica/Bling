import type { DemanderPedido } from '../demander/client.js';
import { hashPayload } from '../lib/hash.js';
import type { BlingJob, ModuleContext, SyncModule } from './types.js';
import { garantirClienteNoBling } from './clientes.js';

export const MAPPING_SITUACAO_STATUS = 'situacao_status';
export const MAPPING_FILIAL_LOJA = 'filial_loja';
export const MAPPING_VENDEDOR = 'vendedor';

/**
 * Pedidos.
 * - Demander -> Bling: a cada rodada de polling, lê os pedidos pendentes de integração, cria no Bling
 *   e muda o status no Demander para `settings.statusIntegrado`. Nunca duplica: o idPedido do Demander
 *   vira o `numeroLoja` do pedido no Bling e fica gravado na tabela de vínculos.
 * - Bling -> Demander: quando a situação do pedido muda no Bling (webhook), o status correspondente
 *   (de-para `situacao_status`) é gravado no Demander.
 *
 * settings:
 *   statusIntegrado: number    codStatus do Demander para "integrado no ERP" (obrigatório)
 *   statusErro?: number        codStatus para "erro na integração" (opcional)
 *   lojaId?: number            loja padrão do Bling para os pedidos (ou de-para filial_loja)
 * de-paras: situacao_status (id da situação no Bling -> codStatus), filial_loja (codFilial -> id da loja no Bling),
 *           vendedor (codVendedor -> id do vendedor no Bling)
 */
export const pedidosModule: SyncModule = {
  name: 'pedidos',
  blingEvents: ['order.created', 'order.updated'],
  keyFromBlingEvent: (event) => {
    const id = (event.data as { id?: number | string }).id;
    return id !== undefined ? String(id) : undefined;
  },

  async pollDemander(ctx) {
    if (ctx.direction === 'bling_to_demander') return;
    const pendentes = await ctx.demander.listarPedidosPendentes();
    for (const p of pendentes) {
      try {
        await importarPedido(ctx, p.idPedido);
      } catch (err) {
        // Um pedido com problema não trava os demais; vai para o log e é tentado de novo na próxima rodada.
        const detail = err instanceof Error ? `${err.message}${'body' in err ? ` | ${String((err as { body: unknown }).body)}` : ''}` : String(err);
        await log(ctx, 'demander_to_bling', String(p.idPedido), 'error', detail);
        const statusErro = numberSetting(ctx, 'statusErro');
        if (statusErro !== undefined) await ctx.demander.atualizarStatusPedido(p.idPedido, statusErro).catch(() => undefined);
      }
    }
  },

  async handleFromBling(ctx: ModuleContext, job: BlingJob) {
    if (ctx.direction === 'demander_to_bling') return;
    const link = await ctx.repo.getLink(ctx.connection.id, 'pedido', job.key);
    if (!link) return; // pedido que não veio do Demander: não é nosso
    const pedido = await ctx.bling.getPedidoVenda(Number(job.key));
    const situacao = pedido.situacao?.id;
    if (situacao === undefined) return;
    const status = (await ctx.repo.getMappings(ctx.connection.id, MAPPING_SITUACAO_STATUS)).get(String(situacao));
    if (!status) return log(ctx, 'bling_to_demander', job.key, 'skipped', `Situação ${situacao} sem de-para`);

    const hash = hashPayload({ status });
    if (link.lastHash === hash) return log(ctx, 'bling_to_demander', job.key, 'skipped', 'Status já enviado');
    await ctx.demander.atualizarStatusPedido(Number(link.demanderKey), Number(status));
    await ctx.repo.saveLink(ctx.connection.id, 'pedido', { ...link, lastHash: hash }, 'bling');
    return log(ctx, 'bling_to_demander', job.key, 'ok', `status ${status}`);
  },
};

export async function importarPedido(ctx: ModuleContext, idPedido: number): Promise<'criado' | 'ja-existia'> {
  const statusIntegrado = numberSetting(ctx, 'statusIntegrado');
  if (statusIntegrado === undefined) throw new Error('Configure settings.statusIntegrado do módulo pedidos');
  const numeroLoja = String(idPedido);

  // 1. Já foi criado antes? (pela tabela de vínculos ou, se ela se perdeu, pelo número no Bling)
  let blingId = (await ctx.repo.getLinkByDemanderKey(ctx.connection.id, 'pedido', numeroLoja))?.blingId;
  let resultado: 'criado' | 'ja-existia' = 'ja-existia';
  if (!blingId) {
    const existente = await ctx.bling.findPedidoVendaByNumeroLoja(numeroLoja);
    if (existente) blingId = String(existente.id);
  }

  // 2. Cria no Bling
  if (!blingId) {
    const raw = (await ctx.demander.getPedido(idPedido)) as DemanderPedido | { pedido: DemanderPedido };
    const pedido = 'pedido' in raw ? raw.pedido : raw;
    const body = await montarPedidoBling(ctx, pedido);
    blingId = String((await ctx.bling.createPedidoVenda(body)).id);
    resultado = 'criado';
  }
  await ctx.repo.saveLink(ctx.connection.id, 'pedido', { blingId, demanderKey: numeroLoja, lastHash: null }, 'demander');

  // 3. Tira o pedido da lista de pendentes do Demander
  await ctx.demander.atualizarStatusPedido(idPedido, statusIntegrado);
  await log(ctx, 'demander_to_bling', numeroLoja, 'ok', `${resultado}: pedido ${blingId} no Bling`);
  return resultado;
}

export async function montarPedidoBling(ctx: ModuleContext, pedido: DemanderPedido): Promise<Record<string, unknown>> {
  const cab = pedido.cabecalho;
  const id = ctx.connection.id;

  const contatoId = await resolverContatoBling(ctx, pedido);

  const itens = [];
  for (const item of pedido.itens) {
    const produtoId = await resolverProdutoBling(ctx, item.codProduto);
    const total = item.valorTotalProdutosComDesconto ?? (item.valorUnitarioSemDesconto ?? 0) * item.qtde;
    itens.push({
      codigo: item.codProduto,
      quantidade: item.qtde,
      valor: round(total / item.qtde, 4),
      produto: { id: produtoId },
    });
  }

  const body: Record<string, unknown> = {
    numeroLoja: String(cab.idPedido),
    data: (cab.dataEmissao ?? new Date().toISOString()).slice(0, 10),
    contato: { id: contatoId },
    itens,
    observacoes: pedido.observacoes?.observacaoCliente ?? '',
    observacoesInternas: [`Pedido Demander ${cab.idPedido}${cab.codigo ? ` (${cab.codigo})` : ''}`, pedido.observacoes?.observacao]
      .filter(Boolean)
      .join(' | '),
  };
  if (cab.previsaoEntrega) body.dataPrevista = cab.previsaoEntrega.slice(0, 10);
  if (cab.numOrdemCompra) body.numeroPedidoCompra = cab.numOrdemCompra;

  const lojaPorFilial = cab.codFilial ? (await ctx.repo.getMappings(id, MAPPING_FILIAL_LOJA)).get(cab.codFilial) : undefined;
  const loja = lojaPorFilial ?? numberSetting(ctx, 'lojaId');
  if (loja !== undefined) body.loja = { id: Number(loja) };

  const vendedor = cab.codVendedor ? (await ctx.repo.getMappings(id, MAPPING_VENDEDOR)).get(cab.codVendedor) : undefined;
  if (vendedor) body.vendedor = { id: Number(vendedor) };

  const desconto = pedido.desconto?.valorDescontoDestacado;
  if (desconto) body.desconto = { valor: desconto, unidade: 'REAL' };
  const frete = pedido.valores?.valorFrete;
  if (frete) body.transporte = { frete };
  const despesas = pedido.valores?.valorDespesasAcessorias;
  if (despesas) body.outrasDespesas = despesas;

  return body;
}

/**
 * Acha o cliente do pedido no Bling: pelo vínculo, pelo CPF/CNPJ e, se não existir e `settings.criarCliente`
 * não for false, cria a partir do cadastro do Demander.
 */
async function resolverContatoBling(ctx: ModuleContext, pedido: DemanderPedido): Promise<number> {
  const cli = pedido.cabecalho.cliente ?? {};
  if (cli.codCliente) {
    const link = await ctx.repo.getLinkByDemanderKey(ctx.connection.id, 'cliente', cli.codCliente);
    if (link) return Number(link.blingId);
  }
  const doc = cli.cpfCNPJCliente ?? '';
  const contato = await ctx.bling.findContatoByDocumento(doc);
  if (contato) return contato.id;
  if (ctx.settings.criarCliente !== false && cli.idCliente !== undefined) {
    const cadastro = await ctx.demander.getCliente(cli.idCliente);
    if (cadastro) return garantirClienteNoBling(ctx, cadastro);
  }
  throw new Error(`Cliente ${cli.codCliente ?? ''} (CPF/CNPJ ${doc || 'vazio'}) não encontrado no Bling`);
}

async function resolverProdutoBling(ctx: ModuleContext, codigo: string): Promise<number> {
  const link = await ctx.repo.getLinkByDemanderKey(ctx.connection.id, 'produto', codigo);
  if (link) return Number(link.blingId);
  const produto = await ctx.bling.findProdutoByCodigo(codigo);
  if (!produto) throw new Error(`Produto ${codigo} não encontrado no Bling`);
  await ctx.repo.saveLink(ctx.connection.id, 'produto', { blingId: String(produto.id), demanderKey: codigo, lastHash: null }, 'bling');
  return produto.id;
}

function numberSetting(ctx: ModuleContext, key: string): number | undefined {
  const v = ctx.settings[key];
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function round(n: number, digits: number) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function log(ctx: ModuleContext, direction: string, reference: string, status: 'ok' | 'skipped' | 'error', detail?: string) {
  return ctx.repo.log({ connectionId: ctx.connection.id, module: 'pedidos', direction, reference, status, detail });
}
