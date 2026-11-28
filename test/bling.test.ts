import { describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { verifyBlingSignature } from '../src/bling/webhook.js';
import { BlingClient, type TokenStore } from '../src/bling/client.js';
import { RateLimiter } from '../src/lib/rateLimiter.js';
import type { BlingTokens } from '../src/connections/repo.js';

const secret = 'segredo-do-app';
const sign = (body: string) => 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');

describe('verifyBlingSignature', () => {
  const body = '{"event":"stock.updated"}';
  it('aceita assinatura correta', () => expect(verifyBlingSignature(body, sign(body), secret)).toBe(true));
  it('recusa corpo alterado', () => expect(verifyBlingSignature(body + ' ', sign(body), secret)).toBe(false));
  it('recusa sem header', () => expect(verifyBlingSignature(body, undefined, secret)).toBe(false));
  it('recusa lixo', () => expect(verifyBlingSignature(body, 'sha256=zz', secret)).toBe(false));
});

describe('BlingClient', () => {
  const app = { clientId: 'id', clientSecret: 'sec' };
  const noLimit = new RateLimiter(0);

  function store(tokens: BlingTokens): TokenStore & { saved: BlingTokens[] } {
    let current = tokens;
    const saved: BlingTokens[] = [];
    return {
      saved,
      getBlingTokens: async () => current,
      saveBlingTokens: async (_id, t) => { current = t; saved.push(t); },
    };
  }

  it('renova o token quando está para expirar e salva o novo', async () => {
    const s = store({ access_token: 'velho', refresh_token: 'r1', expires_at: Date.now() + 10_000 });
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes('/oauth/token')) {
        expect(String(init?.body)).toContain('grant_type=refresh_token');
        return new Response(JSON.stringify({ access_token: 'novo', refresh_token: 'r2', expires_in: 21600 }));
      }
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer novo');
      return new Response(JSON.stringify({ data: { id: 1, codigo: 'SKU1', nome: 'X' } }));
    });
    const client = new BlingClient('c1', app, s, { fetchImpl: fetchImpl as typeof fetch, limiter: noLimit });
    const p = await client.getProduto(1);
    expect(p.codigo).toBe('SKU1');
    expect(s.saved[0]?.refresh_token).toBe('r2');
  });

  it('em 401 renova uma vez e repete a chamada', async () => {
    const s = store({ access_token: 'a1', refresh_token: 'r1', expires_at: Date.now() + 3_600_000 });
    let apiCalls = 0;
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('/oauth/token')) {
        return new Response(JSON.stringify({ access_token: 'a2', refresh_token: 'r2', expires_in: 21600 }));
      }
      apiCalls++;
      return apiCalls === 1 ? new Response('expirado', { status: 401 }) : new Response(JSON.stringify({ data: [] }));
    });
    const client = new BlingClient('c1', app, s, { fetchImpl: fetchImpl as typeof fetch, limiter: noLimit });
    await expect(client.getSaldos([1])).resolves.toEqual([]);
    expect(apiCalls).toBe(2);
  });
});
