import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { deriveEncryptionKey } from '../src/config.js';
import { decrypt, encrypt } from '../src/lib/crypto.js';

describe('deriveEncryptionKey', () => {
  it('mantém uma chave base64 de 32 bytes', () => {
    const k = randomBytes(32).toString('base64');
    expect(deriveEncryptionKey(k)).toBe(k);
  });
  it('deriva sempre a mesma chave da mesma frase, e a chave funciona', () => {
    const a = deriveEncryptionKey('minha frase secreta bem comprida 2026');
    expect(a).toBe(deriveEncryptionKey('minha frase secreta bem comprida 2026'));
    expect(Buffer.from(a, 'base64')).toHaveLength(32);
    expect(decrypt(encrypt('x', a), a)).toBe('x');
    expect(a).not.toBe(deriveEncryptionKey('outra frase secreta bem comprida 2026'));
  });
});
