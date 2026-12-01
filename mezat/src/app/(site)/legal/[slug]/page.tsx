import { notFound } from 'next/navigation';

const DOCS: Record<string, { title: string; body: string[] }> = {
  'mezat-kurallari': {
    title: 'Mezat kuralları',
    body: [
      'Teklif vermek için e-posta ve cep telefonu doğrulaması gerekir. Verilen her teklif bağlayıcıdır.',
      'Mezatın bitimine 10 saniye veya daha az kala gelen her teklif, bitiş süresini 15 saniye uzatır (anti-sniping). Uzatma sayısı mezat başına sınırlanmış olabilir.',
      'Otomatik maksimum teklif: belirlediğiniz tavana kadar sistem sizin adınıza minimum artışla teklif verir. Tavanınız diğer katılımcılara gösterilmez. Eşit tutarlarda önce teklif veren öne geçer.',
      'Mezatı kazanan kullanıcı, kazanma anından itibaren 24 saat içinde ödemeyi tamamlamalıdır. Ödeme yapılmazsa mezat iptal edilir; tekrarında teklif verme yetkisi geçici olarak kısıtlanır.',
      'Satıcı kendi mezatına teklif veremez. Teklif sırasını ve zamanı, sunucu kayıtları belirler.',
      'Rezerv fiyat belirlenmiş mezatlarda, rezerve ulaşılmazsa satış gerçekleşmez.',
    ],
  },
  'mesafeli-satis': { title: 'Mesafeli satış sözleşmesi (taslak)', body: ['Bu metin taslaktır. Yayına almadan önce 6502 sayılı Tüketicinin Korunması Hakkında Kanun ve Mesafeli Sözleşmeler Yönetmeliği uyarınca bir avukata hazırlatılmalı/onaylatılmalıdır.', 'Cayma hakkı, iade koşulları, teslimat süreleri ve ön bilgilendirme formu bu sayfada yer almalıdır. Antika ve ikinci el ürünlerde yasal istisnalar ve satıcı sıfatı (bireysel/ticari) ayrıca değerlendirilmelidir.'] },
  kvkk: { title: 'KVKK aydınlatma metni (taslak)', body: ['Bu metin taslaktır. 6698 sayılı Kanun kapsamında veri sorumlusunun kimliği, işlenen veriler (kimlik, iletişim, adres, fatura, ödeme referansı, IP/cihaz kayıtları), işleme amaçları, aktarılan taraflar (ödeme kuruluşu, kargo, e-fatura entegratörü), saklama süreleri ve ilgili kişi hakları burada belirtilmelidir.', 'T.C. Kimlik No ve vergi numarası uygulama içinde şifrelenerek saklanır.'] },
  uyelik: { title: 'Üyelik sözleşmesi (taslak)', body: ['Bu metin taslaktır; hukuk danışmanınızca tamamlanmalıdır.'] },
};

export default function LegalPage({ params }: { params: { slug: string } }) {
  const d = DOCS[params.slug];
  if (!d) notFound();
  return (
    <article className="mx-auto max-w-prose space-y-4">
      <h1 className="text-2xl font-semibold">{d.title}</h1>
      {d.body.map((p) => <p key={p.slice(0, 24)} className="leading-relaxed">{p}</p>)}
    </article>
  );
}
