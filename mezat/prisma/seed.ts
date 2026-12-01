/**
 * Kullanım:
 *   ADMIN_EMAIL=siz@firma.com ADMIN_PASSWORD='...' npm run db:seed
 *   (isteğe bağlı) SEED_DEMO=true  -> yalnızca geliştirme: demo satıcı, ürünler ve yakında başlayan mezat
 *
 * Yönetici hesabı için TOTP (Google Authenticator vb.) gizli anahtarı üretilir; QR kod ve tek kullanımlık
 * kurtarma kodları BİR KEZ terminale yazılır. Bunları güvenli bir yere kaydedin.
 */
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { authenticator } from 'otplib';
import QRCode from 'qrcode';
import { PrismaClient } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { encrypt, hmac } from '../src/lib/crypto';

const prisma = new PrismaClient();

async function catalog() {
  const vats = new Map<number, string>();
  for (const pct of [0, 1, 10, 20]) {
    const name = `KDV %${pct}`;
    const v = (await prisma.vatRate.findFirst({ where: { name } })) ?? (await prisma.vatRate.create({ data: { name, ratePct: pct.toFixed(2) } }));
    vats.set(pct, v.id);
  }
  const tree: Record<string, string[]> = {
    Antika: ['Mobilya', 'Saat ve Pirinç', 'Seramik ve Porselen', 'Halı ve Kilim'],
    Koleksiyon: ['Para ve Pul', 'Plak ve Kaset', 'Kitap ve Dergi', 'Oyuncak'],
    'İkinci El': ['Elektronik', 'Giyim ve Aksesuar', 'Ev ve Yaşam', 'Spor ve Outdoor'],
  };
  const slug = (s: string) => s.toLowerCase().replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ş/g, 's').replace(/ü/g, 'u').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  for (const [parent, kids] of Object.entries(tree)) {
    const p = await prisma.category.upsert({ where: { slug: slug(parent) }, update: {}, create: { name: parent, slug: slug(parent), vatRateId: vats.get(20)! } });
    for (const k of kids) {
      const vat = k === 'Kitap ve Dergi' ? 1 : 20; // kitap/dergi %1 (güncel mevzuatı mali müşavirinizle doğrulayın)
      await prisma.category.upsert({ where: { slug: slug(k) }, update: {}, create: { name: k, slug: slug(k), parentId: p.id, vatRateId: vats.get(vat)! } });
    }
  }
  if ((await prisma.commissionRule.count()) === 0) {
    await prisma.commissionRule.createMany({ data: [
      { commissionPct: '12.00', serviceFee: '0.00', priority: 0 },
      { commissionPct: '10.00', serviceFee: '0.00', listingType: 'AUCTION', priority: 1 },
    ] });
  }
  console.log('✓ KDV oranları, kategoriler ve varsayılan komisyon kuralları hazır');
}

async function admin() {
  const email = process.env.ADMIN_EMAIL?.toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) { console.log('• ADMIN_EMAIL / ADMIN_PASSWORD verilmedi; yönetici oluşturulmadı.'); return; }
  if (password.length < 14) throw new Error('Yönetici şifresi en az 14 karakter olmalı.');
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing?.twoFactorEnabled && process.env.RESET_ADMIN_2FA !== 'true') { console.log('• Yönetici zaten var (2FA aktif). Sıfırlamak için RESET_ADMIN_2FA=true verin.'); return; }

  const secret = authenticator.generateSecret();
  const recovery = Array.from({ length: 8 }, () => randomBytes(5).toString('hex').toUpperCase());
  const data = {
    role: 'ADMIN' as const, status: 'ACTIVE' as const, name: 'Platform Yöneticisi', emailVerified: new Date(), passwordHash: await bcrypt.hash(password, 12),
    twoFactorEnabled: true, twoFactorSecretEnc: encrypt(secret), recoveryCodesHash: recovery.map((c) => hmac(c)),
  };
  await prisma.user.upsert({ where: { email }, update: data, create: { email, ...data } });
  const uri = authenticator.keyuri(email, 'Bit Pazarı Yönetim', secret);
  console.log('\n✓ Yönetici hazır:', email, '\n\nDoğrulama uygulamanızla bu QR kodu okutun:\n');
  console.log(await QRCode.toString(uri, { type: 'terminal', small: true }));
  console.log('Elle giriş anahtarı:', secret);
  console.log('\nTek kullanımlık kurtarma kodları (bir daha gösterilmeyecek):\n  ' + recovery.join('\n  ') + '\n');
}

async function demo() {
  if (process.env.SEED_DEMO !== 'true' || process.env.NODE_ENV === 'production') return;
  const pw = await bcrypt.hash('Demo12345678', 12);
  const mk = (email: string, name: string, role: 'CUSTOMER' | 'SELLER', phone: string) =>
    prisma.user.upsert({ where: { email }, update: {}, create: { email, name, role, phone, status: 'ACTIVE', passwordHash: pw, emailVerified: new Date(), phoneVerifiedAt: new Date() } });
  const [seller, c1, c2] = await Promise.all([mk('satici@demo.test', 'Demo Satıcı', 'SELLER', '+905550000001'), mk('alici1@demo.test', 'Ayşe Demir', 'CUSTOMER', '+905550000002'), mk('alici2@demo.test', 'Mehmet Kaya', 'CUSTOMER', '+905550000003')]);
  const sp = await prisma.sellerProfile.upsert({
    where: { userId: seller.id }, update: {},
    create: { userId: seller.id, status: 'APPROVED', storeName: 'Çukurcuma Eskici', slug: 'cukurcuma-eskici', legalName: 'Çukurcuma Eskici Ltd. Şti.', customerType: 'CORPORATE', taxNumber: '1234567890', taxOffice: 'Beyoğlu', iban: 'TR330006100519786457841326', ibanHolderName: 'Çukurcuma Eskici Ltd. Şti.', contactEmail: 'satici@demo.test', contactPhone: '+905550000001', businessAddress: 'Çukurcuma Cd. No:1 Beyoğlu İstanbul', returnAddress: 'Çukurcuma Cd. No:1 Beyoğlu İstanbul', city: 'İstanbul', district: 'Beyoğlu', paymentSubMerchantKey: 'mock-sub-demo', submittedAt: new Date() },
  });
  for (const u of [c1, c2]) {
    if ((await prisma.address.count({ where: { userId: u.id } })) === 0) {
      const base = { userId: u.id, fullName: u.name!, phone: u.phone!, city: 'İstanbul', district: 'Kadıköy', addressLine: 'Moda Cd. No:10 Daire:3' };
      await prisma.address.create({ data: { ...base, type: 'DELIVERY', title: 'Ev' } });
      // Test amaçlı geçerli bir T.C. Kimlik No
      await prisma.address.create({ data: { ...base, type: 'BILLING', title: 'Fatura', customerType: 'INDIVIDUAL', tcknEnc: encrypt('10000000146'), tcknHash: hmac('10000000146') } });
    }
  }
  const cats = await prisma.category.findMany({ where: { slug: { in: ['saat-ve-pirinc', 'plak-ve-kaset', 'elektronik'] } } });
  const cat = (s: string) => cats.find((c) => c.slug === s)!.id;
  const items = [
    { t: 'Art Deco duvar saati, 1930\'lar', c: 'saat-ve-pirinc', type: 'AUCTION' as const, cond: 'ANTIQUE' as const },
    { t: 'Osmanlı pirinç mangal', c: 'saat-ve-pirinc', type: 'AUCTION' as const, cond: 'ANTIQUE' as const },
    { t: 'Barış Manço 45\'lik plak seti', c: 'plak-ve-kaset', type: 'FIXED_PRICE' as const, cond: 'GOOD' as const, price: '850.00' },
    { t: 'Vintage Walkman', c: 'elektronik', type: 'FIXED_PRICE' as const, cond: 'FAIR' as const, price: '1750.00' },
    { t: 'Retro daktilo (çalışır)', c: 'elektronik', type: 'FIXED_PRICE' as const, cond: 'GOOD' as const, price: '2400.00' },
  ];
  const products = [];
  for (const [i, it] of items.entries()) {
    const slug = `demo-${i + 1}-${it.t.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30)}`;
    products.push(await prisma.product.upsert({
      where: { slug }, update: {},
      create: { sellerId: sp.id, categoryId: cat(it.c), title: it.t, slug, description: `${it.t}. Demo ürünüdür; gerçek bir satış değildir. Ayrıntılı açıklama ve durum bilgisi burada yer alır.`, condition: it.cond, listingType: it.type, status: it.type === 'AUCTION' ? 'APPROVED' : 'ACTIVE', price: it.price, stock: 1, isAntique: it.cond === 'ANTIQUE', era: it.cond === 'ANTIQUE' ? '1930\'lar' : undefined, publishedAt: new Date() },
    }));
  }
  const auctionProducts = products.filter((p) => p.listingType === 'AUCTION');
  for (const [i, p] of auctionProducts.entries()) {
    if (await prisma.auction.count({ where: { productId: p.id } })) continue;
    const starts = new Date(Date.now() + (2 + i * 20) * 60_000);
    const ends = new Date(starts.getTime() + 20 * 60_000);
    await prisma.auction.create({ data: { productId: p.id, sellerId: sp.id, status: 'SCHEDULED', startingPrice: '500.00', minIncrement: '25.00', currentPrice: '500.00', reservePrice: i === 0 ? '800.00' : null, startsAt: starts, endsAt: ends, originalEndsAt: ends, maxExtensions: 60 } });
  }
  console.log('✓ Demo verisi: satici@demo.test, alici1@demo.test, alici2@demo.test (şifre: Demo12345678). Mezatlar 2 ve 22 dk sonra başlar.');
}

catalog().then(admin).then(demo).catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
