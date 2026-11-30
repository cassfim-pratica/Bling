import { requestJson } from '../lib/http.js';
import { RateLimiter } from '../lib/rateLimiter.js';

export const DEMANDER_API_URL = 'https://api.demander.com.br/public/v1';

/** 30 requisições por minuto por usuário do Demander. */
export const demanderLimiter = new RateLimiter(2000);

export interface EstoqueFilial {
  codProduto: string;
  codFilialUnidade: string;
  saldoEstoque: number;
  /** formato "Y-m-d H:i:s" */
  dataEstoque: string;
}

export interface PrecoProduto {
  codProduto: string;
  codListaPreco: string;
  valor: number;
  percentualDescontoMaximo: number;
  codCliente?: string;
  [k: string]: unknown;
}

export interface PedidoPendente {
  idPedido: number;
  codigo: string;
}

export interface DemanderCliente {
  idCliente?: number;
  codigo: string;
  nomeRazao: string;
  nomeFantasia?: string;
  /** "F" física, "J" jurídica */
  tipoPessoa: string;
  cpfCNPJ?: string;
  codCidade: string;
  endereco?: string;
  numero?: string;
  bairro?: string;
  cep?: string;
  uf?: string;
  telefone1?: string;
  telefone2?: string;
  email?: string;
  ativo?: number;
  prospecto?: number;
  dataAlteracao?: string;
  [k: string]: unknown;
}

export interface DemanderTitulo {
  codigo: string;
  numParcela?: string;
  cpfCNPJCliente: string;
  /** Y-m-d */
  dataEmissao: string;
  dataVencimento: string;
  tipoTitulo: string;
  valor: number;
  quitado?: 0 | 1;
  ativo?: 0 | 1;
  dataPagamento?: string;
  numeroDocumento?: string;
  codVendedor?: number;
  codFilial?: string;
}

export interface DemanderCidade {
  codigo: string;
  nome: string;
  uf: string;
  [k: string]: unknown;
}

export interface DemanderPedido {
  cabecalho: {
    idPedido: number;
    codigo?: string;
    codFilial?: string;
    codTipoPedido?: string;
    numOrdemCompra?: string;
    dataEmissao?: string;
    previsaoEntrega?: string;
    codListaPreco?: string;
    codVendedor?: string;
    codFormaPagamento?: string;
    codCondicaoPagamento?: string;
    codTransportadora?: string;
    cliente: { idCliente?: number; codCliente?: string; cpfCNPJCliente?: string };
  };
  desconto?: { valorDescontoDestacado?: number; percDescontoDestacado?: number };
  valores?: { valorFrete?: number; valorDespesasAcessorias?: number; valorTotalPedido?: number; [k: string]: unknown };
  observacoes?: { observacao?: string; observacaoCliente?: string };
  itens: {
    codProduto: string;
    qtde: number;
    valorUnitarioSemDesconto?: number;
    valorTotalProdutosComDesconto?: number;
    [k: string]: unknown;
  }[];
}

export class DemanderClient {
  constructor(
    private readonly empresaId: string,
    private readonly token: string,
    /** chave do limitador: o limite do Demander é por usuário/token */
    private readonly limiterKey: string,
    private readonly opts: { fetchImpl?: typeof fetch; limiter?: RateLimiter } = {},
  ) {}

  async request<T>(method: string, path: string, query: Record<string, string | number> = {}, body?: unknown): Promise<T> {
    const url = new URL(`${DEMANDER_API_URL}${path}`);
    url.searchParams.set('idEmpresa', this.empresaId);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    await (this.opts.limiter ?? demanderLimiter).acquire(this.limiterKey);
    return requestJson<T>(url.toString(), {
      method,
      body,
      headers: { 'x-api-token': this.token },
      fetchImpl: this.opts.fetchImpl,
    });
  }

  upsertEstoqueFilial(e: EstoqueFilial) {
    return this.request('POST', '/estoques-por-filial', {}, e);
  }

  upsertProduto(p: { codigo: string; descricao?: string; [k: string]: unknown }) {
    return this.request('POST', '/produtos', {}, p);
  }

  upsertPreco(p: PrecoProduto) {
    return this.request('POST', '/precos-do-produto', {}, p);
  }

  upsertCliente(c: { codigo: string; [k: string]: unknown }) {
    return this.request('POST', '/clientes', {}, c);
  }

  /** Clientes alterados a partir de `dataAlteracao` ("Y-m-d H:i:s"), página a página (máx. 500). */
  async listClientesAlterados(dataAlteracao: string, pagina: number, limite = 500): Promise<DemanderCliente[]> {
    const res = await this.request<{ clientes?: DemanderCliente[] }>('GET', '/clientes', {
      dataAlteracao,
      operadorFiltro: '>=',
      pagina,
      limite,
    });
    return res.clientes ?? [];
  }

  async getCliente(idCliente: number): Promise<DemanderCliente | undefined> {
    const res = await this.request<{ clientes?: DemanderCliente[]; cliente?: DemanderCliente } & Partial<DemanderCliente>>('GET', '/clientes', { idCliente });
    return res.cliente ?? res.clientes?.[0] ?? (res.codigo ? (res as DemanderCliente) : undefined);
  }

  async listCidades(pagina: number, limite = 500): Promise<DemanderCidade[]> {
    const res = await this.request<{ cidades?: DemanderCidade[] }>('GET', '/cidades', { pagina, limite });
    return res.cidades ?? [];
  }

  upsertTitulo(t: DemanderTitulo) {
    return this.request('POST', '/titulos-financeiros', {}, t);
  }

  async listarPedidosPendentes(): Promise<PedidoPendente[]> {
    const res = await this.request<{ pedidos?: PedidoPendente[] }>('GET', '/pedidos/pendentes-de-integracao');
    return res.pedidos ?? [];
  }

  getPedido(idPedido: number) {
    return this.request<DemanderPedido>('GET', '/pedidos', { idPedido });
  }

  atualizarStatusPedido(idPedido: number, codStatus: number) {
    return this.request('POST', '/pedidos/atualizar-status', {}, { idPedido, codStatus });
  }
}
