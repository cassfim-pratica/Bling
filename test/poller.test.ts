import { describe, expect, it, vi } from 'vitest';
import { enqueuePollRound, QUEUE_POLL } from '../src/poller.js';

describe('polling', () => {
  it('enfileira uma rodada por conexão com o módulo de pedidos ligado', async () => {
    const send = vi.fn(async () => 'id');
    const repo = { listConnectionsWithModule: vi.fn(async (m: string) => (m === 'pedidos' ? ['c1', 'c2'] : [])) };
    expect(await enqueuePollRound({ send }, repo)).toBe(2);
    expect(send).toHaveBeenCalledWith(QUEUE_POLL, { connectionId: 'c1', module: 'pedidos' }, expect.objectContaining({ group: { id: 'c1' }, singletonKey: 'c1:poll:pedidos' }));
  });
});
