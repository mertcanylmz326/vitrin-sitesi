import json
import os
import random
from decimal import Decimal
import requests
from flask import jsonify, render_template_string, request

try:
    import psycopg2
    import psycopg2.extras
    HAS_PG = True
except Exception:
    HAS_PG = False

SHEETS_API_URL = os.environ.get(
    "SHEETS_API_URL",
    "https://script.google.com/macros/s/AKfycbwHyutU3ACssUGJQtPmUTv9eDIVULVJZF_RmnsckrHvNCyK3dzyfuYadqzV2OwrD6AoHw/exec",
).strip()
LOGO_API_URL = os.environ.get("LOGO_API_URL", "").strip().rstrip("/")
LOGO_API_KEY = os.environ.get("LOGO_API_KEY", "").strip()
LOGO_AGENT_KEY = os.environ.get("LOGO_AGENT_KEY", "").strip()
SUPABASE_DB_URL = os.environ.get(
    "SUPABASE_DB_URL",
    os.environ.get("DATABASE_URL", ""),
).strip()

MEMORY_QUEUE = []


def clean_code(val):
    return str(val or "").strip()


def normalize_payload_code(payload):
    p = dict(payload or {})
    code = clean_code(p.get("stok_kodu") or p.get("barcode") or p.get("newBarcode"))
    if code:
        p["stok_kodu"] = code
        p["barcode"] = code
    if p.get("targetBarcode"):
        p["targetBarcode"] = clean_code(p.get("targetBarcode"))
    if p.get("newBarcode"):
        p["newBarcode"] = clean_code(p.get("newBarcode"))
    return p


def enqueue_payload(payload):
    MEMORY_QUEUE.append({"payload": normalize_payload_code(payload)})
    return len(MEMORY_QUEUE)


def num_val(v):
    if isinstance(v, Decimal):
        return float(v)
    try:
        return float(v)
    except Exception:
        return 0.0


def get_pg_conn():
    if not HAS_PG:
        raise RuntimeError("psycopg2-binary kurulu değil")
    if not SUPABASE_DB_URL:
        raise RuntimeError("SUPABASE_DB_URL veya DATABASE_URL tanımlı değil")
    return psycopg2.connect(SUPABASE_DB_URL, connect_timeout=10)


def _ensure_queue_and_ledger_tables(cur):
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
        INSERT INTO b2b_depolar (kod, ad, aktif)
        VALUES ('MERKEZ', 'Merkez Depo', TRUE), ('SAHA-ARAC', 'Saha / Plasiyer Araç Deposu', TRUE)
        ON CONFLICT (kod) DO NOTHING;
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


def _write_stock_move_and_logo_queue(cur, urun_id, hareket_tipi, miktar, birim_fiyat, ref_no, note, islem_tipi, payload_obj):
    cur.execute("SELECT id FROM b2b_depolar WHERE kod='MERKEZ' LIMIT 1")
    dep = cur.fetchone()
    depo_id = dep[0] if dep else None
    cur.execute("""
        INSERT INTO b2b_stok_hareketleri
        (urun_id, depo_id, hareket_tipi, miktar, birim_fiyat, referans_no, aciklama)
        VALUES (%s, %s, %s, %s, %s, %s, %s)
    """, (urun_id, depo_id, hareket_tipi, int(round(miktar)), num_val(birim_fiyat), ref_no, note))
    cur.execute("""
        INSERT INTO b2b_logo_kuyrugu (kaynak_tablo, kaynak_id, islem_tipi, payload_json, durum)
        VALUES ('b2b_stok_hareketleri', %s, %s, %s, 'bekliyor')
    """, (ref_no, islem_tipi, json.dumps(payload_obj, ensure_ascii=False, default=str)))


def logo_configured():
    return bool(LOGO_API_URL)


def logo_headers():
    h = {"Content-Type": "application/json"}
    if LOGO_API_KEY:
        h["Authorization"] = f"Bearer {LOGO_API_KEY}"
        h["X-API-Key"] = LOGO_API_KEY
    return h


def fetch_logo_items():
    if not logo_configured():
        return []
    r = requests.get(f"{LOGO_API_URL}/items", headers=logo_headers(), timeout=20)
    r.raise_for_status()
    data = r.json()
    raw_items = data.get("items") if isinstance(data, dict) else data
    items = []
    for it in (raw_items or []):
        code = clean_code(it.get("stok_kodu") or it.get("code") or it.get("barcode"))
        if not code:
            continue
        items.append({
            "id": it.get("id"),
            "source": "Logo Tiger Edge",
            "stok_kodu": code,
            "barcode": code,
            "name": str(it.get("urun_adi") or it.get("name") or "").strip(),
            "category": str(it.get("kategori") or it.get("category") or "Logo").strip(),
            "unit": str(it.get("birim") or it.get("unit") or "Adet").strip(),
            "shelf": str(it.get("seri") or it.get("shelf") or "LOGO").strip(),
            "price": num_val(it.get("liste_fiyati") or it.get("price") or 0),
            "stock": num_val(it.get("stok_adedi") or it.get("stock") or 0),
            "description": str(it.get("aciklama") or it.get("description") or "").strip(),
        })
    return items


def send_to_logo(payload):
    if not logo_configured():
        return {"ok": False, "error": "Logo Tiger Edge API adresi (LOGO_API_URL) tanımlanmadı"}
    p = normalize_payload_code(payload)
    r = requests.post(f"{LOGO_API_URL}/action", json=p, headers=logo_headers(), timeout=20)
    r.raise_for_status()
    data = r.json()
    if isinstance(data, dict):
        code_out = clean_code(data.get("stok_kodu") or data.get("barcode") or p.get("stok_kodu"))
        data["stok_kodu"] = code_out
        data["barcode"] = code_out
    return data


def send_to_sheets(payload):
    if not SHEETS_API_URL:
        return {"ok": False, "error": "SHEETS_API_URL tanımlanmadı"}
    p = normalize_payload_code(payload)
    action = str(p.get("action", "scan")).strip().lower()
    stok_kodu = clean_code(p.get("stok_kodu") or p.get("barcode"))
    if action == "scan" and float(p.get("delta", -1)) == 0:
        r = requests.get(SHEETS_API_URL, params={"stok_kodu": stok_kodu, "barcode": stok_kodu}, timeout=25)
    else:
        r = requests.post(SHEETS_API_URL, json=p, timeout=25)
    r.raise_for_status()
    data = r.json()
    if isinstance(data, dict):
        code_out = clean_code(data.get("stok_kodu") or data.get("barcode") or stok_kodu)
        data["stok_kodu"] = code_out
        data["barcode"] = code_out
    return data


def fetch_sheets_items():
    if not SHEETS_API_URL:
        return []
    r = requests.get(SHEETS_API_URL, params={"action": "list"}, timeout=25)
    r.raise_for_status()
    data = r.json()
    items = []
    for it in (data.get("items") or []):
        it_copy = dict(it)
        code = clean_code(it_copy.get("stok_kodu") or it_copy.get("barcode"))
        if not code:
            continue
        it_copy["stok_kodu"] = code
        it_copy["barcode"] = code
        it_copy["source"] = "Google Sheets"
        it_copy["price"] = num_val(it_copy.get("price", 0))
        items.append(it_copy)
    return items


def fetch_supabase_items():
    conn = get_pg_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("""
                SELECT id, stok_kodu, urun_adi, kategori, seri, liste_fiyati, stok_adedi, birim, aciklama
                FROM b2b_urunler
                ORDER BY id ASC
            """)
            rows = cur.fetchall()
            items = []
            for r in rows:
                code = clean_code(r.get("stok_kodu"))
                if not code:
                    continue
                items.append({
                    "id": r.get("id"),
                    "source": "Supabase",
                    "stok_kodu": code,
                    "barcode": code,
                    "name": str(r.get("urun_adi") or "").strip(),
                    "category": str(r.get("kategori") or "B2B").strip(),
                    "unit": str(r.get("birim") or "Adet").strip(),
                    "shelf": str(r.get("seri") or "B2B").strip(),
                    "price": num_val(r.get("liste_fiyati")),
                    "stock": num_val(r.get("stok_adedi")),
                    "description": str(r.get("aciklama") or "").strip(),
                })
            return items
    finally:
        conn.close()


def fetch_customers():
    conn = get_pg_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("""
                SELECT id, firma_unvani, yetkili_ad_soyad, telefon, sehir, iskonto_orani, durum
                FROM b2b_bayiler
                ORDER BY id DESC
            """)
            rows = cur.fetchall()
            return [
                {
                    "id": r.get("id"),
                    "firma_unvani": str(r.get("firma_unvani") or "").strip(),
                    "yetkili": str(r.get("yetkili_ad_soyad") or "").strip(),
                    "telefon": str(r.get("telefon") or "").strip(),
                    "sehir": str(r.get("sehir") or "").strip(),
                    "iskonto": num_val(r.get("iskonto_orani")),
                    "durum": str(r.get("durum") or "aktif").strip().lower(),
                }
                for r in rows
            ]
    finally:
        conn.close()


def add_customer(payload):
    firma = str(payload.get("firma_unvani") or "").strip()
    if not firma:
        return {"ok": False, "error": "Firma ünvanı zorunludur"}
    yetkili = str(payload.get("yetkili") or "").strip()
    telefon = str(payload.get("telefon") or "").strip()
    sehir = str(payload.get("sehir") or "İstanbul").strip()
    iskonto = num_val(payload.get("iskonto", 0))
    conn = get_pg_conn()
    try:
        with conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute("""
                    INSERT INTO b2b_bayiler (firma_unvani, yetkili_ad_soyad, telefon, sehir, iskonto_orani, durum)
                    VALUES (%s, %s, %s, %s, %s, 'aktif')
                    RETURNING id, firma_unvani
                """, (firma, yetkili, telefon, sehir, iskonto))
                row = cur.fetchone()
                return {"ok": True, "id": row["id"], "firma_unvani": row["firma_unvani"]}
    finally:
        conn.close()


def fetch_orders():
    conn = get_pg_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("""
                SELECT s.id, s.siparis_no, s.bayi_id, b.firma_unvani, s.toplam_tutar, s.durum, s.notlar, s.olusturma_tarihi
                FROM b2b_siparisler s
                LEFT JOIN b2b_bayiler b ON b.id = s.bayi_id
                ORDER BY s.id DESC
                LIMIT 100
            """)
            orders = [
                {
                    "id": r.get("id"),
                    "siparis_no": str(r.get("siparis_no") or "").strip(),
                    "bayi_id": r.get("bayi_id"),
                    "firma_unvani": str(r.get("firma_unvani") or "Genel Müşteri").strip(),
                    "toplam_tutar": num_val(r.get("toplam_tutar")),
                    "durum": str(r.get("durum") or "Beklemede").strip(),
                    "notlar": str(r.get("notlar") or "").strip(),
                    "tarih": str(r.get("olusturma_tarihi") or "")[:19],
                }
                for r in cur.fetchall()
            ]

            cur.execute("""
                SELECT id, siparis_id, stok_kodu, urun_adi, adet, birim_fiyat, satir_tutari
                FROM b2b_siparis_kalemleri
                ORDER BY id DESC
                LIMIT 200
            """)
            items = [
                {
                    "id": k.get("id"),
                    "siparis_id": k.get("siparis_id"),
                    "stok_kodu": clean_code(k.get("stok_kodu")),
                    "urun_adi": str(k.get("urun_adi") or "").strip(),
                    "adet": num_val(k.get("adet")),
                    "birim_fiyat": num_val(k.get("birim_fiyat")),
                    "satir_tutari": num_val(k.get("satir_tutari")),
                }
                for k in cur.fetchall()
            ]
            return {"orders": orders, "items": items}
    finally:
        conn.close()


def update_order_status(order_id, status):
    conn = get_pg_conn()
    try:
        with conn:
            with conn.cursor() as cur:
                cur.execute("UPDATE b2b_siparisler SET durum=%s WHERE id=%s", (status, order_id))
        return {"ok": True}
    finally:
        conn.close()


def fetch_payments_and_ledger():
    conn = get_pg_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("""
                SELECT o.id, o.bayi_id, b.firma_unvani, o.tutar, o.odeme_yontemi, o.aciklama, o.durum, o.olusturma_tarihi
                FROM b2b_odemeler o
                LEFT JOIN b2b_bayiler b ON b.id = o.bayi_id
                ORDER BY o.id DESC
                LIMIT 100
            """)
            payments = [
                {
                    "id": p.get("id"),
                    "bayi_id": p.get("bayi_id"),
                    "firma_unvani": str(p.get("firma_unvani") or "Cari Kayıt").strip(),
                    "tutar": num_val(p.get("tutar")),
                    "yontem": str(p.get("odeme_yontemi") or "Havale/EFT").strip(),
                    "aciklama": str(p.get("aciklama") or "").strip(),
                    "durum": str(p.get("durum") or "Onaylı").strip(),
                    "tarih": str(p.get("olusturma_tarihi") or "")[:19],
                }
                for p in cur.fetchall()
            ]

            cur.execute("""
                SELECT id, tenant_id, entry_type, amount, description, ref_order_code, created_at
                FROM b2b_ledger
                ORDER BY id DESC
                LIMIT 100
            """)
            ledger = [
                {
                    "id": l.get("id"),
                    "entry_type": str(l.get("entry_type") or "").strip(),
                    "amount": num_val(l.get("amount")),
                    "description": str(l.get("description") or "").strip(),
                    "ref_code": str(l.get("ref_order_code") or "").strip(),
                    "tarih": str(l.get("created_at") or "")[:19],
                }
                for l in cur.fetchall()
            ]
            return {"payments": payments, "ledger": ledger}
    finally:
        conn.close()


def add_payment(payload):
    bayi_id = payload.get("bayi_id")
    tutar = num_val(payload.get("tutar", 0))
    yontem = str(payload.get("yontem") or "Nakit / Havale").strip()
    aciklama = str(payload.get("aciklama") or "").strip()
    if tutar <= 0:
        return {"ok": False, "error": "Ödeme tutarı 0'dan büyük olmalıdır"}
    b_id = int(bayi_id) if str(bayi_id or "").isdigit() else None
    conn = get_pg_conn()
    try:
        with conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute("""
                    INSERT INTO b2b_odemeler (bayi_id, tutar, odeme_yontemi, aciklama, durum)
                    VALUES (%s, %s, %s, %s, 'Onaylı')
                    RETURNING id
                """, (b_id, tutar, yontem, aciklama))
                row = cur.fetchone()
                return {"ok": True, "id": row["id"]}
    finally:
        conn.close()


def supabase_action(payload):
    p = normalize_payload_code(payload)
    action = str(p.get("action", "scan")).strip().lower()
    stok_kodu = clean_code(p.get("stok_kodu") or p.get("barcode"))
    note = str(p.get("note") or "").strip()[:300]
    ref_no = f"BRK-{random.randint(100000, 999999)}"
    conn = get_pg_conn()
    try:
        with conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                _ensure_queue_and_ledger_tables(cur)

                if action == "add":
                    name = str(p.get("name") or "").strip()
                    category = str(p.get("category") or "LED Aydınlatma").strip()
                    unit = str(p.get("unit") or "Adet").strip()
                    shelf = str(p.get("shelf") or "").strip()
                    stock = int(round(num_val(p.get("stock", 0))))
                    price = num_val(p.get("price", 0))
                    if not stok_kodu or not name:
                        return {"ok": False, "error": "Stok Kodu ve Ürün Adı zorunlu"}
                    cur.execute("SELECT id FROM b2b_urunler WHERE LOWER(TRIM(stok_kodu)) = LOWER(%s)", (stok_kodu,))
                    if cur.fetchone():
                        return {"ok": False, "error": "Bu stok kodu Supabase'de zaten var"}
                    cur.execute("""
                        INSERT INTO b2b_urunler (stok_kodu, urun_adi, kategori, seri, liste_fiyati, stok_adedi, birim)
                        VALUES (%s, %s, %s, %s, %s, %s, %s)
                        RETURNING id, stok_kodu, urun_adi, kategori, seri, liste_fiyati, stok_adedi, birim
                    """, (stok_kodu, name, category, shelf, price, stock, unit))
                    row = cur.fetchone()
                    _write_stock_move_and_logo_queue(
                        cur, row["id"], "KART_EKLE", stock, price, ref_no, note or "Yeni malzeme kartı",
                        "MALZEME_KART_EKLE", {"stok_kodu": row["stok_kodu"], "urun_adi": row["urun_adi"], "stok": stock, "fiyat": price}
                    )
                    return {
                        "ok": True, "ref_no": ref_no,
                        "stok_kodu": row["stok_kodu"], "barcode": row["stok_kodu"],
                        "name": row["urun_adi"], "category": row["kategori"], "shelf": row["seri"],
                        "price": num_val(row["liste_fiyati"]), "stock": num_val(row["stok_adedi"]), "unit": row["birim"],
                    }

                if action == "update":
                    target = clean_code(p.get("targetBarcode") or stok_kodu)
                    new_code = clean_code(p.get("newBarcode") or stok_kodu)
                    name = str(p.get("name") or "").strip()
                    category = str(p.get("category") or "LED Aydınlatma").strip()
                    unit = str(p.get("unit") or "Adet").strip()
                    shelf = str(p.get("shelf") or "").strip()
                    stock = int(round(num_val(p.get("stock", 0))))
                    price = num_val(p.get("price", 0))
                    cur.execute("""
                        UPDATE b2b_urunler
                        SET stok_kodu=%s, urun_adi=%s, kategori=%s, seri=%s, stok_adedi=%s, birim=%s,
                            liste_fiyati = CASE WHEN %s > 0 THEN %s ELSE liste_fiyati END
                        WHERE LOWER(TRIM(stok_kodu))=LOWER(%s)
                        RETURNING id, stok_kodu, urun_adi, kategori, seri, liste_fiyati, stok_adedi, birim
                    """, (new_code, name, category, shelf, stock, unit, price, price, target))
                    row = cur.fetchone()
                    if not row:
                        return {"ok": False, "error": "Supabase'de güncellenecek kayıt bulunamadı"}
                    _write_stock_move_and_logo_queue(
                        cur, row["id"], "KART_GUNCELLE", 0, row["liste_fiyati"], ref_no, note or "Kart güncelleme",
                        "MALZEME_KART_GUNCELLE", {"stok_kodu": row["stok_kodu"], "urun_adi": row["urun_adi"], "stok": stock}
                    )
                    return {
                        "ok": True, "ref_no": ref_no,
                        "stok_kodu": row["stok_kodu"], "barcode": row["stok_kodu"],
                        "name": row["urun_adi"], "category": row["kategori"], "shelf": row["seri"],
                        "price": num_val(row["liste_fiyati"]), "stock": num_val(row["stok_adedi"]), "unit": row["birim"],
                    }

                if action == "delete":
                    cur.execute(
                        "DELETE FROM b2b_urunler WHERE LOWER(TRIM(stok_kodu))=LOWER(%s) RETURNING stok_kodu, urun_adi",
                        (stok_kodu,),
                    )
                    row = cur.fetchone()
                    if not row:
                        return {"ok": False, "error": "Supabase'de silinecek kayıt bulunamadı"}
                    cur.execute("""
                        INSERT INTO b2b_logo_kuyrugu (kaynak_tablo, kaynak_id, islem_tipi, payload_json, durum)
                        VALUES ('b2b_urunler', %s, 'MALZEME_KART_SIL', %s, 'bekliyor')
                    """, (ref_no, json.dumps({"stok_kodu": row["stok_kodu"], "note": note}, ensure_ascii=False)))
                    return {"ok": True, "ref_no": ref_no, "stok_kodu": row["stok_kodu"], "barcode": row["stok_kodu"], "name": row["urun_adi"], "stock": 0}

                if action == "count":
                    counted = max(0, int(round(num_val(p.get("stock", p.get("delta", 0))))))
                    cur.execute("""
                        SELECT id, stok_kodu, urun_adi, kategori, seri, liste_fiyati, stok_adedi, birim
                        FROM b2b_urunler
                        WHERE LOWER(TRIM(stok_kodu)) = LOWER(%s)
                        FOR UPDATE
                    """, (stok_kodu,))
                    row = cur.fetchone()
                    if not row:
                        return {"ok": False, "error": "Ürün Supabase'de bulunamadı"}
                    prev_stock = int(row["stok_adedi"] or 0)
                    diff = counted - prev_stock
                    cur.execute("UPDATE b2b_urunler SET stok_adedi=%s WHERE id=%s", (counted, row["id"]))
                    move_type = "SAYIM_FAZLA" if diff >= 0 else "SAYIM_EKSIK"
                    _write_stock_move_and_logo_queue(
                        cur, row["id"], move_type, diff, row["liste_fiyati"], ref_no,
                        f"Sayım: {prev_stock} -> {counted} (Fark: {diff}) | {note}",
                        "SAYIM_FARK_FISI",
                        {"stok_kodu": row["stok_kodu"], "sistem_stok": prev_stock, "sayilan_stok": counted, "fark": diff, "note": note},
                    )
                    return {
                        "ok": True, "ref_no": ref_no, "prev_stock": prev_stock, "diff": diff,
                        "stok_kodu": row["stok_kodu"], "barcode": row["stok_kodu"],
                        "name": row["urun_adi"], "category": row["kategori"], "shelf": row["seri"],
                        "price": num_val(row["liste_fiyati"]), "stock": counted, "unit": row["birim"],
                    }

                delta = int(round(num_val(p.get("delta", -1))))
                cur.execute("""
                    SELECT id, stok_kodu, urun_adi, kategori, seri, liste_fiyati, stok_adedi, birim
                    FROM b2b_urunler
                    WHERE LOWER(TRIM(stok_kodu)) = LOWER(%s)
                    FOR UPDATE
                """, (stok_kodu,))
                row = cur.fetchone()
                if not row:
                    return {"ok": False, "error": "Ürün Supabase'de bulunamadı"}
                prev_stock = int(row["stok_adedi"] or 0)
                new_stock = prev_stock + delta
                if delta < 0 and new_stock < 0:
                    return {"ok": False, "error": f"Yetersiz stok (Mevcut: {prev_stock}, İstenen çıkış: {abs(delta)})"}
                if delta != 0:
                    cur.execute("UPDATE b2b_urunler SET stok_adedi=%s WHERE id=%s", (new_stock, row["id"]))
                    move_type = "MAL_KABUL" if delta > 0 else "BARKOD_SATIS"
                    logo_type = "MAL_KABUL_FISI" if delta > 0 else "BARKOD_SATIS_FISI"
                    _write_stock_move_and_logo_queue(
                        cur, row["id"], move_type, delta, row["liste_fiyati"], ref_no, note or "Barkod hareketi",
                        logo_type, {"stok_kodu": row["stok_kodu"], "miktar": delta, "onceki_stok": prev_stock, "yeni_stok": new_stock, "note": note},
                    )
                return {
                    "ok": True, "ref_no": ref_no, "prev_stock": prev_stock,
                    "stok_kodu": row["stok_kodu"], "barcode": row["stok_kodu"],
                    "name": row["urun_adi"], "category": row["kategori"], "shelf": row["seri"],
                    "price": num_val(row["liste_fiyati"]), "stock": new_stock, "unit": row["birim"],
                }
    finally:
        conn.close()


HTML_PAGE = r"""<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="csrf-token" content="{{ csrf_token() if csrf_token is defined else '' }}">
<title>Düzgünler Aydınlatma — Barkod &amp; Stok Paneli</title>
<style>
  :root {
    --bg: #070d19; --panel: rgba(15, 23, 42, 0.94); --panel2: #0b1324;
    --border: #1e293b; --border-soft: #273549; --text: #f8fafc; --muted: #94a3b8;
    --accent: #f59e0b; --accent-soft: rgba(245, 158, 11, 0.14);
    --ok-soft: rgba(34, 197, 94, 0.14); --err-soft: rgba(239, 68, 68, 0.15); --blue: #3b82f6;
  }
  body.light {
    --bg: #eef2f6; --panel: #ffffff; --panel2: #f8fafc; --border: #dce3ec; --border-soft: #cbd5e1;
    --text: #0f172a; --muted: #64748b; --accent-soft: rgba(245, 158, 11, 0.16);
    --ok-soft: rgba(34, 197, 94, 0.14); --err-soft: rgba(239, 68, 68, 0.12);
  }
  * { box-sizing: border-box; }
  body {
    font-family: "Segoe UI", Arial, sans-serif;
    background: radial-gradient(circle at top right, rgba(245, 158, 11, 0.08), transparent 36%), var(--bg);
    color: var(--text); margin: 0; padding: 20px; transition: background 0.2s, color 0.2s;
  }
  .wrap { max-width: 1260px; margin: 0 auto; }
  .header {
    display: flex; justify-content: space-between; align-items: center; gap: 14px; flex-wrap: wrap;
    background: var(--panel); border: 1px solid var(--border); border-radius: 18px; padding: 16px 22px; margin-bottom: 16px;
  }
  .brand-row { display: flex; align-items: center; gap: 12px; }
  .bulb {
    width: 42px; height: 42px; border-radius: 12px; background: linear-gradient(135deg, #fbbf24, #ea580c);
    display: flex; align-items: center; justify-content: center; font-size: 20px; color: #090d16; font-weight: 800;
  }
  .brand { font-size: 20px; font-weight: 800; }
  .brand span { color: var(--accent); }
  .sub { font-size: 12px; color: var(--muted); }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 14px; }
  @media (max-width: 860px) { .kpis { grid-template-columns: repeat(2, 1fr); } }
  .kpi {
    background: var(--panel); border: 1px solid var(--border); border-radius: 16px;
    padding: 15px 18px; position: relative; overflow: hidden;
  }
  .kpi::after {
    content: ""; position: absolute; top: 0; left: 0; right: 0; height: 3px;
    background: linear-gradient(90deg, var(--accent), transparent);
  }
  .kpi-label { font-size: 12px; color: var(--muted); font-weight: 600; }
  .kpi-val { font-size: 24px; font-weight: 800; margin-top: 6px; }
  .tabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
  .tab-btn {
    background: var(--panel); color: var(--muted); border: 1px solid var(--border);
    padding: 10px 16px; border-radius: 12px; font-weight: 700; cursor: pointer; font-size: 13px;
  }
  .tab-btn.active { background: linear-gradient(135deg, #fbbf24, #f59e0b); color: #090d16; border-color: transparent; }
  .tab-panel { display: none; }
  .tab-panel.active { display: block; }
  .card { background: var(--panel); border: 1px solid var(--border); border-radius: 18px; padding: 18px 20px; margin-bottom: 16px; }
  h3 { margin: 0 0 12px 0; font-size: 15px; font-weight: 700; }
  .row { display: flex; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; align-items: center; }
  input, select {
    padding: 10px 12px; border-radius: 11px; border: 1px solid var(--border-soft);
    background: var(--panel2); color: var(--text); font-size: 13px; outline: none;
  }
  input:focus, select:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
  input.grow, select.grow { flex: 1; min-width: 150px; }
  input.small { width: 110px; }
  input.scanner { font-size: 15px; font-weight: 600; padding: 12px 14px; }
  button { padding: 10px 14px; border: none; border-radius: 11px; background: var(--blue); color: #fff; font-weight: 700; cursor: pointer; font-size: 13px; }
  button:hover { filter: brightness(1.08); }
  button.green { background: #16a34a; }
  button.amber { background: linear-gradient(135deg, #fbbf24, #f59e0b); color: #090d16; }
  button.red { background: #dc2626; }
  button.gray { background: #334155; color: #f8fafc; }
  body.light button.gray { background: #e2e8f0; color: #0f172a; }
  .quick-btns button { padding: 7px 11px; font-size: 12px; border-radius: 8px; }
  .chips { display: flex; gap: 7px; flex-wrap: wrap; margin-bottom: 12px; }
  .chip { padding: 6px 12px; border-radius: 999px; font-size: 12px; font-weight: 700; background: var(--panel2); color: var(--muted); border: 1px solid var(--border-soft); cursor: pointer; }
  .chip.active { background: var(--accent-soft); color: var(--accent); border-color: var(--accent); }
  .status { padding: 10px 13px; border-radius: 11px; background: var(--panel2); border: 1px solid var(--border-soft); font-size: 13px; margin-top: 8px; }
  .ok { color: #22c55e; background: var(--ok-soft); border-color: rgba(34, 197, 94, 0.35); }
  .err { color: #f87171; background: var(--err-soft); border-color: rgba(239, 68, 68, 0.35); }
  .warn { color: #fbbf24; background: var(--accent-soft); border-color: rgba(245, 158, 11, 0.35); }
  .scan-hero {
    margin-top: 12px; padding: 15px 18px; border-radius: 14px; background: var(--panel2);
    border: 1px solid var(--border-soft); border-left: 5px solid var(--accent); font-size: 14px; line-height: 1.7;
  }
  .table-wrap { overflow-x: auto; border-radius: 12px; border: 1px solid var(--border); }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { background: var(--panel2); color: var(--muted); font-size: 11px; text-transform: uppercase; padding: 10px; text-align: left; border-bottom: 1px solid var(--border); }
  td { padding: 9px 10px; text-align: left; border-bottom: 1px solid var(--border); vertical-align: middle; }
  tr:last-child td { border-bottom: none; }
  tr:hover td { background: rgba(148, 163, 184, 0.05); }
  tr.low td { background: rgba(239, 68, 68, 0.1); }
  .pill { display: inline-block; padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 700; background: var(--panel2); border: 1px solid var(--border-soft); }
  .pill.low { background: var(--err-soft); color: #f87171; border-color: rgba(239, 68, 68, 0.4); }
  .pill.src { background: rgba(59, 130, 246, 0.15); color: #60a5fa; border-color: rgba(59, 130, 246, 0.35); }
</style>
</head>
<body>
<div class="wrap">
  <div class="header">
    <div class="brand-row">
      <div class="bulb">⚡</div>
      <div>
        <div class="brand">DÜZGÜNLER <span>AYDINLATMA</span></div>
        <div class="sub">/duzgunler/barkod • Supabase + Google Sheets + Logo Tiger Edge Kuyruğu</div>
      </div>
    </div>
    <div class="row" style="margin:0;">
      <select id="sourceSelect" onchange="loadList()">
        <option value="both" selected>Üçünü Birleştir (Supabase + Sheets + Logo)</option>
        <option value="supabase">Supabase (b2b_urunler)</option>
        <option value="sheets">Google Sheets (Urunler)</option>
        <option value="logo">Logo Tiger Edge</option>
      </select>
      <button class="amber" onclick="syncSheetsToSupabase()">Sheets → Supabase</button>
      <button class="gray" onclick="syncOfflineQueue()">Logo Kuyruk (<span id="hdrQueue">0</span>)</button>
      <button class="gray" onclick="toggleTheme()">Tema</button>
      <button class="gray" onclick="refreshAll()">Yenile</button>
    </div>
  </div>

  <div class="kpis">
    <div class="kpi"><div class="kpi-label">Toplam Malzeme Çeşidi</div><div id="kpiCount" class="kpi-val">0</div></div>
    <div class="kpi"><div class="kpi-label">Kritik Stoktaki Ürün</div><div id="kpiLow" class="kpi-val" style="color:#f87171;">0</div></div>
    <div class="kpi"><div class="kpi-label">Envanter Değeri (₺)</div><div id="kpiValue" class="kpi-val" style="color:#fbbf24;">0.00 ₺</div></div>
    <div class="kpi"><div class="kpi-label">Sipariş / Bayi Özeti</div><div id="kpiOps" class="kpi-val" style="font-size:15px; padding-top:8px;">0 Sipariş • 0 Bayi</div></div>
  </div>

  <div class="tabs">
    <button class="tab-btn active" onclick="switchTab('tab-scan', this)">1. Stok Kodu &amp; Stok</button>
    <button class="tab-btn" onclick="switchTab('tab-inv', this)">2. Envanter &amp; Kartlar</button>
    <button class="tab-btn" onclick="switchTab('tab-orders', this)">3. Siparişler</button>
    <button class="tab-btn" onclick="switchTab('tab-customers', this)">4. Müşteri / Bayiler</button>
    <button class="tab-btn" onclick="switchTab('tab-finance', this)">5. Ödeme &amp; Cari</button>
  </div>

  <div id="tab-scan" class="tab-panel active">
    <div class="card">
      <h3>Stok Kodu / Barkod Okutma İstasyonu (Mal Kabul • Satış • Sayım)</h3>
      <div class="row">
        <select id="opType" onchange="toggleQty()">
          <option value="minus">Satış / Çıkış (-)</option>
          <option value="plus">Mal Kabul / Giriş (+)</option>
          <option value="count">Sayım Eşitle (=)</option>
          <option value="query">Sadece Sorgula</option>
        </select>
        <input id="qty" class="small" type="number" value="1" min="0" step="1">
        <input id="scanBarcode" class="grow scanner" type="text" placeholder="Stok Kodu veya Barkod okutun ve Enter'a basın..." autofocus>
        <button onclick="doScan()">Uygula</button>
      </div>
      <div class="row quick-btns">
        <span style="font-size:12px; color:var(--muted); font-weight:600;">Hızlı Miktar:</span>
        <button class="gray" onclick="quickScan(-1)">-1</button>
        <button class="gray" onclick="quickScan(-5)">-5</button>
        <button class="gray" onclick="quickScan(-10)">-10</button>
        <button class="green" onclick="quickScan(1)">+1</button>
        <button class="green" onclick="quickScan(10)">+10</button>
        <label style="margin-left:auto; font-size:12px; color:var(--muted);">
          <input id="soundOn" type="checkbox" checked> Sesli Uyarı
        </label>
      </div>
      <div class="row" style="margin-bottom:0;">
        <select id="activeCustomer" class="grow"><option value="">Bayi / Müşteri Seç (Opsiyonel)</option></select>
        <input id="jobNote" class="grow" type="text" placeholder="İş / Şantiye / İrsaliye Notu (ör. Çekmeköy Şantiye)">
      </div>
      <div id="scanMsg" class="status">Hazır. Barkod okuyucu kutudayken okutabilirsiniz.</div>
      <div id="scanHero" class="scan-hero" style="display:none;"></div>
    </div>
  </div>

  <div id="tab-inv" class="tab-panel">
    <div class="card">
      <h3>Yeni Malzeme Kartı Ekle</h3>
      <div class="row" style="margin-bottom:0;">
        <input id="addBarcode" class="grow" type="text" placeholder="Stok Kodu">
        <input id="addName" class="grow" type="text" placeholder="Malzeme Adı">
        <input id="addCat" style="width:150px;" type="text" placeholder="Kategori" value="LED Aydınlatma">
        <input id="addUnit" style="width:90px;" type="text" placeholder="Birim" value="Adet">
        <input id="addShelf" style="width:105px;" type="text" placeholder="Raf / Seri">
        <input id="addStock" class="small" type="number" value="1" step="1" placeholder="Stok">
        <input id="addPrice" class="small" type="number" value="0" step="0.5" placeholder="Fiyat ₺">
        <button class="green" onclick="doAdd()">Ekle</button>
      </div>
      <div id="addMsg" class="status">Yeni malzeme kartı ekleyin.</div>
    </div>
    <div class="card">
      <h3>Seçili Malzemeyi Düzenle veya Sil</h3>
      <div class="row" style="margin-bottom:0;">
        <input id="editTarget" type="hidden">
        <input id="editBarcode" class="grow" type="text" placeholder="Stok Kodu">
        <input id="editName" class="grow" type="text" placeholder="Malzeme Adı">
        <input id="editCat" style="width:140px;" type="text" placeholder="Kategori">
        <input id="editUnit" style="width:90px;" type="text" placeholder="Birim">
        <input id="editShelf" style="width:100px;" type="text" placeholder="Raf / Seri">
        <input id="editStock" class="small" type="number" step="1" placeholder="Stok">
        <input id="editPrice" class="small" type="number" step="0.5" placeholder="Fiyat ₺">
        <button onclick="doUpdate()">Güncelle</button>
        <button class="red" onclick="doDelete()">Sil</button>
        <button class="gray" onclick="clearEdit()">Temizle</button>
      </div>
      <div id="editMsg" class="status">Listeden seçtiğiniz ürünü düzenleyebilirsiniz.</div>
    </div>
    <div class="card">
      <div class="row" style="justify-content:space-between;">
        <h3 style="margin:0;">Malzeme Envanteri &amp; Kritik Sipariş</h3>
        <div class="row" style="margin:0;">
          <label style="font-size:12px; color:var(--muted);">Kritik Eşik:</label>
          <input id="critLimit" class="small" type="number" value="10" min="0" step="1" onchange="renderTable()">
          <button class="amber" onclick="copyOrderList()">Kritik Sipariş Kopyala</button>
          <button class="gray" onclick="exportCsv()">CSV İndir</button>
        </div>
      </div>
      <div id="catChips" class="chips"></div>
      <div class="row">
        <input id="searchBox" class="grow" type="text" placeholder="Stok kodu, ürün adı, kategori veya raf ara..." oninput="renderTable()">
        <label style="font-size:12px; color:var(--muted);"><input id="onlyLow" type="checkbox" onchange="renderTable()"> Sadece Kritik Stok</label>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Kaynak</th><th>Stok Kodu</th><th>Malzeme Adı</th><th>Kategori</th><th>Raf / Seri</th><th>Stok</th><th>Durum</th><th>İşlem</th></tr></thead>
          <tbody id="productRows"><tr><td colspan="8">Yükleniyor...</td></tr></tbody>
        </table>
      </div>
    </div>
  </div>

  <div id="tab-orders" class="tab-panel">
    <div class="card"><h3>B2B Siparişler</h3><div class="table-wrap"><table><thead><tr><th>Sipariş No</th><th>Bayi / Müşteri</th><th>Tutar</th><th>Durum</th><th>Not</th><th>İşlem</th></tr></thead><tbody id="orderRows"><tr><td colspan="6">Yükleniyor...</td></tr></tbody></table></div></div>
    <div class="card"><h3>Sipariş Kalemleri (Stok Ekranına Aktar)</h3><div class="table-wrap"><table><thead><tr><th>Sipariş ID</th><th>Stok Kodu</th><th>Ürün Adı</th><th>Adet</th><th>Satır Tutarı</th><th>İşlem</th></tr></thead><tbody id="orderItemRows"><tr><td colspan="6">Yükleniyor...</td></tr></tbody></table></div></div>
  </div>

  <div id="tab-customers" class="tab-panel">
    <div class="card">
      <h3>Yeni Müşteri / Bayi Ekle</h3>
      <div class="row" style="margin-bottom:0;">
        <input id="custFirma" class="grow" type="text" placeholder="Firma Ünvanı">
        <input id="custYetkili" class="grow" type="text" placeholder="Yetkili Ad Soyad">
        <input id="custTel" style="width:145px;" type="text" placeholder="Telefon">
        <input id="custSehir" style="width:130px;" type="text" placeholder="Şehir" value="İstanbul">
        <input id="custIskonto" class="small" type="number" step="0.5" value="0" placeholder="İskonto %">
        <button class="green" onclick="doAddCustomer()">Bayi Ekle</button>
      </div>
      <div id="custMsg" class="status">Bayi veya müşteri kayıtlarını görüntüleyin ya da yeni kayıt ekleyin.</div>
    </div>
    <div class="card"><h3>Müşteri / Bayi Listesi</h3><div class="table-wrap"><table><thead><tr><th>ID</th><th>Firma Ünvanı</th><th>Yetkili</th><th>Telefon</th><th>Şehir</th><th>İskonto</th><th>Durum</th></tr></thead><tbody id="customerRows"><tr><td colspan="7">Yükleniyor...</td></tr></tbody></table></div></div>
  </div>

  <div id="tab-finance" class="tab-panel">
    <div class="card">
      <h3>Yeni Ödeme Kaydı Ekle</h3>
      <div class="row" style="margin-bottom:0;">
        <select id="payCustomer" class="grow"><option value="">Bayi / Müşteri Seç</option></select>
        <input id="payAmount" class="small" type="number" step="0.01" placeholder="Tutar ₺">
        <input id="payMethod" style="width:150px;" type="text" placeholder="Yöntem" value="Havale / EFT">
        <input id="payNote" class="grow" type="text" placeholder="Açıklama / Fatura No">
        <button class="green" onclick="doAddPayment()">Ödeme Kaydet</button>
      </div>
      <div id="payMsg" class="status">Ödeme ve cari hareket kayıtlarını buradan takip edebilirsiniz.</div>
    </div>
    <div class="card"><h3>Ödemeler</h3><div class="table-wrap"><table><thead><tr><th>Tarih</th><th>Bayi / Müşteri</th><th>Tutar</th><th>Yöntem</th><th>Durum</th><th>Açıklama</th></tr></thead><tbody id="paymentRows"><tr><td colspan="6">Yükleniyor...</td></tr></tbody></table></div></div>
    <div class="card"><h3>Cari Hareket Defteri (b2b_ledger)</h3><div class="table-wrap"><table><thead><tr><th>Tarih</th><th>Tür</th><th>Tutar</th><th>Referans</th><th>Açıklama</th></tr></thead><tbody id="ledgerRows"><tr><td colspan="5">Yükleniyor...</td></tr></tbody></table></div></div>
  </div>
</div>

<script>
const API_BASE = "/duzgunler/barkod/api";
let allItems = [], allCustomers = [], allOrders = [], allOrderItems = [], selectedCategory = "Tümü";

function postHeaders() {
  const token = document.querySelector('meta[name="csrf-token"]')?.content || "";
  const h = { "Content-Type": "application/json" };
  if (token) h["X-CSRF-Token"] = token;
  return h;
}
function getItemCode(it) { return String((it && (it.stok_kodu || it.barcode)) || "").trim(); }
function toggleTheme() { document.body.classList.toggle("light"); }
function switchTab(id, btn) {
  document.querySelectorAll(".tab-panel").forEach(function (p) { p.classList.remove("active"); });
  document.querySelectorAll(".tab-btn").forEach(function (b) { b.classList.remove("active"); });
  document.getElementById(id).classList.add("active");
  if (btn) btn.classList.add("active");
}
function beep(ok) {
  if (!document.getElementById("soundOn").checked) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx(), osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = ok ? "sine" : "sawtooth"; osc.frequency.value = ok ? 880 : 240; gain.gain.value = 0.08;
    osc.connect(gain); gain.connect(ctx.destination); osc.start();
    setTimeout(function () { osc.stop(); ctx.close(); }, ok ? 110 : 260);
  } catch (e) {}
}
function toggleQty() {
  const t = document.getElementById("opType").value;
  document.getElementById("qty").style.display = (t === "query") ? "none" : "inline-block";
}
function setMsg(id, text, type) { const el = document.getElementById(id); el.className = "status " + (type || ""); el.textContent = text; }
function updateKpis(queueCount) {
  const limit = Number(document.getElementById("critLimit").value || 0);
  let lowCount = 0, totalVal = 0;
  allItems.forEach(function (it) {
    const st = Number(it.stock || 0), pr = Number(it.price || 0);
    if (st <= limit) lowCount++;
    totalVal += st * pr;
  });
  document.getElementById("kpiCount").textContent = allItems.length;
  document.getElementById("kpiLow").textContent = lowCount;
  document.getElementById("kpiValue").textContent = totalVal.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " ₺";
  document.getElementById("kpiOps").textContent = allOrders.length + " Sipariş • " + allCustomers.length + " Bayi";
  document.getElementById("hdrQueue").textContent = queueCount || 0;
}
function renderCategoryChips() {
  const cats = ["Tümü"];
  allItems.forEach(function (it) { const c = (it.category || "").trim(); if (c && cats.indexOf(c) === -1) cats.push(c); });
  if (cats.indexOf(selectedCategory) === -1) selectedCategory = "Tümü";
  document.getElementById("catChips").innerHTML = cats.map(function (c) {
    return "<button type='button' class='chip " + (c === selectedCategory ? "active" : "") + "' data-cat='" + encodeURIComponent(c) + "' onclick='onChipClick(this)'>" + c + "</button>";
  }).join("");
}
function onChipClick(el) { selectedCategory = decodeURIComponent(el.getAttribute("data-cat") || "Tümü"); renderCategoryChips(); renderTable(); }
function selectForEdit(item) {
  if (!item) return;
  const code = getItemCode(item);
  document.getElementById("editTarget").value = code; document.getElementById("editBarcode").value = code;
  document.getElementById("editName").value = item.name || ""; document.getElementById("editCat").value = item.category || "";
  document.getElementById("editUnit").value = item.unit || "Adet"; document.getElementById("editShelf").value = item.shelf || "";
  document.getElementById("editStock").value = item.stock ?? 0; document.getElementById("editPrice").value = item.price ?? 0;
}
function selectByIndex(idx) {
  const item = allItems[idx];
  if (item) { selectForEdit(item); switchTab("tab-inv", document.querySelectorAll(".tab-btn")[1]); setMsg("editMsg", "Seçildi: " + (item.name || getItemCode(item))); }
}
function clearEdit() {
  ["editTarget", "editBarcode", "editName", "editCat", "editUnit", "editShelf", "editStock", "editPrice"].forEach(function (id) { document.getElementById(id).value = ""; });
  setMsg("editMsg", "Form temizlendi.");
}
function buildEffectiveNote() {
  const sel = document.getElementById("activeCustomer");
  const custName = sel && sel.value ? ("Bayi: " + sel.options[sel.selectedIndex].text) : "";
  const rawNote = document.getElementById("jobNote").value.trim();
  return [custName, rawNote].filter(Boolean).join(" | ");
}
async function callBackend(payload) {
  payload.source = document.getElementById("sourceSelect").value;
  if (payload.stok_kodu && !payload.barcode) payload.barcode = payload.stok_kodu;
  if (payload.barcode && !payload.stok_kodu) payload.stok_kodu = payload.barcode;
  const res = await fetch(API_BASE + "/action", { method: "POST", headers: postHeaders(), body: JSON.stringify(payload) });
  return await res.json();
}
async function loadList() {
  const src = document.getElementById("sourceSelect").value;
  try {
    const res = await fetch(API_BASE + "/list?source=" + encodeURIComponent(src));
    const data = await res.json();
    if (data.ok) { allItems = data.items || []; renderCategoryChips(); renderTable(); updateKpis(data.queue_count || 0); }
    else { updateKpis(data.queue_count || 0); document.getElementById("productRows").innerHTML = "<tr><td colspan='8'>Hata: " + (data.error || "") + "</td></tr>"; }
  } catch (e) { document.getElementById("productRows").innerHTML = "<tr><td colspan='8'>Yüklenemedi: " + e + "</td></tr>"; }
}
function getFilteredRows() {
  const q = document.getElementById("searchBox").value.trim().toLowerCase();
  const limit = Number(document.getElementById("critLimit").value || 0);
  const onlyLow = document.getElementById("onlyLow").checked;
  const out = [];
  for (let i = 0; i < allItems.length; i++) {
    const it = allItems[i], code = getItemCode(it);
    const matchCat = (selectedCategory === "Tümü") || ((it.category || "").trim() === selectedCategory);
    const hay = [it.source, code, it.name, it.category, it.shelf].join(" ").toLowerCase();
    const isLow = Number(it.stock) <= limit;
    if (matchCat && (!q || hay.indexOf(q) !== -1) && (!onlyLow || isLow)) out.push({ index: i, item: it, isLow: isLow });
  }
  return out;
}
function renderTable() {
  const list = getFilteredRows(), tbody = document.getElementById("productRows");
  if (!list.length) { tbody.innerHTML = "<tr><td colspan='8'>Kayıt bulunamadı.</td></tr>"; return; }
  tbody.innerHTML = list.map(function (entry) {
    const it = entry.item, code = getItemCode(it), isLow = entry.isLow;
    const priceTxt = Number(it.price || 0) > 0 ? " <span style='color:var(--muted); font-size:12px;'>(" + Number(it.price).toFixed(2) + " ₺)</span>" : "";
    return "<tr class='" + (isLow ? "low" : "") + "'><td><span class='pill src'>" + (it.source || "Supabase") + "</span></td><td><code>" + code + "</code></td><td><b>" + (it.name || "") + "</b>" + priceTxt + "</td><td>" + (it.category || "-") + "</td><td>" + (it.shelf || "-") + "</td><td><b>" + (it.stock ?? 0) + "</b> " + (it.unit || "Adet") + "</td><td><span class='pill " + (isLow ? "low" : "") + "'>" + (isLow ? "Kritik" : "Yeterli") + "</span></td><td><button class='gray' onclick='selectByIndex(" + entry.index + ")'>Düzenle</button></td></tr>";
  }).join("");
}
function copyOrderList() {
  const limit = Number(document.getElementById("critLimit").value || 0);
  const lowItems = allItems.filter(function (it) { return Number(it.stock) <= limit; });
  if (!lowItems.length) { alert("Kritik stokta ürün bulunmuyor."); return; }
  navigator.clipboard.writeText("DÜZGÜNLER AYDINLATMA — KRİTİK SİPARİŞ LİSTESİ\n" + lowItems.map(function (it) { return "- [" + getItemCode(it) + "] " + it.name + " -> " + it.stock + " " + (it.unit || "Adet"); }).join("\n"));
  alert("Sipariş listesi kopyalandı (" + lowItems.length + " ürün).");
}
function exportCsv() {
  const rows = getFilteredRows().map(function (e) { return e.item; });
  if (!rows.length) { alert("Dışa aktarılacak kayıt yok."); return; }
  const lines = [["Kaynak", "stok_kodu", "UrunAdi", "Kategori", "Raf_Seri", "Stok", "Birim", "Fiyat_TL"].join(";")];
  rows.forEach(function (it) {
    lines.push([it.source || "", getItemCode(it), it.name || "", it.category || "", it.shelf || "", it.stock ?? 0, it.unit || "Adet", it.price ?? 0].map(function (v) { return '"' + String(v).replace(/"/g, '""') + '"'; }).join(";"));
  });
  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob), a = document.createElement("a");
  a.href = url; a.download = "duzgunler_stok_listesi.csv"; a.click(); URL.revokeObjectURL(url);
}
document.getElementById("scanBarcode").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); doScan(); } });
async function quickScan(delta) {
  const input = document.getElementById("scanBarcode"), code = input.value.trim() || document.getElementById("editBarcode").value.trim();
  if (!code) { setMsg("scanMsg", "Önce stok kodu/barkod okutun veya girin.", "warn"); return; }
  await runScanWithDelta(code, delta); input.value = ""; input.focus();
}
async function doScan() {
  const input = document.getElementById("scanBarcode"), code = input.value.trim(), op = document.getElementById("opType").value;
  const qty = Math.max(0, Number(document.getElementById("qty").value || 0));
  if (!code) return;
  if (op === "count") {
    await runCount(code, qty);
  } else {
    let delta = (op === "minus") ? -qty : (op === "plus" ? qty : 0);
    await runScanWithDelta(code, delta);
  }
  input.value = ""; input.focus();
}
async function runCount(code, countedStock) {
  setMsg("scanMsg", "Sayım işleniyor...");
  const data = await callBackend({ action: "count", stok_kodu: code, barcode: code, stock: countedStock, note: buildEffectiveNote() });
  updateKpis(data.queue_count || 0);
  const hero = document.getElementById("scanHero"); hero.style.display = "block";
  if (!data.ok) {
    beep(false); setMsg("scanMsg", "Hata: " + (data.error || "Sayım başarısız"), "err"); hero.style.borderLeftColor = "#ef4444";
    hero.innerHTML = "<b>Stok Kodu:</b> <code>" + code + "</code> — " + (data.error || "Bulunamadı");
  } else {
    beep(true); setMsg("scanMsg", "Sayım eşitlendi ve Logo kuyruğuna yazıldı (Ref: " + data.ref_no + ")", "ok"); hero.style.borderLeftColor = "#f59e0b";
    hero.innerHTML = "<b>Sayım:</b> " + data.name + " (<code>" + data.stok_kodu + "</code>) | Sistem: <b>" + data.prev_stock + "</b> → Sayılan: <b>" + data.stock + "</b> (Fark: <b>" + data.diff + "</b>)";
    selectForEdit(data); await loadList();
  }
}
async function runScanWithDelta(code, delta) {
  setMsg("scanMsg", "İşleniyor...");
  const data = await callBackend({ action: "scan", stok_kodu: code, barcode: code, delta: delta, note: buildEffectiveNote() });
  updateKpis(data.queue_count || 0);
  const hero = document.getElementById("scanHero"); hero.style.display = "block";
  const resolvedCode = getItemCode(data) || code;
  if (data.queued) {
    beep(true); setMsg("scanMsg", "Bağlantı beklemede: işlem kuyruğa alındı (" + data.queue_count + ").", "warn");
    hero.style.borderLeftColor = "#f59e0b"; hero.innerHTML = "<b>Stok Kodu:</b> <code>" + resolvedCode + "</code> — Kuyruğa kaydedildi.";
  } else if (!data.ok) {
    beep(false); setMsg("scanMsg", "Hata: " + (data.error || "Bulunamadı"), "err");
    hero.style.borderLeftColor = "#ef4444"; hero.innerHTML = "<b>Stok Kodu:</b> <code>" + resolvedCode + "</code> — Kayıt bulunamadı.";
    document.getElementById("addBarcode").value = resolvedCode;
  } else {
    beep(true); setMsg("scanMsg", "İşlem başarılı (Ref: " + (data.ref_no || "-") + ")", "ok"); hero.style.borderLeftColor = "#22c55e";
    const priceInfo = Number(data.price || 0) > 0 ? " | <b>Fiyat:</b> " + Number(data.price).toFixed(2) + " ₺" : "";
    hero.innerHTML = "<b>Malzeme:</b> " + data.name + " <span class='pill'>" + (data.category || "-") + "</span><br><b>Stok Kodu:</b> <code>" + resolvedCode + "</code> | <b>Raf/Seri:</b> " + (data.shelf || "-") + priceInfo + "<br><b>Güncel Stok:</b> <span style='font-size:20px; color:#22c55e;'><b>" + data.stock + " " + (data.unit || "Adet") + "</b></span>";
    selectForEdit(data); await loadList();
  }
}
async function doAdd() {
  const code = document.getElementById("addBarcode").value.trim();
  const data = await callBackend({ action: "add", stok_kodu: code, barcode: code, name: document.getElementById("addName").value.trim(), category: document.getElementById("addCat").value.trim(), unit: document.getElementById("addUnit").value.trim(), shelf: document.getElementById("addShelf").value.trim(), stock: Number(document.getElementById("addStock").value || 0), price: Number(document.getElementById("addPrice").value || 0), note: buildEffectiveNote() });
  updateKpis(data.queue_count || 0);
  if (!data.ok && !data.queued) { beep(false); setMsg("addMsg", "Hata: " + (data.error || "Eklenemedi"), "err"); }
  else { beep(true); setMsg("addMsg", data.queued ? "Kuyruğa alındı." : ("Eklendi: " + data.name), data.queued ? "warn" : "ok"); document.getElementById("addBarcode").value = ""; document.getElementById("addName").value = ""; await loadList(); }
}
async function doUpdate() {
  const target = document.getElementById("editTarget").value.trim() || document.getElementById("editBarcode").value.trim(), newCode = document.getElementById("editBarcode").value.trim();
  const data = await callBackend({ action: "update", stok_kodu: newCode, barcode: newCode, targetBarcode: target, newBarcode: newCode, name: document.getElementById("editName").value.trim(), category: document.getElementById("editCat").value.trim(), unit: document.getElementById("editUnit").value.trim(), shelf: document.getElementById("editShelf").value.trim(), stock: Number(document.getElementById("editStock").value || 0), price: Number(document.getElementById("editPrice").value || 0), note: buildEffectiveNote() });
  updateKpis(data.queue_count || 0);
  if (!data.ok && !data.queued) { beep(false); setMsg("editMsg", "Hata: " + (data.error || "Güncellenemedi"), "err"); }
  else { beep(true); setMsg("editMsg", data.queued ? "Kuyruğa alındı." : ("Güncellendi: " + data.name), data.queued ? "warn" : "ok"); await loadList(); }
}
async function doDelete() {
  const code = document.getElementById("editTarget").value.trim() || document.getElementById("editBarcode").value.trim(), name = document.getElementById("editName").value.trim();
  if (!code || !confirm((name || code) + " silinsin mi?")) return;
  const data = await callBackend({ action: "delete", stok_kodu: code, barcode: code, note: buildEffectiveNote() });
  updateKpis(data.queue_count || 0);
  if (data.ok || data.queued) { beep(true); setMsg("editMsg", "Silindi: " + (name || code), "ok"); clearEdit(); await loadList(); }
  else { beep(false); setMsg("editMsg", "Hata: " + (data.error || "Silinemedi"), "err"); }
}
async function loadOrders() {
  try {
    const res = await fetch(API_BASE + "/orders"), data = await res.json();
    if (!data.ok) return;
    allOrders = data.orders || []; allOrderItems = data.items || [];
    updateKpis(Number(document.getElementById("hdrQueue").textContent || 0));
    document.getElementById("orderRows").innerHTML = allOrders.length ? allOrders.map(function (o) { return "<tr><td><b>" + (o.siparis_no || ("#" + o.id)) + "</b> <span style='color:var(--muted); font-size:11px;'>" + o.tarih + "</span></td><td>" + o.firma_unvani + "</td><td><b>" + Number(o.toplam_tutar).toFixed(2) + " ₺</b></td><td><span class='pill'>" + o.durum + "</span></td><td>" + (o.notlar || "-") + "</td><td><button class='gray' data-oid='" + o.id + "' onclick='onDeliverClick(this)'>Teslim Edildi</button></td></tr>"; }).join("") : "<tr><td colspan='6'>Henüz B2B sipariş kaydı yok.</td></tr>";
    document.getElementById("orderItemRows").innerHTML = allOrderItems.length ? allOrderItems.map(function (k, idx) { return "<tr><td>#" + k.siparis_id + "</td><td><code>" + k.stok_kodu + "</code></td><td><b>" + k.urun_adi + "</b></td><td>" + k.adet + "</td><td><b>" + Number(k.satir_tutari).toFixed(2) + " ₺</b></td><td><button data-kidx='" + idx + "' onclick='onTransferItemClick(this)'>Stok Ekranına Aktar</button></td></tr>"; }).join("") : "<tr><td colspan='6'>Sipariş kalemi bulunmuyor.</td></tr>";
  } catch (e) {}
}
function onDeliverClick(el) { const oid = Number(el.getAttribute("data-oid")); if (oid) setOrderStatus(oid, "Teslim Edildi"); }
function onTransferItemClick(el) {
  const k = allOrderItems[Number(el.getAttribute("data-kidx"))];
  if (!k) return;
  document.getElementById("scanBarcode").value = k.stok_kodu || ""; document.getElementById("qty").value = k.adet || 1; document.getElementById("opType").value = "minus";
  switchTab("tab-scan", document.querySelectorAll(".tab-btn")[0]); document.getElementById("scanBarcode").focus();
}
async function setOrderStatus(id, status) {
  const res = await fetch(API_BASE + "/orders/status", { method: "POST", headers: postHeaders(), body: JSON.stringify({ id: id, status: status }) });
  if ((await res.json()).ok) { beep(true); await loadOrders(); }
}
async function loadCustomers() {
  try {
    const res = await fetch(API_BASE + "/customers"), data = await res.json();
    if (!data.ok) return;
    allCustomers = data.customers || [];
    updateKpis(Number(document.getElementById("hdrQueue").textContent || 0));
    const opts = "<option value=''>Bayi / Müşteri Seç (Opsiyonel)</option>" + allCustomers.map(function (c) { return "<option value='" + c.id + "'>" + c.firma_unvani + "</option>"; }).join("");
    document.getElementById("activeCustomer").innerHTML = opts;
    document.getElementById("payCustomer").innerHTML = "<option value=''>Bayi / Müşteri Seç</option>" + allCustomers.map(function (c) { return "<option value='" + c.id + "'>" + c.firma_unvani + "</option>"; }).join("");
    document.getElementById("customerRows").innerHTML = allCustomers.length ? allCustomers.map(function (c) { return "<tr><td>" + c.id + "</td><td><b>" + c.firma_unvani + "</b></td><td>" + (c.yetkili || "-") + "</td><td>" + (c.telefon || "-") + "</td><td>" + (c.sehir || "-") + "</td><td>%" + c.iskonto + "</td><td><span class='pill'>" + c.durum + "</span></td></tr>"; }).join("") : "<tr><td colspan='7'>Kayıtlı bayi/müşteri bulunmuyor.</td></tr>";
  } catch (e) {}
}
async function doAddCustomer() {
  const res = await fetch(API_BASE + "/customers", { method: "POST", headers: postHeaders(), body: JSON.stringify({ firma_unvani: document.getElementById("custFirma").value.trim(), yetkili: document.getElementById("custYetkili").value.trim(), telefon: document.getElementById("custTel").value.trim(), sehir: document.getElementById("custSehir").value.trim(), iskonto: Number(document.getElementById("custIskonto").value || 0) }) });
  const data = await res.json();
  if (data.ok) { beep(true); setMsg("custMsg", "Bayi eklendi: " + data.firma_unvani, "ok"); document.getElementById("custFirma").value = ""; await loadCustomers(); }
  else { beep(false); setMsg("custMsg", "Hata: " + (data.error || "Eklenemedi"), "err"); }
}
async function loadFinance() {
  try {
    const res = await fetch(API_BASE + "/finance"), data = await res.json();
    if (!data.ok) return;
    const payments = data.payments || [], ledger = data.ledger || [];
    document.getElementById("paymentRows").innerHTML = payments.length ? payments.map(function (p) { return "<tr><td>" + p.tarih + "</td><td><b>" + p.firma_unvani + "</b></td><td><b>" + Number(p.tutar).toFixed(2) + " ₺</b></td><td>" + p.yontem + "</td><td><span class='pill'>" + p.durum + "</span></td><td>" + (p.aciklama || "-") + "</td></tr>"; }).join("") : "<tr><td colspan='6'>Ödeme kaydı bulunmuyor.</td></tr>";
    document.getElementById("ledgerRows").innerHTML = ledger.length ? ledger.map(function (l) { return "<tr><td>" + l.tarih + "</td><td><span class='pill'>" + (l.entry_type || "-") + "</span></td><td><b>" + Number(l.amount).toFixed(2) + " ₺</b></td><td>" + (l.ref_code || "-") + "</td><td>" + (l.description || "-") + "</td></tr>"; }).join("") : "<tr><td colspan='5'>Cari hareket kaydı bulunmuyor.</td></tr>";
  } catch (e) {}
}
async function doAddPayment() {
  const res = await fetch(API_BASE + "/finance", { method: "POST", headers: postHeaders(), body: JSON.stringify({ bayi_id: document.getElementById("payCustomer").value, tutar: Number(document.getElementById("payAmount").value || 0), yontem: document.getElementById("payMethod").value.trim(), aciklama: document.getElementById("payNote").value.trim() }) });
  const data = await res.json();
  if (data.ok) { beep(true); setMsg("payMsg", "Ödeme kaydedildi.", "ok"); document.getElementById("payAmount").value = ""; document.getElementById("payNote").value = ""; await loadFinance(); }
  else { beep(false); setMsg("payMsg", "Hata: " + (data.error || "Kaydedilemedi"), "err"); }
}
async function syncOfflineQueue() {
  const res = await fetch(API_BASE + "/sync", { method: "POST", headers: postHeaders() }), data = await res.json();
  updateKpis(data.queue_count || 0);
  if (data.synced > 0) {
    beep(true);
    alert(data.synced + " bekleyen işlem aktarıldı.");
    await loadList();
  } else if ((data.logo_queue_count || 0) > 0) {
    alert("RAM kuyruğu boş; Logo kuyruğunda bekleyen kayıt var: " + data.logo_queue_count);
  } else {
    alert("Kuyrukta bekleyen işlem yok.");
  }
}
async function syncSheetsToSupabase() {
  if (!confirm("Google Sheets (Urunler) kayıtları Supabase b2b_urunler tablosuna aktarılsın/güncellensin mi?")) return;
  const res = await fetch(API_BASE + "/sync-to-supabase", { method: "POST", headers: postHeaders() }), data = await res.json();
  if (data.ok) { beep(true); alert("Aktarım tamamlandı. İşlenen kayıt: " + data.synced); document.getElementById("sourceSelect").value = "supabase"; await loadList(); }
  else { beep(false); alert("Aktarım hatası: " + (data.error || "")); }
}
async function refreshAll() { await Promise.all([loadList(), loadCustomers(), loadOrders(), loadFinance()]); }
refreshAll();
</script>
</body>
</html>
"""


def barkod_page():
    return render_template_string(HTML_PAGE)


def _db_queue_count():
    if not HAS_PG or not SUPABASE_DB_URL:
        return 0
    conn = None
    try:
        conn = get_pg_conn()
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM b2b_logo_kuyrugu WHERE durum = 'bekliyor'")
            return int(cur.fetchone()[0] or 0)
    except Exception:
        return 0
    finally:
        if conn:
            conn.close()


def api_list():
    source = request.args.get("source", "both").strip().lower()
    q_count = len(MEMORY_QUEUE) + _db_queue_count()
    try:
        if source == "supabase":
            return jsonify({"ok": True, "items": fetch_supabase_items(), "queue_count": q_count})
        if source == "sheets":
            return jsonify({"ok": True, "items": fetch_sheets_items(), "queue_count": q_count})
        if source == "logo":
            return jsonify({"ok": True, "items": fetch_logo_items(), "queue_count": q_count})

        merged, seen = [], set()
        for fetcher in (fetch_supabase_items, fetch_sheets_items, fetch_logo_items):
            if fetcher is fetch_logo_items and not logo_configured():
                continue
            try:
                for it in fetcher():
                    code = clean_code(it.get("stok_kodu") or it.get("barcode")).upper()
                    if code and code not in seen:
                        seen.add(code)
                        merged.append(it)
            except Exception:
                pass
        return jsonify({"ok": True, "items": merged, "queue_count": q_count})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e), "queue_count": q_count})


def api_action():
    payload = normalize_payload_code(request.get_json(force=True) or {})
    source = str(payload.get("source", "both")).strip().lower()
    q_count = len(MEMORY_QUEUE) + _db_queue_count()

    if source == "supabase":
        try:
            res = supabase_action(payload)
            res["queue_count"] = len(MEMORY_QUEUE) + _db_queue_count()
            return jsonify(res)
        except Exception as e:
            q_count = enqueue_payload(payload) + _db_queue_count()
            return jsonify({"ok": False, "queued": True, "queue_count": q_count, "error": str(e)})

    if source == "sheets":
        try:
            res = send_to_sheets(payload)
            res["queue_count"] = q_count
            return jsonify(res)
        except Exception as e:
            q_count = enqueue_payload(payload) + _db_queue_count()
            return jsonify({"ok": False, "queued": True, "queue_count": q_count, "error": str(e)})

    if source == "logo":
        try:
            res = send_to_logo(payload)
            res["queue_count"] = q_count
            return jsonify(res)
        except Exception as e:
            q_count = enqueue_payload(payload) + _db_queue_count()
            return jsonify({"ok": False, "queued": True, "queue_count": q_count, "error": str(e)})

    supa_res = {"ok": False}
    try:
        supa_res = supabase_action(payload)
    except Exception as e:
        supa_res = {"ok": False, "error": str(e)}

    if isinstance(supa_res, dict) and supa_res.get("ok"):
        try:
            send_to_sheets(payload)
        except Exception:
            pass
        if logo_configured():
            try:
                send_to_logo(payload)
            except Exception:
                pass
        supa_res["queue_count"] = len(MEMORY_QUEUE) + _db_queue_count()
        return jsonify(supa_res)

    sheets_res, logo_res = {"ok": False}, {"ok": False}
    try:
        sheets_res = send_to_sheets(payload)
    except Exception as e:
        sheets_res = {"ok": False, "error": str(e)}
    if logo_configured():
        try:
            logo_res = send_to_logo(payload)
        except Exception as e:
            logo_res = {"ok": False, "error": str(e)}

    for candidate in (logo_res, sheets_res):
        if isinstance(candidate, dict) and candidate.get("ok"):
            candidate["queue_count"] = len(MEMORY_QUEUE) + _db_queue_count()
            return jsonify(candidate)

    err_msg = supa_res.get("error") or logo_res.get("error") or sheets_res.get("error") or "Ürün bulunamadı"
    return jsonify({"ok": False, "error": err_msg, "queue_count": len(MEMORY_QUEUE) + _db_queue_count()})


def api_customers():
    try:
        if request.method == "POST":
            return jsonify(add_customer(request.get_json(force=True) or {}))
        return jsonify({"ok": True, "customers": fetch_customers()})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)})


def api_orders():
    try:
        data = fetch_orders()
        data["ok"] = True
        return jsonify(data)
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)})


def api_order_status():
    body = request.get_json(force=True) or {}
    try:
        return jsonify(update_order_status(body.get("id"), body.get("status") or "Teslim Edildi"))
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)})


def api_finance():
    try:
        if request.method == "POST":
            return jsonify(add_payment(request.get_json(force=True) or {}))
        data = fetch_payments_and_ledger()
        data["ok"] = True
        return jsonify(data)
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)})


def api_sync():
    synced, remaining = 0, []
    for entry in MEMORY_QUEUE:
        try:
            payload = normalize_payload_code(entry.get("payload") or {})
            res = supabase_action(payload)
            if res.get("ok"):
                synced += 1
            else:
                remaining.append(entry)
        except Exception:
            remaining.append(entry)
    MEMORY_QUEUE[:] = remaining
    logo_queue_count = _db_queue_count()
    return jsonify({
        "ok": True,
        "synced": synced,
        "logo_queue_count": logo_queue_count,
        "queue_count": len(remaining) + logo_queue_count,
    })


def api_sync_to_supabase():
    try:
        s_items = fetch_sheets_items()
        conn = get_pg_conn()
        synced = 0
        ref_batch = f"SYNC-{random.randint(100000, 999999)}"
        try:
            with conn:
                with conn.cursor() as cur:
                    _ensure_queue_and_ledger_tables(cur)
                    for it in s_items:
                        code = clean_code(it.get("stok_kodu") or it.get("barcode"))
                        name = str(it.get("name") or "").strip()
                        if not code or not name:
                            continue
                        cat = str(it.get("category") or "LED Aydınlatma").strip()
                        unit = str(it.get("unit") or "Adet").strip()
                        shelf = str(it.get("shelf") or "").strip()
                        stock = int(round(num_val(it.get("stock", 0))))
                        price = num_val(it.get("price", 0))
                        cur.execute("SELECT id FROM b2b_urunler WHERE LOWER(TRIM(stok_kodu)) = LOWER(%s)", (code,))
                        existing = cur.fetchone()
                        if existing:
                            urun_id = existing[0]
                            cur.execute("""
                                UPDATE b2b_urunler
                                SET urun_adi=%s, kategori=%s, seri=%s, stok_adedi=%s, birim=%s,
                                    liste_fiyati = CASE WHEN %s > 0 THEN %s ELSE liste_fiyati END
                                WHERE id=%s
                            """, (name, cat, shelf, stock, unit, price, price, urun_id))
                            _write_stock_move_and_logo_queue(
                                cur, urun_id, "SHEETS_SYNC_GUNCELLE", 0, price, f"{ref_batch}-{urun_id}",
                                "Google Sheets -> Supabase senkronizasyon güncellemesi",
                                "MALZEME_KART_GUNCELLE",
                                {"stok_kodu": code, "urun_adi": name, "stok": stock, "fiyat": price},
                            )
                        else:
                            cur.execute("""
                                INSERT INTO b2b_urunler (stok_kodu, urun_adi, kategori, seri, liste_fiyati, stok_adedi, birim)
                                VALUES (%s, %s, %s, %s, %s, %s, %s)
                                RETURNING id
                            """, (code, name, cat, shelf, price, stock, unit))
                            urun_id = cur.fetchone()[0]
                            _write_stock_move_and_logo_queue(
                                cur, urun_id, "SHEETS_SYNC_EKLE", stock, price, f"{ref_batch}-{urun_id}",
                                "Google Sheets -> Supabase yeni kart aktarımı",
                                "MALZEME_KART_EKLE",
                                {"stok_kodu": code, "urun_adi": name, "stok": stock, "fiyat": price},
                            )
                        synced += 1
            return jsonify({"ok": True, "synced": synced})
        finally:
            conn.close()
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)})


def _agent_authorized():
    if not LOGO_AGENT_KEY:
        return True
    token = (request.headers.get("X-Logo-Agent-Key") or "").strip()
    return token == LOGO_AGENT_KEY


def api_logo_queue():
    if not _agent_authorized():
        return jsonify({"ok": False, "error": "Unauthorized"}), 401
    limit = max(1, min(200, int(request.args.get("limit", 50) or 50)))
    conn = get_pg_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("""
                SELECT id, kaynak_tablo, kaynak_id, islem_tipi, payload_json, durum, deneme_sayisi, olusturma_tarihi
                FROM b2b_logo_kuyrugu
                WHERE durum = 'bekliyor'
                ORDER BY id ASC
                LIMIT %s
            """, (limit,))
            rows = cur.fetchall()
            return jsonify({"ok": True, "items": rows})
    finally:
        conn.close()


def api_logo_queue_ack():
    if not _agent_authorized():
        return jsonify({"ok": False, "error": "Unauthorized"}), 401
    body = request.get_json(force=True) or {}
    qid = body.get("id")
    ok = bool(body.get("ok", True))
    err = str(body.get("error") or "")[:500]
    if not qid:
        return jsonify({"ok": False, "error": "id zorunlu"}), 400
    conn = get_pg_conn()
    try:
        with conn:
            with conn.cursor() as cur:
                if ok:
                    cur.execute("""
                        UPDATE b2b_logo_kuyrugu
                        SET durum='aktarildi', hata_mesaji=NULL, aktarim_tarihi=CURRENT_TIMESTAMP
                        WHERE id=%s
                    """, (int(qid),))
                else:
                    cur.execute("""
                        UPDATE b2b_logo_kuyrugu
                        SET durum='hata', hata_mesaji=%s, deneme_sayisi=deneme_sayisi+1
                        WHERE id=%s
                    """, (err, int(qid)))
        return jsonify({"ok": True})
    finally:
        conn.close()


#def register_barkod_to_blueprint(bp):
    #bp.add_url_rule("/barkod", endpoint="barkod_page", view_func=barkod_page, methods=["GET"])
    #bp.add_url_rule("/barkod/", endpoint="barkod_page_slash", view_func=barkod_page, methods=["GET"])
    #bp.add_url_rule("/barkod/api/list", endpoint="barkod_api_list", view_func=api_list, methods=["GET"])
    #bp.add_url_rule("/barkod/api/action", endpoint="barkod_api_action", view_func=api_action, methods=["POST"])
    #bp.add_url_rule("/barkod/api/customers", endpoint="barkod_api_customers", view_func=api_customers, methods=["GET", "POST"])
    #bp.add_url_rule("/barkod/api/orders", endpoint="barkod_api_orders", view_func=api_orders, methods=["GET"])
    #bp.add_url_rule("/barkod/api/orders/status", endpoint="barkod_api_order_status", view_func=api_order_status, methods=["POST"])
    #bp.add_url_rule("/barkod/api/finance", endpoint="barkod_api_finance", view_func=api_finance, methods=["GET", "POST"])
    bp.add_url_rule("/barkod/api/sync", endpoint="barkod_api_sync", view_func=api_sync, methods=["POST"])
    bp.add_url_rule("/barkod/api/sync-to-supabase", endpoint="barkod_api_sync_to_supabase", view_func=api_sync_to_supabase, methods=["POST"])
    bp.add_url_rule("/barkod/api/logo-queue", endpoint="barkod_api_logo_queue", view_func=api_logo_queue, methods=["GET"])
    bp.add_url_rule("/barkod/api/logo-queue/ack", endpoint="barkod_api_logo_queue_ack", view_func=api_logo_queue_ack, methods=["POST"])
