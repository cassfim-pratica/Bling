import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/**
 * Valida a assinatura HMAC-SHA256 do webhook do Bling.
 * O Bling envia o header X-Bling-Signature-256 no formato "sha256=<hex>",
 * calculado sobre o corpo bruto com o client secret do aplicativo.
 * (Confirmar o nome do header na documentação oficial ao configurar.)
 */
export function verifyBlingSignature(rawBody: string, header: string | undefined, clientSecret: string): boolean {
  if (!header) return false;
  const received = header.startsWith('sha256=') ? header.slice(7) : header;
  const expected = createHmac('sha256', clientSecret).update(rawBody, 'utf8').digest('hex');
  const a = Buffer.from(received, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export const blingEventSchema = z.object({
  eventId: z.string(),
  date: z.string().optional(),
  version: z.string().optional(),
  /** ex.: "stock.updated", "product.updated", "order.updated" */
  event: z.string(),
  companyId: z.string(),
  data: z.record(z.string(), z.unknown()),
});

export type BlingEvent = z.infer<typeof blingEventSchema>;
