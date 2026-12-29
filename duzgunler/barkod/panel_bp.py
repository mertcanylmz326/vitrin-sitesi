import csv
import io
import json
import os
import random
import xml.etree.ElementTree as ET
from datetime import datetime
from functools import wraps
from urllib.parse import urlparse

import psycopg2
from psycopg2.extras import RealDictCursor
from flask import (
    Blueprint,
    Response,
    jsonify,
    redirect,
    render_template_string,
    request,
    session,
)
from werkzeug.security import check_password_hash, generate_password_hash

from duzgunler.barkod.barkod_queue_ext import (
    create_logo_queue_blueprint,
    fetch_logo_queue,
    transfer_logo_queue_ids,
)

barkod_panel_bp = Blueprint(
    "duzgunler_barkod_panel",
    __name__,
    url_prefix="/duzgunler/barkod",
)

PANEL_PREFIX = "/duzgunler/barkod"


def _normalize_db_url(url: str) -> str:
    url = (url or "").strip()
    if url.startswith("postgres://"):
        return "postgresql://" + url[len("postgres://"):]
    return url


def get_pg_conn():
    db_url = _normalize_db_url(os.environ.get("DATABASE_URL", ""))
    if not db_url:
        raise RuntimeError("DATABASE_URL tanımlı değil.")
    host = urlparse(db_url).hostname or ""
    sslmode = "require" if ("supabase" in host or "pooler" in host) else "prefer"
    return psycopg2.connect(db_url, cursor_factory=RealDictCursor, sslmode=sslmode, connect_timeout=10)


def _ensure_schema():
    conn = get_pg_conn()
    cur = conn.cursor()
    try:
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS b2b_barkod_ayarlar (
                id INTEGER PRIMARY KEY DEFAULT 1,
                isletme_adi VARCHAR(200) DEFAULT 'Düzgünler Elektrik Depo & Mağaza',
                telefon VARCHAR(60) DEFAULT '+90 (216) 000 00 00',
                adres TEXT DEFAULT 'Çekmeköy / İstanbul',
                varsayilan_standart VARCHAR(50) DEFAULT 'CODE128',
                varsayilan_etiket_boyutu VARCHAR(40) DEFAULT '50x30',
                fis_alt_bilgisi TEXT DEFAULT 'Mali değeri yoktur. Bilgi amaçlı fiştir.',
                demo_fis_etiketi BOOLEAN DEFAULT TRUE,
                ses_uyari BOOLEAN DEFAULT TRUE,
                titresim_uyari BOOLEAN DEFAULT TRUE,
                otomatik_odak BOOLEAN DEFAULT TRUE,
                panel_sifre_hash TEXT,
                guncelleme_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            """
        )
        cur.execute(
            """
            INSERT INTO b2b_barkod_ayarlar (id, panel_sifre_hash)
            VALUES (1, %s)
            ON CONFLICT (id) DO NOTHING
            """,
            (generate_password_hash("1234"),),
        )

        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS b2b_barkod_okutmalar (
                id SERIAL PRIMARY KEY,
                barkod VARCHAR(120) NOT NULL,
                urun_id INTEGER REFERENCES b2b_urunler(id) ON DELETE SET NULL,
                stok_kodu VARCHAR(80),
                urun_adi VARCHAR(255),
                bulundu BOOLEAN DEFAULT TRUE,
                kullanici VARCHAR(120) DEFAULT 'Yönetici',
                tarih TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            """
        )

        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS b2b_satis_fisleri (
                id SERIAL PRIMARY KEY,
                fis_no VARCHAR(60) UNIQUE NOT NULL,
                odeme_turu VARCHAR(40) DEFAULT 'Nakit',
                notlar TEXT,
                kasiyer VARCHAR(120) DEFAULT 'Yönetici',
                kalem_sayisi INTEGER DEFAULT 0,
                toplam_miktar INTEGER DEFAULT 0,
                genel_toplam NUMERIC(12,2) DEFAULT 0,
                kalemler_json TEXT NOT NULL,
                olusturma_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            """
        )

        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS b2b_sayim_oturumlari (
                id SERIAL PRIMARY KEY,
                depo_id INTEGER,
                baslik VARCHAR(200) NOT NULL DEFAULT 'Sayım Oturumu',
                sayim_no VARCHAR(60) UNIQUE,
                aciklama TEXT,
                durum VARCHAR(40) DEFAULT 'devam_ediyor',
                baslatan VARCHAR(120) DEFAULT 'Yönetici',
                onaylayan VARCHAR(120),
                olusturma_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                tamamlanma_tarihi TIMESTAMP
            );
            """
        )

        cur.execute("ALTER TABLE b2b_sayim_oturumlari ADD COLUMN IF NOT EXISTS depo_id INTEGER;")
        cur.execute("ALTER TABLE b2b_sayim_oturumlari ADD COLUMN IF NOT EXISTS baslik VARCHAR(200) DEFAULT 'Sayım Oturumu';")
        cur.execute("ALTER TABLE b2b_sayim_oturumlari ALTER COLUMN baslik SET DEFAULT 'Sayım Oturumu';")
        cur.execute("ALTER TABLE b2b_sayim_oturumlari ADD COLUMN IF NOT EXISTS sayim_no VARCHAR(60);")
        cur.execute("ALTER TABLE b2b_sayim_oturumlari ADD COLUMN IF NOT EXISTS aciklama TEXT;")
        cur.execute("ALTER TABLE b2b_sayim_oturumlari ADD COLUMN IF NOT EXISTS baslatan VARCHAR(120) DEFAULT 'Yönetici';")
        cur.execute("ALTER TABLE b2b_sayim_oturumlari ADD COLUMN IF NOT EXISTS onaylayan VARCHAR(120);")
        cur.execute("ALTER TABLE b2b_sayim_oturumlari ADD COLUMN IF NOT EXISTS tamamlanma_tarihi TIMESTAMP;")

        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS b2b_sayim_kalemleri (
                id SERIAL PRIMARY KEY,
                oturum_id INTEGER REFERENCES b2b_sayim_oturumlari(id) ON DELETE CASCADE,
                urun_id INTEGER REFERENCES b2b_urunler(id) ON DELETE CASCADE,
                barkod VARCHAR(120) NOT NULL,
                sistem_stok INTEGER DEFAULT 0,
                sayilan_stok INTEGER DEFAULT 0,
                guncelleme_tarihi TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(oturum_id, urun_id)
            );
            """
        )

        cur.execute("ALTER TABLE b2b_urunler ADD COLUMN IF NOT EXISTS alis_fiyati NUMERIC(12,2) DEFAULT 0;")
        cur.execute("ALTER TABLE b2b_urunler ADD COLUMN IF NOT EXISTS min_stok INTEGER DEFAULT 10;")
        cur.execute("ALTER TABLE b2b_urunler ADD COLUMN IF NOT EXISTS aktif BOOLEAN DEFAULT TRUE;")
        cur.execute("ALTER TABLE b2b_stok_hareketleri ADD COLUMN IF NOT EXISTS islem_no VARCHAR(60);")
        cur.execute("ALTER TABLE b2b_stok_hareketleri ADD COLUMN IF NOT EXISTS barkod VARCHAR(120);")
        cur.execute("ALTER TABLE b2b_stok_hareketleri ADD COLUMN IF NOT EXISTS onceki_stok INTEGER DEFAULT 0;")
        cur.execute("ALTER TABLE b2b_stok_hareketleri ADD COLUMN IF NOT EXISTS sonraki_stok INTEGER DEFAULT 0;")
        cur.execute("ALTER TABLE b2b_stok_hareketleri ADD COLUMN IF NOT EXISTS kullanici VARCHAR(120) DEFAULT 'Yönetici';")
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        cur.close()
        conn.close()


def _get_ayarlar(cur):
    cur.execute("SELECT * FROM b2b_barkod_ayarlar WHERE id = 1")
    row = cur.fetchone()
    if not row:
        return {
            "isletme_adi": "Düzgünler Elektrik Depo & Mağaza",
            "telefon": "+90 (216) 000 00 00",
            "adres": "Çekmeköy / İstanbul",
            "varsayilan_standart": "CODE128",
            "varsayilan_etiket_boyutu": "50x30",
            "fis_alt_bilgisi": "Mali değeri yoktur. Bilgi amaçlı fiştir.",
            "demo_fis_etiketi": True,
            "ses_uyari": True,
            "titresim_uyari": True,
            "otomatik_odak": True,
            "panel_sifre_hash": None,
        }
    return dict(row)


def _panel_auth_ok():
    return bool(session.get("dzg_barkod_auth") or session.get("dzg_admin_auth") or session.get("dzg_role") == "plasiyer")


def panel_login_required(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        if not _panel_auth_ok():
            return redirect(f"{PANEL_PREFIX}/login")
        return f(*args, **kwargs)
    return decorated


def _current_user():
    return (
        session.get("dzg_admin_name")
        or session.get("dzg_ad_soyad")
        or session.get("dzg_barkod_user")
        or "Yönetici"
    )


def _urun_bul(cur, kod: str):
    kod = (kod or "").strip()
    if not kod:
        return None
    cur.execute(
        """
        SELECT u.*, COALESCE(b.barkod, u.stok_kodu) AS barkod
        FROM b2b_urunler u
        LEFT JOIN b2b_barkodlar b ON b.urun_id = u.id
        WHERE UPPER(COALESCE(b.barkod, '')) = UPPER(%s) OR UPPER(u.stok_kodu) = UPPER(%s)
        ORDER BY CASE WHEN UPPER(COALESCE(b.barkod, '')) = UPPER(%s) THEN 0 ELSE 1 END
        LIMIT 1
        """,
        (kod, kod, kod),
    )
    return cur.fetchone()


def _logo_kuyruga_ekle(cur, kaynak_tablo, kaynak_id, islem_tipi, payload):
    cur.execute(
        """
        INSERT INTO b2b_logo_kuyrugu (kaynak_tablo, kaynak_id, islem_tipi, payload_json, durum)
        VALUES (%s, %s, %s, %s, 'bekliyor')
        """,
        (kaynak_tablo, str(kaynak_id), islem_tipi, json.dumps(payload, ensure_ascii=False, default=str)),
    )


def _hareket_yaz(cur, urun_id, depo_id, hareket_tipi, miktar, onceki_stok, sonraki_stok, birim_fiyat, barkod, islem_no, kullanici, aciklama):
    cur.execute(
        """
        INSERT INTO b2b_stok_hareketleri
        (urun_id, depo_id, hareket_tipi, miktar, birim_fiyat, referans_no, islem_no, barkod, onceki_stok, sonraki_stok, kullanici, aciklama)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
        """,
        (urun_id, depo_id, hareket_tipi, int(miktar), float(birim_fiyat or 0), islem_no, islem_no, barkod, int(onceki_stok), int(sonraki_stok), kullanici, aciklama),
    )


@barkod_panel_bp.route("/login", methods=["GET", "POST"])
def barkod_login():
    _ensure_schema()
    error = None
    if request.method == "POST":
        sifre = (request.form.get("password") or "").strip()
        conn = get_pg_conn()
        cur = conn.cursor()
        try:
            ayar = _get_ayarlar(cur)
            ok = False
            if ayar.get("panel_sifre_hash"):
                ok = check_password_hash(ayar["panel_sifre_hash"], sifre)
            env_pass = os.environ.get("DZG_BARKOD_PASS", "").strip()
            if ok or (env_pass and sifre == env_pass):
                session["dzg_barkod_auth"] = True
                session["dzg_barkod_user"] = "Barkod Operatörü"
                return redirect(f"{PANEL_PREFIX}?tab=overview")
            error = "Barkod paneli şifresi hatalı."
        finally:
            cur.close()
            conn.close()

    html = """
    <!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Barkod Paneli Giriş</title>
    <style>
      body{font-family:system-ui,-apple-system,sans-serif;background:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px}
      .card{background:#fff;padding:28px;border-radius:14px;width:100%;max-width:380px;box-shadow:0 20px 50px rgba(0,0,0,.35)}
      h2{margin:0 0 8px;font-size:20px;color:#0f172a} p{margin:0 0 20px;color:#64748b;font-size:14px}
      input{width:100%;padding:12px;border:1px solid #cbd5e1;border-radius:8px;font-size:15px;box-sizing:border-box;margin-bottom:14px}
      button{width:100%;padding:12px;background:#1d4ed8;color:#fff;border:0;border-radius:8px;font-size:15px;font-weight:600;cursor:pointer}
      .err{background:#fee2e2;color:#991b1b;padding:10px;border-radius:8px;margin-bottom:14px;font-size:13px}
    </style></head><body>
    <form class="card" method="post">
      <h2>Düzgünler STOK Paneli</h2>
      <p>Devam etmek için panel şifresini girin.</p>
      {% if error %}<div class="err">{{ error }}</div>{% endif %}
      <input type="password" name="password" placeholder="Panel şifresi" autofocus required>
      <button type="submit">Giriş Yap</button>
    </form></body></html>
    """
    return render_template_string(html, error=error)


@barkod_panel_bp.route("/logout")
def barkod_logout():
    session.pop("dzg_barkod_auth", None)
    session.pop("dzg_barkod_user", None)
    return redirect(f"{PANEL_PREFIX}/login")


@barkod_panel_bp.route("/api/lookup")
@panel_login_required
def api_lookup():
    _ensure_schema()
    kod = (request.args.get("kod") or "").strip()
    record = request.args.get("record") == "1"
    conn = get_pg_conn()
    cur = conn.cursor()
    try:
        urun = _urun_bul(cur, kod)
        kullanici = _current_user()
        if not urun:
            if record and kod:
                cur.execute(
                    "INSERT INTO b2b_barkod_okutmalar (barkod, bulundu, kullanici) VALUES (%s, FALSE, %s)",
                    (kod, kullanici),
                )
                conn.commit()
            return jsonify({"ok": False, "found": False, "barkod": kod, "mesaj": "Tanımsız Barkod"})

        cur.execute(
            """
            SELECT hareket_tipi, miktar, kullanici, olusturma_tarihi
            FROM b2b_stok_hareketleri
            WHERE urun_id = %s
            ORDER BY id DESC LIMIT 1
            """,
            (urun["id"],),
        )
        son_hareket = cur.fetchone()

        if record:
            cur.execute(
                """
                INSERT INTO b2b_barkod_okutmalar (barkod, urun_id, stok_kodu, urun_adi, bulundu, kullanici)
                VALUES (%s, %s, %s, %s, TRUE, %s)
                """,
                (urun["barkod"], urun["id"], urun["stok_kodu"], urun["urun_adi"], kullanici),
            )
            conn.commit()

        return jsonify({
            "ok": True,
            "found": True,
            "urun": {
                "id": urun["id"],
                "stok_kodu": urun["stok_kodu"],
                "barkod": urun["barkod"],
                "urun_adi": urun["urun_adi"],
                "kategori": urun["kategori"],
                "birim": urun["birim"] or "Adet",
                "stok_adedi": int(urun["stok_adedi"] or 0),
                "min_stok": int(urun.get("min_stok") or 10),
                "alis_fiyati": float(urun.get("alis_fiyati") or 0),
                "liste_fiyati": float(urun["liste_fiyati"] or 0),
                "gorsel_url": urun.get("gorsel_url") or "",
            },
            "son_hareket": dict(son_hareket) if son_hareket else None,
        })
    finally:
        cur.close()
        conn.close()


@barkod_panel_bp.route("/api/stok-hareket", methods=["POST"])
@panel_login_required
def api_stok_hareket():
    _ensure_schema()
    data = request.get_json(silent=True) or {}
    yon = (data.get("yon") or "").strip().upper()
    kod = (data.get("kod") or "").strip()
    aciklama = (data.get("aciklama") or "").strip()
    try:
        miktar = int(data.get("miktar") or 0)
    except (TypeError, ValueError):
        miktar = 0

    if yon not in {"GIRIS", "CIKIS"} or not kod or miktar <= 0:
        return jsonify({"ok": False, "mesaj": "Geçerli barkod ve miktar girin."}), 400

    conn = get_pg_conn()
    cur = conn.cursor()
    try:
        urun = _urun_bul(cur, kod)
        if not urun:
            return jsonify({"ok": False, "mesaj": f"Barkod bulunamadı: {kod}"}), 404

        cur.execute("SELECT id, stok_adedi FROM b2b_urunler WHERE id = %s FOR UPDATE", (urun["id"],))
        kilit = cur.fetchone()
        onceki = int(kilit["stok_adedi"] or 0)
        if yon == "CIKIS" and onceki < miktar:
            conn.rollback()
            return jsonify({"ok": False, "mesaj": f"Yetersiz stok (Mevcut: {onceki})"}), 400

        sonraki = onceki + miktar if yon == "GIRIS" else onceki - miktar
        cur.execute("UPDATE b2b_urunler SET stok_adedi = %s WHERE id = %s", (sonraki, urun["id"]))

        prefix = "GIR" if yon == "GIRIS" else "CIK"
        islem_no = f"{prefix}-{datetime.now().strftime('%y%m%d')}-{random.randint(1000,9999)}"
        hareket_tipi = "STOK_GIRIS" if yon == "GIRIS" else "STOK_CIKIS"
        kullanici = _current_user()

        _hareket_yaz(
            cur,
            urun["id"],
            None,
            hareket_tipi,
            miktar if yon == "GIRIS" else -miktar,
            onceki,
            sonraki,
            urun["liste_fiyati"],
            urun["barkod"],
            islem_no,
            kullanici,
            aciklama or ("Stok Girişi" if yon == "GIRIS" else "Stok Çıkışı"),
        )
        _logo_kuyruga_ekle(
            cur,
            "b2b_stok_hareketleri",
            islem_no,
            hareket_tipi,
            {
                "islem_no": islem_no,
                "stok_kodu": urun["stok_kodu"],
                "barkod": urun["barkod"],
                "miktar": miktar,
                "onceki_stok": onceki,
                "sonraki_stok": sonraki,
                "kullanici": kullanici,
            },
        )
        conn.commit()
        return jsonify({
            "ok": True,
            "islem_no": islem_no,
            "urun_adi": urun["urun_adi"],
            "onceki_stok": onceki,
            "sonraki_stok": sonraki,
        })
    except Exception as e:
        conn.rollback()
        return jsonify({"ok": False, "mesaj": str(e)}), 500
    finally:
        cur.close()
        conn.close()


@barkod_panel_bp.route("/api/satis-tamamla", methods=["POST"])
@panel_login_required
def api_satis_tamamla():
    _ensure_schema()
    data = request.get_json(silent=True) or {}
    odeme_turu = (data.get("odeme_turu") or "Nakit").strip()
    notlar = (data.get("notlar") or "").strip()
    kalemler = data.get("kalemler") or []

    if not isinstance(kalemler, list) or not kalemler:
        return jsonify({"ok": False, "mesaj": "Sepet boş."}), 400

    conn = get_pg_conn()
    cur = conn.cursor()
    try:
        hazir = []
        toplam_miktar = 0
        genel_toplam = 0.0
        kullanici = _current_user()
        fis_no = f"FIS-{datetime.now().strftime('%y%m%d')}-{random.randint(1000,9999)}"
        islem_no = f"SAT-{datetime.now().strftime('%y%m%d')}-{random.randint(1000,9999)}"

        for k in kalemler:
            kod = (k.get("barkod") or k.get("stok_kodu") or "").strip()
            miktar = int(k.get("miktar") or 0)
            if not kod or miktar <= 0:
                continue
            urun = _urun_bul(cur, kod)
            if not urun:
                conn.rollback()
                return jsonify({"ok": False, "mesaj": f"Ürün bulunamadı: {kod}"}), 404

            cur.execute("SELECT id, stok_adedi FROM b2b_urunler WHERE id = %s FOR UPDATE", (urun["id"],))
            kilit = cur.fetchone()
            onceki = int(kilit["stok_adedi"] or 0)
            if onceki < miktar:
                conn.rollback()
                return jsonify({"ok": False, "mesaj": f"{urun['urun_adi']} için yetersiz stok ({onceki})."}), 400

            sonraki = onceki - miktar
            cur.execute("UPDATE b2b_urunler SET stok_adedi = %s WHERE id = %s", (sonraki, urun["id"]))

            birim_fiyat = float(urun["liste_fiyati"] or 0)
            satir_tutar = round(birim_fiyat * miktar, 2)
            toplam_miktar += miktar
            genel_toplam = round(genel_toplam + satir_tutar, 2)

            hazir.append({
                "urun_id": urun["id"],
                "stok_kodu": urun["stok_kodu"],
                "barkod": urun["barkod"],
                "urun_adi": urun["urun_adi"],
                "birim": urun["birim"] or "Adet",
                "miktar": miktar,
                "birim_fiyat": birim_fiyat,
                "satir_tutar": satir_tutar,
            })

            _hareket_yaz(
                cur,
                urun["id"],
                None,
                "BARKODLU_SATIS",
                -miktar,
                onceki,
                sonraki,
                birim_fiyat,
                urun["barkod"],
                islem_no,
                kullanici,
                f"Hızlı Satış ({odeme_turu}) — Fiş: {fis_no}",
            )

        if not hazir:
            conn.rollback()
            return jsonify({"ok": False, "mesaj": "Geçerli satış kalemi yok."}), 400

        cur.execute(
            """
            INSERT INTO b2b_satis_fisleri
            (fis_no, odeme_turu, notlar, kasiyer, kalem_sayisi, toplam_miktar, genel_toplam, kalemler_json)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING id
            """,
            (
                fis_no,
                odeme_turu,
                notlar,
                kullanici,
                len(hazir),
                toplam_miktar,
                genel_toplam,
                json.dumps(hazir, ensure_ascii=False),
            ),
        )
        fis_id = cur.fetchone()["id"]
        _logo_kuyruga_ekle(
            cur,
            "b2b_satis_fisleri",
            fis_id,
            "BARKODLU_SATIS_FISI",
            {"fis_no": fis_no, "odeme_turu": odeme_turu, "genel_toplam": genel_toplam, "kalemler": hazir},
        )
        conn.commit()
        return jsonify({"ok": True, "fis_id": fis_id, "fis_no": fis_no, "genel_toplam": genel_toplam})
    except Exception as e:
        conn.rollback()
        return jsonify({"ok": False, "mesaj": str(e)}), 500
    finally:
        cur.close()
        conn.close()


@barkod_panel_bp.route("/sales/<int:fis_id>/receipt")
@panel_login_required
def sale_receipt(fis_id):
    _ensure_schema()
    conn = get_pg_conn()
    cur = conn.cursor()
    try:
        cur.execute("SELECT * FROM b2b_satis_fisleri WHERE id = %s", (fis_id,))
        fis = cur.fetchone()
        ayar = _get_ayarlar(cur)
    finally:
        cur.close()
        conn.close()

    if not fis:
        return "Fiş bulunamadı", 404

    kalemler = []
    try:
        kalemler = json.loads(fis["kalemler_json"] or "[]")
    except Exception:
        kalemler = []

    html = """
    <!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Fiş {{ fis.fis_no }}</title>
    <style>
      body{font-family:system-ui,-apple-system,sans-serif;background:#f1f5f9;margin:0;padding:24px;display:flex;flex-direction:column;align-items:center}
      .receipt{width:100%;max-width:340px;background:#fff;padding:22px;border:1px solid #cbd5e1;box-shadow:0 8px 24px rgba(15,23,42,.08)}
      .badge{border:1px solid #0f172a;text-align:center;font-size:11px;font-weight:700;padding:6px;margin-bottom:12px}
      .center{text-align:center} .muted{color:#64748b;font-size:12px}
      hr{border:0;border-top:1px dashed #94a3b8;margin:12px 0}
      .row{display:flex;justify-content:space-between;font-size:13px;margin:4px 0;gap:8px}
      .total{display:flex;justify-content:space-between;font-size:16px;font-weight:800;margin-top:8px}
      .actions{display:flex;gap:10px;margin-top:18px;flex-wrap:wrap;justify-content:center}
      button,a{padding:10px 16px;border-radius:8px;font-weight:600;text-decoration:none;cursor:pointer;border:1px solid #cbd5e1;font-size:14px}
      .btn-pri{background:#1d4ed8;color:#fff;border-color:#1d4ed8}
      .btn-sec{background:#fff;color:#0f172a}
      @media print{.actions{display:none} body{background:#fff;padding:0} .receipt{box-shadow:none;border:0}}
    </style></head><body>
    <div class="receipt">
      {% if ayar.demo_fis_etiketi %}<div class="badge">SATIŞ FİŞİ — MALİ DEĞERİ YOKTUR</div>{% endif %}
      <div class="center">
        <div style="font-weight:700;font-size:15px">{{ ayar.isletme_adi }}</div>
        <div class="muted">{{ ayar.adres }}</div>
        <div class="muted">Tel: {{ ayar.telefon }}</div>
      </div>
      <hr>
      <div class="row"><span>Fiş No:</span><strong>{{ fis.fis_no }}</strong></div>
      <div class="row"><span>Tarih:</span><span>{{ fis.olusturma_tarihi.strftime('%d.%m.%Y %H:%M:%S') if fis.olusturma_tarihi else '' }}</span></div>
      <div class="row"><span>Kasiyer:</span><span>{{ fis.kasiyer }}</span></div>
      <div class="row"><span>Ödeme:</span><strong>{{ fis.odeme_turu }}</strong></div>
      <hr>
      {% for k in kalemler %}
        <div style="font-weight:600;font-size:13px">{{ k.urun_adi }}</div>
        <div class="row"><span>{{ k.miktar }} {{ k.birim }} x {{ '%.2f'|format(k.birim_fiyat) }} ₺</span><strong>{{ '%.2f'|format(k.satir_tutar) }} ₺</strong></div>
      {% endfor %}
      <hr>
      <div class="total"><span>GENEL TOPLAM</span><span>{{ '%.2f'|format(fis.genel_toplam) }} ₺</span></div>
      <hr>
      <div class="center muted">{{ ayar.fis_alt_bilgisi }}</div>
    </div>
    <div class="actions">
      <button class="btn-pri" onclick="window.print()">Fişi Yazdır</button>
      <a class="btn-sec" href="{{ prefix }}?tab=sales">Kasa Ekranına Dön</a>
    </div></body></html>
    """
    return render_template_string(html, fis=fis, kalemler=kalemler, ayar=ayar, prefix=PANEL_PREFIX)


@barkod_panel_bp.route("/api/sayim/baslat", methods=["POST"])
@panel_login_required
def api_sayim_baslat():
    try:
        _ensure_schema()
    except Exception as e:
        return jsonify({"ok": False, "mesaj": f"Şema hatası: {e}"}), 500

    data = request.get_json(silent=True) or {}
    aciklama = (data.get("aciklama") or "").strip()
    sayim_no = f"SYM-{datetime.now().strftime('%y%m%d')}-{''.join(random.choices('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', k=5))}"
    baslik = aciklama or sayim_no
    conn = get_pg_conn()
    cur = conn.cursor()
    try:
        cur.execute(
            """
            INSERT INTO b2b_sayim_oturumlari (sayim_no, baslik, aciklama, durum, baslatan)
            VALUES (%s, %s, %s, 'devam_ediyor', %s)
            RETURNING id
            """,
            (sayim_no, baslik, aciklama, _current_user()),
        )
        sid = cur.fetchone()["id"]
        conn.commit()
        return jsonify({"ok": True, "id": sid, "sayim_no": sayim_no})
    except Exception as e:
        conn.rollback()
        return jsonify({"ok": False, "mesaj": str(e)}), 500
    finally:
        cur.close()
        conn.close()


@barkod_panel_bp.route("/api/sayim/<int:sid>/okut", methods=["POST"])
@panel_login_required
def api_sayim_okut(sid):
    _ensure_schema()
    data = request.get_json(silent=True) or {}
    kod = (data.get("kod") or "").strip()
    try:
        adet = int(data.get("adet") or 1)
    except (TypeError, ValueError):
        adet = 1

    conn = get_pg_conn()
    cur = conn.cursor()
    try:
        urun = _urun_bul(cur, kod)
        if not urun:
            return jsonify({"ok": False, "mesaj": f"Barkod bulunamadı: {kod}"}), 404

        sistem_stok = int(urun["stok_adedi"] or 0)
        cur.execute(
            """
            INSERT INTO b2b_sayim_kalemleri (oturum_id, urun_id, barkod, sistem_stok, sayilan_stok)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (oturum_id, urun_id) DO UPDATE
            SET sayilan_stok = b2b_sayim_kalemleri.sayilan_stok + EXCLUDED.sayilan_stok,
                guncelleme_tarihi = CURRENT_TIMESTAMP
            """,
            (sid, urun["id"], urun["barkod"], sistem_stok, adet),
        )
        conn.commit()
        return jsonify({"ok": True})
    except Exception as e:
        conn.rollback()
        return jsonify({"ok": False, "mesaj": str(e)}), 500
    finally:
        cur.close()
        conn.close()


@barkod_panel_bp.route("/api/sayim/<int:sid>/kalem/<int:kid>", methods=["POST", "DELETE"])
@panel_login_required
def api_sayim_kalem(sid, kid):
    _ensure_schema()
    conn = get_pg_conn()
    cur = conn.cursor()
    try:
        if request.method == "DELETE":
            cur.execute("DELETE FROM b2b_sayim_kalemleri WHERE id = %s AND oturum_id = %s", (kid, sid))
        else:
            data = request.get_json(silent=True) or {}
            sayilan = max(0, int(data.get("sayilan_stok") or 0))
            cur.execute(
                "UPDATE b2b_sayim_kalemleri SET sayilan_stok = %s, guncelleme_tarihi = CURRENT_TIMESTAMP WHERE id = %s AND oturum_id = %s",
                (sayilan, kid, sid),
            )
        conn.commit()
        return jsonify({"ok": True})
    except Exception as e:
        conn.rollback()
        return jsonify({"ok": False, "mesaj": str(e)}), 500
    finally:
        cur.close()
        conn.close()


@barkod_panel_bp.route("/api/sayim/<int:sid>/tamamla", methods=["POST"])
@panel_login_required
def api_sayim_tamamla(sid):
    _ensure_schema()
    conn = get_pg_conn()
    cur = conn.cursor()
    try:
        cur.execute("SELECT * FROM b2b_sayim_oturumlari WHERE id = %s FOR UPDATE", (sid,))
        oturum = cur.fetchone()
        if not oturum:
            return jsonify({"ok": False, "mesaj": "Sayım oturumu bulunamadı."}), 404

        cur.execute(
            """
            SELECT k.*, u.stok_kodu, u.urun_adi, u.liste_fiyati
            FROM b2b_sayim_kalemleri k
            JOIN b2b_urunler u ON u.id = k.urun_id
            WHERE k.oturum_id = %s
            ORDER BY k.urun_id ASC
            """,
            (sid,),
        )
        kalemler = cur.fetchall()
        fark_listesi = []
        kullanici = _current_user()
        sayim_ref = oturum.get("sayim_no") or oturum.get("baslik") or f"SYM-{sid}"

        for k in kalemler:
            cur.execute("SELECT id, stok_adedi FROM b2b_urunler WHERE id = %s FOR UPDATE", (k["urun_id"],))
            u_lock = cur.fetchone()
            onceki = int(u_lock["stok_adedi"] or 0)
            sayilan = int(k["sayilan_stok"] or 0)
            fark = sayilan - onceki
            if fark != 0:
                cur.execute("UPDATE b2b_urunler SET stok_adedi = %s WHERE id = %s", (sayilan, k["urun_id"]))
                _hareket_yaz(
                    cur,
                    k["urun_id"],
                    None,
                    "SAYIM_FAZLA" if fark > 0 else "SAYIM_EKSIK",
                    fark,
                    onceki,
                    sayilan,
                    k["liste_fiyati"],
                    k["barkod"],
                    sayim_ref,
                    kullanici,
                    f"Sayım farkı ({sayim_ref})",
                )
                fark_listesi.append({
                    "stok_kodu": k["stok_kodu"],
                    "barkod": k["barkod"],
                    "onceki_stok": onceki,
                    "sayilan_stok": sayilan,
                    "fark": fark,
                })

        cur.execute(
            """
            UPDATE b2b_sayim_oturumlari
            SET durum = 'tamamlandi', onaylayan = %s, tamamlanma_tarihi = CURRENT_TIMESTAMP
            WHERE id = %s
            """,
            (kullanici, sid),
        )
        _logo_kuyruga_ekle(
            cur,
            "b2b_sayim_oturumlari",
            sid,
            "SAYIM_FARK_FISI",
            {"sayim_no": sayim_ref, "farklar": fark_listesi},
        )
        conn.commit()
        return jsonify({"ok": True, "fark_sayisi": len(fark_listesi)})
    except Exception as e:
        conn.rollback()
        return jsonify({"ok": False, "mesaj": str(e)}), 500
    finally:
        cur.close()
        conn.close()


@barkod_panel_bp.route("/api/export", methods=["POST"])
@panel_login_required
def api_export():
    _ensure_schema()
    data = request.get_json(silent=True) or {}
    fmt = (data.get("format") or "csv").lower()
    scope = (data.get("scope") or "selected").lower()
    selected_ids = [int(x) for x in (data.get("ids") or []) if str(x).isdigit()]
    columns = data.get("columns") or ["urun_adi", "stok_kodu", "barkod", "kategori", "stok_adedi", "liste_fiyati"]
    kategori = (data.get("kategori") or "").strip()

    conn = get_pg_conn()
    cur = conn.cursor()
    try:
        sql = """
            SELECT u.id, u.stok_kodu, COALESCE(b.barkod, u.stok_kodu) AS barkod,
                   u.urun_adi, u.kategori, u.birim, u.stok_adedi, u.min_stok,
                   u.alis_fiyati, u.liste_fiyati, u.aktif
            FROM b2b_urunler u
            LEFT JOIN b2b_barkodlar b ON b.urun_id = u.id
            WHERE 1=1
        """
        params = []
        if scope == "selected":
            if selected_ids:
                sql += " AND u.id = ANY(%s)"
                params.append(selected_ids)
        elif scope == "low_stock":
            sql += " AND COALESCE(u.stok_adedi,0) <= COALESCE(u.min_stok,10)"
        elif scope == "out_of_stock":
            sql += " AND COALESCE(u.stok_adedi,0) <= 0"
        elif scope == "category" and kategori:
            sql += " AND u.kategori = %s"
            params.append(kategori)
        sql += " ORDER BY u.id ASC"
        cur.execute(sql, params)
        rows = [dict(r) for r in cur.fetchall()]
    finally:
        cur.close()
        conn.close()

    col_labels = {
        "urun_adi": "Ürün Adı",
        "stok_kodu": "Ürün Kodu",
        "barkod": "Barkod Numarası",
        "kategori": "Kategori",
        "birim": "Birim",
        "stok_adedi": "Mevcut Stok",
        "min_stok": "Minimum Stok",
        "alis_fiyati": "Alış Fiyatı",
        "liste_fiyati": "Satış Fiyatı",
        "aktif": "Durum",
    }
    active_cols = [c for c in columns if c in col_labels] or list(col_labels.keys())

    if fmt == "xml":
        root = ET.Element("urunler")
        for r in rows:
            item = ET.SubElement(root, "urun")
            for c in active_cols:
                el = ET.SubElement(item, c)
                el.text = str(r.get(c) if r.get(c) is not None else "")
        xml_bytes = ET.tostring(root, encoding="utf-8", xml_declaration=True)
        return Response(xml_bytes, mimetype="application/xml; charset=utf-8", headers={"Content-Disposition": 'attachment; filename="urunler.xml"'})

    buf = io.StringIO()
    writer = csv.writer(buf, delimiter=";")
    writer.writerow([col_labels[c] for c in active_cols])
    for r in rows:
        writer.writerow([r.get(c, "") for c in active_cols])
    ext = "csv" if fmt in {"csv", "xlsx"} else "txt"
    return Response(
        "\ufeff" + buf.getvalue(),
        mimetype="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="urunler.{ext}"'},
    )


@barkod_panel_bp.route("/api/logo-queue/transfer", methods=["POST"])
@panel_login_required
def api_logo_transfer():
    data = request.get_json(silent=True) or {}
    ids = data.get("ids") or []
    transfer_all = bool(data.get("all"))
    if not transfer_all and not ids:
        return jsonify({"ok": False, "mesaj": "Aktarılacak kayıt seçilmedi."}), 400
    updated = transfer_logo_queue_ids(get_pg_conn, _ensure_schema, [] if transfer_all else ids, is_retry=False)
    return jsonify({"ok": True, "updated": len(updated)})


@barkod_panel_bp.route("/api/logo-queue/retry", methods=["POST"])
@panel_login_required
def api_logo_retry():
    data = request.get_json(silent=True) or {}
    ids = data.get("ids") or []
    if not ids:
        return jsonify({"ok": False, "mesaj": "Kayıt seçilmedi."}), 400
    updated = transfer_logo_queue_ids(get_pg_conn, _ensure_schema, ids, is_retry=True)
    return jsonify({"ok": True, "updated": len(updated)})


@barkod_panel_bp.route("", methods=["GET", "POST"])
@barkod_panel_bp.route("/", methods=["GET", "POST"])
@panel_login_required
def panel_home():
    _ensure_schema()
    conn = get_pg_conn()
    cur = conn.cursor()
    try:
        if request.method == "POST":
            action = request.form.get("action", "")
            if action == "save_settings":
                cur.execute(
                    """
                    UPDATE b2b_barkod_ayarlar
                    SET isletme_adi=%s, telefon=%s, adres=%s,
                        varsayilan_standart=%s, varsayilan_etiket_boyutu=%s,
                        fis_alt_bilgisi=%s, demo_fis_etiketi=%s,
                        ses_uyari=%s, titresim_uyari=%s, otomatik_odak=%s,
                        guncelleme_tarihi=CURRENT_TIMESTAMP
                    WHERE id=1
                    """,
                    (
                        request.form.get("isletme_adi", "").strip(),
                        request.form.get("telefon", "").strip(),
                        request.form.get("adres", "").strip(),
                        request.form.get("varsayilan_standart", "CODE128").strip(),
                        request.form.get("varsayilan_etiket_boyutu", "50x30").strip(),
                        request.form.get("fis_alt_bilgisi", "").strip(),
                        request.form.get("demo_fis_etiketi") == "1",
                        request.form.get("ses_uyari") == "1",
                        request.form.get("titresim_uyari") == "1",
                        request.form.get("otomatik_odak") == "1",
                    ),
                )
                conn.commit()
                return redirect(f"{PANEL_PREFIX}?tab=settings&saved=1")

            if action == "change_password":
                mevcut_sifre = (request.form.get("current_password") or "").strip()
                yeni_sifre = (request.form.get("new_password") or "").strip()
                yeni_sifre_tekrar = (request.form.get("confirm_password") or "").strip()

                if len(yeni_sifre) < 4:
                    return redirect(f"{PANEL_PREFIX}?tab=settings&pw_err=short")
                if yeni_sifre != yeni_sifre_tekrar:
                    return redirect(f"{PANEL_PREFIX}?tab=settings&pw_err=mismatch")

                ayar_row = _get_ayarlar(cur)
                mevcut_hash = ayar_row.get("panel_sifre_hash") or ""
                env_pass = os.environ.get("DZG_BARKOD_PASS", "").strip()
                mevcut_ok = (
                    (not mevcut_hash and not env_pass)
                    or (mevcut_hash and check_password_hash(mevcut_hash, mevcut_sifre))
                    or (env_pass and mevcut_sifre == env_pass)
                )
                if not mevcut_ok:
                    return redirect(f"{PANEL_PREFIX}?tab=settings&pw_err=wrong")

                cur.execute(
                    """
                    UPDATE b2b_barkod_ayarlar
                    SET panel_sifre_hash = %s, guncelleme_tarihi = CURRENT_TIMESTAMP
                    WHERE id = 1
                    """,
                    (generate_password_hash(yeni_sifre),),
                )
                conn.commit()
                return redirect(f"{PANEL_PREFIX}?tab=settings&pw_saved=1")

            if action == "add_product":
                stok_kodu = request.form.get("stok_kodu", "").strip().upper()
                barkod = request.form.get("barkod", "").strip() or stok_kodu
                urun_adi = request.form.get("urun_adi", "").strip()
                kategori = request.form.get("kategori", "Genel").strip()
                birim = request.form.get("birim", "Adet").strip()
                alis = float(request.form.get("alis_fiyati") or 0)
                satis = float(request.form.get("liste_fiyati") or 0)
                stok = int(request.form.get("stok_adedi") or 0)
                min_stok = int(request.form.get("min_stok") or 10)
                cur.execute(
                    """
                    INSERT INTO b2b_urunler (stok_kodu, urun_adi, kategori, birim, alis_fiyati, liste_fiyati, stok_adedi, min_stok, aktif)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,TRUE) RETURNING id
                    """,
                    (stok_kodu, urun_adi, kategori, birim, alis, satis, stok, min_stok),
                )
                uid = cur.fetchone()["id"]
                cur.execute(
                    "INSERT INTO b2b_barkodlar (urun_id, barkod, birim, carpan) VALUES (%s,%s,%s,1) ON CONFLICT (barkod) DO NOTHING",
                    (uid, barkod, birim),
                )
                conn.commit()
                return redirect(f"{PANEL_PREFIX}?tab=products")

        ayar = _get_ayarlar(cur)
        tab = request.args.get("tab", "overview")
        sayim_id = request.args.get("sayim_id", type=int)
        print_mode = request.args.get("print_mode") == "1"
        ids_param = (request.args.get("ids") or "").strip()
        selected_ids = [int(x) for x in ids_param.split(",") if x.strip().isdigit()]

        cur.execute("SELECT COUNT(*) AS c FROM b2b_barkod_okutmalar WHERE DATE(tarih) = CURRENT_DATE")
        bugun_okutma = int(cur.fetchone()["c"] or 0)
        cur.execute("SELECT COALESCE(SUM(ABS(miktar)),0) AS s FROM b2b_stok_hareketleri WHERE hareket_tipi IN ('STOK_GIRIS','MAL_KABUL') AND DATE(olusturma_tarihi) = CURRENT_DATE")
        bugun_giris = int(cur.fetchone()["s"] or 0)
        cur.execute("SELECT COALESCE(SUM(ABS(miktar)),0) AS s FROM b2b_stok_hareketleri WHERE hareket_tipi IN ('STOK_CIKIS','BARKODLU_SATIS','SATIS_B2B','SATIS_B2C') AND DATE(olusturma_tarihi) = CURRENT_DATE")
        bugun_cikis = int(cur.fetchone()["s"] or 0)
        cur.execute("SELECT COALESCE(SUM(toplam_miktar),0) AS s FROM b2b_satis_fisleri WHERE DATE(olusturma_tarihi) = CURRENT_DATE")
        bugun_satis_adedi = int(cur.fetchone()["s"] or 0)

        q = (request.args.get("q") or "").strip()
        kat = (request.args.get("kategori") or "").strip()
        durum_f = (request.args.get("durum") or "").strip()
        kritik_f = request.args.get("kritik") == "1"

        sql_u = """
            SELECT u.*, COALESCE(b.barkod, u.stok_kodu) AS barkod
            FROM b2b_urunler u
            LEFT JOIN b2b_barkodlar b ON b.urun_id = u.id
            WHERE 1=1
        """
        params_u = []
        if print_mode and selected_ids:
            sql_u += " AND u.id = ANY(%s)"
            params_u.append(selected_ids)
        else:
            if q:
                sql_u += " AND (u.urun_adi ILIKE %s OR u.stok_kodu ILIKE %s OR COALESCE(b.barkod,'') ILIKE %s)"
                like = f"%{q}%"
                params_u.extend([like, like, like])
            if kat:
                sql_u += " AND u.kategori = %s"
                params_u.append(kat)
            if durum_f == "aktif":
                sql_u += " AND COALESCE(u.aktif, TRUE) = TRUE"
            elif durum_f == "pasif":
                sql_u += " AND COALESCE(u.aktif, TRUE) = FALSE"
            if kritik_f:
                sql_u += " AND COALESCE(u.stok_adedi,0) <= COALESCE(u.min_stok,10)"
        sql_u += " ORDER BY u.id ASC"
        cur.execute(sql_u, params_u)
        urunler = [dict(r) for r in cur.fetchall()]

        cur.execute("SELECT DISTINCT kategori FROM b2b_urunler ORDER BY kategori")
        kategoriler = [r["kategori"] for r in cur.fetchall() if r["kategori"]]

        cur.execute(
            """
            SELECT h.*, u.stok_kodu, u.urun_adi
            FROM b2b_stok_hareketleri h
            LEFT JOIN b2b_urunler u ON u.id = h.urun_id
            WHERE h.hareket_tipi NOT LIKE 'LOGO%%'
              AND h.hareket_tipi NOT LIKE 'SHEETS%%'
            ORDER BY h.id DESC LIMIT 100
            """
        )
        hareketler = [dict(r) for r in cur.fetchall()]

        son_girisler = [h for h in hareketler if "GIRIS" in (h.get("hareket_tipi") or "") or "KABUL" in (h.get("hareket_tipi") or "")][:15]
        son_cikislar = [h for h in hareketler if "CIKIS" in (h.get("hareket_tipi") or "") or "SATIS" in (h.get("hareket_tipi") or "")][:15]
        overview_islemler = hareketler[:15]

        cur.execute("SELECT * FROM b2b_barkod_okutmalar ORDER BY id DESC LIMIT 25")
        son_okutmalar = [dict(r) for r in cur.fetchall()]

        cur.execute("SELECT * FROM b2b_satis_fisleri ORDER BY id DESC LIMIT 30")
        satis_fisleri = [dict(r) for r in cur.fetchall()]

        cur.execute(
            """
            SELECT id, depo_id,
                   COALESCE(sayim_no, baslik, 'SYM-' || id) AS sayim_no,
                   baslik, aciklama,
                   COALESCE(durum, 'devam_ediyor') AS durum,
                   COALESCE(baslatan, 'Yönetici') AS baslatan,
                   onaylayan, olusturma_tarihi, tamamlanma_tarihi
            FROM b2b_sayim_oturumlari
            ORDER BY id DESC LIMIT 50
            """
        )
        sayim_oturumlari = [dict(r) for r in cur.fetchall()]

        aktif_sayim = None
        sayim_kalemleri = []
        if sayim_id:
            cur.execute(
                """
                SELECT id, depo_id,
                       COALESCE(sayim_no, baslik, 'SYM-' || id) AS sayim_no,
                       baslik, aciklama,
                       COALESCE(durum, 'devam_ediyor') AS durum,
                       COALESCE(baslatan, 'Yönetici') AS baslatan,
                       onaylayan, olusturma_tarihi, tamamlanma_tarihi
                FROM b2b_sayim_oturumlari
                WHERE id = %s
                """,
                (sayim_id,),
            )
            aktif_sayim = cur.fetchone()
            if aktif_sayim:
                cur.execute(
                    """
                    SELECT k.*, u.stok_kodu, u.urun_adi
                    FROM b2b_sayim_kalemleri k
                    JOIN b2b_urunler u ON u.id = k.urun_id
                    WHERE k.oturum_id = %s ORDER BY k.id DESC
                    """,
                    (sayim_id,),
                )
                sayim_kalemleri = [dict(r) for r in cur.fetchall()]

        queue_durum = request.args.get("queue_durum", "")
        logo_kuyrugu = fetch_logo_queue(get_pg_conn, None, durum=queue_durum, limit=200)
    finally:
        cur.close()
        conn.close()

    template = r"""
    <!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Düzgünler STOK — Barkod & Stok Yönetimi</title>
    <script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js"></script>
    <script src="https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js"></script>
    <style>
      :root{--bg:#f8fafc;--side:#0f172a;--pri:#1d4ed8;--border:#e2e8f0;--text:#0f172a;--muted:#64748b}
      *{box-sizing:border-box}
      body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--text);min-height:100vh;overflow-x:hidden}
      aside{position:fixed;top:0;left:0;bottom:0;width:250px;background:var(--side);color:#cbd5e1;padding:20px 12px;display:flex;flex-direction:column;gap:4px;z-index:1001;transform:translateX(-100%);transition:transform .22s ease;overflow-y:auto}
      aside.open{transform:translateX(0)}
      .side-backdrop{position:fixed;inset:0;background:rgba(15,23,42,.5);z-index:1000;display:none}
      .side-backdrop.open{display:block}
      .brand{color:#fff;font-weight:700;font-size:17px;padding:6px 12px 18px;border-bottom:1px solid #1e293b;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center}
      .nav-btn{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:8px;color:#cbd5e1;text-decoration:none;font-size:14px}
      .nav-btn:hover{background:#1e293b;color:#fff}
      .nav-btn.active{background:var(--pri);color:#fff;font-weight:600}
      main{padding:20px;min-width:0;width:100%;transition:margin-left .22s ease}
      .top-bar{display:flex;justify-content:space-between;align-items:center;margin-bottom:18px;flex-wrap:wrap;gap:12px}
      .top-left{display:flex;align-items:center;gap:10px;min-width:0}
      .top-actions{display:flex;gap:8px;flex-wrap:wrap}
      .cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin-bottom:20px}
      .card{background:#fff;border:1px solid var(--border);border-radius:12px;padding:16px;min-width:0}
      .kpi-label{font-size:13px;color:var(--muted)} .kpi-val{font-size:28px;font-weight:800;margin-top:6px}
      .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:9px 14px;border-radius:8px;border:1px solid var(--border);background:#fff;color:var(--text);font-size:13px;font-weight:600;cursor:pointer;text-decoration:none;white-space:nowrap}
      .btn-pri{background:var(--pri);color:#fff;border-color:var(--pri)}
      .btn-danger{background:#dc2626;color:#fff;border-color:#dc2626}
      .table-wrap{width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch}
      table{width:100%;border-collapse:collapse;font-size:13px;min-width:620px}
      th,td{padding:10px 12px;border-bottom:1px solid var(--border);text-align:left}
      th{color:var(--muted);font-size:12px;text-transform:uppercase;background:#f8fafc}
      .row-crit{background:#fef2f2}
      .pill{display:inline-block;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:600;background:#e2e8f0;white-space:nowrap}
      .pill-ok{background:#dcfce7;color:#166534} .pill-warn{background:#fef9c3;color:#854d0e} .pill-err{background:#fee2e2;color:#991b1b}
      .sel-bar{background:#eff6ff;border:1px solid #bfdbfe;padding:12px 16px;border-radius:10px;display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:10px}
      .filters{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px;align-items:center}
      input,select,textarea{padding:9px 11px;border:1px solid #cbd5e1;border-radius:8px;font-size:14px;background:#fff;min-width:0}
      .grid-2{display:grid;grid-template-columns:minmax(0,2fr) minmax(300px,1fr);gap:16px;align-items:start}
      .modal-backdrop{position:fixed;inset:0;background:rgba(15,23,42,.55);display:none;align-items:center;justify-content:center;z-index:1100;padding:12px}
      .modal-backdrop.open{display:flex}
      .modal{background:#fff;border-radius:14px;padding:20px;width:100%;max-width:680px;max-height:90vh;overflow:auto}
      .col-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:10px 0 18px}
      .label-preview{border:1px solid #cbd5e1;border-radius:10px;padding:14px;text-align:center;background:#fff;width:100%;max-width:260px;margin:0 auto}
      @media (min-width:981px){
        body.side-open aside{transform:translateX(0)}
        body.side-open main{margin-left:250px}
        .side-backdrop{display:none!important}
      }
      @media (max-width:980px){
        .grid-2,.cards{grid-template-columns:1fr}
        main{padding:14px}
        .filters{flex-direction:column;align-items:stretch}
        .filters > *{width:100%}
        .top-actions{width:100%}
        .top-actions .btn{flex:1}
        .col-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
      }
      @media print{aside,.side-backdrop,.no-print{display:none!important} main{margin-left:0!important;padding:0}}
    </style></head><body>
    <div class="side-backdrop" id="sideBackdrop" onclick="closeSidebar()"></div>
    <aside class="no-print" id="sideDrawer">
      <div class="brand">
        <div>Düzgünler STOK<div style="font-size:11px;color:#94a3b8;font-weight:400">Barkod & Stok Paneli</div></div>
        <button class="btn" type="button" onclick="closeSidebar()" style="padding:4px 8px;font-size:12px">✕</button>
      </div>
      {% set nav = [
        ('overview','Genel Bakış'),
        ('products','Ürünler'),
        ('scan','Barkod Okut'),
        ('generate','Barkod Oluştur'),
        ('stock-in','Stok Girişi'),
        ('stock-out','Stok Çıkışı'),
        ('sales','Barkodlu Satış'),
        ('counts','Barkodlu Sayım'),
        ('history','İşlem Geçmişi'),
        ('logo-queue','Logo Kuyruğu'),
        ('settings','Ayarlar')
      ] %}
      {% for key, label in nav %}
        <a class="nav-btn {{ 'active' if tab==key else '' }}" href="{{ prefix }}?tab={{ key }}" onclick="if(window.innerWidth<981)closeSidebar()">{{ label }}</a>
      {% endfor %}
      <a class="nav-btn" href="{{ prefix }}/logout" style="margin-top:auto">Çıkış Yap</a>
    </aside>
    <main>
      <div class="top-bar no-print">
        <div class="top-left">
          <button class="btn" type="button" id="menuToggleBtn" onclick="toggleSidebar()">☰ Menü</button>
          <div>
            <h2 style="margin:0;font-size:20px">{{ dict(nav).get(tab, 'Genel Bakış') }}</h2>
            <div style="font-size:12px;color:var(--muted)">{{ ayar.isletme_adi }}</div>
          </div>
        </div>
        <div class="top-actions">
          <a class="btn" href="{{ prefix }}?tab=scan">Hızlı Okut</a>
          <a class="btn" href="{{ prefix }}?tab=settings&print_test=1">Test Barkod Sayfası</a>
        </div>
      </div>

      {% if tab == 'overview' %}
        <div class="cards">
          <div class="card"><div class="kpi-label">Bugün Okutulan Barkod</div><div class="kpi-val">{{ bugun_okutma }}</div></div>
          <div class="card"><div class="kpi-label">Bugünkü Stok Girişleri</div><div class="kpi-val">{{ bugun_giris }}</div></div>
          <div class="card"><div class="kpi-label">Bugünkü Stok Çıkışları</div><div class="kpi-val">{{ bugun_cikis }}</div></div>
          <div class="card"><div class="kpi-label">Bugünkü Satış Adedi</div><div class="kpi-val">{{ bugun_satis_adedi }}</div></div>
        </div>
        <div class="card">
          <h3 style="margin:0 0 12px">Son İşlemler (Satış, Giriş ve Çıkış)</h3>
          <div class="table-wrap"><table><thead><tr><th>İşlem No</th><th>Tarih</th><th>Ürün</th><th>Tür</th><th>Miktar</th><th>Önceki</th><th>Sonraki</th></tr></thead><tbody>
          {% for h in overview_islemler %}
            <tr>
              <td>{{ h.islem_no or h.referans_no or h.id }}</td>
              <td>{{ h.olusturma_tarihi.strftime('%d.%m.%Y %H:%M') if h.olusturma_tarihi else '' }}</td>
              <td>{{ h.urun_adi or '-' }}</td>
              <td><span class="pill">{{ h.hareket_tipi }}</span></td>
              <td>{{ h.miktar }}</td>
              <td>{{ h.onceki_stok }}</td>
              <td>{{ h.sonraki_stok }}</td>
            </tr>
          {% endfor %}
          </tbody></table></div>
        </div>

      {% elif tab == 'products' %}
        {% if print_mode %}
          <div class="card">
            <div class="top-bar no-print">
              <h3>Ürün Listesi Yazdırma Ön İzlemesi ({{ urunler|length }} Ürün)</h3>
              <div class="top-actions">
                <a class="btn" href="{{ prefix }}?tab=products">Ürünlere Dön</a>
                <button class="btn btn-pri" onclick="window.print()">Yazdır</button>
              </div>
            </div>
            <div class="table-wrap"><table><thead><tr><th>Ürün Kodu</th><th>Ürün Adı</th><th>Barkod</th><th>Kategori</th><th>Alış Fiyatı</th><th>Satış Fiyatı</th><th>Mevcut Stok</th><th>Min. Stok</th><th>Durum</th></tr></thead><tbody>
            {% for u in urunler %}
              {% set crit = (u.stok_adedi or 0) <= (u.min_stok or 10) %}
              <tr class="{{ 'row-crit' if crit else '' }}">
                <td>{{ u.stok_kodu }}</td><td>{{ u.urun_adi }}</td><td>{{ u.barkod }}</td><td>{{ u.kategori }}</td>
                <td>{{ '%.2f'|format(u.alis_fiyati or 0) }} ₺</td><td>{{ '%.2f'|format(u.liste_fiyati or 0) }} ₺</td>
                <td>{{ u.stok_adedi }} {{ u.birim }}</td><td>{{ u.min_stok or 10 }}</td>
                <td>{{ 'Aktif' if u.aktif is not false else 'Pasif' }}</td>
              </tr>
            {% endfor %}
            </tbody></table></div>
          </div>
        {% else %}
          <div class="top-bar">
            <div class="top-actions">
              <button class="btn" type="button" onclick="printSelected()">Yazdır</button>
              <a class="btn" href="{{ prefix }}?tab=generate">Toplu Etiket</a>
              <button class="btn" type="button" onclick="openExportModal()">Dışa Aktar</button>
              <button class="btn btn-pri" type="button" onclick="document.getElementById('addProdModal').classList.add('open')">+ Yeni Ürün Ekle</button>
            </div>
          </div>
          <div class="sel-bar">
            <div><strong id="selCount">0</strong> ürün seçildi</div>
            <div class="top-actions">
              <button class="btn btn-pri" type="button" onclick="openExportModal('selected')">Seçilenleri Dışa Aktar</button>
              <button class="btn" type="button" onclick="printSelected()">Seçili Listeyi Yazdır</button>
              <a class="btn" href="{{ prefix }}?tab=generate">Seçili Etiketleri Yazdır</a>
              <button class="btn" type="button" onclick="clearSelection()">Seçimi Temizle</button>
            </div>
          </div>
          <form class="card filters" method="get">
            <input type="hidden" name="tab" value="products">
            <input type="text" name="q" value="{{ q }}" placeholder="Ürün adı, kodu veya barkod okutun..." style="flex:1;min-width:200px">
            <select name="kategori">
              <option value="">Tüm Kategoriler</option>
              {% for k in kategoriler %}<option value="{{ k }}" {{ 'selected' if kat==k else '' }}>{{ k }}</option>{% endfor %}
            </select>
            <select name="durum">
              <option value="">Tümü</option>
              <option value="aktif" {{ 'selected' if durum_f=='aktif' else '' }}>Aktif</option>
              <option value="pasif" {{ 'selected' if durum_f=='pasif' else '' }}>Pasif</option>
            </select>
            <label style="display:inline-flex;align-items:center;gap:6px"><input type="checkbox" name="kritik" value="1" {{ 'checked' if kritik_f else '' }}> Kritik Stok</label>
            <button class="btn btn-pri" type="submit">Filtrele</button>
          </form>
          <div class="card">
            <div class="table-wrap"><table><thead><tr>
              <th><input type="checkbox" id="chkAll" onchange="toggleAll(this)"></th>
              <th>Ürün</th><th>Barkod / Kod</th><th>Kategori</th><th>Alış / Satış</th><th>Stok</th><th>Durum</th>
            </tr></thead><tbody>
            {% for u in urunler %}
              {% set crit = (u.stok_adedi or 0) <= (u.min_stok or 10) %}
              <tr class="{{ 'row-crit' if crit else '' }}">
                <td><input type="checkbox" class="row-chk" value="{{ u.id }}" onchange="updateSelCount()"></td>
                <td><strong>{{ u.urun_adi }}</strong><div style="font-size:12px;color:var(--muted)">Birim: {{ u.birim }}</div></td>
                <td><strong>{{ u.barkod }}</strong><div style="font-size:12px;color:var(--muted)">{{ u.stok_kodu }}</div></td>
                <td>{{ u.kategori }}</td>
                <td><div style="font-size:12px;color:var(--muted)">{{ '%.2f'|format(u.alis_fiyati or 0) }} ₺</div><strong>{{ '%.2f'|format(u.liste_fiyati or 0) }} ₺</strong></td>
                <td><span class="pill {{ 'pill-err' if crit else 'pill-ok' }}">{{ u.stok_adedi }} {{ u.birim }}</span></td>
                <td><span class="pill pill-ok">{{ 'Aktif' if u.aktif is not false else 'Pasif' }}</span></td>
              </tr>
            {% endfor %}
            </tbody></table></div>
          </div>
        {% endif %}

      {% elif tab == 'scan' %}
        <div class="grid-2">
          <div>
            <div class="card" style="margin-bottom:16px">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px">
                <strong>Barkod Okutun</strong>
                <div style="display:flex;gap:8px;align-items:center;font-size:12px;flex-wrap:wrap">
                  <button class="btn" type="button" id="btnSound">Ses Açık</button>
                  <button class="btn" type="button" id="btnVib">Titreşim Açık</button>
                  <label style="display:inline-flex;align-items:center;gap:4px"><input type="checkbox" id="chkAutoFocus" {{ 'checked' if ayar.otomatik_odak else '' }}> Otomatik Odak</label>
                </div>
              </div>
              <div class="filters" style="margin:0">
                <input type="text" id="scanInput" placeholder="Barkod veya ürün kodu okutun..." style="flex:1" autofocus>
                <button class="btn btn-pri" type="button" onclick="doLookup()">Okut / Ekle</button>
                <button class="btn" type="button" onclick="openCam('scanInput')">Kamera</button>
              </div>
            </div>
            <div class="card" id="lookupCard" style="display:none">
              <div class="pill pill-ok" style="margin-bottom:10px">Ürün Doğrulandı</div>
              <h3 id="lkName" style="margin:0 0 6px"></h3>
              <div style="font-size:13px;color:var(--muted);margin-bottom:14px">
                Ürün Kodu: <strong id="lkCode"></strong> &nbsp;|&nbsp; Barkod: <strong id="lkBarcode"></strong>
              </div>
              <div class="cards" style="grid-template-columns:repeat(3,minmax(0,1fr));margin-bottom:12px">
                <div class="card"><div class="kpi-label">Mevcut Stok</div><div id="lkStock" style="font-size:20px;font-weight:700"></div></div>
                <div class="card"><div class="kpi-label">Alış Fiyatı</div><div id="lkBuy" style="font-size:20px;font-weight:700"></div></div>
                <div class="card"><div class="kpi-label">Satış Fiyatı</div><div id="lkSell" style="font-size:20px;font-weight:700"></div></div>
              </div>
              <div id="lkMove" style="font-size:13px;color:var(--muted)"></div>
            </div>
          </div>
          <div class="card">
            <h3 style="margin:0 0 12px">Son Okutmalar</h3>
            {% for o in son_okutmalar %}
              <div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--border);font-size:13px;gap:8px">
                <div><strong>{{ o.barkod }}</strong><div style="color:var(--muted)">{{ o.urun_adi or 'Tanımsız Barkod' }}</div></div>
                <span class="pill {{ 'pill-ok' if o.bulundu else 'pill-err' }}">{{ 'Bulundu' if o.bulundu else 'Yok' }}</span>
              </div>
            {% endfor %}
          </div>
        </div>

      {% elif tab == 'generate' %}
        <div class="grid-2">
          <div class="card">
            <div class="top-bar">
              <h3 style="margin:0">Hızlı Barkod & Etiket Oluşturucu</h3>
              <button class="btn btn-pri" type="button" onclick="autoGenBarcode()">+ Otomatik Dahili Barkod Üret</button>
            </div>
            <div class="filters">
              <select id="genProd" style="flex:1" onchange="syncGenProd()">
                {% for u in urunler %}
                  <option value="{{ u.barkod }}" data-name="{{ u.urun_adi }}" data-price="{{ '%.2f'|format(u.liste_fiyati or 0) }}">{{ u.urun_adi }} ({{ u.stok_kodu }} — {{ u.barkod }})</option>
                {% endfor %}
              </select>
            </div>
            <div class="filters">
              <select id="genStd" onchange="renderLabels()">
                <option value="CODE128">Code 128 (Dahili / Genel)</option>
                <option value="EAN13">EAN-13</option>
              </select>
              <input type="text" id="genCode" value="{{ urunler[0].barkod if urunler else 'SP-100006' }}" style="flex:1" oninput="renderLabels()">
            </div>
            <div class="filters">
              <select id="genSize" onchange="renderLabels()">
                <option value="50x30">50 × 30 mm (Standart Raf Etiketi)</option>
                <option value="60x40">60 × 40 mm</option>
              </select>
              <select id="genThick" onchange="renderLabels()">
                <option value="2px">Standart</option>
                <option value="3px" selected>Ekstra Kalın (Kolay Okuma)</option>
              </select>
              <input type="number" id="genCount" value="6" min="1" max="48" style="width:80px" oninput="renderLabels()">
              {% for n in [1,6,12,24] %}<button class="btn" type="button" onclick="setLabelCount({{ n }})">{{ n }}</button>{% endfor %}
            </div>
            <div class="filters">
              <label style="display:inline-flex;align-items:center;gap:6px"><input type="checkbox" id="chkShowName" checked onchange="renderLabels()"> Ürün adını etikette göster</label>
              <label style="display:inline-flex;align-items:center;gap:6px"><input type="checkbox" id="chkShowPrice" checked onchange="renderLabels()"> Satış fiyatını etikette göster</label>
            </div>
            <div class="top-actions">
              <button class="btn btn-pri" type="button" onclick="window.print()">Tarayıcıdan Yazdır</button>
              <button class="btn" type="button" onclick="window.print()">PDF İndir</button>
            </div>
          </div>
          <div class="card">
            <h3 style="margin:0 0 12px">Canlı Etiket Ön İzlemesi</h3>
            <div id="liveLabel"></div>
          </div>
        </div>
        <div class="card" style="margin-top:16px">
          <h3 style="margin:0 0 12px">Yazdırılacak Etiket Önizleme Listesi</h3>
          <div id="labelGrid" style="display:flex;flex-wrap:wrap;gap:12px"></div>
        </div>

      {% elif tab in ['stock-in', 'stock-out'] %}
        {% set is_in = (tab == 'stock-in') %}
        <div class="card" style="margin-bottom:18px">
          <h3 style="margin:0 0 12px">{{ 'Stok Girişi' if is_in else 'Stok Çıkışı' }}</h3>
          <div class="filters">
            <input type="text" id="mvCode" placeholder="Barkod veya ürün kodu..." style="flex:2">
            <input type="number" id="mvQty" value="1" min="1" style="width:110px">
            <input type="text" id="mvNote" placeholder="Açıklama (opsiyonel)" style="flex:1">
            <button class="btn" type="button" onclick="openCam('mvCode')">Okut</button>
            <button class="btn btn-pri" type="button" onclick="submitMove('{{ 'GIRIS' if is_in else 'CIKIS' }}')">{{ 'Giriş Kaydet' if is_in else 'Çıkış Kaydet' }}</button>
          </div>
          <div id="mvMsg" style="font-size:13px"></div>
        </div>
        <div class="card">
          <h3 style="margin:0 0 12px">{{ 'Son Stok Girişleri' if is_in else 'Son Stok Çıkışları' }}</h3>
          <div class="table-wrap"><table><thead><tr><th>İşlem No</th><th>Tarih</th><th>Ürün</th><th>Barkod</th><th>Miktar</th><th>Önceki</th><th>Sonraki</th><th>Kullanıcı</th></tr></thead><tbody>
          {% for h in (son_girisler if is_in else son_cikislar) %}
            <tr>
              <td>{{ h.islem_no or h.referans_no }}</td>
              <td>{{ h.olusturma_tarihi.strftime('%d.%m.%Y %H:%M') if h.olusturma_tarihi else '' }}</td>
              <td>{{ h.urun_adi }}</td><td>{{ h.barkod }}</td><td>{{ h.miktar }}</td>
              <td>{{ h.onceki_stok }}</td><td>{{ h.sonraki_stok }}</td><td>{{ h.kullanici }}</td>
            </tr>
          {% endfor %}
          </tbody></table></div>
        </div>

      {% elif tab == 'sales' %}
        <div class="card" style="margin-bottom:16px">
          <div class="filters" style="margin:0">
            <input type="text" id="saleInput" placeholder="Satış için ürün barkodunu okutun..." style="flex:1">
            <button class="btn btn-pri" type="button" onclick="addSaleItem()">Okut / Ekle</button>
            <button class="btn" type="button" onclick="openCam('saleInput')">Kamera</button>
          </div>
        </div>
        <div class="grid-2" style="margin-bottom:18px">
          <div class="card">
            <h3 style="margin:0 0 12px">Satış Sepeti (<span id="cartCount">0</span> kalem)</h3>
            <div class="table-wrap"><table><thead><tr><th>Ürün</th><th>Birim Fiyat</th><th>Miktar</th><th>Tutar</th><th>Kaldır</th></tr></thead><tbody id="cartBody"></tbody></table></div>
          </div>
          <div class="card">
            <div style="display:flex;justify-content:space-between;align-items:center"><strong>Satış Özeti</strong><span class="pill">Kasa</span></div>
            <div style="margin-top:12px;font-size:13px">Toplam Ürün Miktarı: <strong id="cartQty">0</strong></div>
            <div style="font-size:24px;font-weight:800;margin:8px 0 14px;color:var(--pri)"><span id="cartTotal">0,00</span> ₺</div>
            <div style="display:flex;gap:8px;margin-bottom:10px">
              <button class="btn btn-pri" type="button" id="payCash" onclick="setPay('Nakit')" style="flex:1">Nakit</button>
              <button class="btn" type="button" id="payCard" onclick="setPay('Kredi Kartı')" style="flex:1">Kredi Kartı</button>
            </div>
            <input type="text" id="saleNote" placeholder="Kasa açıklaması..." style="width:100%;margin-bottom:10px">
            <button class="btn btn-pri" type="button" onclick="completeSale()" style="width:100%">Satışı Tamamla</button>
          </div>
        </div>
        <div class="card">
          <div class="top-bar">
            <h3 style="margin:0">Son Satış Fişleri</h3>
            <button class="btn" type="button" onclick="window.print()">Satış Raporu PDF</button>
          </div>
          <div class="table-wrap"><table><thead><tr><th>Fiş No</th><th>Ödeme</th><th>Kalem / Miktar</th><th>Toplam Tutar</th><th>Tarih</th><th>Fiş</th></tr></thead><tbody>
          {% for f in satis_fisleri %}
            <tr>
              <td><strong>{{ f.fis_no }}</strong></td>
              <td>{{ f.odeme_turu }}</td>
              <td>{{ f.kalem_sayisi }} kalem ({{ f.toplam_miktar }})</td>
              <td><strong>{{ '%.2f'|format(f.genel_toplam or 0) }} ₺</strong></td>
              <td>{{ f.olusturma_tarihi.strftime('%d.%m.%Y %H:%M') if f.olusturma_tarihi else '' }}</td>
              <td><a href="{{ prefix }}/sales/{{ f.id }}/receipt">Yazdır / Gör</a></td>
            </tr>
          {% endfor %}
          </tbody></table></div>
        </div>

      {% elif tab == 'counts' %}
        {% if aktif_sayim %}
          <div class="card" style="margin-bottom:16px">
            <div class="top-bar">
              <div>
                <h3 style="margin:0">{{ aktif_sayim.sayim_no }} <span class="pill pill-warn">{{ aktif_sayim.durum }}</span></h3>
                <div style="font-size:12px;color:var(--muted)">Oluşturan: {{ aktif_sayim.baslatan }}</div>
              </div>
              <div class="top-actions">
                <button class="btn" type="button" onclick="window.print()">Fark Raporu PDF</button>
                <a class="btn" href="{{ prefix }}?tab=counts">Listeye Dön</a>
              </div>
            </div>
            <div class="filters">
              <input type="text" id="cntInput" placeholder="Sayılan ürünün barkodunu okutun..." style="flex:1">
              <button class="btn btn-pri" type="button" onclick="addCountItem({{ aktif_sayim.id }})">Okut / Ekle</button>
              <button class="btn" type="button" onclick="openCam('cntInput')">Kamera</button>
            </div>
          </div>
          <div class="card">
            <div class="table-wrap"><table><thead><tr><th>Ürün Adı</th><th>Barkod</th><th>Sistem Stoğu</th><th>Sayılan Stok</th><th>Eksik</th><th>Fazla</th><th>Durum</th><th>İşlem</th></tr></thead><tbody>
            {% for k in sayim_kalemleri %}
              {% set diff = (k.sayilan_stok or 0) - (k.sistem_stok or 0) %}
              <tr>
                <td><strong>{{ k.urun_adi }}</strong><div style="font-size:12px;color:var(--muted)">{{ k.stok_kodu }}</div></td>
                <td>{{ k.barkod }}</td>
                <td>{{ k.sistem_stok }}</td>
                <td><input type="number" value="{{ k.sayilan_stok }}" style="width:80px" onchange="updateCountQty({{ aktif_sayim.id }}, {{ k.id }}, this.value)"></td>
                <td style="color:#dc2626;font-weight:700">{{ -diff if diff < 0 else '-' }}</td>
                <td style="color:#166534;font-weight:700">{{ diff if diff > 0 else '-' }}</td>
                <td><span class="pill {{ 'pill-ok' if diff==0 else ('pill-err' if diff<0 else 'pill-warn') }}">{{ 'Eşleşen' if diff==0 else ('Eksik' if diff<0 else 'Fazla') }}</span></td>
                <td><button class="btn btn-danger" type="button" onclick="deleteCountItem({{ aktif_sayim.id }}, {{ k.id }})">Sil</button></td>
              </tr>
            {% endfor %}
            </tbody></table></div>
            <div style="margin-top:16px;text-align:right">
              <button class="btn btn-pri" type="button" onclick="finishCount({{ aktif_sayim.id }})">Sayımı Tamamla & Fark Raporu Oluştur</button>
            </div>
          </div>
        {% else %}
          <div class="card" style="margin-bottom:16px">
            <h3 style="margin:0 0 8px">Yeni Fiziksel Sayım Oturumu Başlat</h3>
            <div class="filters" style="margin:0">
              <input type="text" id="cntDesc" placeholder="Sayım açıklaması (opsiyonel)" style="flex:1">
              <button class="btn btn-pri" type="button" onclick="startCount()">+ Yeni Sayım Başlat</button>
            </div>
          </div>
          <div class="card">
            <div class="top-bar">
              <h3 style="margin:0">Sayım Oturumları</h3>
              <div class="top-actions">
                <button class="btn" type="button" onclick="window.print()">Sayım Raporu PDF</button>
                <button class="btn" type="button" onclick="window.print()">Sayım Farkları PDF</button>
              </div>
            </div>
            <div class="table-wrap"><table><thead><tr><th>Sayım No</th><th>Durum</th><th>Başlatan</th><th>Onaylayan</th><th>Tarih</th><th>İşlem</th></tr></thead><tbody>
            {% for s in sayim_oturumlari %}
              <tr>
                <td><strong>{{ s.sayim_no }}</strong></td>
                <td><span class="pill {{ 'pill-ok' if s.durum=='tamamlandi' else 'pill-warn' }}">{{ 'Tamamlandı' if s.durum=='tamamlandi' else 'Sayım Devam Ediyor' }}</span></td>
                <td>{{ s.baslatan }}</td><td>{{ s.onaylayan or '-' }}</td>
                <td>{{ s.olusturma_tarihi.strftime('%d.%m.%Y %H:%M') if s.olusturma_tarihi else '' }}</td>
                <td><a class="btn btn-pri" href="{{ prefix }}?tab=counts&sayim_id={{ s.id }}">{{ 'Fark Raporunu Gör' if s.durum=='tamamlandi' else 'Sayıma Devam Et' }}</a></td>
              </tr>
            {% endfor %}
            </tbody></table></div>
          </div>
        {% endif %}

      {% elif tab == 'history' %}
        <div class="card">
          <div class="top-bar">
            <h3 style="margin:0">Stok ve Barkod İşlem Geçmişi</h3>
            <div class="top-actions">
              <button class="btn" type="button" onclick="exportHistoryCsv()">CSV</button>
              <button class="btn" type="button" onclick="window.print()">PDF</button>
              <button class="btn" type="button" onclick="window.print()">Yazdır</button>
            </div>
          </div>
          <div class="table-wrap"><table><thead><tr><th>İşlem No</th><th>Tarih ve Saat</th><th>Ürün Adı</th><th>Barkod</th><th>İşlem Türü</th><th>Miktar</th><th>Önceki Stok</th><th>Sonraki Stok</th><th>Kullanıcı</th><th>Açıklama</th></tr></thead><tbody>
          {% for h in hareketler %}
            <tr>
              <td>{{ h.islem_no or h.referans_no }}</td>
              <td>{{ h.olusturma_tarihi.strftime('%d.%m.%Y %H:%M:%S') if h.olusturma_tarihi else '' }}</td>
              <td><strong>{{ h.urun_adi or '-' }}</strong></td>
              <td>{{ h.barkod or '-' }}</td>
              <td><span class="pill">{{ h.hareket_tipi }}</span></td>
              <td>{{ h.miktar }}</td><td>{{ h.onceki_stok }}</td><td>{{ h.sonraki_stok }}</td>
              <td>{{ h.kullanici }}</td><td>{{ h.aciklama or '' }}</td>
            </tr>
          {% endfor %}
          </tbody></table></div>
        </div>

      {% elif tab == 'logo-queue' %}
        <div class="card">
          <div class="top-bar">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              <h3 style="margin:0">Logo Kuyruğu</h3>
              <a class="btn {{ 'btn-pri' if not queue_durum else '' }}" href="{{ prefix }}?tab=logo-queue">Tümü</a>
              <a class="btn {{ 'btn-pri' if queue_durum=='bekliyor' else '' }}" href="{{ prefix }}?tab=logo-queue&queue_durum=bekliyor">Bekliyor</a>
              <a class="btn {{ 'btn-pri' if queue_durum=='aktarildi' else '' }}" href="{{ prefix }}?tab=logo-queue&queue_durum=aktarildi">Aktarıldı</a>
              <a class="btn {{ 'btn-pri' if queue_durum=='hatali' else '' }}" href="{{ prefix }}?tab=logo-queue&queue_durum=hatali">Hatalı</a>
            </div>
            <div class="top-actions">
              <button class="btn btn-pri" type="button" onclick="transferQueue(false)">Seçileni Aktar</button>
              <button class="btn" type="button" onclick="transferQueue(true)">Tümünü Aktar</button>
            </div>
          </div>
          <div class="table-wrap"><table><thead><tr><th><input type="checkbox" onclick="toggleQueueAll(this)"></th><th>ID</th><th>İşlem Tipi</th><th>Kaynak</th><th>Durum</th><th>Deneme</th><th>Tarih</th><th>Aksiyon</th></tr></thead><tbody>
          {% for q in logo_kuyrugu %}
            <tr>
              <td><input type="checkbox" class="q-chk" value="{{ q.id }}"></td>
              <td>{{ q.id }}</td>
              <td><strong>{{ q.islem_tipi }}</strong></td>
              <td>{{ q.kaynak_tablo }} #{{ q.kaynak_id }}</td>
              <td><span class="pill {{ 'pill-ok' if q.durum=='aktarildi' else ('pill-err' if q.durum=='hatali' else 'pill-warn') }}">{{ q.durum }}</span></td>
              <td>{{ q.deneme_sayisi or 0 }}</td>
              <td>{{ q.olusturma_tarihi }}</td>
              <td style="display:flex;gap:6px">
                <button class="btn btn-pri" type="button" onclick="transferQueue(false, [{{ q.id }}])">Aktar</button>
                <button class="btn" type="button" onclick="retryQueue([{{ q.id }}])">Tekrar Dene</button>
              </td>
            </tr>
          {% endfor %}
          </tbody></table></div>
        </div>

      {% elif tab == 'settings' %}
        <div class="grid-2">
          <form class="card" method="post">
            <input type="hidden" name="action" value="save_settings">
            <h3 style="margin:0 0 14px">Genel İşletme ve Barkod Ayarları</h3>
            {% if request.args.get('saved') %}<div class="pill pill-ok" style="margin-bottom:12px">Ayarlar kaydedildi.</div>{% endif %}
            <div style="display:grid;gap:12px">
              <label>İşletme Adı (Fiş ve Etiketlerde Görünür)<br><input name="isletme_adi" value="{{ ayar.isletme_adi }}" style="width:100%"></label>
              <div class="filters" style="margin:0">
                <label style="flex:1">Telefon<br><input name="telefon" value="{{ ayar.telefon }}" style="width:100%"></label>
                <label style="flex:1">Adres<br><input name="adres" value="{{ ayar.adres }}" style="width:100%"></label>
              </div>
              <div class="filters" style="margin:0">
                <label style="flex:1">Varsayılan Barkod Standardı<br>
                  <select name="varsayilan_standart" style="width:100%">
                    <option value="CODE128" {{ 'selected' if ayar.varsayilan_standart=='CODE128' else '' }}>Code 128</option>
                    <option value="EAN13" {{ 'selected' if ayar.varsayilan_standart=='EAN13' else '' }}>EAN-13</option>
                  </select>
                </label>
                <label style="flex:1">Varsayılan Etiket Boyutu<br>
                  <select name="varsayilan_etiket_boyutu" style="width:100%">
                    <option value="50x30" {{ 'selected' if ayar.varsayilan_etiket_boyutu=='50x30' else '' }}>50 × 30 mm</option>
                    <option value="60x40" {{ 'selected' if ayar.varsayilan_etiket_boyutu=='60x40' else '' }}>60 × 40 mm</option>
                  </select>
                </label>
              </div>
              <label>Fiş Alt Bilgisi<br><input name="fis_alt_bilgisi" value="{{ ayar.fis_alt_bilgisi }}" style="width:100%"></label>
              <label style="display:inline-flex;align-items:center;gap:6px"><input type="checkbox" name="demo_fis_etiketi" value="1" {{ 'checked' if ayar.demo_fis_etiketi else '' }}> Fiş üstünde "SATIŞ FİŞİ — MALİ DEĞERİ YOKTUR" bandı göster</label>
              <label style="display:inline-flex;align-items:center;gap:6px"><input type="checkbox" name="ses_uyari" value="1" {{ 'checked' if ayar.ses_uyari else '' }}> Barkod okutmada sesli uyarı çalsın</label>
              <label style="display:inline-flex;align-items:center;gap:6px"><input type="checkbox" name="titresim_uyari" value="1" {{ 'checked' if ayar.titresim_uyari else '' }}> Mobil cihazlarda kısa titreşim uyarısı verilsin</label>
              <label style="display:inline-flex;align-items:center;gap:6px"><input type="checkbox" name="otomatik_odak" value="1" {{ 'checked' if ayar.otomatik_odak else '' }}> Barkod giriş alanına otomatik odaklanılsın</label>
              <button class="btn btn-pri" type="submit">Ayarları Kaydet</button>
            </div>
          </form>

          <div style="display:flex;flex-direction:column;gap:16px">
            <form class="card" method="post">
              <input type="hidden" name="action" value="change_password">
              <h3 style="margin:0 0 12px">Panel Şifresi Değiştir</h3>
              {% if request.args.get('pw_saved') %}
                <div class="pill pill-ok" style="margin-bottom:10px">Panel şifresi güncellendi.</div>
              {% elif request.args.get('pw_err') == 'wrong' %}
                <div class="pill pill-err" style="margin-bottom:10px">Mevcut şifre hatalı.</div>
              {% elif request.args.get('pw_err') == 'mismatch' %}
                <div class="pill pill-err" style="margin-bottom:10px">Yeni şifreler eşleşmiyor.</div>
              {% elif request.args.get('pw_err') == 'short' %}
                <div class="pill pill-err" style="margin-bottom:10px">Yeni şifre en az 4 karakter olmalı.</div>
              {% endif %}
              <div style="display:grid;gap:10px">
                <input type="password" name="current_password" placeholder="Mevcut şifre" required>
                <input type="password" name="new_password" placeholder="Yeni şifre" required>
                <input type="password" name="confirm_password" placeholder="Yeni şifre (tekrar)" required>
                <button class="btn btn-pri" type="submit">Şifreyi Güncelle</button>
              </div>
            </form>

            <div class="card">
              <h3 style="margin:0 0 8px">A4 Test Barkod Sayfası</h3>
              <p style="font-size:13px;color:var(--muted)">Mevcut ürünlerin barkodlarını tek sayfada yazdırıp kamera/HID test edin.</p>
              <button class="btn" type="button" onclick="window.print()">A4 Test Sayfasını Aç / Yazdır</button>
            </div>
          </div>
        </div>
      {% endif %}

      <div class="modal-backdrop" id="exportModal">
        <div class="modal">
          <div class="top-bar"><h3 style="margin:0">Ürün Dışa Aktarma Merkezi</h3><button class="btn" type="button" onclick="closeExportModal()">✕</button></div>
          <div style="font-size:12px;color:var(--muted);margin-bottom:6px">1. DOSYA FORMATI</div>
          <div style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap">
            <button class="btn btn-pri" type="button" data-fmt="xlsx" onclick="pickFmt(this)">Excel (.xlsx / CSV)</button>
            <button class="btn" type="button" data-fmt="xml" onclick="pickFmt(this)">XML (.xml)</button>
            <button class="btn" type="button" data-fmt="pdf" onclick="pickFmt(this)">PDF (.pdf)</button>
            <button class="btn" type="button" data-fmt="csv" onclick="pickFmt(this)">CSV (.csv)</button>
          </div>
          <div style="font-size:12px;color:var(--muted);margin-bottom:6px">2. DIŞA AKTARMA KAPSAMI</div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px;margin-bottom:14px">
            <label class="btn"><input type="radio" name="expScope" value="all"> Tüm ürünleri dışa aktar</label>
            <label class="btn"><input type="radio" name="expScope" value="selected" checked> Seçili ürünler (<span id="expSelCount">0</span>)</label>
            <label class="btn"><input type="radio" name="expScope" value="filtered"> Filtrelenen ürünler</label>
            <label class="btn"><input type="radio" name="expScope" value="low_stock"> Kritik stok seviyesindeki ürünler</label>
          </div>
          <div style="font-size:12px;color:var(--muted);margin-bottom:6px">3. DIŞA AKTARILACAK SÜTUNLAR</div>
          <div class="col-grid">
            <label><input type="checkbox" class="exp-col" value="urun_adi" checked> Ürün Adı</label>
            <label><input type="checkbox" class="exp-col" value="stok_kodu" checked> Ürün Kodu</label>
            <label><input type="checkbox" class="exp-col" value="barkod" checked> Barkod Numarası</label>
            <label><input type="checkbox" class="exp-col" value="kategori" checked> Kategori</label>
            <label><input type="checkbox" class="exp-col" value="birim" checked> Birim</label>
            <label><input type="checkbox" class="exp-col" value="stok_adedi" checked> Mevcut Stok</label>
            <label><input type="checkbox" class="exp-col" value="min_stok" checked> Minimum Stok</label>
            <label><input type="checkbox" class="exp-col" value="alis_fiyati" checked> Alış Fiyatı</label>
            <label><input type="checkbox" class="exp-col" value="liste_fiyati" checked> Satış Fiyatı</label>
            <label><input type="checkbox" class="exp-col" value="aktif" checked> Ürün Durumu</label>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap">
            <button class="btn" type="button" onclick="closeExportModal()">Vazgeç</button>
            <button class="btn btn-pri" type="button" onclick="runExport()">İndir / Oluştur</button>
          </div>
        </div>
      </div>

      <div class="modal-backdrop" id="addProdModal">
        <form class="modal" method="post">
          <input type="hidden" name="action" value="add_product">
          <div class="top-bar"><h3 style="margin:0">Yeni Ürün Ekle</h3><button class="btn" type="button" onclick="document.getElementById('addProdModal').classList.remove('open')">✕</button></div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px">
            <input name="stok_kodu" placeholder="Ürün Kodu (örn: DZG-101)" required>
            <input name="barkod" placeholder="Barkod (boşsa kod kullanılır)">
            <input name="urun_adi" placeholder="Ürün Adı" required style="grid-column:1/-1">
            <input name="kategori" placeholder="Kategori" value="Genel">
            <input name="birim" placeholder="Birim" value="Adet">
            <input name="alis_fiyati" type="number" step="0.01" placeholder="Alış Fiyatı">
            <input name="liste_fiyati" type="number" step="0.01" placeholder="Satış Fiyatı">
            <input name="stok_adedi" type="number" placeholder="Mevcut Stok" value="0">
            <input name="min_stok" type="number" placeholder="Min. Stok" value="10">
          </div>
          <div style="margin-top:14px;text-align:right"><button class="btn btn-pri" type="submit">Kaydet</button></div>
        </form>
      </div>

      <div class="modal-backdrop" id="camModal">
        <div class="modal" style="max-width:460px">
          <div class="top-bar"><h3 style="margin:0">Arka Kamera Barkod Okuyucu</h3><button class="btn" type="button" onclick="closeCam()">Kapat</button></div>
          <video id="camVideo" autoplay playsinline muted style="width:100%;border-radius:10px;background:#000"></video>
          <div id="camStatus" style="font-size:12px;color:var(--muted);margin-top:8px">Kamera başlatılıyor...</div>
        </div>
      </div>
    </main>

    <script>
    (function(){
      const PREFIX = {{ prefix | tojson }};
      let expFormat = "xlsx";
      let cart = [];
      let payType = "Nakit";
      let camStream = null, camTimer = null, camTargetId = null, zxingReader = null;

      function fmtTry(v){ return Number(v || 0).toFixed(2).replace('.', ','); }

      window.toggleSidebar = function(){
        const aside = document.getElementById('sideDrawer');
        const backdrop = document.getElementById('sideBackdrop');
        if(window.innerWidth >= 981){
          document.body.classList.toggle('side-open');
        } else {
          const open = !aside.classList.contains('open');
          aside.classList.toggle('open', open);
          if(backdrop) backdrop.classList.toggle('open', open);
        }
      };
      window.closeSidebar = function(){
        const aside = document.getElementById('sideDrawer');
        const backdrop = document.getElementById('sideBackdrop');
        if(aside) aside.classList.remove('open');
        if(backdrop) backdrop.classList.remove('open');
      };

      window.getSelectedIds = function(){ return [...document.querySelectorAll('.row-chk:checked')].map(c=>Number(c.value)); };
      window.updateSelCount = function(){ const el=document.getElementById('selCount'); if(el) el.textContent = window.getSelectedIds().length; };
      window.toggleAll = function(el){ document.querySelectorAll('.row-chk').forEach(c=>c.checked=el.checked); window.updateSelCount(); };
      window.clearSelection = function(){ document.querySelectorAll('.row-chk,#chkAll').forEach(c=>c.checked=false); window.updateSelCount(); };

      window.printSelected = function(){
        const ids = window.getSelectedIds();
        const url = new URL(window.location.origin + PREFIX);
        url.searchParams.set('tab','products');
        url.searchParams.set('print_mode','1');
        if(ids.length) url.searchParams.set('ids', ids.join(','));
        window.location.href = url.toString();
      };

      window.openExportModal = function(scope){
        const n = window.getSelectedIds().length;
        const el = document.getElementById('expSelCount');
        if(el) el.textContent = n;
        if(scope){ const r = document.querySelector(`input[name="expScope"][value="${scope}"]`); if(r) r.checked = true; }
        document.getElementById('exportModal').classList.add('open');
      };
      window.closeExportModal = function(){ document.getElementById('exportModal').classList.remove('open'); };
      window.pickFmt = function(btn){
        expFormat = btn.dataset.fmt;
        document.querySelectorAll('#exportModal [data-fmt]').forEach(b=>b.classList.remove('btn-pri'));
        btn.classList.add('btn-pri');
      };
      window.runExport = async function(){
        if(expFormat === 'pdf'){ window.closeExportModal(); window.print(); return; }
        const scope = document.querySelector('input[name="expScope"]:checked')?.value || 'selected';
        const columns = [...document.querySelectorAll('.exp-col:checked')].map(c=>c.value);
        const res = await fetch(`${PREFIX}/api/export`, {
          method:'POST', headers:{'Content-Type':'application/json'},
          body: JSON.stringify({format: expFormat, scope, ids: window.getSelectedIds(), columns})
        });
        const blob = await res.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = expFormat === 'xml' ? 'urunler.xml' : 'urunler.csv';
        a.click();
        window.closeExportModal();
      };

      window.doLookup = async function(){
        const inp = document.getElementById('scanInput');
        const kod = (inp && inp.value || '').trim();
        if(!kod) return;
        const r = await fetch(`${PREFIX}/api/lookup?kod=${encodeURIComponent(kod)}&record=1`);
        const d = await r.json();
        if(!d.found){ alert('Tanımsız Barkod: ' + kod); return; }
        document.getElementById('lookupCard').style.display = 'block';
        document.getElementById('lkName').textContent = d.urun.urun_adi;
        document.getElementById('lkCode').textContent = d.urun.stok_kodu;
        document.getElementById('lkBarcode').textContent = d.urun.barkod;
        document.getElementById('lkStock').textContent = `${d.urun.stok_adedi} ${d.urun.birim}`;
        document.getElementById('lkBuy').textContent = `${Number(d.urun.alis_fiyati).toFixed(2)} ₺`;
        document.getElementById('lkSell').textContent = `${Number(d.urun.liste_fiyati).toFixed(2)} ₺`;
        if(d.son_hareket) document.getElementById('lkMove').textContent = `Son Stok Hareketi: ${d.son_hareket.hareket_tipi} — ${d.son_hareket.miktar} (${d.son_hareket.kullanici})`;
        setTimeout(()=>location.reload(), 600);
      };

      window.syncGenProd = function(){
        const sel = document.getElementById('genProd');
        if(sel && sel.value){ document.getElementById('genCode').value = sel.value; window.renderLabels(); }
      };
      window.autoGenBarcode = function(){
        document.getElementById('genCode').value = 'SP-' + Math.random().toString(16).slice(2,8).toUpperCase();
        window.renderLabels();
      };
      window.setLabelCount = function(n){ document.getElementById('genCount').value = n; window.renderLabels(); };
      window.renderLabels = function(){
        const grid = document.getElementById('labelGrid');
        const live = document.getElementById('liveLabel');
        if(!grid || !live) return;
        const sel = document.getElementById('genProd');
        const opt = sel?.selectedOptions?.[0];
        const name = opt?.dataset?.name || 'Ürün';
        const price = opt?.dataset?.price || '0.00';
        const code = (document.getElementById('genCode').value || 'SP-000000').trim();
        const std = (document.getElementById('genStd')?.value || 'CODE128').toUpperCase();
        const count = Math.min(48, Math.max(1, Number(document.getElementById('genCount').value || 1)));
        const showName = document.getElementById('chkShowName').checked;
        const showPrice = document.getElementById('chkShowPrice').checked;
        const fmt = std === 'EAN13' ? 'EAN13' : 'CODE128';
        const cardHtml = `<div class="label-preview">
          ${showName ? `<div style="font-weight:700;font-size:13px">${name}</div>` : ''}
          <svg class="bc-svg" style="max-width:100%;height:auto;margin:6px auto;display:block"></svg>
          ${showPrice ? `<div style="font-weight:800;margin-top:2px">${price} ₺</div>` : ''}
        </div>`;
        live.innerHTML = cardHtml;
        grid.innerHTML = cardHtml.repeat(count);

        if(typeof JsBarcode !== 'undefined'){
          document.querySelectorAll('.bc-svg').forEach(svg => {
            try {
              JsBarcode(svg, code, {
                format: fmt,
                lineColor: '#000000',
                width: 2,
                height: 48,
                displayValue: true,
                fontSize: 12,
                margin: 4
              });
            } catch (_) {
              try {
                JsBarcode(svg, code, {
                  format: 'CODE128',
                  lineColor: '#000000',
                  width: 2,
                  height: 48,
                  displayValue: true,
                  fontSize: 12,
                  margin: 4
                });
              } catch (__){}
            }
          });
        }
      };

      window.submitMove = async function(yon){
        const kod = document.getElementById('mvCode').value.trim();
        const miktar = Number(document.getElementById('mvQty').value || 1);
        const aciklama = document.getElementById('mvNote').value.trim();
        const r = await fetch(`${PREFIX}/api/stok-hareket`, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({yon,kod,miktar,aciklama})});
        const text = await r.text();
        let d = null;
        try { d = JSON.parse(text); } catch(_) {
          document.getElementById('mvMsg').textContent = `Sunucu hatası (${r.status})`;
          return;
        }
        document.getElementById('mvMsg').textContent = d.ok ? `Tamamlandı (${d.islem_no}): ${d.urun_adi} — ${d.onceki_stok} → ${d.sonraki_stok}` : d.mesaj;
        if(d.ok) setTimeout(()=>location.reload(), 600);
      };

      window.setPay = function(t){
        payType = t;
        document.getElementById('payCash').classList.toggle('btn-pri', t==='Nakit');
        document.getElementById('payCard').classList.toggle('btn-pri', t!=='Nakit');
      };
      window.removeCartItem = function(i){ cart.splice(i,1); window.renderCart(); };
      window.renderCart = function(){
        const body = document.getElementById('cartBody'); if(!body) return;
        let qty = 0, total = 0;
        body.innerHTML = cart.map((item,i)=>{
          const line = item.birim_fiyat * item.miktar; qty += item.miktar; total += line;
          return `<tr><td>${item.urun_adi}</td><td>${fmtTry(item.birim_fiyat)} ₺</td><td>${item.miktar}</td><td>${fmtTry(line)} ₺</td><td><button class="btn" type="button" onclick="removeCartItem(${i})">✕</button></td></tr>`;
        }).join('') || '<tr><td colspan="5" style="text-align:center;color:#64748b">Sepet boş.</td></tr>';
        document.getElementById('cartCount').textContent = cart.length;
        document.getElementById('cartQty').textContent = qty;
        document.getElementById('cartTotal').textContent = fmtTry(total);
      };
      window.addSaleItem = async function(){
        const inp = document.getElementById('saleInput');
        const kod = (inp && inp.value || '').trim(); if(!kod) return;
        const r = await fetch(`${PREFIX}/api/lookup?kod=${encodeURIComponent(kod)}`);
        const d = await r.json(); if(!d.found){ alert('Ürün bulunamadı'); return; }
        const ex = cart.find(x=>x.barkod===d.urun.barkod);
        if(ex) ex.miktar += 1;
        else cart.push({barkod:d.urun.barkod, urun_adi:d.urun.urun_adi, birim_fiyat:Number(d.urun.liste_fiyati||0), miktar:1});
        inp.value = '';
        window.renderCart();
      };
      window.completeSale = async function(){
        if(!cart.length) return alert('Sepet boş.');
        const r = await fetch(`${PREFIX}/api/satis-tamamla`, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({odeme_turu:payType, notlar:document.getElementById('saleNote').value, kalemler:cart})});
        const text = await r.text();
        let d = null;
        try { d = JSON.parse(text); } catch(_) { return alert(`Sunucu hatası (${r.status}): ` + text.slice(0,200)); }
        if(!d.ok) return alert(d.mesaj);
        window.location.href = `${PREFIX}/sales/${d.fis_id}/receipt`;
      };

      window.startCount = async function(){
        const r = await fetch(`${PREFIX}/api/sayim/baslat`, {
          method:'POST',
          headers:{'Content-Type':'application/json'},
          body:JSON.stringify({aciklama:document.getElementById('cntDesc').value})
        });
        const text = await r.text();
        let d = null;
        try { d = JSON.parse(text); } catch(_) {
          return alert(`Sunucu hatası (${r.status}): ` + text.slice(0,200));
        }
        if(!r.ok || !d.ok) return alert(d.mesaj || 'Sayım başlatılamadı.');
        window.location.href = `${PREFIX}?tab=counts&sayim_id=${d.id}`;
      };
      window.addCountItem = async function(sid){
        const kod = document.getElementById('cntInput').value.trim(); if(!kod) return;
        const r = await fetch(`${PREFIX}/api/sayim/${sid}/okut`, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({kod,adet:1})});
        const text = await r.text();
        let d = null;
        try { d = JSON.parse(text); } catch(_) { return alert(`Sunucu hatası (${r.status}): ` + text.slice(0,200)); }
        if(!d.ok) return alert(d.mesaj);
        location.reload();
      };
      window.updateCountQty = async function(sid,kid,val){ await fetch(`${PREFIX}/api/sayim/${sid}/kalem/${kid}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sayilan_stok:Number(val)})}); location.reload(); };
      window.deleteCountItem = async function(sid,kid){ await fetch(`${PREFIX}/api/sayim/${sid}/kalem/${kid}`,{method:'DELETE'}); location.reload(); };
      window.finishCount = async function(sid){
        const r = await fetch(`${PREFIX}/api/sayim/${sid}/tamamla`, {method:'POST'});
        const text = await r.text();
        let d = null;
        try { d = JSON.parse(text); } catch(_) { return alert(`Sunucu hatası (${r.status}): ` + text.slice(0,200)); }
        if(!d.ok) return alert(d.mesaj);
        alert(`Sayım tamamlandı. Fark sayısı: ${d.fark_sayisi}`);
        window.location.href = `${PREFIX}?tab=counts`;
      };

      window.toggleQueueAll = function(el){ document.querySelectorAll('.q-chk').forEach(c=>c.checked=el.checked); };
      window.transferQueue = async function(all, explicitIds){
        const ids = explicitIds || [...document.querySelectorAll('.q-chk:checked')].map(c=>Number(c.value));
        const r = await fetch(`${PREFIX}/api/logo-queue/transfer`, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({all, ids})});
        const d = await r.json(); if(!d.ok) return alert(d.mesaj);
        location.reload();
      };
      window.retryQueue = async function(ids){
        const r = await fetch(`${PREFIX}/api/logo-queue/retry`, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ids})});
        const d = await r.json(); if(!d.ok) return alert(d.mesaj);
        location.reload();
      };

      window.exportHistoryCsv = function(){
        const rows = [...document.querySelectorAll('table tr')].map(tr=>[...tr.children].map(td=>`"${td.innerText.replace(/"/g,'""')}"`).join(';'));
        const csvText = '\ufeff' + rows.join(String.fromCharCode(10));
        const blob = new Blob([csvText], {type:'text/csv;charset=utf-8;'});
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'islem_gecmisi.csv'; a.click();
      };

      function handleScannedCode(rawCode){
        const val = (rawCode || '').trim();
        if(!val) return;
        const inp = document.getElementById(camTargetId);
        if(inp) inp.value = val;
        window.closeCam();
        if(camTargetId === 'scanInput' && typeof window.doLookup === 'function') window.doLookup();
        else if(camTargetId === 'saleInput' && typeof window.addSaleItem === 'function') window.addSaleItem();
      }

      window.openCam = async function(targetId){
        camTargetId = targetId;
        document.getElementById('camModal').classList.add('open');
        const video = document.getElementById('camVideo');
        const status = document.getElementById('camStatus');
        try{
          camStream = await navigator.mediaDevices.getUserMedia({
            video:{facingMode:{ideal:'environment'}, width:{ideal:1280}, height:{ideal:720}}
          });
          video.srcObject = camStream;
          await video.play();

          const hasDetector = 'BarcodeDetector' in window;
          if(hasDetector){
            const detector = new BarcodeDetector({formats:['code_128','ean_13','ean_8','qr_code','code_39','upc_a','upc_e']});
            status.textContent = 'Arka kamera aktif (BarcodeDetector), barkod aranıyor...';
            camTimer = setInterval(async()=>{
              try{
                const codes = await detector.detect(video);
                if(codes.length && codes[0].rawValue) handleScannedCode(codes[0].rawValue);
              }catch(_){}
            }, 250);
          } else if(typeof ZXing !== 'undefined'){
            status.textContent = 'Arka kamera aktif (ZXing), barkod aranıyor...';
            zxingReader = new ZXing.BrowserMultiFormatReader();
            zxingReader.decodeFromVideoElementContinuously(video, (result)=>{
              if(result && result.getText()) handleScannedCode(result.getText());
            });
          } else {
            status.textContent = 'Barkod motoru yüklenemedi, manuel okutun.';
          }
        }catch(e){
          status.textContent = 'Kamera açılamadı: ' + e.message;
        }
      };
      window.closeCam = function(){
        if(camTimer) clearInterval(camTimer);
        if(zxingReader){ try{ zxingReader.reset(); }catch(_){} zxingReader = null; }
        if(camStream) camStream.getTracks().forEach(t=>t.stop());
        camStream = null; camTimer = null;
        document.getElementById('camModal').classList.remove('open');
      };

      document.addEventListener('keydown', function(e){
        if(e.key === 'Escape'){
          window.closeSidebar();
          document.querySelectorAll('.modal-backdrop.open').forEach(m=>m.classList.remove('open'));
          window.closeCam();
        }
      });

      document.addEventListener('DOMContentLoaded', function(){
        if(window.innerWidth >= 981) document.body.classList.add('side-open');
        window.renderCart();
        window.renderLabels();
        const saleInp = document.getElementById('saleInput');
        if(saleInp){
          saleInp.addEventListener('keydown', function(e){
            if(e.key === 'Enter'){ e.preventDefault(); window.addSaleItem(); }
          });
        }
      });
    })();
    </script></body></html>
    """
    return render_template_string(
        template,
        prefix=PANEL_PREFIX,
        tab=tab,
        ayar=ayar,
        print_mode=print_mode,
        bugun_okutma=bugun_okutma,
        bugun_giris=bugun_giris,
        bugun_cikis=bugun_cikis,
        bugun_satis_adedi=bugun_satis_adedi,
        urunler=urunler,
        kategoriler=kategoriler,
        q=q,
        kat=kat,
        durum_f=durum_f,
        kritik_f=kritik_f,
        overview_islemler=overview_islemler,
        hareketler=hareketler,
        son_girisler=son_girisler,
        son_cikislar=son_cikislar,
        son_okutmalar=son_okutmalar,
        satis_fisleri=satis_fisleri,
        sayim_oturumlari=sayim_oturumlari,
        aktif_sayim=aktif_sayim,
        sayim_kalemleri=sayim_kalemleri,
        queue_durum=queue_durum,
        logo_kuyrugu=logo_kuyrugu,
    )


def init_barkod_panel(app):
    _ensure_schema()
    if "duzgunler_barkod_panel" not in app.blueprints:
        app.register_blueprint(barkod_panel_bp)
    q_bp = create_logo_queue_blueprint(get_pg_conn, _ensure_schema, url_prefix=f"{PANEL_PREFIX}/queue-api")
    if q_bp.name not in app.blueprints:
        app.register_blueprint(q_bp)
