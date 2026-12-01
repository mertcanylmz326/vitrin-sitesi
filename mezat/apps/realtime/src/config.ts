import 'dotenv/config';
import { z } from 'zod';

const bool = (def: 'true' | 'false') =>
  z.enum(['true', 'false']).default(def).transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(4001),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),

  REALTIME_JWT_SECRET: z.string().min(32),
  REALTIME_JWT_ISSUER: z.string().default('bitpazari-web'),
  REALTIME_JWT_AUDIENCE: z.string().default('bitpazari-realtime'),
  ALLOWED_ORIGINS: z.string().transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean)),
  TRUST_PROXY: bool('false'),
  MASK_SALT: z.string().min(16),

  REQUIRE_VERIFIED_BIDDERS: bool('true'),
  MAX_BID_AMOUNT: z.coerce.number().default(10_000_000),
  FAT_FINGER_MULTIPLIER: z.coerce.number().default(10),

  MAX_PAYMENT_DEFAULTS: z.coerce.number().default(2),
  BID_BAN_DAYS: z.coerce.number().default(30),
  SWEEP_INTERVAL_MS: z.coerce.number().default(3000),
});

export const config = schema.parse(process.env);
