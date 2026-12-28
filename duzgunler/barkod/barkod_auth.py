import os
from functools import wraps
from flask import Blueprint, jsonify, redirect, render_template_string, request, session, url_for
from werkzeug.security import check_password_hash, generate_password_hash

BARKOD_PANEL_PASSWORD_ENV = os.environ.get("BARKOD_PANEL_PASSWORD", "").strip()
BARKOD_PANEL_PASSWORD_HASH_ENV = os.environ.get("BARKOD_PANEL_PASSWORD_HASH", "").strip()
_ENV_FALLBACK_HASH = (
    generate_password_hash(BARKOD_PANEL_PASSWORD_ENV) if BARKOD_PANEL_PASSWORD_ENV else ""
)

barkod_auth_bp = Blueprint("duzgunler_barkod_auth", __name__)


def ensure_panel_settings_table(conn):
    with conn.cursor() as cur:
        cur.execute("""
            CREATE TABLE IF NOT EXISTS public.barkod_panel_ayarlar (
                id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
                password_hash TEXT,
                isletme_adi TEXT NOT NULL DEFAULT 'Düzgünler Barkod & Stok',
                telefon TEXT NOT NULL DEFAULT '',
                adres TEXT NOT NULL DEFAULT '',
                varsayilan_barkod TEXT NOT NULL DEFAULT 'CODE128',
                varsayilan_etiket TEXT NOT NULL DEFAULT '50x30',
                ses_aktif BOOLEAN NOT NULL DEFAULT TRUE,
                titresim_aktif BOOLEAN NOT NULL DEFAULT TRUE,
                otomatik_odak BOOLEAN NOT NULL DEFAULT TRUE,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
        """)
        cur.execute("""
            INSERT INTO public.barkod_panel_ayarlar (id)
            VALUES (1)
            ON CONFLICT (id) DO NOTHING;
        """)


def get_panel_settings(get_pg_conn):
    defaults = {
        "password_hash": "",
        "isletme_adi": "Düzgünler Barkod & Stok",
        "telefon": "",
        "adres": "",
        "varsayilan_barkod": "CODE128",
        "varsayilan_etiket": "50x30",
        "ses_aktif": True,
        "titresim_aktif": True,
        "otomatik_odak": True,
    }
    conn = None
    try:
        conn = get_pg_conn()
        with conn:
            ensure_panel_settings_table(conn)
            with conn.cursor() as cur:
                cur.execute("""
                    SELECT password_hash, isletme_adi, telefon, adres,
                           varsayilan_barkod, varsayilan_etiket,
                           ses_aktif, titresim_aktif, otomatik_odak
                    FROM public.barkod_panel_ayarlar
                    WHERE id = 1
                """)
                row = cur.fetchone()
                if not row:
                    return defaults
                return {
                    "password_hash": row[0] or "",
                    "isletme_adi": row[1] or defaults["isletme_adi"],
                    "telefon": row[2] or "",
                    "adres": row[3] or "",
                    "varsayilan_barkod": row[4] or "CODE128",
                    "varsayilan_etiket": row[5] or "50x30",
                    "ses_aktif": bool(row[6]),
                    "titresim_aktif": bool(row[7]),
                    "otomatik_odak": bool(row[8]),
                }
    except Exception:
        return defaults
    finally:
        if conn:
            conn.close()


def verify_panel_password(password, get_pg_conn):
    if not password:
        return False
    settings = get_panel_settings(get_pg_conn)
    db_hash = (settings.get("password_hash") or "").strip()
    if db_hash:
        try:
            return check_password_hash(db_hash, password)
        except Exception:
            return False
    if BARKOD_PANEL_PASSWORD_HASH_ENV:
        try:
            return check_password_hash(BARKOD_PANEL_PASSWORD_HASH_ENV, password)
        except Exception:
            return False
    if _ENV_FALLBACK_HASH:
        return check_password_hash(_ENV_FALLBACK_HASH, password)
    return False


def update_panel_password_in_db(new_password, get_pg_conn):
    new_hash = generate_password_hash(new_password)
    conn = get_pg_conn()
    try:
        with conn:
            ensure_panel_settings_table(conn)
            with conn.cursor() as cur:
                cur.execute("""
                    UPDATE public.barkod_panel_ayarlar
                    SET password_hash = %s, updated_at = NOW()
                    WHERE id = 1
                """, (new_hash,))
    finally:
        conn.close()


def is_barkod_authed():
    return session.get("duzgunler_barkod_auth") is True


def barkod_auth_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if is_barkod_authed():
            return fn(*args, **kwargs)
        if "/api/" in request.path:
            return jsonify({"ok": False, "error": "Oturum gerekli"}), 401
        return redirect("/duzgunler/barkod-panel-giris")
    return wrapper


LOGIN_TEMPLATE = r"""<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Giriş</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    background: #0b1324; color: #f8fafc; font-family: "Segoe UI", Arial, sans-serif; padding: 20px;
  }
  .card {
    width: 100%; max-width: 360px; background: #0f172a; border: 1px solid #1e293b;
    border-radius: 16px; padding: 26px; box-shadow: 0 20px 50px rgba(0,0,0,.35);
  }
  h1 { margin: 0 0 18px; font-size: 18px; font-weight: 700; }
  input {
    width: 100%; padding: 12px 14px; border-radius: 10px; border: 1px solid #273549;
    background: #0b1324; color: #f8fafc; font-size: 14px; outline: none; margin-bottom: 12px;
  }
  input:focus { border-color: #2563eb; }
  button {
    width: 100%; padding: 12px; border: 0; border-radius: 10px;
    background: #2563eb; color: #fff; font-size: 14px; font-weight: 700; cursor: pointer;
  }
  .err {
    background: rgba(239,68,68,.14); border: 1px solid rgba(239,68,68,.4); color: #fca5a5;
    padding: 10px 12px; border-radius: 10px; font-size: 13px; margin-bottom: 12px;
  }
</style>
</head>
<body>
  <form class="card" method="post" autocomplete="off">
    <h1>Panel Girişi</h1>
    {% if error %}<div class="err">{{ error }}</div>{% endif %}
    <input type="password" name="password" placeholder="Şifre" required autofocus>
    <button type="submit">Giriş</button>
  </form>
</body>
</html>
"""


def register_barkod_auth_routes(app, get_pg_conn):
    @app.route("/duzgunler/barkod-panel-giris", methods=["GET", "POST"])
    def duzgunler_barkod_login():
        if request.method == "GET" and is_barkod_authed():
            return redirect("/duzgunler/barkod")
        error = ""
        if request.method == "POST":
            password = request.form.get("password") or ""
            if verify_panel_password(password, get_pg_conn):
                session["duzgunler_barkod_auth"] = True
                return redirect("/duzgunler/barkod")
            error = "Şifre hatalı."
        return render_template_string(LOGIN_TEMPLATE, error=error)

    @app.route("/duzgunler/barkod-cikis", methods=["POST", "GET"])
    def duzgunler_barkod_logout():
        session.pop("duzgunler_barkod_auth", None)
        return redirect("/duzgunler/barkod-panel-giris")
