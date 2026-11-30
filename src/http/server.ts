import { randomBytes, timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { PgBoss } from 'pg-boss';
import { authorizeUrl, exchangeCode, type BlingApp } from '../bling/oauth.js';
import { blingEventSchema, verifyBlingSignature } from '../bling/webhook.js';
import type { ConnectionRepo } from '../connections/repo.js';
import { enqueueBlingEvent } from '../queue.js';
import { PAINEL_HTML } from './painel.js';
import { INITIAL_LOAD_EVENTS, QUEUE_INITIAL_LOAD, type InitialLoadJob } from '../initialLoad.js';

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: string;
  }
}

export interface ServerDeps {
  repo: ConnectionRepo;
  boss: Pick<PgBoss, 'send'>;
  blingApp: BlingApp;
  adminToken: string;
  logLevel?: string;
  /** permite trocar a troca de código OAuth nos testes */
  exchange?: typeof exchangeCode;
}

const directionSchema = z.enum(['bling_to_demander', 'demander_to_bling', 'both']);

export function buildServer(deps: ServerDeps): FastifyInstance {
  const app = Fastify({ logger: { level: deps.logLevel ?? 'info' } });
  const exchange = deps.exchange ?? exchangeCode;

  // Guarda o corpo bruto: a assinatura do webhook é calculada sobre ele.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    req.rawBody = body as string;
    try {
      done(null, body ? JSON.parse(body as string) : {});
    } catch (err) {
      (err as { statusCode?: number }).statusCode = 400;
      done(err as Error, undefined);
    }
  });

  const requireAdmin = async (req: FastifyRequest) => {
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const a = Buffer.from(token);
    const b = Buffer.from(deps.adminToken);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw Object.assign(new Error('Não autorizado'), { statusCode: 401 });
    }
  };

  app.get('/health', async () => ({ ok: true }));

  // ---- Webhooks do Bling ----
  app.post('/webhooks/bling', async (req, reply) => {
    const signature = req.headers['x-bling-signature-256'];
    if (!verifyBlingSignature(req.rawBody ?? '', typeof signature === 'string' ? signature : undefined, deps.blingApp.clientSecret)) {
      return reply.code(401).send({ error: 'assinatura inválida' });
    }
    const parsed = blingEventSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'payload inválido' });

    const connection = await deps.repo.findByBlingCompany(parsed.data.companyId);
    if (!connection) {
      req.log.warn({ companyId: parsed.data.companyId, event: parsed.data.event }, 'webhook de conta Bling sem conexão cadastrada');
      await deps.repo.recordUnlinkedCompany(parsed.data.companyId, parsed.data.event);
      return reply.code(202).send({ ignored: true });
    }
    const queued = await enqueueBlingEvent(deps.boss, connection.id, parsed.data);
    return reply.code(200).send({ queued });
  });

  // ---- OAuth do Bling (cada cliente autoriza a própria conta) ----
  app.get('/admin/connections/:id/bling/authorize', { preHandler: requireAdmin }, async (req) => {
    const { id } = req.params as { id: string };
    const state = randomBytes(24).toString('hex');
    await deps.repo.createOAuthState(id, state);
    return { url: authorizeUrl(deps.blingApp, state) };
  });

  app.get('/oauth/bling/callback', async (req, reply) => {
    const q = z.object({ code: z.string().min(1), state: z.string().min(1) }).safeParse(req.query);
    if (!q.success) return reply.code(400).send('Parâmetros ausentes');
    const connectionId = await deps.repo.consumeOAuthState(q.data.state);
    if (!connectionId) return reply.code(400).send('Link de autorização inválido ou expirado. Gere um novo.');
    const tokens = await exchange(deps.blingApp, q.data.code);
    await deps.repo.saveBlingTokens(connectionId, tokens);
    return reply.type('text/plain; charset=utf-8').send('Bling autorizado com sucesso. Pode fechar esta janela.');
  });

  // ---- Administração de conexões ----
  app.post('/admin/connections', { preHandler: requireAdmin }, async (req, reply) => {
    const body = z
      .object({
        name: z.string().min(1),
        demanderEmpresaId: z.string().min(1),
        demanderToken: z.string().min(1),
        blingCompanyId: z.string().optional(),
      })
      .parse(req.body);
    const id = await deps.repo.create(body);
    return reply.code(201).send({ id });
  });

  app.put('/admin/connections/:id/bling-company', { preHandler: requireAdmin }, async (req) => {
    const { id } = req.params as { id: string };
    const body = z.object({ companyId: z.string().min(1) }).parse(req.body);
    await deps.repo.setBlingCompanyId(id, body.companyId);
    return { ok: true };
  });

  app.put('/admin/connections/:id/modules/:module', { preHandler: requireAdmin }, async (req) => {
    const { id, module } = req.params as { id: string; module: string };
    const body = z
      .object({ direction: directionSchema, enabled: z.boolean().default(true), settings: z.record(z.string(), z.unknown()).default({}) })
      .parse(req.body);
    await deps.repo.setModule(id, module, body.direction, body.enabled, body.settings);
    return { ok: true };
  });

  app.put('/admin/connections/:id/mappings/:kind', { preHandler: requireAdmin }, async (req) => {
    const { id, kind } = req.params as { id: string; kind: string };
    const body = z.record(z.string(), z.string()).parse(req.body);
    for (const [source, target] of Object.entries(body)) await deps.repo.setMapping(id, kind, source, target);
    return { ok: true, count: Object.keys(body).length };
  });

  // Carga inicial: envia ao Demander todos os produtos do Bling (e seus preços e estoques).
  app.post('/admin/connections/:id/initial-load', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({ modules: z.array(z.enum(Object.keys(INITIAL_LOAD_EVENTS) as [string, ...string[]])).min(1).default(['produtos', 'precos', 'estoque', 'clientes']) })
      .parse(req.body ?? {});
    // Produto sempre antes de preço e estoque.
    const order = Object.keys(INITIAL_LOAD_EVENTS);
    const modules = [...new Set(body.modules)].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    // Clientes percorrem a lista de contatos do Bling; os outros, a de produtos: viram duas cargas separadas.
    const cargas = [modules.filter((m) => m !== 'clientes'), modules.filter((m) => m === 'clientes')].filter((c) => c.length);
    for (const carga of cargas) {
      await deps.boss.send(QUEUE_INITIAL_LOAD, { connectionId: id, modules: carga, pagina: 1 } satisfies InitialLoadJob);
    }
    return reply.code(202).send({ started: true, modules });
  });

  // ---- Painel de administração (página única; os dados vêm das rotas /admin, que exigem o token) ----
  app.get('/', async (_req, reply) => reply.redirect('/painel'));
  app.get('/painel', async (_req, reply) =>
    reply
      .header('Content-Security-Policy', "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'")
      .header('X-Frame-Options', 'DENY')
      .type('text/html; charset=utf-8')
      .send(PAINEL_HTML),
  );

  app.get('/admin/connections', { preHandler: requireAdmin }, async () => ({
    connections: await deps.repo.listConnections(),
    unlinkedCompanies: await deps.repo.listUnlinkedCompanies(),
  }));

  app.get('/admin/connections/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const summary = (await deps.repo.listConnections()).find((c) => c.id === id);
    if (!summary) return reply.code(404).send({ error: 'conexão não encontrada' });
    return {
      connection: summary,
      modules: await deps.repo.listModules(id),
      mappings: await deps.repo.listAllMappings(id),
    };
  });

  app.patch('/admin/connections/:id', { preHandler: requireAdmin }, async (req) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({ active: z.boolean().optional(), demanderEmpresaId: z.string().min(1).optional(), demanderToken: z.string().min(1).optional() })
      .parse(req.body);
    if (body.active !== undefined) await deps.repo.setActive(id, body.active);
    if (body.demanderEmpresaId) await deps.repo.updateDemanderCredentials(id, body.demanderEmpresaId, body.demanderToken);
    return { ok: true };
  });

  app.delete('/admin/connections/:id/mappings/:kind/:source', { preHandler: requireAdmin }, async (req) => {
    const { id, kind, source } = req.params as { id: string; kind: string; source: string };
    await deps.repo.deleteMapping(id, kind, source);
    return { ok: true };
  });

  app.get('/admin/connections/:id/logs', { preHandler: requireAdmin }, async (req) => {
    const { id } = req.params as { id: string };
    const q = z.object({ limit: z.coerce.number().int().default(50), errors: z.enum(['0', '1']).default('0') }).parse(req.query);
    return { logs: await deps.repo.recentLogs(id, q.limit, q.errors === '1') };
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'dados inválidos', issues: err.issues });
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply.code(status).send({ error: status >= 500 ? 'erro interno' : err.message });
  });

  return app;
}
