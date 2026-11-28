import { describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { decrypt, encrypt } from '../src/lib/crypto.js';
import { hashPayload } from '../src/lib/hash.js';
import { RateLimiter } from '../src/lib/rateLimiter.js';
import { HttpError, requestJson } from '../src/lib/http.js';
import { demanderDateTime } from '../src/lib/dates.js';

describe('crypto', () => {
  it('criptografa e descriptografa', () => {
    const key = randomBytes(32).toString('base64');
    const enc = encrypt('segredo', key);
    expect(enc).not.toContain('segredo');
    expect(decrypt(enc, key)).toBe('segredo');
  });

  it('falha com chave errada', () => {
    const enc = encrypt('segredo', randomBytes(32).toString('base64'));
    expect(() => decrypt(enc, randomBytes(32).toString('base64'))).toThrow();
  });
});

describe('hashPayload', () => {
  it('não depende da ordem das chaves', () => {
    expect(hashPayload({ a: 1, b: { c: 2, d: 3 } })).toBe(hashPayload({ b: { d: 3, c: 2 }, a: 1 }));
  });
  it('muda quando o valor muda', () => {
    expect(hashPayload({ saldo: 1 })).not.toBe(hashPayload({ saldo: 2 }));
  });
});

describe('RateLimiter', () => {
  it('espaça chamadas da mesma chave e não das outras', async () => {
    let now = 1000;
    const waits: number[] = [];
    const limiter = new RateLimiter(2000, () => now, async (ms) => { waits.push(ms); });
    await limiter.acquire('a');
    await limiter.acquire('a');
    await limiter.acquire('a');
    await limiter.acquire('b');
    expect(waits).toEqual([2000, 4000]);
  });
});

describe('requestJson', () => {
  it('refaz em 429 respeitando Retry-After e devolve o JSON', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response('limite', { status: 429, headers: { 'retry-after': '3' } }))
      .mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }));
    const sleep = vi.fn(async () => {});
    await expect(requestJson('https://x.test', { fetchImpl, sleep })).resolves.toEqual({ ok: true });
    expect(sleep).toHaveBeenCalledWith(3000);
  });

  it('não refaz em 400', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('ruim', { status: 400 }));
    await expect(requestJson('https://x.test', { fetchImpl })).rejects.toBeInstanceOf(HttpError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('demanderDateTime', () => {
  it('formata no fuso de São Paulo', () => {
    expect(demanderDateTime(new Date('2026-11-28T03:04:05Z'))).toBe('2026-11-28 00:04:05');
  });
});
