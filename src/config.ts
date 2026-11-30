import { scryptSync } from 'node:crypto';
import { z } from 'zod';

/**
 * Aceita uma chave de 32 bytes em base64 ou uma frase longa (20+ caracteres), da qual deriva a chave.
 * A frase precisa ser sempre a mesma: trocar a frase impede de ler as credenciais já guardadas.
 */
export function deriveEncryptionKey(value: string): string {
  const raw = Buffer.from(value, 'base64');
  if (/^[A-Za-z0-9+/]{43}=$/.test(value) && raw.length === 32) return value;
  return scryptSync(value, 'integracao-bling-demander', 32).toString('base64');
}

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().default(3000),
  PUBLIC_BASE_URL: z.string().url(),
  ENCRYPTION_KEY: z
    .string()
    .min(20, 'ENCRYPTION_KEY deve ter pelo menos 20 caracteres (pode ser uma frase longa)')
    .transform(deriveEncryptionKey),
  BLING_CLIENT_ID: z.string().min(1),
  BLING_CLIENT_SECRET: z.string().min(1),
  ADMIN_TOKEN: z.string().min(16, 'ADMIN_TOKEN deve ter pelo menos 16 caracteres'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export type Config = z.infer<typeof schema>;

let cached: Config | undefined;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (cached) return cached;
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Configuração inválida:\n${issues}`);
  }
  cached = parsed.data;
  return cached;
}
