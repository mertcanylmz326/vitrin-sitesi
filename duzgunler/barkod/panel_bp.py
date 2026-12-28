import json
import logging
import os
import random
import re
import threading
import time
import uuid
from collections import deque
from decimal import Decimal
from io import BytesIO
from urllib.parse import urlparse

import requests
from flask import Blueprint, jsonify, render_template_string, request
from PIL import Image, ImageFilter

from .barkod_auth import (
    barkod_auth_required,
    get_panel_settings,
    register_barkod_auth_routes,
    update_panel_password_in_db,
)

try:
    import psycopg2
    import psycopg2.extras
    HAS_PG = True
except Exception:
    HAS_PG = False

LOGO_API_URL = os.environ.get("LOGO_API_URL", "").strip().rstrip("/")
LOGO_API_KEY = os.environ.get("LOGO_API_KEY", "").strip()
LOGO_AGENT_KEY = os.environ.get("LOGO_AGENT_KEY", "").strip()
SYNC_TO_SUPABASE_LOGO_QUEUE = os.environ.get("SYNC_TO_SUPABASE_LOGO_QUEUE", "1").strip() != "0"

SUPABASE_DB_URL = (
    os.environ.get("DATABASE_URL")
    or os.environ.get("SUPABASE_DB_URL")
    or ""
).strip()

STORAGE_BUCKET = os.environ.get("SUPABASE_STORAGE_BUCKET", "urun-gorselleri").strip() or "urun-gorselleri"


def _infer_supabase_url_from_db(db_url):
    env_url = os.environ.get("SUPABASE_URL", "").strip().rstrip("/")
    if env_url:
        return env_url
    try:
        parsed = urlparse(db_url)
        user = parsed.username or ""
        if user.startswith("postgres."):
            ref = user.split(".", 1)[1].strip()
            if ref:
                return f"https://{ref}.supabase.co"
    except Exception:
        pass
    return ""


SUPABASE_URL = (
    os.environ.get("SUPABASE_URL", "").strip().rstrip("/")
    or _infer_supabase_url_from_db(SUPABASE_DB_URL)
)
SUPABASE_SERVICE_ROLE_KEY = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
SUPABASE_STORAGE_KEY = (
    SUPABASE_SERVICE_ROLE_KEY
    or os.environ.get("SUPABASE_STORAGE_KEY", "").strip()
    or os.environ.get("SUPABASE_ANON_KEY", "").strip()
)

QUEUE_LOCK = threading.Lock()
MEM_QUEUE = []

sync_logger = logging.getLogger("duzgunler.barkod.sync")
if not sync_logger.handlers:
    sync_logger.setLevel(logging.INFO)
    _sh = logging.StreamHandler()
    _sh.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s"))
    sync_logger.addHandler(_sh)

barkod_panel_bp = Blueprint(
    "duzgunler_barkod_panel",
    __name__,
    url_prefix="/duzgunler/barkod",
)


def clean_code(val):
    return str(val or "").strip()


def normalize_tr_status(val):
    return str(val or "").strip().replace("İ", "i").replace("I", "ı").lower()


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
    with QUEUE_LOCK:
        MEM_QUEUE.append({
            "queued_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "payload": normalize_payload_code(payload),
        })
        return len(MEM_QUEUE)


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
        raise RuntimeError("DATABASE_URL tanımlı değil")
    return psycopg2.connect(SUPABASE_DB_URL, connect_timeout=10)


def _color_dist(c1, c2):
    return ((c1[0] - c2[0]) ** 2 + (c1[1] - c2[1]) ** 2 + (c1[2] - c2[2]) ** 2) ** 0.5


def remove_bg_pillow_floodfill(image_bytes, tolerance=38.0, feather_radius=0.8, crop_padding=16, max_size=1600):
    img = Image.open(BytesIO(image_bytes)).convert("RGBA")
    img.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)
    w, h = img.size
    if w < 2 or h < 2:
        out = BytesIO()
        img.save(out, format="PNG", optimize=True)
        return out.getvalue()
    px = img.load()
    corners = [px[0, 0][:3], px[w - 1, 0][:3], px[0, h - 1][:3], px[w - 1, h - 1][:3]]
    bg = (sum(c[0] for c in corners) // 4, sum(c[1] for c in corners) // 4, sum(c[2] for c in corners) // 4)
    visited = bytearray(w * h)
    q = deque()
    for x in range(w):
        q.append((x, 0))
        q.append((x, h - 1))
    for y in range(h):
        q.append((0, y))
        q.append((w - 1, y))
    while q:
        x, y = q.popleft()
        if x < 0 or x >= w or y < 0 or y >= h:
            continue
        idx = y * w + x
        if visited[idx]:
            continue
        visited[idx] = 1
        r, g, b, a = px[x, y]
        dist = _color_dist((r, g, b), bg)
        if dist <= tolerance:
            px[x, y] = (r, g, b, 0)
            q.extend([(x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)])
        elif dist <= tolerance * 1.35:
            alpha = int(max(0, min(255, ((dist - tolerance) / (tolerance * 0.35)) * 255)))
            px[x, y] = (r, g, b, min(a, alpha))
    if feather_radius > 0:
        img.putalpha(img.split()[3].filter(ImageFilter.GaussianBlur(radius=feather_radius)))
    bbox = img.getbbox()
    if bbox:
        img = img.crop((max(0, bbox[0] - crop_padding), max(0, bbox[1] - crop_padding), min(w, bbox[2] + crop_padding), min(h, bbox[3] + crop_padding)))
    out = BytesIO()
    img.save(out, format="PNG", optimize=True)
    return out.getvalue()


def upload_product_image_to_supabase(image_bytes, stok_kodu, remove_bg=False, tolerance=38.0):
    if not SUPABASE_URL or not SUPABASE_STORAGE_KEY:
        raise RuntimeError("SUPABASE_URL veya STORAGE key tanımlı değil")
    if remove_bg:
        png_bytes = remove_bg_pillow_floodfill(image_bytes, tolerance=tolerance)
    else:
        img = Image.open(BytesIO(image_bytes)).convert("RGBA")
        img.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
        out = BytesIO()
        img.save(out, format="PNG", optimize=True)
        png_bytes = out.getvalue()
    safe_sku = re.sub(r"[^A-Za-z0-9_-]+", "_", clean_code(stok_kodu) or "urun")
    object_path = f"{safe_sku}_{uuid.uuid4().hex[:8]}.png"
    upload_url = f"{SUPABASE_URL}/storage/v1/object/{STORAGE_BUCKET}/{object_path}"
    headers = {
        "Authorization": f"Bearer {SUPABASE_STORAGE_KEY}",
        "apikey": SUPABASE_STORAGE_KEY,
        "Content-Type": "image/png",
        "x-upsert": "true",
    }
    resp = requests.post(upload_url, data=png_bytes, headers=headers, timeout=30)
    if resp.status_code in (400, 405):
        resp = requests.put(upload_url, data=png_bytes, headers=headers, timeout=30)
    if not resp.ok:
        raise RuntimeError(f"Storage HTTP {resp.status_code}: {(resp.text or '')[:300]}")
    return f"{SUPABASE_URL}/storage/v1/object/public/{STORAGE_BUCKET}/{object_path}"


def _ensure_schema(cur):
    cur.execute("ALTER TABLE b2b_urunler ADD COLUMN IF NOT EXISTS gorsel_url TEXT;")
    cur.execute("""
        CREATE TABLE IF NOT EXISTS b2b_depolar (
            id SERIAL PRIMARY KEY, kod VARCHAR(40) UNIQUE NOT NULL, ad VARCHAR(150) NOT NULL,
            aktif BOOLEAN DEFAULT TRUE, olusturma_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
    """)
    cur.execute("""
        INSERT INTO b2b_depolar (kod, ad, aktif)
        VALUES ('MERKEZ', 'Merkez Depo', TRUE), ('SAHA-ARAC', 'Saha / Plasiyer Araç Deposu', TRUE)
        ON CONFLICT (kod) DO NOTHING;
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS b2b_depo_stoklari (
            id SERIAL PRIMARY KEY,
            depo_id INTEGER NOT NULL REFERENCES b2b_depolar(id) ON DELETE CASCADE,
            urun_id INTEGER NOT NULL REFERENCES b2b_urunler(id) ON DELETE CASCADE,
            miktar INTEGER NOT NULL DEFAULT 0, guncelleme_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE (depo_id, urun_id)
        );
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS b2b_stok_hareketleri (
            id SERIAL PRIMARY KEY,
            urun_id INTEGER REFERENCES b2b_urunler(id) ON DELETE CASCADE,
            depo_id INTEGER REFERENCES b2b_depolar(id) ON DELETE SET NULL,
            hareket_tipi VARCHAR(40) NOT NULL, miktar INTEGER NOT NULL,
            birim_fiyat NUMERIC(12,2) DEFAULT 0, referans_no VARCHAR(80), aciklama TEXT,
            olusturma_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS b2b_logo_kuyrugu (
            id SERIAL PRIMARY KEY, kaynak_tablo VARCHAR(60) NOT NULL, kaynak_id VARCHAR(80) NOT NULL,
            islem_tipi VARCHAR(50) NOT NULL, payload_json TEXT NOT NULL, durum VARCHAR(30) DEFAULT 'bekliyor',
            hata_mesaji TEXT, deneme_sayisi INTEGER DEFAULT 0,
            olusturma_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP, aktarim_tarihi TIMESTAMP
        );
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS b2c_satislar (
            id SERIAL PRIMARY KEY, fis_no VARCHAR(60) UNIQUE NOT NULL, depo_kod VARCHAR(40) DEFAULT 'MERKEZ',
            odeme_yontemi VARCHAR(40) DEFAULT 'Nakit', musteri_notu VARCHAR(200),
            toplam_tutar NUMERIC(12,2) NOT NULL DEFAULT 0, kalem_json TEXT NOT NULL,
            olusturma_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
    """)


def _resolve_depo_id(cur, depo_kod="MERKEZ"):
    kod = str(depo_kod or "MERKEZ").strip().upper() or "MERKEZ"
    cur.execute("SELECT id, kod FROM b2b_depolar WHERE UPPER(kod) = %s LIMIT 1", (kod,))
    row = cur.fetchone()
    if row:
        return int(row["id"]), str(row["kod"])
    cur.execute("SELECT id, kod FROM b2b_depolar WHERE kod = 'MERKEZ' LIMIT 1")
    fb = cur.fetchone()
    return (int(fb["id"]), str(fb["kod"])) if fb else (None, "MERKEZ")


def _adjust_depo_stock(cur, depo_id, urun_id, delta):
    if not depo_id or not urun_id:
        return
    cur.execute("""
        INSERT INTO b2b_depo_stoklari (depo_id, urun_id, miktar)
        VALUES (%s, %s, %s)
        ON CONFLICT (depo_id, urun_id)
        DO UPDATE SET miktar = b2b_depo_stoklari.miktar + EXCLUDED.miktar,
                      guncelleme_tarihi = CURRENT_TIMESTAMP
    """, (depo_id, urun_id, int(round(delta))))


def _write_move_and_queue(cur, urun_id, depo_id, hareket_tipi, miktar, birim_fiyat, ref_no, note, islem_tipi, payload_obj):
    cur.execute("""
        INSERT INTO b2b_stok_hareketleri (urun_id, depo_id, hareket_tipi, miktar, birim_fiyat, referans_no, aciklama)
        VALUES (%s, %s, %s, %s, %s, %s, %s)
    """, (urun_id, depo_id, hareket_tipi, int(round(miktar)), num_val(birim_fiyat), ref_no, note))
    if SYNC_TO_SUPABASE_LOGO_QUEUE:
        cur.execute("""
            INSERT INTO b2b_logo_kuyrugu (kaynak_tablo, kaynak_id, islem_tipi, payload_json, durum)
            VALUES ('b2b_stok_hareketleri', %s, %s, %s, 'bekliyor')
        """, (ref_no, islem_tipi, json.dumps(payload_obj, ensure_ascii=False, default=str)))


def fetch_items():
    conn = get_pg_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            _ensure_schema(cur)
            cur.execute("""
                SELECT id, stok_kodu, urun_adi, kategori, seri, liste_fiyati, stok_adedi, birim, aciklama, gorsel_url
                FROM b2b_urunler ORDER BY id ASC
            """)
            return [
                {
                    "id": r["id"], "stok_kodu": clean_code(r["stok_kodu"]), "barcode": clean_code(r["stok_kodu"]),
                    "name": str(r["urun_adi"] or "").strip(), "category": str(r["kategori"] or "Genel").strip(),
                    "shelf": str(r["seri"] or "").strip(), "price": num_val(r["liste_fiyati"]),
                    "stock": num_val(r["stok_adedi"]), "unit": str(r["birim"] or "Adet").strip(),
                    "description": str(r["aciklama"] or "").strip(), "image_url": str(r["gorsel_url"] or "").strip(),
                }
                for r in cur.fetchall() if clean_code(r["stok_kodu"])
            ]
    finally:
        conn.close()


def fetch_history(limit=200):
    conn = get_pg_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            _ensure_schema(cur)
            cur.execute("""
                SELECT h.id, h.hareket_tipi, h.miktar, h.birim_fiyat, h.referans_no, h.aciklama, h.olusturma_tarihi,
                       u.stok_kodu, u.urun_adi, u.stok_adedi AS mevcut_stok, d.kod AS depo_kod
                FROM b2b_stok_hareketleri h
                LEFT JOIN b2b_urunler u ON u.id = h.urun_id
                LEFT JOIN b2b_depolar d ON d.id = h.depo_id
                ORDER BY h.id DESC LIMIT %s
            """, (max(1, min(500, int(limit or 200))),))
            rows = cur.fetchall()
            out = []
            for r in rows:
                after = int(r["mevcut_stok"] or 0)
                delta = int(r["miktar"] or 0)
                out.append({
                    "id": r["id"], "ref_no": r["referans_no"] or f"HRK-{r['id']}",
                    "type": r["hareket_tipi"], "depo_kod": r["depo_kod"] or "MERKEZ",
                    "stok_kodu": clean_code(r["stok_kodu"]), "urun_adi": r["urun_adi"] or "-",
                    "delta": delta, "before_stock": after - delta, "after_stock": after,
                    "note": r["aciklama"] or "", "tarih": str(r["olusturma_tarihi"] or "")[:19],
                })
            return out
    finally:
        conn.close()


def apply_batch_movement(mode, items, note="", depo_kod="MERKEZ", payment_method="Nakit", reason="Sevkiyat"):
    if not items:
        return {"ok": False, "error": "İşlem listesi boş"}
    is_in = mode == "in"
    prefix = "GIR" if is_in else ("SAT" if mode == "sale" else "CIK")
    ref_no = f"{prefix}-{time.strftime('%y%m%d')}-{random.randint(1000, 9999)}"
    conn = get_pg_conn()
    try:
        with conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                _ensure_schema(cur)
                depo_id, resolved_depo = _resolve_depo_id(cur, depo_kod)
                total_amount = 0.0
                normalized = []
                for it in items:
                    code = clean_code(it.get("stok_kodu") or it.get("barcode"))
                    qty = int(round(num_val(it.get("adet", 1))))
                    if not code or qty <= 0:
                        continue
                    cur.execute("SELECT id, stok_kodu, urun_adi, stok_adedi, liste_fiyati FROM b2b_urunler WHERE LOWER(TRIM(stok_kodu))=LOWER(%s) FOR UPDATE", (code,))
                    prod = cur.fetchone()
                    if not prod:
                        return {"ok": False, "error": f"Ürün bulunamadı: {code}"}
                    prev_stock = int(prod["stok_adedi"] or 0)
                    delta = qty if is_in else -qty
                    new_stock = prev_stock + delta
                    if new_stock < 0:
                        return {"ok": False, "error": f"Yetersiz stok ({prod['stok_kodu']}): mevcut {prev_stock}"}
                    price = num_val(it.get("birim_fiyat") if num_val(it.get("birim_fiyat")) > 0 else prod["liste_fiyati"])
                    total_amount += round(price * qty, 2)
                    cur.execute("UPDATE b2b_urunler SET stok_adedi=%s WHERE id=%s", (new_stock, prod["id"]))
                    _adjust_depo_stock(cur, depo_id, prod["id"], delta)
                    move_type = "MAL_KABUL" if is_in else ("B2C_SATIS" if mode == "sale" else "STOK_CIKIS")
                    logo_type = "MAL_KABUL_FISI" if is_in else ("B2C_SATIS_FISI" if mode == "sale" else "STOK_CIKIS_FISI")
                    desc = note or (f"B2C Satış ({payment_method})" if mode == "sale" else (reason if not is_in else "Stok Girişi"))
                    _write_move_and_queue(cur, prod["id"], depo_id, move_type, delta, price, ref_no, desc, logo_type, {
                        "ref_no": ref_no, "depo": resolved_depo, "stok_kodu": prod["stok_kodu"], "miktar": delta, "note": desc
                    })
                    normalized.append({"stok_kodu": prod["stok_kodu"], "urun_adi": prod["urun_adi"], "adet": qty, "birim_fiyat": price})
                if not normalized:
                    return {"ok": False, "error": "Geçerli kalem bulunamadı"}
                if mode == "sale":
                    cur.execute("""
                        INSERT INTO b2c_satislar (fis_no, depo_kod, odeme_yontemi, musteri_notu, toplam_tutar, kalem_json)
                        VALUES (%s, %s, %s, %s, %s, %s)
                    """, (ref_no, resolved_depo, payment_method, note[:200], round(total_amount, 2), json.dumps(normalized, ensure_ascii=False)))
                return {"ok": True, "ref_no": ref_no, "count": len(normalized), "total": round(total_amount, 2)}
    finally:
        conn.close()


STOCKPRO_HTML = r"""<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>StockPro — Barkod &amp; Stok Yönetimi</title>
<style>
  :root {
    --sidebar: #0b1324; --sidebar-active: #2563eb; --sidebar-text: #cbd5e1;
    --bg: #f1f5f9; --card: #ffffff; --text: #0f172a; --muted: #64748b;
    --border: #e2e8f0; --primary: #2563eb; --ok: #16a34a; --danger: #dc2626;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: "Segoe UI", Arial, sans-serif; background: var(--bg); color: var(--text); display: flex; min-height: 100vh; }
  .sidebar { width: 235px; background: var(--sidebar); color: var(--sidebar-text); display: flex; flex-direction: column; flex-shrink: 0; }
  .brand { padding: 18px 18px 14px; border-bottom: 1px solid rgba(255,255,255,.08); }
  .brand b { display: block; color: #fff; font-size: 16px; }
  .brand small { color: #94a3b8; font-size: 11px; }
  .nav { padding: 10px; display: flex; flex-direction: column; gap: 4px; flex: 1; }
  .nav button { width: 100%; text-align: left; background: transparent; color: var(--sidebar-text); border: 0; padding: 11px 14px; border-radius: 10px; font-size: 13px; font-weight: 600; cursor: pointer; }
  .nav button.active { background: var(--sidebar-active); color: #fff; }
  .side-foot { padding: 12px 16px; border-top: 1px solid rgba(255,255,255,.08); font-size: 12px; display: flex; justify-content: space-between; align-items: center; }
  .side-foot a { color: #94a3b8; text-decoration: none; }
  .main { flex: 1; display: flex; flex-direction: column; min-width: 0; }
  .topbar { background: var(--card); border-bottom: 1px solid var(--border); padding: 14px 22px; display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
  .topbar h1 { margin: 0; font-size: 19px; }
  .nav-strip { padding: 10px 22px; background: #f8fafc; border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
  .content { padding: 20px 22px; max-width: 1380px; width: 100%; }
  .section { display: none; }
  .section.active { display: block; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 18px; margin-bottom: 16px; }
  .grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
  .grid-2 { display: grid; grid-template-columns: 2fr 1fr; gap: 14px; }
  @media (max-width: 900px) { .grid-3, .grid-2 { grid-template-columns: 1fr; } .sidebar { width: 190px; } }
  .kpi-val { font-size: 26px; font-weight: 800; margin: 6px 0 2px; }
  .row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-bottom: 12px; }
  input, select { padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 13px; background: #fff; color: var(--text); }
  .grow { flex: 1; min-width: 180px; }
  .btn { border: 1px solid #cbd5e1; background: #fff; color: var(--text); padding: 9px 13px; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer; text-decoration: none; }
  .btn.primary { background: var(--primary); color: #fff; border-color: var(--primary); }
  .btn.ok { background: var(--ok); color: #fff; border-color: var(--ok); }
  .btn.danger { background: var(--danger); color: #fff; border-color: var(--danger); }
  .table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 10px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { background: #f8fafc; color: var(--muted); font-size: 11px; text-transform: uppercase; padding: 10px 12px; text-align: left; border-bottom: 1px solid var(--border); }
  td { padding: 10px 12px; border-bottom: 1px solid var(--border); }
  .badge { padding: 3px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; background: #eff6ff; color: var(--primary); }
  .badge.low { background: #fef2f2; color: var(--danger); }
  .msg { font-size: 13px; padding: 10px 12px; border-radius: 8px; background: #f8fafc; border: 1px solid var(--border); margin-top: 8px; }
  .barcode-box { border: 1px dashed #94a3b8; border-radius: 12px; padding: 24px; text-align: center; background: #f8fafc; }
  @media print { .sidebar, .topbar, .nav-strip, .no-print { display: none !important; } body { background: #fff; } .card { border: 0; box-shadow: none; } }
</style>
</head>
<body>
  <aside class="sidebar">
    <div class="brand"><b>StockPro</b><small id="sideBiz">Düzgünler Barkod</small></div>
    <nav class="nav" id="sideNav">
      <button class="active" data-sec="overview">Genel Bakış</button>
      <button data-sec="products">Ürünler</button>
      <button data-sec="scan">Barkod Okut</button>
      <button data-sec="generator">Barkod Oluştur</button>
      <button data-sec="stock-in">Stok Girişi</button>
      <button data-sec="stock-out">Stok Çıkışı</button>
      <button data-sec="pos">Barkodlu Satış</button>
      <button data-sec="count">Barkodlu Sayım</button>
      <button data-sec="history">İşlem Geçmişi</button>
      <button data-sec="settings">Ayarlar</button>
    </nav>
    <div class="side-foot">
      <span>Yetkili</span>
      <a href="/duzgunler/barkod-cikis">Çıkış</a>
    </div>
  </aside>

  <div class="main">
    <header class="topbar">
      <h1 id="pageTitle">Genel Bakış</h1>
      <div class="row" style="margin:0;">
        <select id="depoSelect"><option value="MERKEZ">MERKEZ</option><option value="SAHA-ARAC">SAHA-ARAC</option></select>
        <button class="btn" onclick="window.print()">Yazdır</button>
        <button class="btn primary" onclick="openTab('scan')">Hızlı Okut</button>
      </div>
    </header>
    <div class="nav-strip">
      <div class="row" style="margin:0;">
        <button class="btn" onclick="history.back()">← Geri</button>
        <button class="btn" onclick="history.forward()">İleri →</button>
        <button class="btn" onclick="openTab('overview')">Ana Sayfa</button>
      </div>
      <div style="font-size:12px;color:var(--muted);">Kuyruk: <b id="qBadge">0</b></div>
    </div>

    <div class="content">
      <section id="sec-overview" class="section active">
        <div class="card">
          <div class="row" style="justify-content:space-between;margin:0;">
            <b>Kurumsal Raporlar</b>
            <div class="row" style="margin:0;">
              <button class="btn" onclick="exportProductsCsv()">Güncel Stok CSV</button>
              <button class="btn" onclick="exportHistoryCsv()">Hareket CSV</button>
              <button class="btn" onclick="window.print()">PDF / Yazdır</button>
            </div>
          </div>
        </div>
        <div class="grid-3">
          <div class="card"><div>Toplam Ürün Çeşidi</div><div class="kpi-val" id="kTypes">0</div></div>
          <div class="card"><div>Toplam Stok Adedi</div><div class="kpi-val" id="kStock">0</div></div>
          <div class="card"><div>Kritik Stok Ürün</div><div class="kpi-val" id="kLow" style="color:var(--danger);">0</div></div>
        </div>
        <div class="card"><h3>Son İşlemler</h3><div class="table-wrap"><table><thead><tr><th>Fiş</th><th>Ürün</th><th>Tür</th><th>Miktar</th><th>Tarih</th></tr></thead><tbody id="ovHistory"></tbody></table></div></div>
      </section>

      <section id="sec-products" class="section">
        <div class="card">
          <div class="row">
            <input id="prodSearch" class="grow" placeholder="Barkod, kod veya ürün adı ara..." oninput="renderProducts()">
            <button class="btn" onclick="exportProductsCsv()">Dışa Aktar (CSV)</button>
            <button class="btn primary" onclick="openTab('stock-in')">+ Stok Girişi</button>
          </div>
          <div class="table-wrap"><table><thead><tr><th>Barkod / Kod</th><th>Ürün</th><th>Kategori</th><th>Fiyat</th><th>Stok</th><th>Durum</th></tr></thead><tbody id="prodRows"></tbody></table></div>
        </div>
      </section>

      <section id="sec-scan" class="section">
        <div class="grid-2">
          <div class="card">
            <div class="row">
              <input id="scanInput" class="grow" placeholder="Barkod okutun ve Enter'a basın..." onkeydown="if(event.key==='Enter')doScanLookup()">
              <button class="btn primary" onclick="doScanLookup()">Okut / Sorgula</button>
            </div>
            <div id="scanResult" class="barcode-box">Barkod bekleniyor...</div>
          </div>
          <div class="card"><h3>Son Okutmalar</h3><div id="scanLog"></div></div>
        </div>
      </section>

      <section id="sec-generator" class="section">
        <div class="grid-2">
          <div class="card">
            <div class="row">
              <select id="genProduct" class="grow" onchange="renderBarcodePreview()"></select>
              <input id="genQty" type="number" value="6" min="1" max="100" style="width:90px;" onchange="renderBarcodePreview()">
            </div>
            <div class="row">
              <button class="btn primary" onclick="window.print()">Tarayıcıdan Yazdır</button>
              <button class="btn" onclick="downloadBarcodePng()">PNG İndir</button>
            </div>
          </div>
          <div class="card"><h3>Canlı Etiket Ön İzleme</h3><div id="barcodePreview" class="barcode-box"></div></div>
        </div>
      </section>

      <section id="sec-stock-in" class="section">
        <div class="card">
          <h3>Toplu Stok Girişi</h3>
          <div class="row">
            <input id="inCode" class="grow" placeholder="Barkod / Stok kodu">
            <input id="inQty" type="number" value="1" min="1" style="width:95px;">
            <button class="btn primary" onclick="addBatch('in')">Listeye Ekle</button>
          </div>
          <div class="table-wrap"><table><thead><tr><th>Kod</th><th>Ürün</th><th>Adet</th><th>Sil</th></tr></thead><tbody id="inRows"></tbody></table></div>
          <div class="row" style="margin-top:12px;">
            <input id="inNote" class="grow" placeholder="İrsaliye / açıklama">
            <button class="btn ok" onclick="commitBatch('in')">Stok Girişini Tamamla</button>
          </div>
          <div id="inMsg" class="msg">Hazır.</div>
        </div>
      </section>

      <section id="sec-stock-out" class="section">
        <div class="card">
          <h3>Toplu Stok Çıkışı</h3>
          <div class="row">
            <input id="outCode" class="grow" placeholder="Barkod / Stok kodu">
            <input id="outQty" type="number" value="1" min="1" style="width:95px;">
            <select id="outReason"><option>Sevkiyat</option><option>Hasarlı</option><option>Numune</option></select>
            <button class="btn primary" onclick="addBatch('out')">Listeye Ekle</button>
          </div>
          <div class="table-wrap"><table><thead><tr><th>Kod</th><th>Ürün</th><th>Adet</th><th>Sil</th></tr></thead><tbody id="outRows"></tbody></table></div>
          <div class="row" style="margin-top:12px;">
            <input id="outNote" class="grow" placeholder="Açıklama">
            <button class="btn danger" onclick="commitBatch('out')">Stok Çıkışını Onayla</button>
          </div>
          <div id="outMsg" class="msg">Hazır.</div>
        </div>
      </section>

      <section id="sec-pos" class="section">
        <div class="grid-2">
          <div class="card">
            <div class="row">
              <input id="posCode" class="grow" placeholder="Barkod okutun...">
              <input id="posQty" type="number" value="1" min="1" style="width:90px;">
              <button class="btn primary" onclick="addBatch('sale')">Sepete Ekle</button>
            </div>
            <div class="table-wrap"><table><thead><tr><th>Kod</th><th>Ürün</th><th>Adet</th><th>Fiyat</th></tr></thead><tbody id="posRows"></tbody></table></div>
          </div>
          <div class="card">
            <h3>Satış Özeti</h3>
            <div class="kpi-val" id="posTotal">0,00 ₺</div>
            <div class="row">
              <select id="posPay" class="grow"><option>Nakit</option><option>Kredi Kartı</option><option>Havale/EFT</option></select>
              <button class="btn ok" onclick="commitBatch('sale')">Satışı Tamamla</button>
            </div>
            <div id="posMsg" class="msg">Sepet boş.</div>
          </div>
        </div>
      </section>

      <section id="sec-count" class="section">
        <div class="card">
          <h3>Barkodlu Stok Sayımı</h3>
          <div class="row">
            <input id="cntCode" class="grow" placeholder="Stok kodu">
            <input id="cntQty" type="number" min="0" placeholder="Fiziki stok" style="width:130px;">
            <button class="btn primary" onclick="doCountSubmit()">Sayım Farkı Kaydet</button>
          </div>
          <div id="cntMsg" class="msg">Fiziki sayım farkı stok hareketine ve Logo kuyruğuna işlenir.</div>
        </div>
      </section>

      <section id="sec-history" class="section">
        <div class="card">
          <div class="row">
            <input id="histSearch" class="grow" placeholder="Fiş, kod veya açıklama filtrele..." oninput="renderHistory()">
            <button class="btn" onclick="exportHistoryCsv()">CSV</button>
            <button class="btn" onclick="window.print()">Yazdır</button>
          </div>
          <div class="table-wrap"><table><thead><tr><th>Fiş</th><th>Tarih</th><th>Ürün</th><th>Tür</th><th>Değişim</th><th>Sonrası</th><th>Açıklama</th></tr></thead><tbody id="histRows"></tbody></table></div>
        </div>
      </section>

      <section id="sec-settings" class="section">
        <div class="card">
          <h3>Genel İşletme &amp; Panel Ayarları</h3>
          <div class="row">
            <input id="cfgName" class="grow" placeholder="İşletme Adı">
            <input id="cfgPhone" class="grow" placeholder="Telefon">
            <input id="cfgAddr" class="grow" placeholder="Adres">
          </div>
          <div class="row">
            <input id="cfgPass" type="password" class="grow" placeholder="Yeni Panel Şifresi (boş bırakılırsa değişmez)">
            <button class="btn primary" onclick="saveSettings()">Ayarları Kaydet</button>
          </div>
          <div id="cfgMsg" class="msg">Ayarlar barkod_panel_ayarlar tablosunda saklanır.</div>
        </div>
      </section>
    </div>
  </div>

<script>
const BASE = "/duzgunler/barkod";
let ITEMS = [], HISTORY = [], BATCH = { in: [], out: [], sale: [] }, SCAN_LOG = [];
const TITLES = {
  overview: "Genel Bakış", products: "Ürün Yönetimi", scan: "Barkod Okutma Ekranı",
  generator: "Barkod Oluştur", "stock-in": "Barkodlu Stok Girişi", "stock-out": "Barkodlu Stok Çıkışı",
  pos: "Barkodlu Hızlı Satış", count: "Barkodlu Stok Sayımları", history: "İşlem Geçmişi", settings: "Ayarlar"
};

function openTab(sec) {
  document.querySelectorAll("#sideNav button").forEach(b => b.classList.toggle("active", b.dataset.sec === sec));
  document.querySelectorAll(".section").forEach(s => s.classList.toggle("active", s.id === "sec-" + sec));
  document.getElementById("pageTitle").textContent = TITLES[sec] || "StockPro";
  if (sec === "generator") renderBarcodePreview();
}
document.querySelectorAll("#sideNav button").forEach(b => b.addEventListener("click", () => openTab(b.dataset.sec)));

async function loadAll() {
  const [r1, r2, r3] = await Promise.all([
    fetch(BASE + "/api/items"), fetch(BASE + "/api/history"), fetch(BASE + "/api/settings")
  ]);
  const d1 = await r1.json(), d2 = await r2.json(), d3 = await r3.json();
  if (d1.ok) { ITEMS = d1.items || []; document.getElementById("qBadge").textContent = d1.queue_count || 0; }
  if (d2.ok) HISTORY = d2.history || [];
  if (d3.ok && d3.settings) {
    document.getElementById("cfgName").value = d3.settings.isletme_adi || "";
    document.getElementById("cfgPhone").value = d3.settings.telefon || "";
    document.getElementById("cfgAddr").value = d3.settings.adres || "";
    document.getElementById("sideBiz").textContent = d3.settings.isletme_adi || "Düzgünler Barkod";
  }
  renderOverview(); renderProducts(); renderHistory(); fillGenSelect();
}

function renderOverview() {
  const totalStock = ITEMS.reduce((a, b) => a + Number(b.stock || 0), 0);
  const lowCount = ITEMS.filter(b => Number(b.stock || 0) <= 10).length;
  document.getElementById("kTypes").textContent = ITEMS.length;
  document.getElementById("kStock").textContent = totalStock;
  document.getElementById("kLow").textContent = lowCount;
  document.getElementById("ovHistory").innerHTML = HISTORY.slice(0, 8).map(h =>
    `<tr><td><code>${h.ref_no}</code></td><td>${h.urun_adi}</td><td><span class="badge">${h.type}</span></td><td>${h.delta}</td><td>${h.tarih}</td></tr>`
  ).join("") || "<tr><td colspan='5'>Kayıt yok.</td></tr>";
}

function renderProducts() {
  const q = (document.getElementById("prodSearch").value || "").toLowerCase();
  const rows = ITEMS.filter(i => !q || [i.stok_kodu, i.name, i.category].join(" ").toLowerCase().includes(q));
  document.getElementById("prodRows").innerHTML = rows.map(i => {
    const low = Number(i.stock || 0) <= 10;
    return `<tr><td><code>${i.stok_kodu}</code></td><td><b>${i.name}</b></td><td>${i.category}</td><td>${Number(i.price || 0).toFixed(2)} ₺</td><td><b>${i.stock}</b> ${i.unit}</td><td><span class="badge ${low ? "low" : ""}">${low ? "Kritik" : "Aktif"}</span></td></tr>`;
  }).join("") || "<tr><td colspan='6'>Ürün bulunamadı.</td></tr>";
}

function doScanLookup() {
  const code = (document.getElementById("scanInput").value || "").trim();
  if (!code) return;
  const found = ITEMS.find(i => i.stok_kodu.toLowerCase() === code.toLowerCase());
  SCAN_LOG.unshift({ code, name: found ? found.name : "Tanımsız Barkod", ok: !!found, time: new Date().toLocaleTimeString("tr-TR") });
  document.getElementById("scanResult").innerHTML = found
    ? `<b>${found.name}</b><br>Kod: <code>${found.stok_kodu}</code> • Stok: <b>${found.stock} ${found.unit}</b> • Fiyat: <b>${Number(found.price||0).toFixed(2)} ₺</b>`
    : `<b>Barkod Bulunamadı:</b> <code>${code}</code>`;
  document.getElementById("scanLog").innerHTML = SCAN_LOG.slice(0, 10).map(s =>
    `<div style="padding:8px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;"><div><b>${s.code}</b><br><small>${s.name}</small></div><span class="badge ${s.ok ? "" : "low"}">${s.ok ? "Bulundu" : "Yok"}</span></div>`
  ).join("");
  document.getElementById("scanInput").value = "";
}

function fillGenSelect() {
  document.getElementById("genProduct").innerHTML = ITEMS.map(i => `<option value="${i.stok_kodu}">${i.name} — ${i.stok_kodu}</option>`).join("");
  renderBarcodePreview();
}
function renderBarcodePreview() {
  const code = document.getElementById("genProduct").value || "SP-100001";
  const it = ITEMS.find(i => i.stok_kodu === code) || { name: code, price: 0 };
  document.getElementById("barcodePreview").innerHTML = `<b>${it.name}</b><div style="font-family:monospace;font-size:22px;letter-spacing:3px;margin:10px 0;">||| || ||| | |||||</div><div><code>${code}</code> • ${Number(it.price||0).toFixed(2)} ₺</div>`;
}
function downloadBarcodePng() {
  const code = document.getElementById("genProduct").value || "barkod";
  const c = document.createElement("canvas"); c.width = 480; c.height = 180;
  const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0,0,480,180);
  ctx.fillStyle = "#0f172a"; ctx.font = "bold 18px Arial"; ctx.fillText(code, 24, 34);
  for (let x = 24, i = 0; x < 450; x += (i % 3 === 0 ? 6 : 3), i++) ctx.fillRect(x, 52, (i % 2 === 0 ? 4 : 2), 82);
  const a = document.createElement("a"); a.href = c.toDataURL("image/png"); a.download = code + ".png"; a.click();
}

function addBatch(mode) {
  const map = { in: ["inCode","inQty"], out: ["outCode","outQty"], sale: ["posCode","posQty"] };
  const code = (document.getElementById(map[mode][0]).value || "").trim();
  const qty = Math.max(1, Number(document.getElementById(map[mode][1]).value || 1));
  const found = ITEMS.find(i => i.stok_kodu.toLowerCase() === code.toLowerCase());
  if (!found) return alert("Ürün bulunamadı: " + code);
  const ex = BATCH[mode].find(x => x.stok_kodu === found.stok_kodu);
  if (ex) ex.adet += qty; else BATCH[mode].push({ stok_kodu: found.stok_kodu, urun_adi: found.name, adet: qty, birim_fiyat: Number(found.price || 0) });
  document.getElementById(map[mode][0]).value = "";
  renderBatch(mode);
}
function renderBatch(mode) {
  if (mode === "in") {
    document.getElementById("inRows").innerHTML = BATCH.in.map((x,i) => `<tr><td><code>${x.stok_kodu}</code></td><td>${x.urun_adi}</td><td>${x.adet}</td><td><button class="btn danger" onclick="BATCH.in.splice(${i},1);renderBatch('in')">X</button></td></tr>`).join("");
  } else if (mode === "out") {
    document.getElementById("outRows").innerHTML = BATCH.out.map((x,i) => `<tr><td><code>${x.stok_kodu}</code></td><td>${x.urun_adi}</td><td>${x.adet}</td><td><button class="btn danger" onclick="BATCH.out.splice(${i},1);renderBatch('out')">X</button></td></tr>`).join("");
  } else {
    document.getElementById("posRows").innerHTML = BATCH.sale.map(x => `<tr><td><code>${x.stok_kodu}</code></td><td>${x.urun_adi}</td><td>${x.adet}</td><td>${(x.adet*x.birim_fiyat).toFixed(2)} ₺</td></tr>`).join("");
    const tot = BATCH.sale.reduce((a,b) => a + b.adet*b.birim_fiyat, 0);
    document.getElementById("posTotal").textContent = tot.toFixed(2).replace(".", ",") + " ₺";
  }
}
async function commitBatch(mode) {
  const payload = {
    mode, items: BATCH[mode], depo_kod: document.getElementById("depoSelect").value,
    note: mode === "in" ? document.getElementById("inNote").value : (mode === "out" ? document.getElementById("outNote").value : ""),
    reason: document.getElementById("outReason").value, payment_method: document.getElementById("posPay").value
  };
  const res = await fetch(BASE + "/api/batch", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify(payload) });
  const data = await res.json();
  const msgId = mode === "in" ? "inMsg" : (mode === "out" ? "outMsg" : "posMsg");
  document.getElementById(msgId).textContent = data.ok ? ("Tamamlandı: " + data.ref_no) : ("Hata: " + data.error);
  if (data.ok) { BATCH[mode] = []; renderBatch(mode); await loadAll(); }
}

async function doCountSubmit() {
  const payload = {
    stok_kodu: document.getElementById("cntCode").value.trim(),
    counted_stock: Number(document.getElementById("cntQty").value || 0),
    depo_kod: document.getElementById("depoSelect").value
  };
  const res = await fetch(BASE + "/api/count", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify(payload) });
  const data = await res.json();
  document.getElementById("cntMsg").textContent = data.ok ? `Sayım kaydedildi (${data.ref_no}) • Fark: ${data.diff}` : ("Hata: " + data.error);
  if (data.ok) await loadAll();
}

function renderHistory() {
  const q = (document.getElementById("histSearch").value || "").toLowerCase();
  const rows = HISTORY.filter(h => !q || [h.ref_no, h.stok_kodu, h.urun_adi, h.note].join(" ").toLowerCase().includes(q));
  document.getElementById("histRows").innerHTML = rows.map(h =>
    `<tr><td><code>${h.ref_no}</code></td><td>${h.tarih}</td><td>${h.urun_adi}</td><td><span class="badge">${h.type}</span></td><td>${h.delta}</td><td>${h.after_stock}</td><td>${h.note || "-"}</td></tr>`
  ).join("") || "<tr><td colspan='7'>Hareket yok.</td></tr>";
}

function downloadCsv(filename, headers, rows) {
  const lines = [headers.join(";")].concat(rows.map(r => r.map(v => '"' + String(v ?? "").replace(/"/g,'""') + '"').join(";")));
  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = filename; a.click();
}
function exportProductsCsv() { downloadCsv("stok_listesi.csv", ["Kod","Urun","Kategori","Fiyat","Stok","Birim"], ITEMS.map(i => [i.stok_kodu,i.name,i.category,i.price,i.stock,i.unit])); }
function exportHistoryCsv() { downloadCsv("islem_gecmisi.csv", ["Fis","Tarih","Kod","Urun","Tur","Degisim","Sonrasi","Not"], HISTORY.map(h => [h.ref_no,h.tarih,h.stok_kodu,h.urun_adi,h.type,h.delta,h.after_stock,h.note])); }

async function saveSettings() {
  const payload = {
    isletme_adi: document.getElementById("cfgName").value.trim(),
    telefon: document.getElementById("cfgPhone").value.trim(),
    adres: document.getElementById("cfgAddr").value.trim(),
    new_password: document.getElementById("cfgPass").value
  };
  const res = await fetch(BASE + "/api/settings", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify(payload) });
  const data = await res.json();
  document.getElementById("cfgMsg").textContent = data.ok ? "Ayarlar kaydedildi." : ("Hata: " + data.error);
  document.getElementById("cfgPass").value = "";
  await loadAll();
}

loadAll();
</script>
</body>
</html>
"""


@barkod_panel_bp.route("/")
@barkod_auth_required
def panel_index():
    return render_template_string(STOCKPRO_HTML)


@barkod_panel_bp.route("/api/items", methods=["GET"])
@barkod_auth_required
def api_items():
    try:
        items = fetch_items()
        q_cnt = 0
        try:
            conn = get_pg_conn()
            with conn:
                _ensure_schema(conn.cursor())
                with conn.cursor() as cur:
                    cur.execute("SELECT COUNT(*) FROM b2b_logo_kuyrugu WHERE durum IN ('bekliyor','hata')")
                    q_cnt = int(cur.fetchone()[0] or 0)
            conn.close()
        except Exception:
            pass
        return jsonify({"ok": True, "items": items, "queue_count": q_cnt})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)}), 500


@barkod_panel_bp.route("/api/history", methods=["GET"])
@barkod_auth_required
def api_history():
    try:
        return jsonify({"ok": True, "history": fetch_history()})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)}), 500


@barkod_panel_bp.route("/api/batch", methods=["POST"])
@barkod_auth_required
def api_batch():
    body = request.get_json(force=True) or {}
    try:
        res = apply_batch_movement(
            mode=body.get("mode", "in"), items=body.get("items") or [],
            note=body.get("note", ""), depo_kod=body.get("depo_kod", "MERKEZ"),
            payment_method=body.get("payment_method", "Nakit"), reason=body.get("reason", "Sevkiyat"),
        )
        return jsonify(res)
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)}), 500


@barkod_panel_bp.route("/api/count", methods=["POST"])
@barkod_auth_required
def api_count():
    body = request.get_json(force=True) or {}
    code = clean_code(body.get("stok_kodu"))
    counted = int(round(num_val(body.get("counted_stock", 0))))
    depo_kod = str(body.get("depo_kod") or "MERKEZ").strip().upper()
    ref_no = f"SYM-{time.strftime('%y%m%d')}-{random.randint(1000, 9999)}"
    conn = get_pg_conn()
    try:
        with conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                _ensure_schema(cur)
                depo_id, resolved_depo = _resolve_depo_id(cur, depo_kod)
                cur.execute("SELECT id, stok_kodu, stok_adedi, liste_fiyati FROM b2b_urunler WHERE LOWER(TRIM(stok_kodu))=LOWER(%s) FOR UPDATE", (code,))
                prod = cur.fetchone()
                if not prod:
                    return jsonify({"ok": False, "error": "Ürün bulunamadı"}), 404
                prev = int(prod["stok_adedi"] or 0)
                diff = counted - prev
                cur.execute("UPDATE b2b_urunler SET stok_adedi=%s WHERE id=%s", (counted, prod["id"]))
                if depo_id:
                    cur.execute("""
                        INSERT INTO b2b_depo_stoklari (depo_id, urun_id, miktar) VALUES (%s,%s,%s)
                        ON CONFLICT (depo_id, urun_id) DO UPDATE SET miktar=EXCLUDED.miktar, guncelleme_tarihi=CURRENT_TIMESTAMP
                    """, (depo_id, prod["id"], counted))
                _write_move_and_queue(cur, prod["id"], depo_id, "SAYIM_FARK", diff, prod["liste_fiyati"], ref_no, f"Sayım ({resolved_depo})", "SAYIM_FARK_FISI", {"ref_no": ref_no, "stok_kodu": prod["stok_kodu"], "diff": diff})
                return jsonify({"ok": True, "ref_no": ref_no, "diff": diff})
    finally:
        conn.close()


@barkod_panel_bp.route("/api/settings", methods=["GET", "POST"])
@barkod_auth_required
def api_settings():
    if request.method == "GET":
        s = get_panel_settings(get_pg_conn)
        s.pop("password_hash", None)
        return jsonify({"ok": True, "settings": s})
    body = request.get_json(force=True) or {}
    new_pass = str(body.get("new_password") or "").strip()
    conn = get_pg_conn()
    try:
        with conn:
            with conn.cursor() as cur:
                cur.execute("""
                    UPDATE public.barkod_panel_ayarlar
                    SET isletme_adi=%s, telefon=%s, adres=%s, updated_at=NOW()
                    WHERE id=1
                """, (
                    str(body.get("isletme_adi") or "Düzgünler Barkod & Stok").strip(),
                    str(body.get("telefon") or "").strip(),
                    str(body.get("adres") or "").strip(),
                ))
        if new_pass:
            update_panel_password_in_db(new_pass, get_pg_conn)
        return jsonify({"ok": True})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)}), 500


@barkod_panel_bp.route("/api/upload-image", methods=["POST"])
@barkod_auth_required
def api_upload_image():
    f = request.files.get("file")
    if not f:
        return jsonify({"ok": False, "error": "Dosya yok"}), 400
    try:
        url = upload_product_image_to_supabase(
            f.read(),
            request.form.get("stok_kodu") or "urun",
            remove_bg=str(request.form.get("remove_bg", "1")).lower() in ("1", "true", "on"),
            tolerance=float(request.form.get("tolerance", "38") or 38),
        )
        return jsonify({"ok": True, "gorsel_url": url})
    except Exception as e:
        sync_logger.exception("UPLOAD_ERR")
        return jsonify({"ok": False, "error": str(e)}), 500


def init_barkod_panel(app):
    register_barkod_auth_routes(app, get_pg_conn)
    app.register_blueprint(barkod_panel_bp)
