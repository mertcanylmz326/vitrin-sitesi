import { prisma } from '@/lib/db';
import { hmac, randomDigits } from '@/lib/crypto';
import { sendEmail, sendSms } from './messaging';

type Channel = 'EMAIL' | 'SMS';
const TTL_MIN = 10;
const MAX_ATTEMPTS = 5;
const MAX_SENDS = 3; // TTL penceresinde

export async function issueOtp(userId: string, channel: Channel): Promise<{ ok: boolean; message?: string }> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, phone: true } });
  if (!user) return { ok: false, message: 'Kullanıcı bulunamadı.' };
  const target = channel === 'EMAIL' ? user.email : user.phone;
  if (!target) return { ok: false, message: 'Doğrulanacak bilgi bulunamadı.' };

  const recent = await prisma.verificationCode.count({ where: { userId, channel, createdAt: { gte: new Date(Date.now() - TTL_MIN * 60_000) } } });
  if (recent >= MAX_SENDS) return { ok: false, message: 'Çok fazla kod istediniz. Birkaç dakika sonra tekrar deneyin.' };

  const code = randomDigits(6);
  await prisma.verificationCode.updateMany({ where: { userId, channel, usedAt: null }, data: { usedAt: new Date() } }); // eskiler geçersiz
  await prisma.verificationCode.create({
    data: { userId, channel, target, codeHash: hmac(`${userId}|${channel}|${target}|${code}`), expiresAt: new Date(Date.now() + TTL_MIN * 60_000) },
  });
  if (channel === 'EMAIL') await sendEmail(target, 'Bit Pazarı doğrulama kodu', `Doğrulama kodunuz: ${code}\nKod ${TTL_MIN} dakika geçerlidir. Bu kodu kimseyle paylaşmayın.`);
  else await sendSms(target, `Bit Pazarı doğrulama kodunuz: ${code}`);
  return { ok: true };
}

export async function verifyOtp(userId: string, channel: Channel, code: string): Promise<{ ok: boolean; message?: string }> {
  const row = await prisma.verificationCode.findFirst({
    where: { userId, channel, usedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
  if (!row) return { ok: false, message: 'Kodun süresi dolmuş veya kod istenmemiş. Yeni kod isteyin.' };
  if (row.attempts >= MAX_ATTEMPTS) return { ok: false, message: 'Çok fazla hatalı deneme. Yeni kod isteyin.' };

  const good = row.codeHash === hmac(`${userId}|${channel}|${row.target}|${code}`);
  if (!good) {
    await prisma.verificationCode.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
    return { ok: false, message: 'Kod hatalı.' };
  }
  await prisma.$transaction(async (tx) => {
    await tx.verificationCode.update({ where: { id: row.id }, data: { usedAt: new Date() } });
    if (channel === 'EMAIL') {
      await tx.user.update({ where: { id: userId }, data: { emailVerified: new Date() } });
      await tx.user.updateMany({ where: { id: userId, status: 'PENDING_VERIFICATION' }, data: { status: 'ACTIVE' } });
    } else {
      await tx.user.update({ where: { id: userId }, data: { phoneVerifiedAt: new Date() } });
    }
  });
  return { ok: true };
}
