import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const KEY_LENGTH = 32;
const KEY_SALT = 'signkeeper-credential-vault-v1';

/**
 * AES-256-GCM symmetric credential vault for cloud API keys.
 * Uses ENCRYPTION_KEY env var if provided, otherwise generates and persists
 * a random master key in DATA_DIR/.master.key with 0600 permissions.
 */
export class CryptoVault {
  private readonly key: Buffer;
  public readonly source: 'env' | 'file' | 'ephemeral';

  constructor(options: { envKey?: string; dataDir?: string } = {}) {
    if (options.envKey && options.envKey.length > 0) {
      this.key = crypto.scryptSync(options.envKey, KEY_SALT, KEY_LENGTH);
      this.source = 'env';
      return;
    }

    if (options.dataDir) {
      fs.mkdirSync(options.dataDir, { recursive: true });
      const keyFile = path.join(options.dataDir, '.master.key');
      let rawSecret: string;

      if (fs.existsSync(keyFile)) {
        rawSecret = fs.readFileSync(keyFile, 'utf8').trim();
      } else {
        rawSecret = crypto.randomBytes(32).toString('hex');
        fs.writeFileSync(keyFile, `${rawSecret}\n`, { mode: 0o600 });
      }

      this.key = crypto.scryptSync(rawSecret, KEY_SALT, KEY_LENGTH);
      this.source = 'file';
      return;
    }

    // Ephemeral key (used in isolated in-memory tests)
    this.key = crypto.randomBytes(KEY_LENGTH);
    this.source = 'ephemeral';
  }

  encrypt(plaintext: string): string {
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `v1:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
  }

  decrypt(payload: string): string {
    const parts = payload.split(':');
    if (parts.length !== 4 || parts[0] !== 'v1') {
      throw new Error('Invalid encrypted payload format');
    }
    const iv = Buffer.from(parts[1], 'base64');
    const authTag = Buffer.from(parts[2], 'base64');
    const ciphertext = Buffer.from(parts[3], 'base64');

    const decipher = crypto.createDecipheriv(ALGORITHM, this.key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  }
}

export function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 2)}****${trimmed.slice(-2)}`;
  }
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

export function maskPhone(phone: string): string {
  const digits = phone.trim();
  if (digits.length < 7) return digits;
  return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
}
