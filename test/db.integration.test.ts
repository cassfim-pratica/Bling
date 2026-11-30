// Teste com Postgres real. Roda só quando TEST_DATABASE_URL está definido:
//   TEST_DATABASE_URL=postgres://postgres@localhost:5432/integracao_test npm test
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { migrate } from '../src/db/migrate.js';
import { ConnectionRepo } from '../src/connections/repo.js';
import { enqueueBlingEvent, startQueue, QUEUE_BLING } from '../src/queue.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('banco de dados (integração)', () => {
  let pool: pg.Pool;
  let repo: ConnectionRepo;
  let boss: PgBoss;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url });
    await migrate(pool);
    repo = new ConnectionRepo(pool, randomBytes(32).toString('base64'));
    boss = await startQueue(url!);
  });

  afterAll(async () => {
    await boss?.stop({ graceful: false });
    await pool?.end();
  });

  it('migração é idempotente', async () => {
    await expect(migrate(pool)).resolves.toEqual([]);
  });

  it('guarda conexão com credenciais criptografadas e lê de volta', async () => {
    const id = await repo.create({ name: 'Cliente A', demanderEmpresaId: '10', demanderToken: 'tok-demander', blingCompanyId: `emp-${id8()}` });
    const raw = await pool.query('SELECT demander_token_enc FROM connections WHERE id = $1', [id]);
    expect(raw.rows[0].demander_token_enc).not.toContain('tok-demander');
    expect((await repo.get(id))?.demanderToken).toBe('tok-demander');

    await repo.saveBlingTokens(id, { access_token: 'a', refresh_token: 'r', expires_at: Date.now() + 1000 });
    expect((await repo.getBlingTokens(id))?.refresh_token).toBe('r');

    await repo.setModule(id, 'estoque', 'bling_to_demander', true, { saldo: 'fisico' });
    expect(await repo.getModule(id, 'estoque')).toEqual({ direction: 'bling_to_demander', settings: { saldo: 'fisico' } });

    await repo.setMapping(id, 'deposito_filial', '100', 'F1');
    await repo.setMapping(id, 'deposito_filial', '100', 'F9');
    expect(await repo.getMappings(id, 'deposito_filial')).toEqual(new Map([['100', 'F9']]));

    await repo.saveLink(id, 'produto', { blingId: '1', demanderKey: 'SKU1', lastHash: 'h1' }, 'bling');
    await repo.saveLink(id, 'produto', { blingId: '1', demanderKey: 'SKU1', lastHash: 'h2' }, 'bling');
    expect((await repo.getLink(id, 'produto', '1'))?.lastHash).toBe('h2');
    // Dois produtos do Bling com o mesmo SKU são recusados.
    await expect(repo.saveLink(id, 'produto', { blingId: '2', demanderKey: 'SKU1', lastHash: null }, 'bling')).rejects.toThrow();
  });

  it('de-paras em lote e cursor de polling', async () => {
    const id = await repo.create({ name: 'Cliente D', demanderEmpresaId: '13', demanderToken: 't' });
    await repo.setMappings(id, 'cidade', new Map([['SAO PAULO|SP', '1'], ['RIO DE JANEIRO|RJ', '2']]));
    await repo.setMappings(id, 'cidade', new Map([['SAO PAULO|SP', '3']]));
    expect(await repo.getMappings(id, 'cidade')).toEqual(new Map([['SAO PAULO|SP', '3'], ['RIO DE JANEIRO|RJ', '2']]));
    expect(await repo.getCursor(id, 'clientes')).toBeUndefined();
    await repo.setCursor(id, 'clientes', '2026-11-30 10:00:00');
    await repo.setCursor(id, 'clientes', '2026-11-30 11:00:00');
    expect(await repo.getCursor(id, 'clientes')).toBe('2026-11-30 11:00:00');
    await repo.setModule(id, 'clientes', 'both');
    expect(await repo.listConnectionsWithModule('clientes')).toContain(id);
  });

  it('estado do vínculo: lista títulos abertos e mantém o estado quando não informado', async () => {
    const id = await repo.create({ name: 'Cliente E', demanderEmpresaId: '14', demanderToken: 't' });
    await repo.saveLink(id, 'titulo', { blingId: '10', demanderKey: '10:1', lastHash: 'a', state: 'aberto' }, 'bling');
    await repo.saveLink(id, 'titulo', { blingId: '11', demanderKey: '11:1', lastHash: 'b', state: 'final' }, 'bling');
    await repo.saveLink(id, 'titulo', { blingId: '10', demanderKey: '10:1', lastHash: 'c' }, 'bling');
    expect((await repo.listLinksByState(id, 'titulo', 'aberto')).map((l) => l.blingId)).toEqual(['10']);
  });

  it('consultas do painel e contas Bling sem vínculo', async () => {
    const id = await repo.create({ name: 'Cliente F', demanderEmpresaId: '15', demanderToken: 't' });
    await repo.setMapping(id, 'deposito_filial', '1', 'F1');
    await repo.setMappings(id, 'cidade', new Map([['X|SP', '9']]));
    expect(await repo.listAllMappings(id)).toEqual({ deposito_filial: { '1': 'F1' } });
    await repo.deleteMapping(id, 'deposito_filial', '1');
    expect(await repo.listAllMappings(id)).toEqual({});
    await repo.log({ connectionId: id, module: 'estoque', direction: 'bling_to_demander', status: 'error', detail: 'x' });
    expect((await repo.listConnections()).find((c) => c.id === id)).toMatchObject({ errors24h: 1, blingAuthorized: false });
    expect(await repo.recentLogs(id, 10, true)).toHaveLength(1);
    await repo.setActive(id, false);
    expect((await repo.get(id))?.active).toBe(false);
    await repo.updateDemanderCredentials(id, '16', 'tok2');
    expect(await repo.get(id)).toMatchObject({ demanderEmpresaId: '16', demanderToken: 'tok2' });

    const companyId = `emp-${id8()}`;
    await repo.recordUnlinkedCompany(companyId, 'stock.updated');
    await repo.recordUnlinkedCompany(companyId, 'product.updated');
    const u = (await repo.listUnlinkedCompanies()).find((x) => x.company_id === companyId);
    expect(u).toMatchObject({ events: 2, last_event: 'product.updated' });
    await repo.setBlingCompanyId(id, companyId);
    expect((await repo.listUnlinkedCompanies()).find((x) => x.company_id === companyId)).toBeUndefined();
  });

  it('state do OAuth é de uso único', async () => {
    const id = await repo.create({ name: 'Cliente B', demanderEmpresaId: '11', demanderToken: 't' });
    await repo.createOAuthState(id, 'state-1');
    expect(await repo.consumeOAuthState('state-1')).toBe(id);
    expect(await repo.consumeOAuthState('state-1')).toBeUndefined();
  });

  it('eventos repetidos do mesmo produto viram um job só', async () => {
    const id = await repo.create({ name: 'Cliente C', demanderEmpresaId: '12', demanderToken: 't' });
    const ev = { eventId: 'e', event: 'stock.updated', companyId: 'x', data: { produto: { id: 55 } } };
    await enqueueBlingEvent(boss, id, ev);
    await enqueueBlingEvent(boss, id, ev);
    const jobs = await pool.query(`SELECT count(*)::int AS n FROM pgboss.job WHERE name = $1 AND data->>'connectionId' = $2`, [QUEUE_BLING, id]);
    expect(jobs.rows[0].n).toBe(1);
  });
});

function id8() {
  return randomBytes(4).toString('hex');
}
