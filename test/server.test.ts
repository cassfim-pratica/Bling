import { describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { buildServer } from '../src/http/server.js';
import type { ConnectionRepo } from '../src/connections/repo.js';

const secret = 'segredo-do-app';
const adminToken = 'token-admin-com-16+';

function setup() {
  const send = vi.fn(async () => 'job-id');
  const repo = {
    findByBlingCompany: vi.fn(async (id: string) => (id === 'emp-1' ? { id: 'conn-1' } : undefined)),
    createOAuthState: vi.fn(async () => {}),
    consumeOAuthState: vi.fn(async (s: string) => (s === 'ok' ? 'conn-1' : undefined)),
    saveBlingTokens: vi.fn(async () => {}),
    create: vi.fn(async () => 'conn-novo'),
    recordUnlinkedCompany: vi.fn(async () => {}),
    listConnections: vi.fn(async () => [{ id: 'conn-1', name: 'Cliente A', active: true, blingCompanyId: null, demanderEmpresaId: '10', blingAuthorized: true, blingTokenExpiresAt: null, errors24h: 0 }]),
    listUnlinkedCompanies: vi.fn(async () => [{ company_id: 'emp-x', last_event: 'stock.updated', first_seen: '', last_seen: '', events: 1 }]),
    listModules: vi.fn(async () => []),
    listAllMappings: vi.fn(async () => ({ deposito_filial: { '100': 'F1' } })),
    deleteMapping: vi.fn(async () => {}),
    setActive: vi.fn(async () => {}),
    updateDemanderCredentials: vi.fn(async () => {}),
    recentLogs: vi.fn(async () => []),
  } as unknown as ConnectionRepo;
  const exchange = vi.fn(async () => ({ access_token: 'a', refresh_token: 'r', expires_at: 1 }));
  const app = buildServer({ repo, boss: { send } as never, blingApp: { clientId: 'id', clientSecret: secret }, adminToken, logLevel: 'silent', exchange });
  return { app, send, repo, exchange };
}

const event = (companyId: string) =>
  JSON.stringify({ eventId: 'ev1', date: '2026-11-28 10:00:00', version: 'v1', event: 'stock.updated', companyId, data: { produto: { id: 7 } } });
const sig = (b: string) => 'sha256=' + createHmac('sha256', secret).update(b).digest('hex');

describe('POST /webhooks/bling', () => {
  it('enfileira o evento da conexão certa, agrupado por conexão', async () => {
    const { app, send } = setup();
    const body = event('emp-1');
    const res = await app.inject({ method: 'POST', url: '/webhooks/bling', payload: body, headers: { 'content-type': 'application/json', 'x-bling-signature-256': sig(body) } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ queued: 1 });
    expect(send).toHaveBeenCalledWith(
      'bling-event',
      { connectionId: 'conn-1', module: 'estoque', key: '7', event: 'stock.updated' },
      expect.objectContaining({ group: { id: 'conn-1' }, singletonKey: 'conn-1:estoque:7' }),
    );
  });

  it('recusa assinatura inválida', async () => {
    const { app, send } = setup();
    const res = await app.inject({ method: 'POST', url: '/webhooks/bling', payload: event('emp-1'), headers: { 'content-type': 'application/json', 'x-bling-signature-256': 'sha256=00' } });
    expect(res.statusCode).toBe(401);
    expect(send).not.toHaveBeenCalled();
  });

  it('ignora conta Bling sem conexão e registra para vínculo no painel', async () => {
    const { app, send, repo } = setup();
    const body = event('desconhecida');
    const res = await app.inject({ method: 'POST', url: '/webhooks/bling', payload: body, headers: { 'content-type': 'application/json', 'x-bling-signature-256': sig(body) } });
    expect(res.statusCode).toBe(202);
    expect(send).not.toHaveBeenCalled();
    expect(repo.recordUnlinkedCompany).toHaveBeenCalledWith('desconhecida', 'stock.updated');
  });
});

describe('painel', () => {
  const auth = { authorization: `Bearer ${adminToken}` };

  it('serve a página sem expor dados e com proteção contra iframe', async () => {
    const { app } = setup();
    const res = await app.inject({ method: 'GET', url: '/painel' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.body).toContain('Integração Bling x Demander');
    expect(res.body).not.toContain(adminToken);
  });

  it('lista clientes e contas aguardando vínculo, só com token', async () => {
    const { app } = setup();
    expect((await app.inject({ method: 'GET', url: '/admin/connections' })).statusCode).toBe(401);
    const res = await app.inject({ method: 'GET', url: '/admin/connections', headers: auth });
    expect(res.json().connections[0].name).toBe('Cliente A');
    expect(res.json().unlinkedCompanies[0].company_id).toBe('emp-x');
  });

  it('detalhe do cliente traz módulos e de-paras; 404 se não existir', async () => {
    const { app } = setup();
    const ok = await app.inject({ method: 'GET', url: '/admin/connections/conn-1', headers: auth });
    expect(ok.json().mappings).toEqual({ deposito_filial: { '100': 'F1' } });
    expect((await app.inject({ method: 'GET', url: '/admin/connections/nao-existe', headers: auth })).statusCode).toBe(404);
  });

  it('pausa cliente, troca credenciais do Demander e remove de-para', async () => {
    const { app, repo } = setup();
    await app.inject({ method: 'PATCH', url: '/admin/connections/conn-1', headers: auth, payload: { active: false, demanderEmpresaId: '11', demanderToken: 'novo' } });
    expect(repo.setActive).toHaveBeenCalledWith('conn-1', false);
    expect(repo.updateDemanderCredentials).toHaveBeenCalledWith('conn-1', '11', 'novo');
    await app.inject({ method: 'DELETE', url: '/admin/connections/conn-1/mappings/deposito_filial/100', headers: auth });
    expect(repo.deleteMapping).toHaveBeenCalledWith('conn-1', 'deposito_filial', '100');
  });

  it('registro aceita filtro de erros', async () => {
    const { app, repo } = setup();
    await app.inject({ method: 'GET', url: '/admin/connections/conn-1/logs?errors=1&limit=20', headers: auth });
    expect(repo.recentLogs).toHaveBeenCalledWith('conn-1', 20, true);
  });
});

describe('OAuth e administração', () => {
  it('callback com state válido troca o código e salva os tokens', async () => {
    const { app, repo, exchange } = setup();
    const res = await app.inject({ method: 'GET', url: '/oauth/bling/callback?code=abc&state=ok' });
    expect(res.statusCode).toBe(200);
    expect(exchange).toHaveBeenCalled();
    expect(repo.saveBlingTokens).toHaveBeenCalledWith('conn-1', expect.objectContaining({ access_token: 'a' }));
  });

  it('callback com state inválido é recusado', async () => {
    const { app, exchange } = setup();
    const res = await app.inject({ method: 'GET', url: '/oauth/bling/callback?code=abc&state=forjado' });
    expect(res.statusCode).toBe(400);
    expect(exchange).not.toHaveBeenCalled();
  });

  it('rotas de admin exigem token', async () => {
    const { app } = setup();
    const payload = { name: 'Cliente A', demanderEmpresaId: '10', demanderToken: 't' };
    const semToken = await app.inject({ method: 'POST', url: '/admin/connections', payload });
    expect(semToken.statusCode).toBe(401);
    const comToken = await app.inject({ method: 'POST', url: '/admin/connections', payload, headers: { authorization: `Bearer ${adminToken}` } });
    expect(comToken.statusCode).toBe(201);
    expect(comToken.json()).toEqual({ id: 'conn-novo' });
  });

  it('carga inicial ordena produto antes de preço e estoque', async () => {
    const { app, send } = setup();
    const res = await app.inject({ method: 'POST', url: '/admin/connections/conn-1/initial-load', payload: { modules: ['estoque', 'produtos'] }, headers: { authorization: `Bearer ${adminToken}` } });
    expect(res.statusCode).toBe(202);
    expect(send).toHaveBeenCalledWith('initial-load', { connectionId: 'conn-1', modules: ['produtos', 'estoque'], pagina: 1 });
  });

  it('carga inicial sem módulos dispara catálogo e clientes em cargas separadas', async () => {
    const { app, send } = setup();
    const res = await app.inject({ method: 'POST', url: '/admin/connections/conn-1/initial-load', payload: {}, headers: { authorization: `Bearer ${adminToken}` } });
    expect(res.statusCode).toBe(202);
    expect(send).toHaveBeenCalledWith('initial-load', { connectionId: 'conn-1', modules: ['produtos', 'precos', 'estoque'], pagina: 1 });
    expect(send).toHaveBeenCalledWith('initial-load', { connectionId: 'conn-1', modules: ['clientes'], pagina: 1 });
  });

  it('carga inicial recusa módulo desconhecido', async () => {
    const { app } = setup();
    const res = await app.inject({ method: 'POST', url: '/admin/connections/conn-1/initial-load', payload: { modules: ['pedidos'] }, headers: { authorization: `Bearer ${adminToken}` } });
    expect(res.statusCode).toBe(400);
  });

  it('gera link de autorização do Bling com state', async () => {
    const { app } = setup();
    const res = await app.inject({ method: 'GET', url: '/admin/connections/conn-1/bling/authorize', headers: { authorization: `Bearer ${adminToken}` } });
    const url = new URL(res.json().url);
    expect(url.searchParams.get('client_id')).toBe('id');
    expect(url.searchParams.get('state')).toMatch(/^[0-9a-f]{48}$/);
  });
});
