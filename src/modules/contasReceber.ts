import type { BlingContaReceber } from '../bling/client.js';
import type { DemanderTitulo } from '../demander/client.js';
import { hashPayload } from '../lib/hash.js';
import type { ModuleContext, SyncModule } from './types.js';

export const MAPPING_FORMA_TIPO = 'forma_pagamento_tipo';
export const CURSOR_ULTIMA_RODADA = 'contas_receber_ultima_rodada';
const ABERTAS = [1, 3]; // em aberto, parcialmente recebida
const RECEBIDA = 2;
const PAGE = 100;

/**
 * Contas a receber: Bling -> Demander (títulos financeiros), para o vendedor ver o que o cliente deve.
 * A cada `settings.intervaloMinutos` (padrão 30):
 *   1. lê todas as contas em aberto no Bling e grava no Demander (valor = saldo restante);
 *   2. as que estavam abertas e saíram da lista são consultadas uma a uma: recebida vira quitada
 *      (com data de pagamento); cancelada ou devolvida vira inativa.
 * Só grava quando algo mudou (hash). Títulos já pagos antes de ligar o módulo não são enviados.
 * settings: { intervaloMinutos?: number, tipoTituloPadrao?: string }
 * de-para: forma_pagamento_tipo (id da forma de pagamento no Bling -> tipoTitulo, ex.: "Boleto")
 */
export const contasReceberModule: SyncModule = {
  name: 'contas_receber',
  blingEvents: [],
  keyFromBlingEvent: () => undefined,

  async pollDemander(ctx) {
    if (ctx.direction === 'demander_to_bling') return;
    if (!(await chegouAHora(ctx))) return;

    const tipos = await ctx.repo.getMappings(ctx.connection.id, MAPPING_FORMA_TIPO);
    const docs = new Map<number, string>();
    const vistas = new Set<string>();

    // 1. Contas em aberto
    for (let pagina = 1; ; pagina++) {
      const contas = await ctx.bling.listContasReceber(ABERTAS, pagina, PAGE);
      for (const conta of contas) {
        vistas.add(String(conta.id));
        await enviar(ctx, conta, tipos, docs).catch((err) => erro(ctx, conta.id, err));
      }
      if (contas.length < PAGE) break;
    }

    // 2. Abertas que sumiram da lista: foram recebidas, canceladas ou devolvidas
    for (const link of await ctx.repo.listLinksByState(ctx.connection.id, 'titulo', 'aberto')) {
      if (vistas.has(link.blingId)) continue;
      try {
        const conta = await ctx.bling.getContaReceber(Number(link.blingId));
        await enviar(ctx, conta, tipos, docs);
      } catch (err) {
        await erro(ctx, link.blingId, err);
      }
    }

    await ctx.repo.setCursor(ctx.connection.id, CURSOR_ULTIMA_RODADA, new Date().toISOString());
  },
};

async function chegouAHora(ctx: ModuleContext): Promise<boolean> {
  const minutos = Number(ctx.settings.intervaloMinutos ?? 30);
  const ultima = await ctx.repo.getCursor(ctx.connection.id, CURSOR_ULTIMA_RODADA);
  return !ultima || Date.now() - Date.parse(ultima) >= minutos * 60_000 - 5_000;
}

async function enviar(ctx: ModuleContext, conta: BlingContaReceber, tipos: Map<string, string>, docs: Map<number, string>) {
  const cpfCNPJ = await documentoDoCliente(ctx, conta, docs);
  const titulo = toDemanderTitulo(conta, cpfCNPJ, tipos, String(ctx.settings.tipoTituloPadrao ?? 'Boleto'));
  const id = String(conta.id);
  const state = titulo.quitado === 1 || titulo.ativo === 0 ? 'final' : 'aberto';
  const link = await ctx.repo.getLink(ctx.connection.id, 'titulo', id);
  if (!link && state === 'final') return; // nunca foi enviado e já está encerrado: nada a fazer
  const hash = hashPayload(titulo);
  if (link?.lastHash === hash) return;
  await ctx.demander.upsertTitulo(titulo);
  await ctx.repo.saveLink(ctx.connection.id, 'titulo', { blingId: id, demanderKey: `${titulo.codigo}:${titulo.numParcela}`, lastHash: hash, state }, 'bling');
  await ctx.repo.log({
    connectionId: ctx.connection.id, module: 'contas_receber', direction: 'bling_to_demander', reference: id, status: 'ok',
    detail: state === 'aberto' ? `aberto: ${titulo.valor}` : titulo.quitado ? 'quitado' : 'inativado',
  });
}

export function toDemanderTitulo(c: BlingContaReceber, cpfCNPJCliente: string, tipos: Map<string, string>, tipoPadrao: string): DemanderTitulo {
  const aberta = c.situacao === 1 || c.situacao === 3;
  const t: DemanderTitulo = {
    codigo: String(c.id),
    numParcela: '1',
    cpfCNPJCliente,
    dataEmissao: (c.dataEmissao ?? c.vencimento).slice(0, 10),
    dataVencimento: c.vencimento.slice(0, 10),
    tipoTitulo: (c.formaPagamento && tipos.get(String(c.formaPagamento.id))) || tipoPadrao,
    // Em aberto: o que falta receber. Encerrada: valor original.
    valor: aberta ? (c.saldo ?? c.valor) : c.valor,
    quitado: c.situacao === RECEBIDA ? 1 : 0,
    ativo: aberta || c.situacao === RECEBIDA ? 1 : 0,
  };
  if (c.situacao === RECEBIDA) t.dataPagamento = (c.dataPagamento ?? new Date().toISOString()).slice(0, 10);
  if (c.numeroDocumento) t.numeroDocumento = String(c.numeroDocumento).slice(0, 50);
  return t;
}

async function documentoDoCliente(ctx: ModuleContext, conta: BlingContaReceber, cache: Map<number, string>): Promise<string> {
  const direto = (conta.contato.numeroDocumento ?? '').replace(/\D/g, '');
  if (direto) return direto;
  const cached = cache.get(conta.contato.id);
  if (cached) return cached;
  const contato = await ctx.bling.getContato(conta.contato.id);
  const doc = (contato.numeroDocumento ?? '').replace(/\D/g, '');
  if (!doc) throw new Error(`Cliente ${conta.contato.id} da conta ${conta.id} sem CPF/CNPJ no Bling`);
  cache.set(conta.contato.id, doc);
  return doc;
}

function erro(ctx: ModuleContext, id: number | string, err: unknown) {
  return ctx.repo.log({
    connectionId: ctx.connection.id, module: 'contas_receber', direction: 'bling_to_demander', reference: String(id), status: 'error',
    detail: err instanceof Error ? `${err.message}${'body' in err ? ` | ${String((err as { body: unknown }).body)}` : ''}` : String(err),
  });
}
