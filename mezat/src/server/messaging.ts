import nodemailer from 'nodemailer';
import { prisma } from '@/lib/db';

/**
 * E-posta: SMTP_URL doluysa SMTP, değilse konsola yazar (geliştirme).
 * SMS: SMS_WEBHOOK_URL doluysa JSON POST {to, text} (Netgsm/İleti Merkezi vb. için küçük bir aktarıcı yazılır), değilse konsol.
 */
let transporter: nodemailer.Transporter | null = null;

export async function sendEmail(to: string, subject: string, text: string): Promise<void> {
  const url = process.env.SMTP_URL;
  if (!url) {
    console.info(`[email:dev] -> ${to} | ${subject}\n${text}`);
    return;
  }
  transporter ??= nodemailer.createTransport(url);
  await transporter.sendMail({ from: process.env.MAIL_FROM ?? 'Bit Pazarı <no-reply@bitpazari.local>', to, subject, text });
}

export async function sendSms(to: string, text: string): Promise<void> {
  const url = process.env.SMS_WEBHOOK_URL;
  if (!url) {
    console.info(`[sms:dev] -> ${to} | ${text}`);
    return;
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.SMS_WEBHOOK_TOKEN ?? ''}` },
    body: JSON.stringify({ to, text }),
  });
  if (!res.ok) throw new Error(`SMS gönderilemedi (${res.status})`);
}

const EMAIL_TYPES = ['AUCTION_WON', 'PAYMENT_REMINDER', 'ORDER_UPDATE', 'SELLER_APPLICATION_UPDATE', 'PRODUCT_REVIEW_RESULT', 'DISPUTE_UPDATE', 'PAYOUT_UPDATE', 'AUCTION_ENDING_SOON', 'AUCTION_STARTED'] as const;
const SMS_TYPES = ['AUCTION_WON', 'PAYMENT_REMINDER'] as const;

/** Bildirim satırlarını (realtime servisi de yazar) e-posta/SMS olarak dağıtır. Cron'dan çağrılır. */
export async function dispatchNotifications(limit = 100): Promise<number> {
  const since = new Date(Date.now() - 24 * 3600_000);
  const rows = await prisma.notification.findMany({
    where: { createdAt: { gte: since }, OR: [{ emailSent: false, type: { in: [...EMAIL_TYPES] } }, { smsSent: false, type: { in: [...SMS_TYPES] } }] },
    include: { user: { select: { email: true, phone: true, phoneVerifiedAt: true } } },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
  let sent = 0;
  for (const n of rows) {
    try {
      if (!n.emailSent && (EMAIL_TYPES as readonly string[]).includes(n.type)) {
        await sendEmail(n.user.email, n.title, n.body);
        await prisma.notification.update({ where: { id: n.id }, data: { emailSent: true } });
        sent++;
      }
      if (!n.smsSent && (SMS_TYPES as readonly string[]).includes(n.type) && n.user.phone && n.user.phoneVerifiedAt) {
        await sendSms(n.user.phone, `${n.title}: ${n.body}`);
        await prisma.notification.update({ where: { id: n.id }, data: { smsSent: true } });
      }
    } catch (e) {
      console.error('bildirim gönderilemedi', n.id, e);
    }
  }
  return sent;
}
