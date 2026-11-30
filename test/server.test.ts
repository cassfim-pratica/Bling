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

  it('ignora conta Bling sem conexão', async () => {
    const { app, send } = setup();
    const body = event('desconhecida');
    const res = await app.inject({ method: 'POST', url: '/webhooks/bling', payload: body, headers: { 'content-type': 'application/json', 'x-bling-signature-256': sig(body) } });
    expect(res.statusCode).toBe(202);
    expect(send).not.toHaveBeenCalled();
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
