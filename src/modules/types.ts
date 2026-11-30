import type { BlingClient } from '../bling/client.js';
import type { BlingEvent } from '../bling/webhook.js';
import type { Connection, ConnectionRepo, Direction } from '../connections/repo.js';
import type { DemanderClient } from '../demander/client.js';

export interface ModuleContext {
  connection: Connection;
  direction: Direction;
  settings: Record<string, unknown>;
  repo: Pick<ConnectionRepo, 'getMappings' | 'setMappings' | 'getLink' | 'getLinkByDemanderKey' | 'saveLink' | 'log' | 'getCursor' | 'setCursor' | 'listLinksByState'>;
  bling: Pick<
    BlingClient,
    | 'getSaldos' | 'getProduto' | 'getProdutoLojas' | 'listProdutos' | 'request'
    | 'findContatoByDocumento' | 'findProdutoByCodigo' | 'createPedidoVenda' | 'getPedidoVenda' | 'findPedidoVendaByNumeroLoja'
    | 'getContato' | 'createContato' | 'listContatos' | 'listContasReceber' | 'getContaReceber'
  >;
  demander: Pick<
    DemanderClient,
    | 'upsertEstoqueFilial' | 'upsertProduto' | 'upsertPreco' | 'upsertCliente' | 'listarPedidosPendentes' | 'getPedido'
    | 'atualizarStatusPedido' | 'request' | 'listClientesAlterados' | 'getCliente' | 'listCidades' | 'upsertTitulo'
  >;
}

/** Trabalho enfileirado a partir de um webhook do Bling. */
export interface BlingJob {
  connectionId: string;
  module: string;
  /** chave do registro afetado (ex.: id do produto no Bling) */
  key: string;
  event: string;
}

/**
 * Um módulo de sincronização (estoque, produtos, preços, clientes, pedidos, contas a receber...).
 * Cada conexão liga ou desliga módulos e escolhe o sentido na tabela connection_modules.
 */
export interface SyncModule {
  name: string;
  /** Eventos de webhook do Bling que este módulo trata. */
  blingEvents: string[];
  /** Extrai a chave do registro a partir do evento (usada para agrupar eventos repetidos). */
  keyFromBlingEvent(event: BlingEvent): string | undefined;
  /** Processa um registro vindo do Bling. */
  handleFromBling?(ctx: ModuleContext, job: BlingJob): Promise<void>;
  /** Rodada periódica (a cada 3 min): polling no Demander (pedidos, clientes) ou no Bling (contas a receber). */
  pollDemander?(ctx: ModuleContext): Promise<void>;
}
