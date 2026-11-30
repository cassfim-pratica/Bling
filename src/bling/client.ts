import { HttpError, requestJson } from '../lib/http.js';
import { RateLimiter } from '../lib/rateLimiter.js';
import type { BlingTokens } from '../connections/repo.js';
import { refreshTokens, type BlingApp } from './oauth.js';

export const BLING_API_URL = 'https://api.bling.com.br/Api/v3';

/** 3 requisições por segundo por conta Bling. */
export const blingLimiter = new RateLimiter(334);

export interface TokenStore {
  getBlingTokens(connectionId: string): Promise<BlingTokens | undefined>;
  saveBlingTokens(connectionId: string, tokens: BlingTokens): Promise<void>;
}

export interface SaldoProduto {
  produto: { id: number; codigo?: string };
  saldoFisicoTotal: number;
  saldoVirtualTotal: number;
  depositos?: { id: number; saldoFisico: number; saldoVirtual: number }[];
}

export class BlingClient {
  constructor(
    private readonly connectionId: string,
    private readonly app: BlingApp,
    private readonly store: TokenStore,
    private readonly opts: { fetchImpl?: typeof fetch; limiter?: RateLimiter } = {},
  ) {}

  private async accessToken(force = false): Promise<string> {
    const tokens = await this.store.getBlingTokens(this.connectionId);
    if (!tokens) throw new Error(`Conexão ${this.connectionId} ainda não autorizou o Bling`);
    // Renova com 2 minutos de folga; o refresh token também é renovado a cada uso.
    if (!force && tokens.expires_at - Date.now() > 120_000) return tokens.access_token;
    const fresh = await refreshTokens(this.app, tokens.refresh_token, this.opts.fetchImpl);
    await this.store.saveBlingTokens(this.connectionId, fresh);
    return fresh.access_token;
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const limiter = this.opts.limiter ?? blingLimiter;
    const call = async (token: string) => {
      await limiter.acquire(this.connectionId);
      return requestJson<T>(`${BLING_API_URL}${path}`, {
        method,
        body,
        headers: { Authorization: `Bearer ${token}` },
        fetchImpl: this.opts.fetchImpl,
      });
    };
    try {
      return await call(await this.accessToken());
    } catch (err) {
      // Token revogado ou expirado antes da hora: tenta renovar uma vez.
      if (err instanceof HttpError && err.status === 401) return call(await this.accessToken(true));
      throw err;
    }
  }

  /** Saldos de estoque por produto, com detalhe por depósito. */
  async getSaldos(productIds: number[]): Promise<SaldoProduto[]> {
    const qs = productIds.map((id) => `idsProdutos[]=${encodeURIComponent(id)}`).join('&');
    const res = await this.request<{ data: SaldoProduto[] }>('GET', `/estoques/saldos?${qs}`);
    return res.data ?? [];
  }

  async getProduto(id: number): Promise<BlingProduto> {
    const res = await this.request<{ data: BlingProduto }>('GET', `/produtos/${id}`);
    return res.data;
  }

  /** Página da lista de produtos (usada na carga inicial). */
  async listProdutos(pagina: number, limite = 100): Promise<{ id: number; codigo?: string }[]> {
    const res = await this.request<{ data: { id: number; codigo?: string }[] }>('GET', `/produtos?pagina=${pagina}&limite=${limite}`);
    return res.data ?? [];
  }

  /** Procura o contato pelo CPF/CNPJ (só números). */
  async findContatoByDocumento(documento: string): Promise<{ id: number; nome?: string } | undefined> {
    const doc = documento.replace(/\D/g, '');
    if (!doc) return undefined;
    const res = await this.request<{ data: { id: number; nome?: string; numeroDocumento?: string }[] }>(
      'GET',
      `/contatos?numeroDocumento=${encodeURIComponent(doc)}`,
    );
    return (res.data ?? []).find((c) => !c.numeroDocumento || c.numeroDocumento.replace(/\D/g, '') === doc);
  }

  /** Procura o produto pelo código (SKU). */
  async findProdutoByCodigo(codigo: string): Promise<{ id: number; codigo: string } | undefined> {
    const res = await this.request<{ data: { id: number; codigo: string }[] }>('GET', `/produtos?codigos[]=${encodeURIComponent(codigo)}`);
    return (res.data ?? []).find((p) => p.codigo === codigo);
  }

  async createPedidoVenda(body: Record<string, unknown>): Promise<{ id: number }> {
    const res = await this.request<{ data: { id: number } }>('POST', '/pedidos/vendas', body);
    return res.data;
  }

  async getPedidoVenda(id: number): Promise<BlingPedidoVenda> {
    const res = await this.request<{ data: BlingPedidoVenda }>('GET', `/pedidos/vendas/${id}`);
    return res.data;
  }

  /** Procura pedido já criado pelo número do pedido na loja (evita duplicar). */
  async findPedidoVendaByNumeroLoja(numeroLoja: string): Promise<{ id: number } | undefined> {
    const res = await this.request<{ data: { id: number; numeroLoja?: string }[] }>(
      'GET',
      `/pedidos/vendas?numerosLojas[]=${encodeURIComponent(numeroLoja)}`,
    );
    return (res.data ?? []).find((p) => p.numeroLoja === numeroLoja);
  }

  async getContato(id: number): Promise<BlingContato> {
    const res = await this.request<{ data: BlingContato }>('GET', `/contatos/${id}`);
    return res.data;
  }

  async createContato(body: Omit<BlingContato, 'id'>): Promise<{ id: number }> {
    const res = await this.request<{ data: { id: number } }>('POST', '/contatos', body);
    return res.data;
  }

  /** Página da lista de contatos (carga inicial). */
  async listContatos(pagina: number, limite = 100): Promise<{ id: number }[]> {
    const res = await this.request<{ data: { id: number }[] }>('GET', `/contatos?pagina=${pagina}&limite=${limite}`);
    return res.data ?? [];
  }

  /** Contas a receber por situação (1 em aberto, 2 recebida, 3 parcialmente recebida, 4 devolvida, 5 cancelada). */
  async listContasReceber(situacoes: number[], pagina: number, limite = 100): Promise<BlingContaReceber[]> {
    const qs = situacoes.map((s) => `situacoes[]=${s}`).join('&');
    const res = await this.request<{ data: BlingContaReceber[] }>('GET', `/contas/receber?${qs}&pagina=${pagina}&limite=${limite}`);
    return res.data ?? [];
  }

  async getContaReceber(id: number): Promise<BlingContaReceber> {
    const res = await this.request<{ data: BlingContaReceber }>('GET', `/contas/receber/${id}`);
    return res.data;
  }

  /** Preços do produto em cada loja (multilojas). */
  async getProdutoLojas(idProduto: number): Promise<BlingProdutoLoja[]> {
    const res = await this.request<{ data: BlingProdutoLoja[] }>('GET', `/produtos/lojas?idProduto=${encodeURIComponent(idProduto)}`);
    return res.data ?? [];
  }
}

export interface BlingProduto {
  id: number;
  codigo: string;
  nome: string;
  preco?: number;
  /** "A" ativo, "I" inativo, "E" excluído */
  situacao?: string;
  unidade?: string;
  gtin?: string;
  gtinEmbalagem?: string;
  descricaoCurta?: string;
  categoria?: { id?: number };
  tributacao?: { ncm?: string };
  [k: string]: unknown;
}

export interface BlingContato {
  id: number;
  nome: string;
  codigo?: string;
  /** "A" ativo, "I" inativo, "E" excluído, "S" sem movimento */
  situacao?: string;
  numeroDocumento?: string;
  /** "F" física, "J" jurídica, "E" estrangeiro */
  tipo?: string;
  fantasia?: string;
  telefone?: string;
  celular?: string;
  email?: string;
  ie?: string;
  endereco?: {
    geral?: { endereco?: string; numero?: string; complemento?: string; bairro?: string; cep?: string; municipio?: string; uf?: string };
  };
}

export interface BlingContaReceber {
  id: number;
  situacao: number;
  vencimento: string;
  valor: number;
  saldo?: number;
  dataEmissao?: string;
  numeroDocumento?: string;
  contato: { id: number; numeroDocumento?: string };
  formaPagamento?: { id: number };
  vendedor?: { id: number };
  /** data do último recebimento, quando houver (a confirmar na API) */
  dataPagamento?: string;
  [k: string]: unknown;
}

export interface BlingPedidoVenda {
  id: number;
  numero?: number;
  numeroLoja?: string;
  situacao?: { id: number; valor?: number };
  [k: string]: unknown;
}

export interface BlingProdutoLoja {
  id: number;
  codigo?: string;
  preco: number;
  precoPromocional?: number;
  produto: { id: number };
  loja: { id: number };
}
