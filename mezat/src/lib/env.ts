import { z } from 'zod';

const bool = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  APP_URL: z.string().url().default('http://localhost:3000'),
  DATABASE_URL: z.string().min(1),
  AUTH_SECRET: z.string().min(32),
  /** 32 baytlık anahtar, base64 (openssl rand -base64 32) */
  FIELD_ENCRYPTION_KEY: z.string().min(40),
  HASH_KEY: z.string().min(32),
  CRON_SECRET: z.string().min(24),

  REALTIME_JWT_SECRET: z.string().min(32),
  REALTIME_JWT_ISSUER: z.string().default('bitpazari-web'),
  REALTIME_JWT_AUDIENCE: z.string().default('bitpazari-realtime'),

  PAYMENT_PROVIDER: z.enum(['mock', 'iyzico']).default('mock'),
  IYZICO_API_KEY: z.string().optional(),
  IYZICO_SECRET_KEY: z.string().optional(),
  IYZICO_BASE_URL: z.string().default('https://sandbox-api.iyzipay.com'),

  EINVOICE_PROVIDER: z.enum(['mock']).default('mock'),
  SHIPPING_WEBHOOK_SECRET: z.string().min(16).default('dev-shipping-secret-change-me'),

  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_DIR: z.string().default('./.storage'),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().default('auto'),
  S3_ENDPOINT: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),

  /** Virgülle ayrılmış IP listesi; doluysa /admin yalnızca bu IP'lerden açılır. */
  ADMIN_ALLOWED_IPS: z.string().default(''),
  TRUST_PROXY: bool,
});

export type Env = z.infer<typeof schema>;
let cached: Env | null = null;

/** Tembel doğrulama: `next build` sırasında env olmadan da derlenebilsin. */
export function env(): Env {
  if (!cached) {
    const r = schema.safeParse(process.env);
    if (!r.success) {
      throw new Error('Geçersiz ortam değişkenleri: ' + JSON.stringify(r.error.flatten().fieldErrors));
    }
    cached = r.data;
  }
  return cached;
}
