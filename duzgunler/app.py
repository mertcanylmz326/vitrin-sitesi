import csv
import hmac
import importlib
import io
import json
import os
import random
import secrets
import sys
import uuid
from functools import wraps
from urllib.parse import urlparse

import psycopg2
from psycopg2.extras import RealDictCursor
import requests
from flask import (
    Blueprint,
    Flask,
    Response,
    request,
    redirect,
    url_for,
    session,
    flash,
    jsonify,
    get_flashed_messages,
)
from jinja2 import Environment, FileSystemLoader, select_autoescape
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import generate_password_hash, check_password_hash
from werkzeug.utils import secure_filename

duzgunler_bp = Blueprint(
    "duzgunler",
    __name__,
    url_prefix="/duzgunler",
    template_folder="templates",
    static_folder="static",
    static_url_path="/static",
)

DZG_ADMIN_USER = os.environ.get("DZG_ADMIN_USER", "").strip()
DZG_ADMIN_PASS = os.environ.get("DZG_ADMIN_PASS", "").strip()
DZG_ADMIN_ENABLED = bool(DZG_ADMIN_USER and DZG_ADMIN_PASS)
KDV_ORANI = 0.20
VALID_BAYI_DURUMLARI = {"aktif", "beklemede", "pasif"}

SUPABASE_URL = (os.environ.get("SUPABASE_URL") or "").strip().rstrip("/")
SUPABASE_SERVICE_KEY = (
    os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    or os.environ.get("SUPABASE_SERVICE_KEY")
    or os.environ.get("SUPABASE_ANON_KEY")
    or ""
).strip()
URUN_GORSEL_BUCKET = (os.environ.get("DZG_URUN_BUCKET") or "urun-gorselleri").strip()
IZINLI_GORSEL_UZANTILAR = {".png", ".jpg", ".jpeg", ".webp", ".gif"}
MAX_GORSEL_BOYUT = 5 * 1024 * 1024


def _normalize_bayi_durum(durum: str) -> str:
    val = (durum or "aktif").strip().lower()
    return val if val in VALID_BAYI_DURUMLARI else "aktif"


def _normalize_iskonto(raw) -> float:
    try:
        val = float(str(raw if raw is not None else 15).strip().replace(",", "."))
    except (TypeError, ValueError):
        val = 15.0
    return round(max(0.0, min(80.0, val)), 2)


def _get_csrf_token() -> str:
    tok = session.get("_csrf")
    if not tok:
        tok = secrets.token_urlsafe(24)
        session["_csrf"] = tok
    return tok


_DZG_TEMPLATE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "templates")
_dzg_env = Environment(
    loader=FileSystemLoader(_DZG_TEMPLATE_DIR),
    autoescape=select_autoescape(["html", "xml"]),
)
_dzg_env.globals.update({
    "url_for": url_for,
    "session": session,
    "request": request,
    "get_flashed_messages": get_flashed_messages,
    "csrf_token": _get_csrf_token,
})


def dzg_render(template_name, **context):
    context.setdefault("get_flashed_messages", get_flashed_messages)
    context.setdefault("csrf_token", _get_csrf_token)
    tmpl = _dzg_env.get_template(template_name)
    return tmpl.render(**context)


def _normalize_db_url(url: str) -> str:
    url = (url or "").strip()
    if url.startswith("postgres://"):
        return "postgresql://" + url[len("postgres://"):]
    return url


DATABASE_URL = _normalize_db_url(os.environ.get("DATABASE_URL", ""))


def get_db_connection():
    if not DATABASE_URL:
        raise RuntimeError("DATABASE_URL ortam değişkeni tanımlı değil.")
    host = urlparse(DATABASE_URL).hostname or ""
    sslmode = "require" if ("supabase" in host or "pooler" in host) else "prefer"
    return psycopg2.connect(
        DATABASE_URL,
        cursor_factory=RealDictCursor,
        sslmode=sslmode,
        connect_timeout=10,
    )


def _urun_gorseli_yukle(file_storage) -> str:
    """Yüklenen ürün görselini Supabase Storage bucket'ına yükler ve public URL döner."""
    if not file_storage or not file_storage.filename:
        return ""

    safe_name = secure_filename(file_storage.filename)
    ext = os.path.splitext(safe_name)[1].lower()
    if ext not in IZINLI_GORSEL_UZANTILAR:
        raise ValueError("Desteklenmeyen görsel formatı (PNG, JPG, WEBP, GIF kullanın).")

    data = file_storage.read()
    if not data:
        raise ValueError("Görsel dosyası boş.")
    if len(data) > MAX_GORSEL_BOYUT:
        raise ValueError("Görsel boyutu 5 MB sınırını aşıyor.")

    if SUPABASE_URL and SUPABASE_SERVICE_KEY:
        object_path = f"duzgunler/{uuid.uuid4().hex}{ext}"
        upload_url = f"{SUPABASE_URL}/storage/v1/object/{URUN_GORSEL_BUCKET}/{object_path}"
        content_type = file_storage.mimetype or "application/octet-stream"
        resp = requests.post(
            upload_url,
            headers={
                "Authorization": f"Bearer {SUPABASE_SERVICE_KEY}",
                "apikey": SUPABASE_SERVICE_KEY,
                "Content-Type": content_type,
                "x-upsert": "true",
            },
            data=data,
            timeout=20,
        )
        if resp.status_code not in (200, 201):
            raise RuntimeError(f"Storage yükleme hatası ({resp.status_code}): {resp.text[:200]}")
        return f"{SUPABASE_URL}/storage/v1/object/public/{URUN_GORSEL_BUCKET}/{object_path}"

    local_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static", "uploads", "urunler")
    os.makedirs(local_dir, exist_ok=True)
    fname = f"{uuid.uuid4().hex}{ext}"
    with open(os.path.join(local_dir, fname), "wb") as f:
        f.write(data)
    return url_for("duzgunler.static", filename=f"uploads/urunler/{fname}")


def _logo_kuyruga_ekle(cur, kaynak_tablo, kaynak_id, islem_tipi, payload: dict):
    cur.execute("""
        INSERT INTO b2b_logo_kuyrugu (kaynak_tablo, kaynak_id, islem_tipi, payload_json, durum)
        VALUES (%s, %s, %s, %s, 'bekliyor')
    """, (kaynak_tablo, str(kaynak_id), islem_tipi, json.dumps(payload, ensure_ascii=False, default=str)))


def _stok_hareket_yaz(cur, urun_id, depo_id, hareket_tipi, miktar, birim_fiyat=0.0, referans_no="", aciklama=""):
    cur.execute("""
        INSERT INTO b2b_stok_hareketleri
        (urun_id, depo_id, hareket_tipi, miktar, birim_fiyat, referans_no, aciklama)
        VALUES (%s, %s, %s, %s, %s, %s, %s)
    """, (urun_id, depo_id, hareket_tipi, int(miktar), float(birim_fiyat or 0), referans_no, aciklama))


def _urun_bul_barkod_veya_stok(cur, kod: str):
    kod = (kod or "").strip()
    if not kod:
        return None
    cur.execute("""
        SELECT u.*, b.barkod, COALESCE(b.carpan, 1) AS barkod_carpan
        FROM b2b_barkodlar b
        JOIN b2b_urunler u ON u.id = b.urun_id
        WHERE UPPER(b.barkod) = UPPER(%s)
        LIMIT 1
    """, (kod,))
    row = cur.fetchone()
    if row:
        return row

    cur.execute("""
        SELECT *, stok_kodu AS barkod, 1 AS barkod_carpan
        FROM b2b_urunler
        WHERE UPPER(stok_kodu) = UPPER(%s)
        LIMIT 1
    """, (kod,))
    return cur.fetchone()


def hesapla_cari_ozet(siparisler, odemeler):
    toplam_siparis = sum(
        float(s["toplam_tutar"] or 0)
        for s in siparisler
        if (s.get("durum") or "") != "İptal"
    )
    onaylanan_odeme = sum(
        float(o["tutar"] or 0)
        for o in odemeler
        if (o.get("durum") or "") == "Onaylandı"
    )
    bekleyen_odeme = sum(
        float(o["tutar"] or 0)
        for o in odemeler
        if (o.get("durum") or "") == "Onay Bekliyor"
    )
    net_bakiye = toplam_siparis - onaylanan_odeme

    hareketler = []
    for s in siparisler:
        if (s.get("durum") or "") != "İptal":
            hareketler.append({
                "tarih": s.get("olusturma_tarihi"),
                "tur": "Sipariş",
                "aciklama": f"Sipariş No: {s.get('siparis_no')} ({s.get('durum')})",
                "borc": float(s["toplam_tutar"] or 0),
                "alacak": 0.0,
            })

    for o in odemeler:
        if (o.get("durum") or "") == "Onaylandı":
            hareketler.append({
                "tarih": o.get("olusturma_tarihi"),
                "tur": "Ödeme (Onaylı)",
                "aciklama": f"{o.get('odeme_yontemi')} - {o.get('aciklama') or 'Onaylanan Ödeme'}",
                "borc": 0.0,
                "alacak": float(o["tutar"] or 0),
            })

    hareketler.sort(key=lambda x: str(x["tarih"] or ""))
    kosu = 0.0
    for h in hareketler:
        kosu += (h["borc"] - h["alacak"])
        h["bakiye"] = kosu
    hareketler.reverse()

    return {
        "toplam_siparis": toplam_siparis,
        "toplam_odenen": onaylanan_odeme,
        "bekleyen_odeme": bekleyen_odeme,
        "acik_bakiye": net_bakiye,
        "ekstre_hareketleri": hareketler,
    }


def siparislere_kalem_ekle(cur, siparisler):
    if not siparisler:
        return siparisler
    ids = [s["id"] for s in siparisler]
    cur.execute("""
        SELECT k.*, u.birim
        FROM b2b_siparis_kalemleri k
        LEFT JOIN b2b_urunler u ON k.urun_id = u.id
        WHERE k.siparis_id = ANY(%s)
        ORDER BY k.id ASC
    """, (ids,))
    tum_kalemler = cur.fetchall()
    kalem_map = {}
    for k in tum_kalemler:
        kalem_map.setdefault(k["siparis_id"], []).append(k)
    for s in siparisler:
        s["kalemler"] = kalem_map.get(s["id"], [])
    return siparisler


def _csv_response(filename: str, headers: list, rows: list):
    buf = io.StringIO()
    writer = csv.writer(buf, delimiter=";")
    writer.writerow(headers)
    for r in rows:
        writer.writerow(r)
    content = "\ufeff" + buf.getvalue()
    return Response(
        content,
        mimetype="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


def init_db():
    """Supabase PostgreSQL üzerinde Düzgünler Elektrik B2B, Barkod/Depo ve Logo kuyruk tablolarını oluşturur."""
    if not DATABASE_URL:
        print("Düzgünler DB başlatma atlandı: DATABASE_URL tanımlı değil.")
        return

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()

        cur.execute("""
            CREATE TABLE IF NOT EXISTS b2b_bayiler (
                id SERIAL PRIMARY KEY,
                firma_unvani VARCHAR(255) NOT NULL,
                yetkili_ad_soyad VARCHAR(150) NOT NULL,
                vergi_dairesi VARCHAR(120) NOT NULL,
                vergi_no VARCHAR(50) UNIQUE NOT NULL,
                telefon VARCHAR(30) NOT NULL,
                email VARCHAR(150) UNIQUE NOT NULL,
                sehir VARCHAR(80) NOT NULL,
                adres TEXT,
                sifre_hash TEXT NOT NULL,
                iskonto_orani NUMERIC(5,2) DEFAULT 15.00,
                durum VARCHAR(30) DEFAULT 'aktif',
                olusturma_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS b2b_plasiyerler (
                id SERIAL PRIMARY KEY,
                plasiyer_kodu VARCHAR(50) UNIQUE NOT NULL,
                ad_soyad VARCHAR(150) NOT NULL,
                bolge VARCHAR(100) NOT NULL,
                telefon VARCHAR(30),
                email VARCHAR(150) UNIQUE NOT NULL,
                sifre_hash TEXT NOT NULL,
                aktif BOOLEAN DEFAULT TRUE,
                olusturma_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS b2b_urunler (
                id SERIAL PRIMARY KEY,
                stok_kodu VARCHAR(60) UNIQUE NOT NULL,
                urun_adi VARCHAR(255) NOT NULL,
                kategori VARCHAR(100) NOT NULL,
                seri VARCHAR(100),
                liste_fiyati NUMERIC(10,2) NOT NULL,
                stok_adedi INTEGER DEFAULT 100,
                birim VARCHAR(20) DEFAULT 'Adet',
                gorsel_ikon VARCHAR(50) DEFAULT 'bolt',
                gorsel_url TEXT,
                aciklama TEXT
            );
        """)
        cur.execute("ALTER TABLE b2b_urunler ADD COLUMN IF NOT EXISTS gorsel_url TEXT;")

        cur.execute("""
            CREATE TABLE IF NOT EXISTS b2b_depolar (
                id SERIAL PRIMARY KEY,
                kod VARCHAR(40) UNIQUE NOT NULL,
                ad VARCHAR(150) NOT NULL,
                aktif BOOLEAN DEFAULT TRUE,
                olusturma_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS b2b_barkodlar (
                id SERIAL PRIMARY KEY,
                urun_id INTEGER REFERENCES b2b_urunler(id) ON DELETE CASCADE,
                barkod VARCHAR(100) UNIQUE NOT NULL,
                birim VARCHAR(30) DEFAULT 'Adet',
                carpan INTEGER DEFAULT 1,
                olusturma_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS b2b_stok_hareketleri (
                id SERIAL PRIMARY KEY,
                urun_id INTEGER REFERENCES b2b_urunler(id) ON DELETE CASCADE,
                depo_id INTEGER REFERENCES b2b_depolar(id) ON DELETE SET NULL,
                hareket_tipi VARCHAR(40) NOT NULL,
                miktar INTEGER NOT NULL,
                birim_fiyat NUMERIC(12,2) DEFAULT 0,
                referans_no VARCHAR(80),
                aciklama TEXT,
                olusturma_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS b2b_sayim_oturumlari (
                id SERIAL PRIMARY KEY,
                depo_id INTEGER REFERENCES b2b_depolar(id) ON DELETE SET NULL,
                baslik VARCHAR(150) NOT NULL,
                durum VARCHAR(30) DEFAULT 'acik',
                olusturma_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS b2b_sayim_kalemleri (
                id SERIAL PRIMARY KEY,
                oturum_id INTEGER REFERENCES b2b_sayim_oturumlari(id) ON DELETE CASCADE,
                urun_id INTEGER REFERENCES b2b_urunler(id) ON DELETE CASCADE,
                okutulan_barkod VARCHAR(100),
                sistem_stok INTEGER NOT NULL,
                sayilan_stok INTEGER NOT NULL,
                fark INTEGER NOT NULL,
                guncelleme_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS b2b_logo_kuyrugu (
                id SERIAL PRIMARY KEY,
                kaynak_tablo VARCHAR(60) NOT NULL,
                kaynak_id VARCHAR(80) NOT NULL,
                islem_tipi VARCHAR(50) NOT NULL,
                payload_json TEXT NOT NULL,
                durum VARCHAR(30) DEFAULT 'bekliyor',
                hata_mesaji TEXT,
                deneme_sayisi INTEGER DEFAULT 0,
                olusturma_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                aktarim_tarihi TIMESTAMP
            );
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS b2b_siparisler (
                id SERIAL PRIMARY KEY,
                siparis_no VARCHAR(50) UNIQUE NOT NULL,
                bayi_id INTEGER REFERENCES b2b_bayiler(id) ON DELETE CASCADE,
                plasiyer_id INTEGER REFERENCES b2b_plasiyerler(id) ON DELETE SET NULL,
                toplam_tutar NUMERIC(12,2) NOT NULL,
                durum VARCHAR(50) DEFAULT 'Onay Bekliyor',
                notlar TEXT,
                olusturma_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS b2b_siparis_kalemleri (
                id SERIAL PRIMARY KEY,
                siparis_id INTEGER REFERENCES b2b_siparisler(id) ON DELETE CASCADE,
                urun_id INTEGER REFERENCES b2b_urunler(id) ON DELETE SET NULL,
                stok_kodu VARCHAR(60) NOT NULL,
                urun_adi VARCHAR(255) NOT NULL,
                adet INTEGER NOT NULL,
                birim_fiyat NUMERIC(12,2) NOT NULL,
                satir_tutari NUMERIC(12,2) NOT NULL
            );
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS b2b_odemeler (
                id SERIAL PRIMARY KEY,
                bayi_id INTEGER REFERENCES b2b_bayiler(id) ON DELETE CASCADE,
                tutar NUMERIC(12,2) NOT NULL,
                odeme_yontemi VARCHAR(80) NOT NULL,
                aciklama TEXT,
                durum VARCHAR(40) DEFAULT 'Onay Bekliyor',
                olusturma_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS b2b_odeme_yontemleri (
                id SERIAL PRIMARY KEY,
                kod VARCHAR(50) UNIQUE NOT NULL,
                baslik VARCHAR(150) NOT NULL,
                aciklama TEXT,
                iban_veya_detay TEXT,
                aktif BOOLEAN DEFAULT TRUE,
                sira_no INTEGER DEFAULT 1
            );
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS b2b_icerikler (
                id SERIAL PRIMARY KEY,
                bolum VARCHAR(50) NOT NULL,
                slug VARCHAR(120) UNIQUE NOT NULL,
                baslik VARCHAR(200) NOT NULL,
                icerik TEXT,
                guncelleme_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS b2b_iletisim_formlari (
                id SERIAL PRIMARY KEY,
                form_turu VARCHAR(80) DEFAULT 'İletişim Formu',
                ad_soyad VARCHAR(150) NOT NULL,
                firma VARCHAR(200),
                telefon VARCHAR(40),
                email VARCHAR(150),
                mesaj TEXT NOT NULL,
                durum VARCHAR(30) DEFAULT 'yeni',
                olusturma_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        """)

        cur.execute("""
            CREATE TABLE IF NOT EXISTS b2b_yoneticiler (
                id SERIAL PRIMARY KEY,
                kullanici_adi VARCHAR(100) UNIQUE NOT NULL,
                ad_soyad VARCHAR(150) NOT NULL,
                rol VARCHAR(40) DEFAULT 'admin',
                sifre_hash TEXT NOT NULL,
                aktif BOOLEAN DEFAULT TRUE,
                olusturma_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        """)

        for kod, ad in [
            ("MERKEZ", "Merkez Depo"),
            ("SAHA-ARAC", "Saha / Plasiyer Araç Deposu"),
        ]:
            cur.execute("""
                INSERT INTO b2b_depolar (kod, ad, aktif)
                VALUES (%s, %s, TRUE)
                ON CONFLICT (kod) DO NOTHING
            """, (kod, ad))

        cur.execute("SELECT id FROM b2b_plasiyerler WHERE plasiyer_kodu = %s", ("PLS-001",))
        if not cur.fetchone():
            cur.execute("""
                INSERT INTO b2b_plasiyerler (plasiyer_kodu, ad_soyad, bolge, telefon, email, sifre_hash)
                VALUES (%s, %s, %s, %s, %s, %s)
            """, (
                "PLS-001",
                "Ahmet Düzgün (Bölge Müdürü)",
                "Marmara & İstanbul Anadolu",
                "0532 000 00 01",
                "plasiyer@duzgunlerelektrik.com",
                generate_password_hash("123456"),
            ))

        cur.execute("SELECT id FROM b2b_bayiler WHERE vergi_no = %s", ("1234567890",))
        if not cur.fetchone():
            cur.execute("""
                INSERT INTO b2b_bayiler (firma_unvani, yetkili_ad_soyad, vergi_dairesi, vergi_no, telefon, email, sehir, adres, sifre_hash, iskonto_orani, durum)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            """, (
                "Örnek Aydınlatma & Elektrik Ltd. Şti.",
                "Mehmet Yılmaz",
                "Çekmeköy VD",
                "1234567890",
                "0216 555 44 33",
                "bayi@ornek.com",
                "İstanbul",
                "Alemdağ Cad. No:142 Çekmeköy / İstanbul",
                generate_password_hash("123456"),
                22.50,
                "aktif",
            ))

        cur.execute("SELECT COUNT(*) AS cnt FROM b2b_urunler")
        if cur.fetchone()["cnt"] == 0:
            sample_products = [
                ("DZG-ANA-101", "Viko Karre Beyaz Topraklı Priz", "Anahtar & Priz", "Karre Serisi", 84.50, 1250, "Adet", "plug", None, "Çocuk korumalı, sıva altı modüler topraklı priz."),
                ("DZG-LED-204", "Düzgünler 36W Sıva Üstü LED Panel (6500K)", "LED Aydınlatma", "ProLine LED", 345.00, 480, "Adet", "lightbulb", None, "Yüksek lümen verimliliği, alüminyum kasa, 2 yıl garantili."),
                ("DZG-SIG-309", "Siemens 1x16A B Tipi Otomatik Sigorta", "Şalt & Pano", "Sentron", 168.00, 820, "Adet", "shield-halved", None, "6kA kesme kapasiteli, DIN ray montajına uygun."),
                ("DZG-KAB-412", "Öznur 3x2.5 NYM Antigron Kablo (100m Top)", "Kablo Grupları", "TSE Belgeli", 3890.00, 145, "Top", "bolt", None, "Tam bakır iletken, PVC izolasyonlu tesisat kablosu."),
                ("DZG-END-505", "3x32A IP67 Kauçuk Makine Fişi (Eğik)", "Endüstriyel Ürünler", "HeavyDuty", 295.00, 310, "Adet", "industry", None, "Suya ve toza tam dayanıklı ağır hizmet tipi sanayi fişi."),
                ("DZG-DIA-602", "Audio 7 İnç Renkli Görüntülü Diafon Seti", "Zayıf Akım & Diafon", "SmartHome", 4650.00, 95, "Set", "video", None, "Handsfree konuşma, kapı otomatiği kontrolü ve şık cam panel."),
            ]
            cur.executemany("""
                INSERT INTO b2b_urunler (stok_kodu, urun_adi, kategori, seri, liste_fiyati, stok_adedi, birim, gorsel_ikon, gorsel_url, aciklama)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            """, sample_products)

        cur.execute("SELECT id, stok_kodu, birim FROM b2b_urunler")
        for u in cur.fetchall():
            cur.execute("""
                INSERT INTO b2b_barkodlar (urun_id, barkod, birim, carpan)
                VALUES (%s, %s, %s, 1)
                ON CONFLICT (barkod) DO NOTHING
            """, (u["id"], u["stok_kodu"], u["birim"] or "Adet"))

        default_payments = [
            ("HAVALE_EFT", "Havale / EFT", "Banka transferi ile sipariş onayı.", "TR00 0000 0000 0000 0000 0000 00 — Düzgünler Elektrik", True, 1),
            ("CARI_VADE", "Vadeli Cari / B2B Mutabakat", "Anlaşmalı bayilere tanımlı vade ve iskonto üzerinden.", "Onaylı bayilik hesabına işlenir.", True, 2),
            ("KAPIDA_ODEME", "Kapıda Ödeme", "Seçili bölge ve tutarlarda teslimatta ödeme.", "Teslimat bölgesine göre aktif edilir.", False, 3),
        ]
        for kod, baslik, aciklama, detay, aktif, sira in default_payments:
            cur.execute("""
                INSERT INTO b2b_odeme_yontemleri (kod, baslik, aciklama, iban_veya_detay, aktif, sira_no)
                VALUES (%s, %s, %s, %s, %s, %s)
                ON CONFLICT (kod) DO NOTHING
            """, (kod, baslik, aciklama, detay, aktif, sira))

        default_contents = [
            ("hakkimizda", "hakkimizda", "Hakkımızda", "Düzgünler Elektrik; anahtar-priz, LED aydınlatma, şalt-pano, kablo grupları ve endüstriyel elektrik ürünlerinde bayi ve saha satış ağına hizmet verir."),
            ("iletisim", "iletisim-bilgileri", "İletişim Bilgileri", "Merkez: İstanbul | E-posta: info@duzgunlerelektrik.com | Telefon: 0216 000 00 00"),
            ("sayfa", "bayilik-kosullari", "Bayilik Koşulları Sayfası", "Yetkili bayilerimize özel iskonto tanımları, stok önceliği ve plasiyer destek hattı sunulmaktadır."),
            ("sayfa", "sss", "Sıkça Sorulan Sorular", "Bayilik başvurusu onaylandıktan sonra B2B panelden iskonto oranınızla sipariş oluşturabilirsiniz."),
            ("sozlesme", "bayilik-sozlesmesi", "B2B Bayilik Sözleşmesi", "İşbu sözleşme, Düzgünler Elektrik ile yetkili bayi arasındaki ticari şartları, ödeme vadelerini ve teslimat esaslarını düzenler."),
            ("sozlesme", "kvkk-aydinlatma", "KVKK Aydınlatma Metni", "6698 sayılı Kişisel Verilerin Korunması Kanunu kapsamında bayi ve iletişim verileri yalnızca hizmet süreçleri için işlenir."),
        ]
        for bolum, slug, baslik, icerik in default_contents:
            cur.execute("""
                INSERT INTO b2b_icerikler (bolum, slug, baslik, icerik)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (slug) DO NOTHING
            """, (bolum, slug, baslik, icerik))

        conn.commit()
    except Exception as e:
        if conn:
            conn.rollback()
        print("Düzgünler DB başlatma hatası:", e)
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


def login_required(role=None):
    def decorator(f):
        @wraps(f)
        def decorated_function(*args, **kwargs):
            if "dzg_user_id" not in session:
                flash("Bu alanı görüntülemek için giriş yapmalısınız.", "warning")
                return redirect(url_for("duzgunler.index"))
            if role and session.get("dzg_role") != role:
                flash("Bu panele erişim yetkiniz bulunmamaktadır.", "danger")
                return redirect(url_for("duzgunler.index"))
            return f(*args, **kwargs)
        return decorated_function
    return decorator


def dzg_admin_required(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        if not session.get("dzg_admin_auth"):
            return redirect(url_for("duzgunler.admin_login"))
        return f(*args, **kwargs)
    return decorated


def _admin_redirect(sekme="gosterge"):
    return redirect(url_for("duzgunler.admin_panel", sekme=sekme))


@duzgunler_bp.route("/")
def index():
    urunler = []
    icerik_map = {}
    sozlesmeler = []
    sayfalar = []
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("SELECT * FROM b2b_urunler ORDER BY id ASC")
        urunler = cur.fetchall()

        cur.execute("SELECT * FROM b2b_icerikler ORDER BY id ASC")
        for ic in cur.fetchall():
            icerik_map[ic["slug"]] = ic
            if ic["bolum"] == "sozlesme":
                sozlesmeler.append(ic)
            elif ic["bolum"] == "sayfa":
                sayfalar.append(ic)
    except Exception as e:
        print("Vitrin verisi çekme hatası:", e)
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()

    return dzg_render(
        "index.html",
        urunler=urunler,
        icerik_map=icerik_map,
        sozlesmeler=sozlesmeler,
        sayfalar=sayfalar,
    )


@duzgunler_bp.route("/iletisim-gonder", methods=["POST"])
def iletisim_gonder():
    form_turu = request.form.get("form_turu", "İletişim / Teklif Formu").strip()[:80]
    ad_soyad = request.form.get("ad_soyad", "").strip()[:150]
    firma = request.form.get("firma", "").strip()[:200]
    telefon = request.form.get("telefon", "").strip()[:40]
    email = request.form.get("email", "").strip()[:150]
    mesaj = request.form.get("mesaj", "").strip()[:2000]

    if not ad_soyad or not mesaj:
        flash("Lütfen ad soyad ve mesaj alanlarını doldurunuz.", "danger")
        return redirect(url_for("duzgunler.index") + "#iletisim")

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("""
            INSERT INTO b2b_iletisim_formlari (form_turu, ad_soyad, firma, telefon, email, mesaj, durum)
            VALUES (%s, %s, %s, %s, %s, %s, 'yeni')
        """, (form_turu, ad_soyad, firma, telefon, email, mesaj))
        conn.commit()
        flash("Talebiniz kaydedildi. Ekibimiz en kısa sürede sizinle iletişime geçecektir.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Form gönderilirken hata oluştu: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()

    return redirect(url_for("duzgunler.index") + "#iletisim")


@duzgunler_bp.route("/b2b-giris", methods=["POST"])
def b2b_giris():
    email_or_vkn = request.form.get("kullanici", "").strip()
    sifre = request.form.get("sifre", "")

    if not email_or_vkn or not sifre:
        flash("Lütfen E-posta / Vergi No ve şifrenizi giriniz.", "danger")
        return redirect(url_for("duzgunler.index", modal="b2b-login"))

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute(
            "SELECT * FROM b2b_bayiler WHERE email = %s OR vergi_no = %s",
            (email_or_vkn, email_or_vkn),
        )
        bayi = cur.fetchone()

        if bayi and check_password_hash(bayi["sifre_hash"], sifre):
            if _normalize_bayi_durum(bayi["durum"]) != "aktif":
                flash("Bayilik başvurunuz henüz onay aşamasındadır.", "warning")
                return redirect(url_for("duzgunler.index"))

            session["dzg_user_id"] = bayi["id"]
            session["dzg_role"] = "bayi"
            session["dzg_firma_unvani"] = bayi["firma_unvani"]
            session["dzg_yetkili"] = bayi["yetkili_ad_soyad"]
            session["dzg_iskonto"] = float(bayi["iskonto_orani"])
            flash(f"Hoş geldiniz, {bayi['firma_unvani']}!", "success")
            return redirect(url_for("duzgunler.b2b_panel"))
        else:
            flash("Hatalı E-posta/Vergi No veya şifre girdiniz.", "danger")
            return redirect(url_for("duzgunler.index", modal="b2b-login"))
    except Exception as e:
        flash(f"Veritabanı bağlantı hatası: {str(e)}", "danger")
        return redirect(url_for("duzgunler.index"))
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@duzgunler_bp.route("/plasiyer-giris", methods=["POST"])
def plasiyer_giris():
    kod_or_email = request.form.get("plasiyer_kodu", "").strip()
    sifre = request.form.get("sifre", "")

    if not kod_or_email or not sifre:
        flash("Lütfen Plasiyer Kodu / E-posta ve şifrenizi giriniz.", "danger")
        return redirect(url_for("duzgunler.index", modal="plasiyer-login"))

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute(
            "SELECT * FROM b2b_plasiyerler WHERE plasiyer_kodu = %s OR email = %s",
            (kod_or_email.upper(), kod_or_email),
        )
        plasiyer = cur.fetchone()

        if plasiyer and check_password_hash(plasiyer["sifre_hash"], sifre):
            if not plasiyer["aktif"]:
                flash("Plasiyer hesabınız pasif durumdadır.", "danger")
                return redirect(url_for("duzgunler.index"))

            session["dzg_user_id"] = plasiyer["id"]
            session["dzg_role"] = "plasiyer"
            session["dzg_ad_soyad"] = plasiyer["ad_soyad"]
            session["dzg_plasiyer_kodu"] = plasiyer["plasiyer_kodu"]
            session["dzg_bolge"] = plasiyer["bolge"]
            flash(f"Saha Satış Paneline Hoş Geldiniz, {plasiyer['ad_soyad']}.", "success")
            return redirect(url_for("duzgunler.plasiyer_panel"))
        else:
            flash("Geçersiz Plasiyer Kodu veya şifre.", "danger")
            return redirect(url_for("duzgunler.index", modal="plasiyer-login"))
    except Exception as e:
        flash(f"Veritabanı bağlantı hatası: {str(e)}", "danger")
        return redirect(url_for("duzgunler.index"))
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@duzgunler_bp.route("/b2b-kayit", methods=["POST"])
def b2b_kayit():
    firma_unvani = request.form.get("firma_unvani", "").strip()
    yetkili_ad_soyad = request.form.get("yetkili_ad_soyad", "").strip()
    vergi_dairesi = request.form.get("vergi_dairesi", "").strip()
    vergi_no = request.form.get("vergi_no", "").strip()
    telefon = request.form.get("telefon", "").strip()
    email = request.form.get("email", "").strip().lower()
    sehir = request.form.get("sehir", "").strip()
    adres = request.form.get("adres", "").strip()
    sifre = request.form.get("sifre", "")

    if not all([firma_unvani, yetkili_ad_soyad, vergi_dairesi, vergi_no, telefon, email, sehir, sifre]):
        flash("Lütfen tüm zorunlu bayilik başvuru alanlarını doldurunuz.", "danger")
        return redirect(url_for("duzgunler.index", modal="b2b-register"))

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()

        cur.execute("SELECT id FROM b2b_bayiler WHERE email = %s OR vergi_no = %s", (email, vergi_no))
        if cur.fetchone():
            flash("Bu E-posta veya Vergi Numarası ile daha önce kayıt oluşturulmuş.", "warning")
            return redirect(url_for("duzgunler.index", modal="b2b-login"))

        sifre_hash = generate_password_hash(sifre)
        cur.execute("""
            INSERT INTO b2b_bayiler
            (firma_unvani, yetkili_ad_soyad, vergi_dairesi, vergi_no, telefon, email, sehir, adres, sifre_hash, iskonto_orani, durum)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING id
        """, (firma_unvani, yetkili_ad_soyad, vergi_dairesi, vergi_no, telefon, email, sehir, adres, sifre_hash, 15.00, "aktif"))

        new_id = cur.fetchone()["id"]
        conn.commit()

        session["dzg_user_id"] = new_id
        session["dzg_role"] = "bayi"
        session["dzg_firma_unvani"] = firma_unvani
        session["dzg_yetkili"] = yetkili_ad_soyad
        session["dzg_iskonto"] = 15.00

        flash("B2B Bayilik kaydınız Supabase veritabanına başarıyla işlendi!", "success")
        return redirect(url_for("duzgunler.b2b_panel"))
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Kayıt sırasında hata oluştu: {str(e)}", "danger")
        return redirect(url_for("duzgunler.index", modal="b2b-register"))
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@duzgunler_bp.route("/b2b-panel")
@login_required(role="bayi")
def b2b_panel():
    sekme = request.args.get("sekme", "ozet").strip()
    bayi_id = session["dzg_user_id"]

    conn = get_db_connection()
    cur = conn.cursor()

    cur.execute("SELECT * FROM b2b_bayiler WHERE id = %s", (bayi_id,))
    bayi = cur.fetchone() or {}

    cur.execute("SELECT * FROM b2b_urunler ORDER BY kategori, id ASC")
    urunler = cur.fetchall()

    cur.execute("SELECT * FROM b2b_siparisler WHERE bayi_id = %s ORDER BY olusturma_tarihi DESC", (bayi_id,))
    siparisler = siparislere_kalem_ekle(cur, cur.fetchall())

    cur.execute("SELECT * FROM b2b_odemeler WHERE bayi_id = %s ORDER BY olusturma_tarihi DESC", (bayi_id,))
    odemeler = cur.fetchall()

    cur.execute("SELECT * FROM b2b_odeme_yontemleri WHERE aktif = TRUE ORDER BY sira_no ASC, id ASC")
    odeme_yontemleri = cur.fetchall()

    cur.close()
    conn.close()

    cari = hesapla_cari_ozet(siparisler, odemeler)

    return dzg_render(
        "b2b_panel.html",
        sekme=sekme,
        bayi=bayi,
        urunler=urunler,
        siparisler=siparisler,
        odemeler=odemeler,
        odeme_yontemleri=odeme_yontemleri,
        ekstre_hareketleri=cari["ekstre_hareketleri"],
        toplam_siparis=cari["toplam_siparis"],
        toplam_odenen=cari["toplam_odenen"],
        bekleyen_odeme=cari["bekleyen_odeme"],
        acik_bakiye=cari["acik_bakiye"],
        kdv_orani=KDV_ORANI,
    )


@duzgunler_bp.route("/b2b-panel/odeme-yap", methods=["POST"])
@login_required(role="bayi")
def b2b_odeme_yap():
    tutar_raw = request.form.get("tutar", "0").strip().replace(",", ".")
    odeme_yontemi = request.form.get("odeme_yontemi", "Havale / EFT").strip()
    aciklama = request.form.get("aciklama", "").strip()

    try:
        tutar = float(tutar_raw)
    except ValueError:
        tutar = 0.0

    if tutar <= 0 or tutar > 100_000_000:
        flash("Lütfen geçerli bir ödeme tutarı giriniz.", "danger")
        return redirect(url_for("duzgunler.b2b_panel", sekme="odeme-yap"))

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("""
            INSERT INTO b2b_odemeler (bayi_id, tutar, odeme_yontemi, aciklama, durum)
            VALUES (%s, %s, %s, %s, 'Onay Bekliyor')
        """, (session["dzg_user_id"], round(tutar, 2), odeme_yontemi, aciklama))
        conn.commit()
        flash(f"{tutar:.2f} ₺ tutarındaki ödeme bildiriminiz kaydedildi.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Ödeme kaydı sırasında hata oluştu: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()

    return redirect(url_for("duzgunler.b2b_panel", sekme="gecmis-odemelerim"))


@duzgunler_bp.route("/plasiyer-panel")
@login_required(role="plasiyer")
def plasiyer_panel():
    conn = get_db_connection()
    cur = conn.cursor()
    cur.execute("SELECT * FROM b2b_bayiler ORDER BY olusturma_tarihi DESC")
    bayiler = cur.fetchall()
    cur.execute("SELECT * FROM b2b_urunler ORDER BY kategori, id ASC")
    urunler = cur.fetchall()
    cur.execute("""
        SELECT s.*, b.firma_unvani
        FROM b2b_siparisler s
        LEFT JOIN b2b_bayiler b ON s.bayi_id = b.id
        ORDER BY s.olusturma_tarihi DESC
    """)
    siparisler = siparislere_kalem_ekle(cur, cur.fetchall())
    cur.close()
    conn.close()
    return dzg_render("plasiyer_panel.html", bayiler=bayiler, urunler=urunler, siparisler=siparisler)


@duzgunler_bp.route("/api/siparis-ver", methods=["POST"])
@login_required()
def siparis_ver():
    data = request.get_json(silent=True) or {}
    notlar = (data.get("notlar") or "").strip()[:500]
    kalemler_raw = data.get("kalemler") or []
    bayi_id = session["dzg_user_id"] if session.get("dzg_role") == "bayi" else data.get("bayi_id")
    plasiyer_id = session["dzg_user_id"] if session.get("dzg_role") == "plasiyer" else None

    try:
        bayi_id = int(bayi_id)
        if bayi_id <= 0:
            raise ValueError()
    except (TypeError, ValueError):
        return jsonify({
            "ok": False,
            "hata_kodu": "INVALID_BAYI_ID",
            "mesaj": "Geçerli bir bayi seçilmelidir.",
        }), 400

    siparis_no = f"DZG-{random.randint(100000, 999999)}"

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()

        cur.execute("SELECT id, vergi_no, iskonto_orani, durum FROM b2b_bayiler WHERE id = %s", (bayi_id,))
        bayi_row = cur.fetchone()
        if not bayi_row:
            return jsonify({
                "ok": False,
                "hata_kodu": "BAYI_NOT_FOUND",
                "mesaj": "Bayi kaydı bulunamadı.",
            }), 404

        cur.execute("SELECT id FROM b2b_depolar WHERE kod = 'MERKEZ' LIMIT 1")
        merkez_row = cur.fetchone()
        merkez_depo_id = merkez_row["id"] if merkez_row else None

        iskonto = _normalize_iskonto(bayi_row["iskonto_orani"])
        carpan = (100.0 - iskonto) / 100.0

        hazir_kalemler = []
        toplam_tutar = 0.0

        if isinstance(kalemler_raw, list) and len(kalemler_raw) > 0:
            for item in kalemler_raw:
                if not isinstance(item, dict):
                    continue
                try:
                    urun_id = int(item.get("urun_id"))
                    adet = int(item.get("adet") or 0)
                except (TypeError, ValueError):
                    continue
                if adet <= 0 or adet > 100_000:
                    continue

                cur.execute("SELECT * FROM b2b_urunler WHERE id = %s FOR UPDATE", (urun_id,))
                urun = cur.fetchone()
                if not urun:
                    conn.rollback()
                    return jsonify({
                        "ok": False,
                        "hata_kodu": "PRODUCT_NOT_FOUND",
                        "mesaj": f"Ürün bulunamadı (ID: {urun_id}).",
                    }), 400

                mevcut_stok = int(urun["stok_adedi"] or 0)
                if mevcut_stok < adet:
                    conn.rollback()
                    return jsonify({
                        "ok": False,
                        "hata_kodu": "INSUFFICIENT_STOCK",
                        "mesaj": f"{urun['urun_adi']} için yeterli stok yok (Stok: {mevcut_stok}, İstenen: {adet}).",
                    }), 400

                cur.execute(
                    "UPDATE b2b_urunler SET stok_adedi = stok_adedi - %s WHERE id = %s",
                    (adet, urun["id"]),
                )
                birim_fiyat = round(float(urun["liste_fiyati"] or 0) * carpan, 2)
                satir_tutari = round(birim_fiyat * adet, 2)
                toplam_tutar = round(toplam_tutar + satir_tutari, 2)
                hazir_kalemler.append({
                    "urun_id": urun["id"],
                    "stok_kodu": urun["stok_kodu"],
                    "urun_adi": urun["urun_adi"],
                    "adet": adet,
                    "birim_fiyat": birim_fiyat,
                    "satir_tutari": satir_tutari,
                })

        if not hazir_kalemler:
            try:
                toplam_tutar = round(float(data.get("toplam_tutar") or 0), 2)
            except (TypeError, ValueError):
                toplam_tutar = 0.0
            if toplam_tutar <= 0:
                conn.rollback()
                return jsonify({
                    "ok": False,
                    "hata_kodu": "EMPTY_ITEMS_OR_TOTAL",
                    "mesaj": "Geçerli bir sepet tutarı veya ürün kalemi gereklidir.",
                }), 400

        cur.execute("""
            INSERT INTO b2b_siparisler (siparis_no, bayi_id, plasiyer_id, toplam_tutar, durum, notlar)
            VALUES (%s, %s, %s, %s, %s, %s)
            RETURNING id
        """, (siparis_no, bayi_id, plasiyer_id, toplam_tutar, "Onaylandı - Hazırlanıyor", notlar))
        siparis_id = cur.fetchone()["id"]

        for k in hazir_kalemler:
            cur.execute("""
                INSERT INTO b2b_siparis_kalemleri
                (siparis_id, urun_id, stok_kodu, urun_adi, adet, birim_fiyat, satir_tutari)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
            """, (
                siparis_id,
                k["urun_id"],
                k["stok_kodu"],
                k["urun_adi"],
                k["adet"],
                k["birim_fiyat"],
                k["satir_tutari"],
            ))
            _stok_hareket_yaz(
                cur,
                k["urun_id"],
                merkez_depo_id,
                "SATIS_B2B",
                -int(k["adet"]),
                k["birim_fiyat"],
                siparis_no,
                f"Bayi ID: {bayi_id}",
            )

        _logo_kuyruga_ekle(
            cur,
            "b2b_siparisler",
            siparis_id,
            "SATIS_IRSALIYE_B2B",
            {
                "siparis_no": siparis_no,
                "bayi_id": bayi_id,
                "vergi_no": bayi_row["vergi_no"],
                "toplam_tutar": toplam_tutar,
                "kalemler": hazir_kalemler,
            },
        )

        conn.commit()
        return jsonify({
            "ok": True,
            "siparis_no": siparis_no,
            "mesaj": f"{siparis_no} numaralı siparişiniz oluşturuldu ({toplam_tutar:.2f} ₺).",
        })
    except Exception as e:
        if conn:
            conn.rollback()
        return jsonify({"ok": False, "hata_kodu": "SERVER_ERROR", "mesaj": str(e)}), 500
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@duzgunler_bp.route("/api/b2c-siparis", methods=["POST"])
def api_b2c_siparis():
    data = request.get_json(silent=True) or {}
    ad_soyad = (data.get("ad_soyad") or "").strip()[:150]
    telefon = (data.get("telefon") or "").strip()[:40]
    adres = (data.get("adres") or "").strip()[:500]
    kalemler_raw = data.get("kalemler") or []

    if not ad_soyad or not telefon or not isinstance(kalemler_raw, list) or not kalemler_raw:
        return jsonify({
            "ok": False,
            "mesaj": "Ad soyad, telefon ve en az bir ürün zorunludur.",
        }), 400

    siparis_no = f"B2C-{random.randint(100000, 999999)}"
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()

        cur.execute("SELECT id FROM b2b_depolar WHERE kod = 'MERKEZ' LIMIT 1")
        merkez = cur.fetchone()
        merkez_depo_id = merkez["id"] if merkez else None

        hazir_kalemler = []
        toplam_tutar = 0.0

        for item in kalemler_raw:
            if not isinstance(item, dict):
                continue
            try:
                urun_id = int(item.get("urun_id"))
                adet = int(item.get("adet") or 0)
            except (TypeError, ValueError):
                continue
            if adet <= 0 or adet > 1000:
                continue

            cur.execute("SELECT * FROM b2b_urunler WHERE id = %s FOR UPDATE", (urun_id,))
            urun = cur.fetchone()
            if not urun:
                conn.rollback()
                return jsonify({"ok": False, "mesaj": f"Ürün bulunamadı (ID: {urun_id})."}), 404

            mevcut = int(urun["stok_adedi"] or 0)
            if mevcut < adet:
                conn.rollback()
                return jsonify({
                    "ok": False,
                    "mesaj": f"{urun['urun_adi']} için yetersiz stok (Mevcut: {mevcut}).",
                }), 400

            cur.execute(
                "UPDATE b2b_urunler SET stok_adedi = stok_adedi - %s WHERE id = %s",
                (adet, urun["id"]),
            )
            birim_fiyat = round(float(urun["liste_fiyati"] or 0), 2)
            satir = round(birim_fiyat * adet, 2)
            toplam_tutar = round(toplam_tutar + satir, 2)

            hazir_kalemler.append({
                "urun_id": urun["id"],
                "stok_kodu": urun["stok_kodu"],
                "urun_adi": urun["urun_adi"],
                "adet": adet,
                "birim_fiyat": birim_fiyat,
                "satir_tutari": satir,
            })

        if not hazir_kalemler:
            conn.rollback()
            return jsonify({"ok": False, "mesaj": "Geçerli sipariş kalemi bulunamadı."}), 400

        for k in hazir_kalemler:
            _stok_hareket_yaz(
                cur,
                k["urun_id"],
                merkez_depo_id,
                "SATIS_B2C",
                -k["adet"],
                k["birim_fiyat"],
                siparis_no,
                f"B2C Müşteri: {ad_soyad} ({telefon})",
            )

        _logo_kuyruga_ekle(
            cur,
            "b2b_stok_hareketleri",
            siparis_no,
            "B2C_SATIS_FISI",
            {
                "siparis_no": siparis_no,
                "musteri": ad_soyad,
                "telefon": telefon,
                "adres": adres,
                "toplam_tutar": toplam_tutar,
                "kalemler": hazir_kalemler,
            },
        )

        cur.execute("""
            INSERT INTO b2b_iletisim_formlari (form_turu, ad_soyad, firma, telefon, email, mesaj, durum)
            VALUES (%s, %s, %s, %s, %s, %s, 'yeni')
        """, (
            "B2C Hızlı Sipariş",
            ad_soyad,
            "Bireysel (B2C)",
            telefon,
            "",
            f"{siparis_no} | Toplam: {toplam_tutar:.2f} TL | Adres: {adres}",
        ))

        conn.commit()
        return jsonify({
            "ok": True,
            "siparis_no": siparis_no,
            "toplam_tutar": toplam_tutar,
            "mesaj": f"{siparis_no} numaralı B2C siparişiniz alındı ({toplam_tutar:.2f} ₺).",
        })
    except Exception as e:
        if conn:
            conn.rollback()
        return jsonify({"ok": False, "mesaj": str(e)}), 500
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@duzgunler_bp.route("/api/barkod-islem", methods=["POST"])
@login_required()
def api_barkod_islem():
    data = request.get_json(silent=True) or {}
    islem = (data.get("islem") or "").strip().upper()
    barkod = (data.get("barkod") or "").strip()
    depo_kod = (data.get("depo_kod") or "MERKEZ").strip().upper()
    hedef_depo_kod = (data.get("hedef_depo_kod") or "SAHA-ARAC").strip().upper()
    referans_no = (data.get("referans_no") or f"BRK-{random.randint(100000, 999999)}").strip()

    try:
        miktar = int(data.get("miktar") or 1)
    except (TypeError, ValueError):
        miktar = 0

    if islem not in {"MAL_KABUL", "SATIS", "SAYIM", "TRANSFER"} or not barkod or miktar < 0:
        return jsonify({"ok": False, "mesaj": "Geçersiz barkod işlemi veya miktar."}), 400

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()

        urun = _urun_bul_barkod_veya_stok(cur, barkod)
        if not urun:
            return jsonify({"ok": False, "mesaj": f"Barkod/stok kodu bulunamadı: {barkod}"}), 404

        cur.execute("SELECT id, kod FROM b2b_depolar WHERE UPPER(kod) = %s LIMIT 1", (depo_kod,))
        depo = cur.fetchone()
        depo_id = depo["id"] if depo else None

        cur.execute("SELECT id, stok_adedi FROM b2b_urunler WHERE id = %s FOR UPDATE", (urun["id"],))
        kilitli = cur.fetchone()
        mevcut_stok = int(kilitli["stok_adedi"] or 0)
        carpan = int(urun.get("barkod_carpan") or 1)
        islem_adet = miktar * carpan

        if islem == "MAL_KABUL":
            yeni_stok = mevcut_stok + islem_adet
            cur.execute("UPDATE b2b_urunler SET stok_adedi = %s WHERE id = %s", (yeni_stok, urun["id"]))
            _stok_hareket_yaz(cur, urun["id"], depo_id, "MAL_KABUL", islem_adet, urun["liste_fiyati"], referans_no, f"Barkod: {barkod}")
            _logo_kuyruga_ekle(cur, "b2b_stok_hareketleri", referans_no, "MAL_KABUL_FISI", {"stok_kodu": urun["stok_kodu"], "barkod": barkod, "miktar": islem_adet, "depo_kod": depo_kod})

        elif islem == "SATIS":
            if islem_adet <= 0 or mevcut_stok < islem_adet:
                conn.rollback()
                return jsonify({"ok": False, "mesaj": f"Yetersiz stok (Mevcut: {mevcut_stok}, İstenen: {islem_adet})."}), 400
            yeni_stok = mevcut_stok - islem_adet
            cur.execute("UPDATE b2b_urunler SET stok_adedi = %s WHERE id = %s", (yeni_stok, urun["id"]))
            _stok_hareket_yaz(cur, urun["id"], depo_id, "BARKOD_SATIS", -islem_adet, urun["liste_fiyati"], referans_no, f"Barkod: {barkod}")
            _logo_kuyruga_ekle(cur, "b2b_stok_hareketleri", referans_no, "BARKOD_SATIS_FISI", {"stok_kodu": urun["stok_kodu"], "barkod": barkod, "miktar": islem_adet, "depo_kod": depo_kod})

        elif islem == "TRANSFER":
            if islem_adet <= 0 or mevcut_stok < islem_adet:
                conn.rollback()
                return jsonify({"ok": False, "mesaj": f"Transfer için yetersiz stok (Mevcut: {mevcut_stok})."}), 400
            cur.execute("SELECT id FROM b2b_depolar WHERE UPPER(kod) = %s LIMIT 1", (hedef_depo_kod,))
            hedef = cur.fetchone()
            hedef_id = hedef["id"] if hedef else None
            yeni_stok = mevcut_stok
            _stok_hareket_yaz(cur, urun["id"], depo_id, "TRANSFER_CIKIS", -islem_adet, urun["liste_fiyati"], referans_no, f"Hedef: {hedef_depo_kod}")
            _stok_hareket_yaz(cur, urun["id"], hedef_id, "TRANSFER_GIRIS", islem_adet, urun["liste_fiyati"], referans_no, f"Kaynak: {depo_kod}")
            _logo_kuyruga_ekle(cur, "b2b_stok_hareketleri", referans_no, "DEPO_TRANSFER_FISI", {"stok_kodu": urun["stok_kodu"], "miktar": islem_adet, "kaynak_depo": depo_kod, "hedef_depo": hedef_depo_kod})

        else:
            fark = islem_adet - mevcut_stok
            yeni_stok = islem_adet
            cur.execute("UPDATE b2b_urunler SET stok_adedi = %s WHERE id = %s", (yeni_stok, urun["id"]))
            tip = "SAYIM_FAZLA" if fark >= 0 else "SAYIM_EKSIK"
            _stok_hareket_yaz(cur, urun["id"], depo_id, tip, fark, urun["liste_fiyati"], referans_no, f"Sistem:{mevcut_stok} Sayılan:{islem_adet}")
            _logo_kuyruga_ekle(cur, "b2b_stok_hareketleri", referans_no, "SAYIM_FARK_FISI", {"stok_kodu": urun["stok_kodu"], "sistem_stok": mevcut_stok, "sayilan_stok": islem_adet, "fark": fark})

        conn.commit()
        return jsonify({
            "ok": True,
            "islem": islem,
            "referans_no": referans_no,
            "stok_kodu": urun["stok_kodu"],
            "urun_adi": urun["urun_adi"],
            "onceki_stok": mevcut_stok,
            "yeni_stok": yeni_stok,
        })
    except Exception as e:
        if conn:
            conn.rollback()
        return jsonify({"ok": False, "mesaj": str(e)}), 500
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@duzgunler_bp.route("/barkod-demo")
@login_required()
def barkod_demo():
    conn = get_db_connection()
    cur = conn.cursor()
    cur.execute("SELECT id, stok_kodu, urun_adi, stok_adedi, birim FROM b2b_urunler ORDER BY id ASC LIMIT 50")
    urunler = cur.fetchall()
    cur.execute("SELECT kod, ad FROM b2b_depolar WHERE aktif = TRUE ORDER BY id ASC")
    depolar = cur.fetchall()
    cur.execute("""
        SELECT h.*, u.stok_kodu, u.urun_adi
        FROM b2b_stok_hareketleri h
        LEFT JOIN b2b_urunler u ON u.id = h.urun_id
        ORDER BY h.id DESC
        LIMIT 20
    """)
    hareketler = cur.fetchall()
    cur.close()
    conn.close()

    return dzg_render(
        "barkod_demo.html",
        urunler=urunler,
        depolar=depolar,
        hareketler=hareketler,
    )


@duzgunler_bp.route("/plasiyer/bayi-guncelle/<int:bayi_id>", methods=["POST"])
@login_required(role="plasiyer")
def bayi_guncelle(bayi_id):
    iskonto = _normalize_iskonto(request.form.get("iskonto_orani", 15))
    durum = _normalize_bayi_durum(request.form.get("durum", "aktif"))
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute(
            "UPDATE b2b_bayiler SET iskonto_orani = %s, durum = %s WHERE id = %s",
            (iskonto, durum, bayi_id),
        )
        conn.commit()
        flash("Bayi iskonto ve hesap durumu güncellendi.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Güncelleme hatası: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return redirect(url_for("duzgunler.plasiyer_panel"))


@duzgunler_bp.route("/cikis")
def cikis():
    for k in [
        "dzg_user_id", "dzg_role", "dzg_firma_unvani", "dzg_yetkili",
        "dzg_iskonto", "dzg_ad_soyad", "dzg_plasiyer_kodu", "dzg_bolge",
    ]:
        session.pop(k, None)
    flash("Düzgünler B2B oturumunuz sonlandırıldı.", "info")
    return redirect(url_for("duzgunler.index"))


@duzgunler_bp.route("/admin/login", methods=["GET", "POST"])
def admin_login():
    error = None
    if session.get("dzg_admin_auth"):
        return redirect(url_for("duzgunler.admin_panel"))

    if request.method == "POST":
        u_raw = request.form.get("username", "").strip()
        p_raw = request.form.get("password", "").strip()

        if DZG_ADMIN_ENABLED:
            ok_u = hmac.compare_digest(u_raw.encode("utf-8"), DZG_ADMIN_USER.encode("utf-8"))
            ok_p = hmac.compare_digest(p_raw.encode("utf-8"), DZG_ADMIN_PASS.encode("utf-8"))
            if ok_u and ok_p:
                session["dzg_admin_auth"] = True
                session["dzg_admin_name"] = u_raw
                return redirect(url_for("duzgunler.admin_panel"))

        conn = None
        cur = None
        try:
            conn = get_db_connection()
            cur = conn.cursor()
            cur.execute("SELECT * FROM b2b_yoneticiler WHERE kullanici_adi = %s AND aktif = TRUE", (u_raw,))
            yonetici = cur.fetchone()
            if yonetici and check_password_hash(yonetici["sifre_hash"], p_raw):
                session["dzg_admin_auth"] = True
                session["dzg_admin_name"] = yonetici["ad_soyad"]
                return redirect(url_for("duzgunler.admin_panel"))
        except Exception:
            pass
        finally:
            if cur:
                cur.close()
            if conn:
                conn.close()

        if not DZG_ADMIN_ENABLED:
            error = "Yönetici girişi kapalı: Render'da DZG_ADMIN_USER ve DZG_ADMIN_PASS tanımlayın veya veritabanına yönetici ekleyin."
        else:
            error = "Yönetici kullanıcı adı veya şifresi hatalı."

    return dzg_render("admin_login.html", error=error)


@duzgunler_bp.route("/admin/logout", methods=["POST"])
def admin_logout():
    session.pop("dzg_admin_auth", None)
    session.pop("dzg_admin_name", None)
    return redirect(url_for("duzgunler.admin_login"))


@duzgunler_bp.route("/admin")
@dzg_admin_required
def admin_panel():
    sekme = request.args.get("sekme", "gosterge").strip()
    conn = get_db_connection()
    cur = conn.cursor()

    cur.execute("SELECT * FROM b2b_bayiler ORDER BY olusturma_tarihi DESC")
    bayiler = cur.fetchall()

    cur.execute("SELECT * FROM b2b_plasiyerler ORDER BY id DESC")
    plasiyerler = cur.fetchall()

    cur.execute("SELECT * FROM b2b_urunler ORDER BY kategori, id DESC")
    urunler = cur.fetchall()

    cur.execute("""
        SELECT s.*, b.firma_unvani, p.ad_soyad AS plasiyer_adi
        FROM b2b_siparisler s
        LEFT JOIN b2b_bayiler b ON s.bayi_id = b.id
        LEFT JOIN b2b_plasiyerler p ON s.plasiyer_id = p.id
        ORDER BY s.olusturma_tarihi DESC
    """)
    siparisler = siparislere_kalem_ekle(cur, cur.fetchall())

    cur.execute("""
        SELECT o.*, b.firma_unvani, b.vergi_no
        FROM b2b_odemeler o
        LEFT JOIN b2b_bayiler b ON o.bayi_id = b.id
        ORDER BY o.olusturma_tarihi DESC
    """)
    bayi_odemeleri = cur.fetchall()

    cur.execute("SELECT * FROM b2b_odeme_yontemleri ORDER BY sira_no ASC, id ASC")
    odeme_yontemleri = cur.fetchall()

    cur.execute("SELECT * FROM b2b_icerikler ORDER BY bolum ASC, id ASC")
    icerikler = cur.fetchall()

    cur.execute("SELECT * FROM b2b_iletisim_formlari ORDER BY olusturma_tarihi DESC")
    formlar = cur.fetchall()

    cur.execute("SELECT id, kullanici_adi, ad_soyad, rol, aktif, olusturma_tarihi FROM b2b_yoneticiler ORDER BY id ASC")
    yoneticiler = cur.fetchall()

    cur.execute("SELECT * FROM b2b_depolar ORDER BY id ASC")
    depolar = cur.fetchall()

    cur.execute("SELECT * FROM b2b_logo_kuyrugu ORDER BY id DESC LIMIT 200")
    logo_kuyrugu = cur.fetchall()

    cur.close()
    conn.close()

    toplam_ciro = sum(float(s["toplam_tutar"] or 0) for s in siparisler if s["durum"] != "İptal")
    bekleyen_basvurular = [b for b in bayiler if _normalize_bayi_durum(b["durum"]) == "beklemede"]
    yeni_formlar = [f for f in formlar if f["durum"] == "yeni"]

    cari_mutabakat = []
    for b in bayiler:
        b_sip = [s for s in siparisler if s["bayi_id"] == b["id"]]
        b_odm = [o for o in bayi_odemeleri if o["bayi_id"] == b["id"]]
        ozet = hesapla_cari_ozet(b_sip, b_odm)
        cari_mutabakat.append({
            "bayi_id": b["id"],
            "firma_unvani": b["firma_unvani"],
            "vergi_no": b["vergi_no"],
            "toplam_siparis": ozet["toplam_siparis"],
            "onaylanan_odeme": ozet["toplam_odenen"],
            "bekleyen_odeme": ozet["bekleyen_odeme"],
            "net_bakiye": ozet["acik_bakiye"],
        })

    return dzg_render(
        "admin_panel.html",
        sekme=sekme,
        bayiler=bayiler,
        bekleyen_basvurular=bekleyen_basvurular,
        plasiyerler=plasiyerler,
        urunler=urunler,
        siparisler=siparisler,
        bayi_odemeleri=bayi_odemeleri,
        cari_mutabakat=cari_mutabakat,
        odeme_yontemleri=odeme_yontemleri,
        icerikler=icerikler,
        formlar=formlar,
        yeni_formlar=yeni_formlar,
        yoneticiler=yoneticiler,
        depolar=depolar,
        logo_kuyrugu=logo_kuyrugu,
        toplam_ciro=toplam_ciro,
        env_admin_aktif=DZG_ADMIN_ENABLED,
        db_tanimli=bool(DATABASE_URL),
        kdv_orani=KDV_ORANI,
    )


@duzgunler_bp.route("/admin/barkod-sifre", methods=["POST"])
@dzg_admin_required
def admin_barkod_sifre():
    yeni_sifre = (request.form.get("yeni_sifre") or "").strip()
    if len(yeni_sifre) < 4:
        flash("Barkod paneli şifresi en az 4 karakter olmalıdır.", "danger")
        return _admin_redirect("araclar")

    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    if repo_root not in sys.path:
        sys.path.insert(0, repo_root)

    try:
        auth_mod = importlib.import_module("duzgunler.barkod.barkod_auth")
        auth_mod.update_panel_password_in_db(yeni_sifre, get_db_connection)
        flash("Barkod paneli giriş şifresi veritabanında güncellendi.", "success")
    except Exception as e:
        flash(f"Barkod paneli şifresi güncellenemedi: {e}", "danger")
    return _admin_redirect("araclar")


@duzgunler_bp.route("/admin/export/<tur>.csv")
@dzg_admin_required
def admin_export_csv(tur):
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        if tur == "katalog":
            cur.execute("SELECT stok_kodu, urun_adi, kategori, seri, birim, stok_adedi, liste_fiyati FROM b2b_urunler ORDER BY id ASC")
            rows = [
                [r["stok_kodu"], r["urun_adi"], r["kategori"], r["seri"] or "", r["birim"], r["stok_adedi"], r["liste_fiyati"]]
                for r in cur.fetchall()
            ]
            return _csv_response("duzgunler_katalog.csv", ["Stok Kodu", "Urun Adi", "Kategori", "Seri", "Birim", "Stok", "Liste Fiyati"], rows)

        if tur == "siparisler":
            cur.execute("""
                SELECT s.siparis_no, b.firma_unvani, s.durum, s.toplam_tutar, s.notlar
                FROM b2b_siparisler s
                LEFT JOIN b2b_bayiler b ON s.bayi_id = b.id
                ORDER BY s.id DESC
            """)
            rows = [
                [r["siparis_no"], r["firma_unvani"] or "", r["durum"], r["toplam_tutar"], r["notlar"] or ""]
                for r in cur.fetchall()
            ]
            return _csv_response("duzgunler_siparisler.csv", ["Siparis No", "Bayi", "Durum", "Toplam Tutar", "Notlar"], rows)

        if tur == "logo-kuyruk":
            cur.execute("SELECT id, kaynak_tablo, kaynak_id, islem_tipi, durum, deneme_sayisi, payload_json FROM b2b_logo_kuyrugu ORDER BY id DESC")
            rows = [
                [r["id"], r["kaynak_tablo"], r["kaynak_id"], r["islem_tipi"], r["durum"], r["deneme_sayisi"], r["payload_json"]]
                for r in cur.fetchall()
            ]
            return _csv_response("logo_tiger_edge_kuyruk.csv", ["ID", "Kaynak Tablo", "Kaynak ID", "Islem Tipi", "Durum", "Deneme", "Payload"], rows)

        cur.execute("SELECT id, firma_unvani, vergi_no FROM b2b_bayiler ORDER BY id ASC")
        bayiler = cur.fetchall()
        cur.execute("SELECT bayi_id, toplam_tutar, durum FROM b2b_siparisler")
        sips = cur.fetchall()
        cur.execute("SELECT bayi_id, tutar, durum FROM b2b_odemeler")
        odms = cur.fetchall()
        rows = []
        for b in bayiler:
            oz = hesapla_cari_ozet(
                [s for s in sips if s["bayi_id"] == b["id"]],
                [o for o in odms if o["bayi_id"] == b["id"]],
            )
            rows.append([b["firma_unvani"], b["vergi_no"], f"{oz['toplam_siparis']:.2f}", f"{oz['toplam_odenen']:.2f}", f"{oz['acik_bakiye']:.2f}"])
        return _csv_response("duzgunler_cari_mutabakat.csv", ["Bayi", "Vergi No", "Toplam Siparis", "Onaylanan Odeme", "Net Bakiye"], rows)
    finally:
        cur.close()
        conn.close()


@duzgunler_bp.route("/admin/logo-kuyruk/<int:kuyruk_id>/tekrar", methods=["POST"])
@dzg_admin_required
def admin_logo_kuyruk_tekrar(kuyruk_id):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("""
            UPDATE b2b_logo_kuyrugu
            SET durum = 'bekliyor', hata_mesaji = NULL, deneme_sayisi = deneme_sayisi + 1
            WHERE id = %s
        """, (kuyruk_id,))
        conn.commit()
        flash("Logo Tiger Edge kuyruk kaydı yeniden beklemeye alındı.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Kuyruk güncelleme hatası: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return _admin_redirect("araclar")


@duzgunler_bp.route("/admin/bayi-odeme/<int:odeme_id>/durum", methods=["POST"])
@dzg_admin_required
def admin_bayi_odeme_durum(odeme_id):
    durum = request.form.get("durum", "Onaylandı").strip()
    if durum not in ["Onay Bekliyor", "Onaylandı", "İptal"]:
        durum = "Onay Bekliyor"

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("UPDATE b2b_odemeler SET durum = %s WHERE id = %s", (durum, odeme_id))
        conn.commit()
        flash(f"Bayi ödemesi '{durum}' olarak güncellendi ve cari bakiye yenilendi.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Ödeme durumu güncellenemedi: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return _admin_redirect("odemeler")


@duzgunler_bp.route("/admin/bayi/<int:bayi_id>/guncelle", methods=["POST"])
@dzg_admin_required
def admin_bayi_guncelle(bayi_id):
    iskonto = _normalize_iskonto(request.form.get("iskonto_orani", 15))
    durum = _normalize_bayi_durum(request.form.get("durum", "aktif"))
    yeni_sifre = request.form.get("yeni_sifre", "").strip()
    sekme = request.form.get("sekme", "musteriler")
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        if len(yeni_sifre) >= 6:
            cur.execute(
                "UPDATE b2b_bayiler SET iskonto_orani = %s, durum = %s, sifre_hash = %s WHERE id = %s",
                (iskonto, durum, generate_password_hash(yeni_sifre), bayi_id),
            )
        else:
            cur.execute(
                "UPDATE b2b_bayiler SET iskonto_orani = %s, durum = %s WHERE id = %s",
                (iskonto, durum, bayi_id),
            )
        conn.commit()
        flash("Bayi bilgileri güncellendi.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Bayi güncelleme hatası: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return _admin_redirect(sekme)


@duzgunler_bp.route("/admin/bayi/<int:bayi_id>/sil", methods=["POST"])
@dzg_admin_required
def admin_bayi_sil(bayi_id):
    sekme = request.form.get("sekme", "musteriler")
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("DELETE FROM b2b_bayiler WHERE id = %s", (bayi_id,))
        conn.commit()
        flash("Bayi kaydı silindi.", "info")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Silme hatası: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return _admin_redirect(sekme)


@duzgunler_bp.route("/admin/urun/ekle", methods=["POST"])
@dzg_admin_required
def admin_urun_ekle():
    stok_kodu = request.form.get("stok_kodu", "").strip().upper()
    urun_adi = request.form.get("urun_adi", "").strip()
    kategori = request.form.get("kategori", "Genel").strip()
    seri = request.form.get("seri", "").strip()
    liste_fiyati = request.form.get("liste_fiyati", "0").strip()
    stok_adedi = request.form.get("stok_adedi", "0").strip()
    birim = request.form.get("birim", "Adet").strip()
    gorsel_ikon = request.form.get("gorsel_ikon", "bolt").strip() or "bolt"
    gorsel_url_form = request.form.get("gorsel_url", "").strip()
    aciklama = request.form.get("aciklama", "").strip()
    barkod = request.form.get("barkod", "").strip() or stok_kodu

    if not stok_kodu or not urun_adi:
        flash("Stok kodu ve ürün adı zorunludur.", "danger")
        return _admin_redirect("katalog")

    conn = None
    cur = None
    try:
        gorsel_dosya = request.files.get("gorsel_dosya")
        if gorsel_dosya and gorsel_dosya.filename:
            gorsel_url = _urun_gorseli_yukle(gorsel_dosya)
        else:
            gorsel_url = gorsel_url_form or None

        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("""
            INSERT INTO b2b_urunler (stok_kodu, urun_adi, kategori, seri, liste_fiyati, stok_adedi, birim, gorsel_ikon, gorsel_url, aciklama)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING id
        """, (stok_kodu, urun_adi, kategori, seri, float(liste_fiyati), int(stok_adedi), birim, gorsel_ikon, gorsel_url, aciklama))
        urun_id = cur.fetchone()["id"]
        cur.execute("""
            INSERT INTO b2b_barkodlar (urun_id, barkod, birim, carpan)
            VALUES (%s, %s, %s, 1)
            ON CONFLICT (barkod) DO NOTHING
        """, (urun_id, barkod, birim))
        conn.commit()
        flash(f"{urun_adi} ({stok_kodu}) kataloğa eklendi.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Ürün ekleme hatası: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return _admin_redirect("katalog")


@duzgunler_bp.route("/admin/urun/<int:urun_id>/guncelle", methods=["POST"])
@dzg_admin_required
def admin_urun_guncelle(urun_id):
    liste_fiyati = request.form.get("liste_fiyati", "0").strip()
    stok_adedi = request.form.get("stok_adedi", "0").strip()
    gorsel_url_form = request.form.get("gorsel_url", "").strip()
    gorsel_sil = request.form.get("gorsel_sil") == "1"

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("SELECT gorsel_url FROM b2b_urunler WHERE id = %s", (urun_id,))
        mevcut = cur.fetchone()
        if not mevcut:
            flash("Ürün bulunamadı.", "danger")
            return _admin_redirect("katalog")

        gorsel_dosya = request.files.get("gorsel_dosya")
        if gorsel_sil:
            yeni_gorsel_url = None
        elif gorsel_dosya and gorsel_dosya.filename:
            yeni_gorsel_url = _urun_gorseli_yukle(gorsel_dosya)
        elif gorsel_url_form:
            yeni_gorsel_url = gorsel_url_form
        else:
            yeni_gorsel_url = mevcut.get("gorsel_url")

        cur.execute(
            "UPDATE b2b_urunler SET liste_fiyati = %s, stok_adedi = %s, gorsel_url = %s WHERE id = %s",
            (float(liste_fiyati), int(stok_adedi), yeni_gorsel_url, urun_id),
        )
        conn.commit()
        flash("Ürün fiyat, stok ve görsel bilgisi güncellendi.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Güncelleme hatası: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return _admin_redirect("katalog")


@duzgunler_bp.route("/admin/urun/<int:urun_id>/sil", methods=["POST"])
@dzg_admin_required
def admin_urun_sil(urun_id):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("DELETE FROM b2b_urunler WHERE id = %s", (urun_id,))
        conn.commit()
        flash("Ürün katalogdan silindi.", "info")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Silme hatası: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return _admin_redirect("katalog")


@duzgunler_bp.route("/admin/siparis/<int:siparis_id>/durum", methods=["POST"])
@dzg_admin_required
def admin_siparis_durum(siparis_id):
    yeni_durum = request.form.get("durum", "Onaylandı - Hazırlanıyor").strip()
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("SELECT durum, siparis_no FROM b2b_siparisler WHERE id = %s FOR UPDATE", (siparis_id,))
        sip = cur.fetchone()
        if not sip:
            flash("Sipariş bulunamadı.", "danger")
            return _admin_redirect("siparisler")

        eski_durum = sip["durum"] or ""
        cur.execute("SELECT urun_id, adet FROM b2b_siparis_kalemleri WHERE siparis_id = %s", (siparis_id,))
        kalemler = cur.fetchall()

        if eski_durum != "İptal" and yeni_durum == "İptal":
            for k in kalemler:
                if k["urun_id"] and int(k["adet"] or 0) > 0:
                    cur.execute(
                        "UPDATE b2b_urunler SET stok_adedi = stok_adedi + %s WHERE id = %s",
                        (int(k["adet"]), k["urun_id"]),
                    )
                    _stok_hareket_yaz(cur, k["urun_id"], None, "IPTAL_IADE", int(k["adet"]), 0, sip["siparis_no"], "Sipariş iptali")
        elif eski_durum == "İptal" and yeni_durum != "İptal":
            for k in kalemler:
                if k["urun_id"] and int(k["adet"] or 0) > 0:
                    cur.execute(
                        "UPDATE b2b_urunler SET stok_adedi = GREATEST(0, stok_adedi - %s) WHERE id = %s",
                        (int(k["adet"]), k["urun_id"]),
                    )
                    _stok_hareket_yaz(cur, k["urun_id"], None, "SATIS_B2B", -int(k["adet"]), 0, sip["siparis_no"], "İptal geri alındı")

        cur.execute("UPDATE b2b_siparisler SET durum = %s WHERE id = %s", (yeni_durum, siparis_id))
        conn.commit()
        flash("Sipariş durumu ve kalem stok hareketleri güncellendi.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Sipariş güncelleme hatası: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return _admin_redirect("siparisler")


@duzgunler_bp.route("/admin/odeme/ekle", methods=["POST"])
@dzg_admin_required
def admin_odeme_ekle():
    kod = request.form.get("kod", "").strip().upper()
    baslik = request.form.get("baslik", "").strip()
    aciklama = request.form.get("aciklama", "").strip()
    detay = request.form.get("iban_veya_detay", "").strip()
    sira_no = int(request.form.get("sira_no", "1") or "1")
    if not kod or not baslik:
        flash("Ödeme kodu ve başlığı zorunludur.", "danger")
        return _admin_redirect("odemeler")
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("""
            INSERT INTO b2b_odeme_yontemleri (kod, baslik, aciklama, iban_veya_detay, aktif, sira_no)
            VALUES (%s, %s, %s, %s, TRUE, %s)
        """, (kod, baslik, aciklama, detay, sira_no))
        conn.commit()
        flash("Yeni ödeme yöntemi eklendi.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Ödeme yöntemi hatası: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return _admin_redirect("odemeler")


@duzgunler_bp.route("/admin/odeme/<int:odeme_id>/guncelle", methods=["POST"])
@dzg_admin_required
def admin_odeme_guncelle(odeme_id):
    baslik = request.form.get("baslik", "").strip()
    aciklama = request.form.get("aciklama", "").strip()
    detay = request.form.get("iban_veya_detay", "").strip()
    aktif = request.form.get("aktif") == "1"
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("""
            UPDATE b2b_odeme_yontemleri
            SET baslik = %s, aciklama = %s, iban_veya_detay = %s, aktif = %s
            WHERE id = %s
        """, (baslik, aciklama, detay, aktif, odeme_id))
        conn.commit()
        flash("Ödeme yöntemi güncellendi.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Güncelleme hatası: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return _admin_redirect("odemeler")


@duzgunler_bp.route("/admin/icerik/kaydet", methods=["POST"])
@dzg_admin_required
def admin_icerik_kaydet():
    bolum = request.form.get("bolum", "sayfa").strip()
    slug = request.form.get("slug", "").strip().lower()
    baslik = request.form.get("baslik", "").strip()
    icerik = request.form.get("icerik", "").strip()
    sekme = request.form.get("sekme", "icerik").strip()

    if not slug or not baslik:
        flash("İçerik slug ve başlığı zorunludur.", "danger")
        return _admin_redirect(sekme)

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("""
            INSERT INTO b2b_icerikler (bolum, slug, baslik, icerik, guncelleme_tarihi)
            VALUES (%s, %s, %s, %s, CURRENT_TIMESTAMP)
            ON CONFLICT (slug) DO UPDATE
            SET bolum = EXCLUDED.bolum,
                baslik = EXCLUDED.baslik,
                icerik = EXCLUDED.icerik,
                guncelleme_tarihi = CURRENT_TIMESTAMP
        """, (bolum, slug, baslik, icerik))
        conn.commit()
        flash("İçerik başarıyla kaydedildi.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"İçerik kayıt hatası: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return _admin_redirect(sekme)


@duzgunler_bp.route("/admin/form/ekle", methods=["POST"])
@dzg_admin_required
def admin_form_ekle():
    form_turu = request.form.get("form_turu", "İletişim Formu").strip()
    ad_soyad = request.form.get("ad_soyad", "").strip()
    firma = request.form.get("firma", "").strip()
    telefon = request.form.get("telefon", "").strip()
    email = request.form.get("email", "").strip()
    mesaj = request.form.get("mesaj", "").strip()
    sekme = request.form.get("sekme", "iletisim-formlari").strip()

    if not ad_soyad or not mesaj:
        flash("Ad soyad ve mesaj zorunludur.", "danger")
        return _admin_redirect(sekme)

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("""
            INSERT INTO b2b_iletisim_formlari (form_turu, ad_soyad, firma, telefon, email, mesaj, durum)
            VALUES (%s, %s, %s, %s, %s, %s, 'yeni')
        """, (form_turu, ad_soyad, firma, telefon, email, mesaj))
        conn.commit()
        flash("Form kaydı eklendi.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Kayıt hatası: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return _admin_redirect(sekme)


@duzgunler_bp.route("/admin/form/<int:form_id>/durum", methods=["POST"])
@dzg_admin_required
def admin_form_durum(form_id):
    durum = request.form.get("durum", "incelendi").strip()
    sekme = request.form.get("sekme", "iletisim-formlari").strip()
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("UPDATE b2b_iletisim_formlari SET durum = %s WHERE id = %s", (durum, form_id))
        conn.commit()
        flash("Form durumu güncellendi.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Güncelleme hatası: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return _admin_redirect(sekme)


@duzgunler_bp.route("/admin/plasiyer/ekle", methods=["POST"])
@dzg_admin_required
def admin_plasiyer_ekle():
    kod = request.form.get("plasiyer_kodu", "").strip().upper()
    ad_soyad = request.form.get("ad_soyad", "").strip()
    bolge = request.form.get("bolge", "").strip()
    telefon = request.form.get("telefon", "").strip()
    email = request.form.get("email", "").strip().lower()
    sifre = request.form.get("sifre", "").strip()

    if not all([kod, ad_soyad, bolge, email, sifre]):
        flash("Satış temsilcisi eklemek için tüm zorunlu alanları doldurun.", "danger")
        return _admin_redirect("satis-temsilcileri")

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("""
            INSERT INTO b2b_plasiyerler (plasiyer_kodu, ad_soyad, bolge, telefon, email, sifre_hash, aktif)
            VALUES (%s, %s, %s, %s, %s, %s, TRUE)
        """, (kod, ad_soyad, bolge, telefon, email, generate_password_hash(sifre)))
        conn.commit()
        flash(f"{ad_soyad} ({kod}) satış temsilcisi olarak eklendi.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Ekleme hatası: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return _admin_redirect("satis-temsilcileri")


@duzgunler_bp.route("/admin/plasiyer/<int:plasiyer_id>/durum", methods=["POST"])
@dzg_admin_required
def admin_plasiyer_durum(plasiyer_id):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("UPDATE b2b_plasiyerler SET aktif = NOT aktif WHERE id = %s", (plasiyer_id,))
        conn.commit()
        flash("Satış temsilcisi durumu değiştirildi.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Hata: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return _admin_redirect("satis-temsilcileri")


@duzgunler_bp.route("/admin/yonetici/ekle", methods=["POST"])
@dzg_admin_required
def admin_yonetici_ekle():
    kullanici_adi = request.form.get("kullanici_adi", "").strip()
    ad_soyad = request.form.get("ad_soyad", "").strip()
    rol = request.form.get("rol", "admin").strip()
    sifre = request.form.get("sifre", "").strip()

    if not all([kullanici_adi, ad_soyad, sifre]):
        flash("Yönetici kullanıcı adı, ad soyad ve şifre zorunludur.", "danger")
        return _admin_redirect("yoneticiler")

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("""
            INSERT INTO b2b_yoneticiler (kullanici_adi, ad_soyad, rol, sifre_hash, aktif)
            VALUES (%s, %s, %s, %s, TRUE)
        """, (kullanici_adi, ad_soyad, rol, generate_password_hash(sifre)))
        conn.commit()
        flash(f"{ad_soyad} yönetici olarak eklendi.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Yönetici ekleme hatası: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return _admin_redirect("yoneticiler")


@duzgunler_bp.route("/admin/yonetici/<int:yonetici_id>/durum", methods=["POST"])
@dzg_admin_required
def admin_yonetici_durum(yonetici_id):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("UPDATE b2b_yoneticiler SET aktif = NOT aktif WHERE id = %s", (yonetici_id,))
        conn.commit()
        flash("Yönetici aktiflik durumu güncellendi.", "success")
    except Exception as e:
        if conn:
            conn.rollback()
        flash(f"Hata: {e}", "danger")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
    return _admin_redirect("yoneticiler")


@duzgunler_bp.route("/admin/araclar/db-yenile", methods=["POST"])
@dzg_admin_required
def admin_araclar_db_yenile():
    init_db()
    flash("Veritabanı tabloları ve varsayılan kayıtlar kontrol edildi / güncellendi.", "success")
    return _admin_redirect("araclar")


def _load_barkod_modules():
    barkod_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "barkod")
    panel_path = os.path.join(barkod_dir, "panel_bp.py")
    queue_path = os.path.join(barkod_dir, "barkod_queue_ext.py")
    if not os.path.exists(panel_path):
        raise FileNotFoundError(f"panel_bp.py bulunamadı: {panel_path}")

    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    if repo_root not in sys.path:
        sys.path.insert(0, repo_root)

    panel_mod = importlib.import_module("duzgunler.barkod.panel_bp")

    queue_mod = None
    if os.path.exists(queue_path):
        queue_mod = importlib.import_module("duzgunler.barkod.barkod_queue_ext")

    return panel_mod, queue_mod


def _attach_barkod_to_app(flask_app):
    try:
        panel_mod, queue_mod = _load_barkod_modules()
    except Exception as exc:
        print(f"[DZG-BARKOD] modul yukleme hatasi: {exc}")
        return

    if not panel_mod or not hasattr(panel_mod, "barkod_panel_bp"):
        print("[DZG-BARKOD] barkod_panel_bp bulunamadi.")
        return

    bp = panel_mod.barkod_panel_bp

    if hasattr(panel_mod, "init_barkod_panel"):
        if "duzgunler_barkod_login" not in flask_app.view_functions:
            panel_mod.init_barkod_panel(flask_app)
            print(f"[DZG-BARKOD] init_barkod_panel baglandi (prefix={bp.url_prefix})")
    elif bp.name not in flask_app.blueprints:
        flask_app.register_blueprint(bp)
        print(f"[DZG-BARKOD] blueprint kaydedildi (name={bp.name}, prefix={bp.url_prefix})")

    if queue_mod and hasattr(queue_mod, "register_barkod_queue_routes"):
        try:
            if bp.name not in flask_app.blueprints:
                queue_mod.register_barkod_queue_routes(bp, panel_mod.get_pg_conn, panel_mod._ensure_schema)
        except AssertionError:
            pass

        queue_rule = f"{(bp.url_prefix or '/duzgunler/barkod').rstrip('/')}/api/logo-queue"
        if "dzg_barkod_api_logo_queue" not in flask_app.view_functions:
            def _dzg_api_logo_queue():
                if hasattr(panel_mod, "_ensure_schema"):
                    try:
                        panel_mod._ensure_schema()
                    except Exception:
                        pass
                conn = panel_mod.get_pg_conn()
                cur = conn.cursor()
                try:
                    cur.execute("SELECT * FROM b2b_logo_kuyrugu ORDER BY id DESC LIMIT 100")
                    rows = [dict(r) for r in cur.fetchall()]
                    return jsonify({"ok": True, "items": rows})
                finally:
                    cur.close()
                    conn.close()

            flask_app.add_url_rule(
                queue_rule,
                endpoint="dzg_barkod_api_logo_queue",
                view_func=_dzg_api_logo_queue,
                methods=["GET"],
            )


def init_duzgunler_app(flask_app):
    if "duzgunler" not in flask_app.blueprints:
        flask_app.register_blueprint(duzgunler_bp)
    _attach_barkod_to_app(flask_app)


def create_standalone_app():
    flask_app = Flask(
        __name__,
        template_folder="templates",
        static_folder="static",
        static_url_path="/duzgunler/static",
    )
    flask_app.wsgi_app = ProxyFix(flask_app.wsgi_app, x_for=1, x_proto=1, x_host=1)
    secret = (os.environ.get("FLASK_SECRET_KEY") or os.environ.get("SECRET_KEY") or "").strip()
    if not secret:
        secret = secrets.token_hex(32)
    flask_app.secret_key = secret
    flask_app.config.update(
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=bool(os.environ.get("RENDER")) or os.environ.get("SESSION_COOKIE_SECURE") == "1",
    )
    init_duzgunler_app(flask_app)

    @flask_app.route("/")
    def _root_to_duzgunler():
        return redirect(url_for("duzgunler.index"))

    @flask_app.route("/healthz")
    def _healthz():
        return "ok", 200

    if DATABASE_URL:
        init_db()
    return flask_app


if "app" not in globals():
    app = create_standalone_app()
