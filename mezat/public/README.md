# Bit Pazarı ve Canlı Mezat Platformu

Next.js 14 (App Router) + PostgreSQL/Prisma + Socket.io tabanlı pazaryeri. Sabit fiyatlı satış, gerçek zamanlı canlı mezat, havuz (escrow) hesaplı ödeme, komisyon/KDV hesabı, e-Fatura/e-Arşiv altyapısı ve üç panel: **müşteri**, **satıcı**, **süper admin**.

## Durum (dürüst özet)

| Doğrulanan | Doğrulanmayan |
|---|---|
| `tsc` tip denetimi (web + realtime) temiz | **Gerçek PostgreSQL/Redis üzerinde çalıştırılmadı** (geliştirme ortamında veritabanı yoktu) |
| `next build` başarılı (50 rota + middleware) | Iyzico bağlayıcısı sandbox ile denenmedi |
| 20 birim testi geçiyor (proxy teklif mantığı, komisyon/KDV kırılımı ve değişmez kuralı, TCKN/VKN/IBAN, şifreleme, dosya türü tespiti) | Eşzamanlı teklif yükü (kilit mantığı) canlı DB'de test edilmedi |
| | Migration dosyaları üretilmedi (`npm run db:migrate` ile siz üretirsiniz) |

**Canlıya almadan önce** aşağıdaki "Canlı öncesi kontrol listesi"ni tamamlayın.

## Hızlı başlangıç

```bash
cp .env.example .env            # sırları doldurun (komutlar dosyada yazılı)
docker compose up -d            # PostgreSQL + Redis
npm install
npm run db:generate
npm run db:migrate              # ilk migration'ı üretir ve uygular (ad: init)
ADMIN_EMAIL=siz@firma.com ADMIN_PASSWORD='en-az-14-karakter-uzun-sifre' SEED_DEMO=true npm run db:seed
npm run dev                     # web: http://localhost:3000
npm run realtime:dev            # canlı mezat servisi: :4001  (ayrı terminal)
```

`db:seed` yönetici için **QR kod ve kurtarma kodlarını bir kez** terminale yazar; doğrulama uygulamanıza ekleyin. Yönetici girişi: `/admin/login` (e-posta + şifre + 6 haneli kod).
`SEED_DEMO=true` (yalnızca geliştirme): `satici@demo.test`, `alici1@demo.test`, `alici2@demo.test` (şifre `Demo12345678`); 2 ve 22 dakika sonra başlayan iki mezat.

Zamanlanmış işler için **her dakika** çağırın (ödenmeyen siparişleri iptal, otomatik teslim onayı, hak ediş uygunluğu, fatura kuyruğu, e-posta/SMS dağıtımı):
```bash
curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://alanadiniz.com/api/cron/tick
```

## Mimari

```
apps/realtime/      Socket.io + BullMQ servisi (ayrı süreç; serverless olmaz)
  auction-engine    teklif: SELECT … FOR UPDATE, idempotency, anti-sniping, proxy bidding
  auction-lifecycle mezat başlat/kapat, ödeme temerrüdü
  scheduler         gecikmeli işler + 3 sn'lik güvenlik süpürgesi
src/app/            (site) müşteri · seller/ satıcı paneli · admin/ yönetim · api/
src/server/         iş mantığı: orders, payments, escrow, refunds, shipping, invoices,
                    disputes, payouts, ledger, commission/breakdown, settings, maintenance
prisma/schema.prisma  tam veri modeli · prisma/seed.ts
```

### Para akışı
1. Sepet/mezat → **satıcı başına sipariş**; fiyatlar KDV dahil, kırılım `breakdown.ts` ile (komisyon KDV dahil tutar üzerinden, komisyon+hizmet bedeli üzerine KDV, satıcı payı kalem bazında kuruşu kuruşuna dağıtılır).
2. Ödeme sağlayıcının **barındırılan sayfasında** alınır (kart verisi sunucuya gelmez). Geri dönüşte tutar sağlayıcıdan doğrulanır; uyuşmazlıkta sipariş ödenmiş sayılmaz, denetim kaydı düşer.
3. Para **EscrowHold** kaydında bekler. Alıcı teslimi onaylar (ya da N gün sonra otomatik) → iade süresi → admin onayı (ya da ayarla otomatik) → satıcının **cari hesabına** (append-only defter) yazılır, komisyon faturası kuyruğa girer.
4. İtiraz açılırsa havuz **dondurulur**; admin tam/kısmi iade ya da ret kararı verir.
5. Satıcı çekim talebi → admin banka referansıyla "ödendi" işaretler (Iyzico otomatik aktarım kullanılıyorsa ayarı açın).

### Canlı mezat kuralları
- Teklifler mezat satırı kilitliyken sırayla işlenir; bitiş kararı **veritabanı saatiyle** verilir.
- Son 10 sn'de gelen teklif bitişe **+15 sn** ekler (mezat başına ayarlı, üst sınır 60 uzatma).
- Otomatik maksimum teklif (proxy), eşitlikte önce gelen kazanır; yanlış sıfıra karşı onay.
- Kazanan 24 saat içinde ödemezse mezat iptal, 2. ihlalde 30 gün teklif yasağı.

## Güvenlik özeti
Rol kontrolü sayfa/aksiyon içinde **veritabanına göre** yapılır (JWT'ye güvenilmez) · Admin: ayrı giriş, zorunlu TOTP 2FA, tek kullanımlık kurtarma kodları, isteğe bağlı IP izin listesi · Hesap kilitleme (5 hata → 15 dk) · TCKN/vergi no/2FA anahtarı AES-256-GCM ile şifreli · Yüklemelerde içerik tabanlı tür kontrolü, özel erişim, `nosniff` + sandbox CSP · CSP/HSTS/X-Frame başlıkları · Cron/webhook imza doğrulaması · CSV dışa aktarımda formül enjeksiyonu koruması · Tüm yönetici işlemleri `AuditLog`'a yazılır.

## Canlı öncesi kontrol listesi
1. **Hukuk:** `/legal/*` metinleri **taslaktır**. Mesafeli satış, KVKK aydınlatma/açık rıza, üyelik, satıcı sözleşmesi, iade/cayma koşulları ve mezat kurallarını avukata onaylatın. Escrow/havuz modeli ödeme hizmetleri mevzuatı kapsamındadır: parayı **lisanslı ödeme kuruluşunda** (ör. Iyzico Pazaryeri) tutun, kendi hesabınızda değil.
2. **Ödeme:** `PAYMENT_PROVIDER=iyzico`, sandbox'ta ödeme → onay → kısmi/tam iade → alt üye işyeri açılışı akışlarını uçtan uca deneyin; `src/server/payments/iyzico.ts` alan adlarını dokümanla karşılaştırın.
3. **Fatura:** `src/server/invoices.ts` içindeki `MockEInvoiceProvider` **yasal fatura üretmez**. Özel entegratörle (Paraşüt, Uyumsoft, Logo, Foriba vb.) sözleşme yapıp `EInvoiceProvider` arayüzünü uygulayın; mali müşavirinizle KDV (kargo bedeli, kargo kesintisi, kategori oranları) kararlarını netleştirin.
4. **Kargo:** Yurtiçi/Aras/MNG gibi firmaların kurumsal API'leri için `src/server/shipping.ts` içindeki `createLabel` yer tutucudur; durum bildirimleri `POST /api/webhooks/shipping` (HMAC imzalı) ile gelir.
5. **SMS/e-posta:** `SMTP_URL` ve `SMS_WEBHOOK_URL` (Netgsm/İleti Merkezi için küçük bir aktarıcı) tanımlayın.
6. **Altyapı:** Postgres günlük yedek + zamana dönük kurtarma; **`FIELD_ENCRYPTION_KEY` yedeği** (kaybolursa şifreli alanlar açılamaz); Redis kalıcılığı; `ADMIN_ALLOWED_IPS`; WAF/oran sınırlama (Cloudflare vb.); `TRUST_PROXY=true` yalnızca güvenilir proxy arkasında; S3 bucket'ı herkese kapalı; sunucu saatleri NTP ile eşit.
7. **Yük testi:** Canlıya almadan önce aynı mezata yüzlerce eşzamanlı teklifle (ve kapanış anında) test edin: son fiyat = en yüksek geçerli teklif, `Bid.sequence` boşluksuz, tek kazanan.
8. **Tek bir bölge/saat dilimi:** tarih girişleri İstanbul saati (UTC+3) varsayar.

## Bilinen sınırlar (bilerek yapılmadı)
Canlı video akışı (yalnızca harici yayın bağlantısı) · satıcı canlı duyuru/mezat durdurma (realtime sunucusu yalnızca teklif akışını yönetir) · mezat sırasında "Hemen Al" (`buyNowPrice` şemada var, motorda yok) · ikinci teklif sahibine devir (ödemeyen kazanandan sonra) · ürün/satıcı yorumları ve puanlama · kupon/kampanya · alıcı tarafından kargo öncesi iptal · yönetici 2FA'sının arayüzden yeniden kurulumu (`RESET_ADMIN_2FA=true npm run db:seed`) · tam metin arama (ILIKE kullanılır) · çoklu dil/para birimi.
