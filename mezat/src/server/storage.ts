import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { sha256 } from '@/lib/crypto';
import { env } from '@/lib/env';

export type UploadPurpose = 'seller-docs' | 'product' | 'dispute';

const RULES: Record<UploadPurpose, { mimes: string[]; maxBytes: number }> = {
  'seller-docs': { mimes: ['application/pdf', 'image/jpeg', 'image/png'], maxBytes: 8 * 1024 * 1024 },
  product: { mimes: ['image/jpeg', 'image/png', 'image/webp'], maxBytes: 6 * 1024 * 1024 },
  dispute: { mimes: ['application/pdf', 'image/jpeg', 'image/png'], maxBytes: 8 * 1024 * 1024 },
};
const EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** Dosya içeriğinden (magic bytes) gerçek türü bulur; istemcinin bildirdiği Content-Type'a güvenilmez. */
export function sniffMime(b: Buffer): string | null {
  if (b.length > 4 && b.subarray(0, 4).toString('latin1') === '%PDF') return 'application/pdf';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

let s3: S3Client | null = null;
const client = () => (s3 ??= new S3Client({
  region: env().S3_REGION, endpoint: env().S3_ENDPOINT, forcePathStyle: !!env().S3_ENDPOINT,
  credentials: env().S3_ACCESS_KEY_ID && env().S3_SECRET_ACCESS_KEY ? { accessKeyId: env().S3_ACCESS_KEY_ID!, secretAccessKey: env().S3_SECRET_ACCESS_KEY! } : undefined,
}));

const safeKey = (key: string) => {
  const norm = path.posix.normalize(key);
  if (norm.startsWith('..') || norm.startsWith('/') || norm.includes('\0')) throw new Error('Geçersiz dosya anahtarı');
  return norm;
};

export async function storeBuffer(key: string, body: Buffer, mime: string): Promise<void> {
  if (env().STORAGE_DRIVER === 's3') {
    await client().send(new PutObjectCommand({ Bucket: env().S3_BUCKET!, Key: key, Body: body, ContentType: mime }));
    return;
  }
  const file = path.join(env().STORAGE_LOCAL_DIR, safeKey(key));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, body);
}

export async function readStored(key: string): Promise<Buffer> {
  if (env().STORAGE_DRIVER === 's3') {
    const r = await client().send(new GetObjectCommand({ Bucket: env().S3_BUCKET!, Key: safeKey(key) }));
    return Buffer.from(await r.Body!.transformToByteArray());
  }
  return readFile(path.join(env().STORAGE_LOCAL_DIR, safeKey(key)));
}

export interface SavedFile { key: string; fileName: string; mimeType: string; sizeBytes: number; checksum: string }

export async function saveUpload(file: File, purpose: UploadPurpose): Promise<SavedFile> {
  const rule = RULES[purpose];
  if (file.size === 0) throw new Error('Dosya boş.');
  if (file.size > rule.maxBytes) throw new Error(`Dosya en fazla ${rule.maxBytes / 1024 / 1024} MB olabilir.`);
  const buf = Buffer.from(await file.arrayBuffer());
  const mime = sniffMime(buf);
  if (!mime || !rule.mimes.includes(mime)) throw new Error('Desteklenmeyen dosya türü.');
  const key = `${purpose}/${randomUUID()}.${EXT[mime]}`;
  await storeBuffer(key, buf, mime);
  return { key, fileName: file.name.replace(/[^\w.\- ]+/g, '_').slice(0, 120), mimeType: mime, sizeBytes: buf.length, checksum: sha256(buf) };
}
