import { createHash } from 'node:crypto';

/** Realtime servisindeki maskName ile aynı biçim (aynı MASK_SALT ile aynı etiket). */
export function maskName(name: string | null | undefined, userId: string): string {
  const n = (name ?? 'Kullanıcı').trim() || 'Kullanıcı';
  const tag = createHash('sha256').update(userId + (process.env.MASK_SALT ?? '')).digest('hex').slice(0, 2);
  return `${n.charAt(0).toLocaleUpperCase('tr')}***${n.length > 1 ? n.slice(-1) : ''} #${tag}`;
}
