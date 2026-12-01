import { beforeAll, describe, expect, it } from 'vitest';

beforeAll(() => {
  process.env.DATABASE_URL = 'postgresql://x';
  process.env.AUTH_SECRET = 'a'.repeat(40);
  process.env.FIELD_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  process.env.HASH_KEY = 'h'.repeat(40);
  process.env.CRON_SECRET = 'c'.repeat(30);
  process.env.REALTIME_JWT_SECRET = 'r'.repeat(40);
});

describe('crypto', () => {
  it('AES-256-GCM gidiş-dönüş ve her seferinde farklı çıktı', async () => {
    const { encrypt, decrypt } = await import('./crypto');
    const a = encrypt('10000000146'); const b = encrypt('10000000146');
    expect(a).not.toBe(b);
    expect(decrypt(a)).toBe('10000000146');
  });
  it('kurcalanmış şifreli veri reddedilir', async () => {
    const { encrypt, decrypt } = await import('./crypto');
    const parts = encrypt('gizli').split('.');
    parts[3] = Buffer.from('baska').toString('base64url');
    expect(() => decrypt(parts.join('.'))).toThrow();
  });
  it('HMAC deterministik, farklı girdide farklı', async () => {
    const { hmac } = await import('./crypto');
    expect(hmac('x')).toBe(hmac('x')); expect(hmac('x')).not.toBe(hmac('y'));
  });
});
