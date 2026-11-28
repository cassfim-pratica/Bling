/**
 * Limitador simples por intervalo mínimo entre chamadas, por chave (ex.: uma por conexão).
 * Bling: 3 req/s -> 334 ms. Demander: 30 req/min -> 2000 ms.
 *
 * Funciona dentro de um processo. Como os jobs de cada conexão rodam em série
 * (groupConcurrency = 1 no pg-boss), isso basta enquanto houver um worker por conexão.
 */
export class RateLimiter {
  private next = new Map<string, number>();

  constructor(
    private readonly minIntervalMs: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  async acquire(key: string): Promise<void> {
    const now = this.now();
    const slot = Math.max(now, this.next.get(key) ?? 0);
    this.next.set(key, slot + this.minIntervalMs);
    const wait = slot - now;
    if (wait > 0) await this.sleep(wait);
  }
}
