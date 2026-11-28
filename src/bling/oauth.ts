import { requestJson } from '../lib/http.js';
import type { BlingTokens } from '../connections/repo.js';

// Endereços da API v3 do Bling. Confirmar em developer.bling.com.br ao cadastrar o aplicativo.
export const BLING_AUTHORIZE_URL = 'https://www.bling.com.br/Api/v3/oauth/authorize';
export const BLING_TOKEN_URL = 'https://api.bling.com.br/Api/v3/oauth/token';

export interface BlingApp {
  clientId: string;
  clientSecret: string;
}

export function authorizeUrl(app: BlingApp, state: string): string {
  const u = new URL(BLING_AUTHORIZE_URL);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', app.clientId);
  u.searchParams.set('state', state);
  return u.toString();
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

async function tokenRequest(app: BlingApp, params: Record<string, string>, fetchImpl?: typeof fetch): Promise<BlingTokens> {
  const basic = Buffer.from(`${app.clientId}:${app.clientSecret}`).toString('base64');
  const res = await requestJson<TokenResponse>(BLING_TOKEN_URL, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
    retries: 2,
    fetchImpl,
  });
  return {
    access_token: res.access_token,
    refresh_token: res.refresh_token,
    expires_at: Date.now() + res.expires_in * 1000,
  };
}

export function exchangeCode(app: BlingApp, code: string, fetchImpl?: typeof fetch): Promise<BlingTokens> {
  return tokenRequest(app, { grant_type: 'authorization_code', code }, fetchImpl);
}

export function refreshTokens(app: BlingApp, refreshToken: string, fetchImpl?: typeof fetch): Promise<BlingTokens> {
  return tokenRequest(app, { grant_type: 'refresh_token', refresh_token: refreshToken }, fetchImpl);
}
