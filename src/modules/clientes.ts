import type { BlingContato } from '../bling/client.js';
import type { DemanderCliente } from '../demander/client.js';
import { demanderDateTime } from '../lib/dates.js';
import { hashPayload } from '../lib/hash.js';
import type { BlingJob, ModuleContext, SyncModule } from './types.js';

export const MAPPING_CIDADE = 'cidade';
export const CURSOR_CLIENTES = 'clientes';

/**
 * Clientes, nos dois sentidos.
 * - Bling -> Demander: o Bling é o dono do cadastro (dados fiscais, endereço, contato). Cada alteração no Bling
 *   é gravada no Demander. Cliente novo no Bling usa o CPF/CNPJ (só números) como `codigo` no Demander.
 * - Demander -> Bling: cliente cadastrado pelo vendedor no Demander e que ainda não existe no Bling é criado
 *   lá (procura antes pelo CPF/CNPJ para não duplicar). Alterações no Demander de clientes já vinculados
 *   são ignoradas, porque quem manda no cadastro é o Bling. Isso também impede loops.
 * A cidade é convertida pelo nome + UF para o `codCidade` do Demander (tabela de cidades guardada no de-para `cidade`).
 */
export const clientesModule: SyncModule = {
  name: 'clientes',
  blingEvents: ['contact.created', 'contact.updated'],
  keyFromBlingEvent: (event) => {
    const id = (event.data as { id?: number | string }).id;
    return id !== undefined ? String(id) : undefined;
  },

  async handleFromBling(ctx: ModuleContext, job: BlingJob) {
    if (ctx.direction === 'demander_to_bling') return;
    const contato = await ctx.bling.getContato(Number(job.key));
    const doc = digits(contato.numeroDocumento);
    if (!doc) return log(ctx, 'bling_to_demander', job.key, 'skipped', 'Contato sem CPF/CNPJ');

    const link = await ctx.repo.getLink(ctx.connection.id, 'cliente', job.key);
    const codigo = link?.demanderKey ?? doc;
    const geral = contato.endereco?.geral;
    const codCidade = await resolverCidade(ctx, geral?.municipio, geral?.uf);
    if (!codCidade) {
      return log(ctx, 'bling_to_demander', job.key, 'error', `Cidade "${geral?.municipio ?? ''}/${geral?.uf ?? ''}" não encontrada no Demander`);
    }

    const payload = toDemanderCliente(contato, codigo, codCidade);
    const hash = hashPayload(payload);
    if (link?.lastHash === hash) return log(ctx, 'bling_to_demander', job.key, 'skipped', 'Sem alteração');
    await ctx.demander.upsertCliente(payload);
    await ctx.repo.saveLink(ctx.connection.id, 'cliente', { blingId: job.key, demanderKey: codigo, lastHash: hash }, 'bling');
    return log(ctx, 'bling_to_demander', job.key, 'ok', codigo);
  },

  async pollDemander(ctx) {
    if (ctx.direction === 'bling_to_demander') return;
    // Na primeira rodada começa de agora: o cadastro antigo entra pela carga inicial do Bling, não daqui.
    const desde = (await ctx.repo.getCursor(ctx.connection.id, CURSOR_CLIENTES)) ?? demanderDateTime();
    let maior = desde;
    for (let pagina = 1; ; pagina++) {
      const clientes = await ctx.demander.listClientesAlterados(desde, pagina);
      for (const cliente of clientes) {
        if (cliente.dataAlteracao && cliente.dataAlteracao > maior) maior = cliente.dataAlteracao;
        if (cliente.ativo === 0) continue;
        if (await ctx.repo.getLinkByDemanderKey(ctx.connection.id, 'cliente', cliente.codigo)) continue; // já vinculado: o Bling manda
        try {
          await garantirClienteNoBling(ctx, cliente);
        } catch (err) {
          await log(ctx, 'demander_to_bling', cliente.codigo, 'error', err instanceof Error ? err.message : String(err));
        }
      }
      if (clientes.length < 500) break;
    }
    await ctx.repo.setCursor(ctx.connection.id, CURSOR_CLIENTES, maior);
  },
};

/** Devolve o id do contato no Bling, criando-o se ainda não existir. Usado também pelo módulo de pedidos. */
export async function garantirClienteNoBling(ctx: ModuleContext, cliente: DemanderCliente): Promise<number> {
  const link = await ctx.repo.getLinkByDemanderKey(ctx.connection.id, 'cliente', cliente.codigo);
  if (link) return Number(link.blingId);

  const doc = digits(cliente.cpfCNPJ);
  if (!doc) throw new Error(`Cliente ${cliente.codigo} sem CPF/CNPJ: não dá para criar no Bling`);

  const existente = await ctx.bling.findContatoByDocumento(doc);
  if (existente) {
    await ctx.repo.saveLink(ctx.connection.id, 'cliente', { blingId: String(existente.id), demanderKey: cliente.codigo, lastHash: null }, 'demander');
    await log(ctx, 'demander_to_bling', cliente.codigo, 'ok', `vinculado ao contato ${existente.id} já existente no Bling`);
    return existente.id;
  }

  const body = toBlingContato(cliente);
  const { id } = await ctx.bling.createContato(body);
  // Grava o hash do que o Demander já tem, para que o eco do webhook do Bling não reenvie o mesmo cadastro.
  const hash = hashPayload(toDemanderCliente({ id, ...body }, cliente.codigo, cliente.codCidade));
  await ctx.repo.saveLink(ctx.connection.id, 'cliente', { blingId: String(id), demanderKey: cliente.codigo, lastHash: hash }, 'demander');
  await log(ctx, 'demander_to_bling', cliente.codigo, 'ok', `criado no Bling: contato ${id}`);
  return id;
}

export function toDemanderCliente(c: BlingContato, codigo: string, codCidade: string): DemanderCliente {
  const g = c.endereco?.geral ?? {};
  const out: DemanderCliente = {
    codigo,
    nomeRazao: c.nome,
    tipoPessoa: c.tipo === 'F' ? 'F' : 'J',
    cpfCNPJ: digits(c.numeroDocumento),
    codCidade,
    ativo: c.situacao === undefined || c.situacao === 'A' || c.situacao === 'S' ? 1 : 0,
  };
  if (c.fantasia) out.nomeFantasia = c.fantasia;
  if (g.endereco) out.endereco = g.endereco;
  if (g.numero) out.numero = g.numero;
  if (g.bairro) out.bairro = g.bairro;
  if (g.cep) out.cep = digits(g.cep);
  if (g.uf) out.uf = g.uf;
  if (c.telefone) out.telefone1 = c.telefone;
  if (c.celular) out.telefone2 = c.celular;
  if (c.email) out.email = c.email;
  return out;
}

export function toBlingContato(c: DemanderCliente): Omit<BlingContato, 'id'> {
  const doc = digits(c.cpfCNPJ);
  const out: Omit<BlingContato, 'id'> = {
    nome: c.nomeRazao,
    numeroDocumento: doc,
    tipo: doc.length === 11 ? 'F' : 'J',
    situacao: 'A',
  };
  if (c.nomeFantasia) out.fantasia = c.nomeFantasia;
  if (c.telefone1) out.telefone = c.telefone1;
  if (c.telefone2) out.celular = c.telefone2;
  if (c.email) out.email = c.email;
  const geral = {
    ...(c.endereco ? { endereco: c.endereco } : {}),
    ...(c.numero ? { numero: c.numero } : {}),
    ...(c.bairro ? { bairro: c.bairro } : {}),
    ...(c.cep ? { cep: digits(c.cep) } : {}),
    ...(c.uf ? { uf: c.uf } : {}),
  };
  if (Object.keys(geral).length) out.endereco = { geral };
  return out;
}

/**
 * Converte cidade + UF no codCidade do Demander. Na primeira vez, baixa a tabela de cidades do Demander
 * e guarda no de-para `cidade` (chave "NOME|UF" sem acentos), para não gastar o limite de requisições depois.
 */
export async function resolverCidade(ctx: ModuleContext, municipio?: string, uf?: string): Promise<string | undefined> {
  if (!municipio || !uf) return undefined;
  const key = cidadeKey(municipio, uf);
  const cidades = await ctx.repo.getMappings(ctx.connection.id, MAPPING_CIDADE);
  if (cidades.size === 0) {
    for (let pagina = 1; ; pagina++) {
      const page = await ctx.demander.listCidades(pagina);
      for (const c of page) {
        if (c.nome && c.uf) cidades.set(cidadeKey(c.nome, c.uf), String(c.codigo));
      }
      if (page.length < 500) break;
    }
    await ctx.repo.setMappings(ctx.connection.id, MAPPING_CIDADE, cidades);
  }
  return cidades.get(key);
}

export function cidadeKey(municipio: string, uf: string): string {
  return `${municipio.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toUpperCase()}|${uf.trim().toUpperCase()}`;
}

function digits(v?: string): string {
  return (v ?? '').replace(/\D/g, '');
}

function log(ctx: ModuleContext, direction: string, reference: string, status: 'ok' | 'skipped' | 'error', detail?: string) {
  return ctx.repo.log({ connectionId: ctx.connection.id, module: 'clientes', direction, reference, status, detail });
}
