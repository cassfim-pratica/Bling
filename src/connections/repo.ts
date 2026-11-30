import type pg from 'pg';
import { decrypt, encrypt } from '../lib/crypto.js';

export type Direction = 'bling_to_demander' | 'demander_to_bling' | 'both';

export interface BlingTokens {
  access_token: string;
  refresh_token: string;
  /** epoch em ms */
  expires_at: number;
}

export interface Connection {
  id: string;
  name: string;
  active: boolean;
  blingCompanyId: string | null;
  demanderEmpresaId: string;
  demanderToken: string;
}

export interface ConnectionSummary {
  id: string;
  name: string;
  active: boolean;
  blingCompanyId: string | null;
  demanderEmpresaId: string;
  blingAuthorized: boolean;
  blingTokenExpiresAt: string | null;
  errors24h: number;
}

export interface EntityLink {
  blingId: string;
  demanderKey: string;
  lastHash: string | null;
  /** estado no último envio (ex.: "aberto", "final"); opcional */
  state?: string | null;
}

/** Acesso ao banco para tudo que é por conexão: credenciais, módulos, de-paras, vínculos e log. */
export class ConnectionRepo {
  constructor(
    private readonly db: pg.Pool,
    private readonly encryptionKey: string,
  ) {}

  async create(input: { name: string; demanderEmpresaId: string; demanderToken: string; blingCompanyId?: string }): Promise<string> {
    const res = await this.db.query<{ id: string }>(
      `INSERT INTO connections (name, demander_empresa_id, demander_token_enc, bling_company_id)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [input.name, input.demanderEmpresaId, encrypt(input.demanderToken, this.encryptionKey), input.blingCompanyId ?? null],
    );
    return res.rows[0]!.id;
  }

  async get(id: string): Promise<Connection | undefined> {
    const res = await this.db.query('SELECT * FROM connections WHERE id = $1', [id]);
    return res.rows[0] ? this.toConnection(res.rows[0]) : undefined;
  }

  async findByBlingCompany(companyId: string): Promise<Connection | undefined> {
    const res = await this.db.query('SELECT * FROM connections WHERE bling_company_id = $1 AND active', [companyId]);
    return res.rows[0] ? this.toConnection(res.rows[0]) : undefined;
  }

  async setBlingCompanyId(id: string, companyId: string): Promise<void> {
    await this.db.query('UPDATE connections SET bling_company_id = $2, updated_at = now() WHERE id = $1', [id, companyId]);
  }

  async getBlingTokens(id: string): Promise<BlingTokens | undefined> {
    const res = await this.db.query<{ bling_tokens_enc: string | null }>(
      'SELECT bling_tokens_enc FROM connections WHERE id = $1',
      [id],
    );
    const enc = res.rows[0]?.bling_tokens_enc;
    return enc ? (JSON.parse(decrypt(enc, this.encryptionKey)) as BlingTokens) : undefined;
  }

  async saveBlingTokens(id: string, tokens: BlingTokens): Promise<void> {
    await this.db.query(
      `UPDATE connections SET bling_tokens_enc = $2, bling_token_expires_at = to_timestamp($3 / 1000.0), updated_at = now()
       WHERE id = $1`,
      [id, encrypt(JSON.stringify(tokens), this.encryptionKey), tokens.expires_at],
    );
  }

  async setModule(id: string, module: string, direction: Direction, enabled = true, settings: object = {}): Promise<void> {
    await this.db.query(
      `INSERT INTO connection_modules (connection_id, module, direction, enabled, settings) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (connection_id, module) DO UPDATE SET direction = $3, enabled = $4, settings = $5`,
      [id, module, direction, enabled, settings],
    );
  }

  async getModule(id: string, module: string): Promise<{ direction: Direction; settings: Record<string, unknown> } | undefined> {
    const res = await this.db.query(
      'SELECT direction, settings FROM connection_modules WHERE connection_id = $1 AND module = $2 AND enabled',
      [id, module],
    );
    return res.rows[0];
  }

  async setMapping(id: string, kind: string, source: string, target: string): Promise<void> {
    await this.db.query(
      `INSERT INTO mappings (connection_id, kind, source_value, target_value) VALUES ($1, $2, $3, $4)
       ON CONFLICT (connection_id, kind, source_value) DO UPDATE SET target_value = $4`,
      [id, kind, source, target],
    );
  }

  /** Grava vários de-paras de uma vez (ex.: tabela de cidades). */
  async setMappings(id: string, kind: string, values: Map<string, string>): Promise<void> {
    if (values.size === 0) return;
    await this.db.query(
      `INSERT INTO mappings (connection_id, kind, source_value, target_value)
       SELECT $1, $2, s, t FROM unnest($3::text[], $4::text[]) AS u(s, t)
       ON CONFLICT (connection_id, kind, source_value) DO UPDATE SET target_value = EXCLUDED.target_value`,
      [id, kind, [...values.keys()], [...values.values()]],
    );
  }

  async getMappings(id: string, kind: string): Promise<Map<string, string>> {
    const res = await this.db.query<{ source_value: string; target_value: string }>(
      'SELECT source_value, target_value FROM mappings WHERE connection_id = $1 AND kind = $2',
      [id, kind],
    );
    return new Map(res.rows.map((r) => [r.source_value, r.target_value]));
  }

  async getLink(id: string, entity: string, blingId: string): Promise<EntityLink | undefined> {
    const res = await this.db.query(
      'SELECT bling_id, demander_key, last_hash, state FROM entity_links WHERE connection_id = $1 AND entity = $2 AND bling_id = $3',
      [id, entity, blingId],
    );
    const r = res.rows[0];
    return r ? { blingId: r.bling_id, demanderKey: r.demander_key, lastHash: r.last_hash, state: r.state } : undefined;
  }

  async getLinkByDemanderKey(id: string, entity: string, demanderKey: string): Promise<EntityLink | undefined> {
    const res = await this.db.query(
      'SELECT bling_id, demander_key, last_hash FROM entity_links WHERE connection_id = $1 AND entity = $2 AND demander_key = $3',
      [id, entity, demanderKey],
    );
    const r = res.rows[0];
    return r ? { blingId: r.bling_id, demanderKey: r.demander_key, lastHash: r.last_hash, state: r.state } : undefined;
  }

  /** Conexões ativas com o módulo ligado (usado pelo polling). */
  async listConnectionsWithModule(module: string): Promise<string[]> {
    const res = await this.db.query<{ id: string }>(
      `SELECT c.id FROM connections c JOIN connection_modules m ON m.connection_id = c.id
       WHERE c.active AND m.enabled AND m.module = $1`,
      [module],
    );
    return res.rows.map((r) => r.id);
  }

  async saveLink(id: string, entity: string, link: EntityLink, origin: 'bling' | 'demander'): Promise<void> {
    await this.db.query(
      `INSERT INTO entity_links (connection_id, entity, bling_id, demander_key, last_hash, last_origin, last_synced_at, state)
       VALUES ($1, $2, $3, $4, $5, $6, now(), $7)
       ON CONFLICT (connection_id, entity, bling_id)
       DO UPDATE SET demander_key = $4, last_hash = $5, last_origin = $6, last_synced_at = now(),
                     state = COALESCE($7, entity_links.state)`,
      [id, entity, link.blingId, link.demanderKey, link.lastHash, origin, link.state ?? null],
    );
  }

  /** Vínculos de uma entidade num estado (ex.: títulos ainda abertos). */
  async listLinksByState(id: string, entity: string, state: string): Promise<EntityLink[]> {
    const res = await this.db.query(
      'SELECT bling_id, demander_key, last_hash, state FROM entity_links WHERE connection_id = $1 AND entity = $2 AND state = $3',
      [id, entity, state],
    );
    return res.rows.map((r) => ({ blingId: r.bling_id, demanderKey: r.demander_key, lastHash: r.last_hash, state: r.state }));
  }


  async getCursor(id: string, resource: string): Promise<string | undefined> {
    const res = await this.db.query<{ cursor_value: string }>(
      'SELECT cursor_value FROM sync_cursors WHERE connection_id = $1 AND resource = $2',
      [id, resource],
    );
    return res.rows[0]?.cursor_value;
  }

  async setCursor(id: string, resource: string, value: string): Promise<void> {
    await this.db.query(
      `INSERT INTO sync_cursors (connection_id, resource, cursor_value) VALUES ($1, $2, $3)
       ON CONFLICT (connection_id, resource) DO UPDATE SET cursor_value = $3, updated_at = now()`,
      [id, resource, value],
    );
  }

  async log(entry: { connectionId: string; module: string; direction: string; reference?: string; status: 'ok' | 'skipped' | 'error'; detail?: string }): Promise<void> {
    await this.db.query(
      'INSERT INTO sync_log (connection_id, module, direction, reference, status, detail) VALUES ($1, $2, $3, $4, $5, $6)',
      [entry.connectionId, entry.module, entry.direction, entry.reference ?? null, entry.status, entry.detail ?? null],
    );
  }

  // ---- Consultas para o painel de administração ----

  async listConnections(): Promise<ConnectionSummary[]> {
    const res = await this.db.query(
      `SELECT c.id, c.name, c.active, c.bling_company_id, c.demander_empresa_id,
              c.bling_tokens_enc IS NOT NULL AS bling_authorized, c.bling_token_expires_at,
              (SELECT count(*)::int FROM sync_log l WHERE l.connection_id = c.id AND l.status = 'error'
                 AND l.created_at > now() - interval '24 hours') AS errors_24h
       FROM connections c ORDER BY c.name`,
    );
    return res.rows.map((r) => ({
      id: r.id,
      name: r.name,
      active: r.active,
      blingCompanyId: r.bling_company_id,
      demanderEmpresaId: r.demander_empresa_id,
      blingAuthorized: r.bling_authorized,
      blingTokenExpiresAt: r.bling_token_expires_at,
      errors24h: r.errors_24h,
    }));
  }

  async listModules(id: string): Promise<{ module: string; enabled: boolean; direction: Direction; settings: Record<string, unknown> }[]> {
    const res = await this.db.query('SELECT module, enabled, direction, settings FROM connection_modules WHERE connection_id = $1 ORDER BY module', [id]);
    return res.rows;
  }

  async listAllMappings(id: string): Promise<Record<string, Record<string, string>>> {
    const res = await this.db.query<{ kind: string; source_value: string; target_value: string }>(
      `SELECT kind, source_value, target_value FROM mappings WHERE connection_id = $1 AND kind <> 'cidade' ORDER BY kind, source_value`,
      [id],
    );
    const out: Record<string, Record<string, string>> = {};
    for (const r of res.rows) (out[r.kind] ??= {})[r.source_value] = r.target_value;
    return out;
  }

  async deleteMapping(id: string, kind: string, source: string): Promise<void> {
    await this.db.query('DELETE FROM mappings WHERE connection_id = $1 AND kind = $2 AND source_value = $3', [id, kind, source]);
  }

  async setActive(id: string, active: boolean): Promise<void> {
    await this.db.query('UPDATE connections SET active = $2, updated_at = now() WHERE id = $1', [id, active]);
  }

  async updateDemanderCredentials(id: string, empresaId: string, token?: string): Promise<void> {
    if (token) {
      await this.db.query('UPDATE connections SET demander_empresa_id = $2, demander_token_enc = $3, updated_at = now() WHERE id = $1', [
        id, empresaId, encrypt(token, this.encryptionKey),
      ]);
    } else {
      await this.db.query('UPDATE connections SET demander_empresa_id = $2, updated_at = now() WHERE id = $1', [id, empresaId]);
    }
  }

  async recentLogs(id: string, limit = 50, onlyErrors = false) {
    const res = await this.db.query(
      `SELECT module, direction, reference, status, detail, created_at FROM sync_log
       WHERE connection_id = $1 ${onlyErrors ? "AND status = 'error'" : ''} ORDER BY id DESC LIMIT $2`,
      [id, Math.min(Math.max(limit, 1), 500)],
    );
    return res.rows;
  }

  async recordUnlinkedCompany(companyId: string, event: string): Promise<void> {
    await this.db.query(
      `INSERT INTO unlinked_companies (company_id, last_event) VALUES ($1, $2)
       ON CONFLICT (company_id) DO UPDATE SET last_event = $2, last_seen = now(), events = unlinked_companies.events + 1`,
      [companyId, event],
    );
  }

  async listUnlinkedCompanies(): Promise<{ company_id: string; last_event: string; first_seen: string; last_seen: string; events: number }[]> {
    const res = await this.db.query(
      `SELECT u.* FROM unlinked_companies u
       WHERE NOT EXISTS (SELECT 1 FROM connections c WHERE c.bling_company_id = u.company_id)
       ORDER BY u.last_seen DESC LIMIT 50`,
    );
    return res.rows;
  }

  async createOAuthState(id: string, state: string): Promise<void> {
    await this.db.query('INSERT INTO oauth_states (state, connection_id) VALUES ($1, $2)', [state, id]);
  }

  /** Consome o state (uso único, válido por 15 minutos) e devolve a conexão. */
  async consumeOAuthState(state: string): Promise<string | undefined> {
    const res = await this.db.query<{ connection_id: string }>(
      `DELETE FROM oauth_states WHERE state = $1 AND created_at > now() - interval '15 minutes' RETURNING connection_id`,
      [state],
    );
    return res.rows[0]?.connection_id;
  }

  private toConnection(r: Record<string, any>): Connection {
    return {
      id: r.id,
      name: r.name,
      active: r.active,
      blingCompanyId: r.bling_company_id,
      demanderEmpresaId: r.demander_empresa_id,
      demanderToken: decrypt(r.demander_token_enc, this.encryptionKey),
    };
  }
}
