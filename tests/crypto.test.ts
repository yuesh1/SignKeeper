import { describe, expect, it } from 'vitest';
import { CryptoVault, maskPhone, maskSecret } from '../src/services/crypto.js';

describe('CryptoVault & masking', () => {
  it('encrypts and decrypts secrets with unique IVs', () => {
    const vault = new CryptoVault({ envKey: 'unit-test-master-key-123456' });
    const secret = 'LTAI5tSecretValue1234567890';

    const c1 = vault.encrypt(secret);
    const c2 = vault.encrypt(secret);

    expect(c1).not.toBe(secret);
    expect(c1).not.toBe(c2);
    expect(vault.decrypt(c1)).toBe(secret);
    expect(vault.decrypt(c2)).toBe(secret);
  });

  it('rejects tampered ciphertext', () => {
    const vault = new CryptoVault({ envKey: 'unit-test-master-key-123456' });
    const encrypted = vault.encrypt('sensitive-secret');
    const parts = encrypted.split(':');
    parts[3] = Buffer.from('tampered').toString('base64');

    expect(() => vault.decrypt(parts.join(':'))).toThrow();
  });

  it('masks secrets and phone numbers cleanly', () => {
    expect(maskSecret('LTAI5tABCDEF9876')).toBe('LTAI****9876');
    expect(maskSecret('short')).toBe('sh****rt');
    expect(maskPhone('13800138000')).toBe('138****8000');
  });
});
