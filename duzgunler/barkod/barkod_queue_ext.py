from flask import jsonify, request
import psycopg2.extras

from .barkod_auth import barkod_auth_required


def register_barkod_queue_routes(bp, get_pg_conn, ensure_schema_fn):
    @bp.route("/api/logo-queue", methods=["GET"])
    @barkod_auth_required
    def api_logo_queue():
        status = (request.args.get("status") or "").strip().lower()
        conn = None
        try:
            conn = get_pg_conn()
            with conn:
                with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                    ensure_schema_fn(cur)
                    if status in ("bekliyor", "hata", "aktarildi"):
                        cur.execute("""
                            SELECT id, kaynak_tablo, kaynak_id, islem_tipi, durum,
                                   hata_mesaji, deneme_sayisi, olusturma_tarihi, aktarim_tarihi
                            FROM b2b_logo_kuyrugu
                            WHERE durum = %s
                            ORDER BY id DESC LIMIT 100
                        """, (status,))
                    else:
                        cur.execute("""
                            SELECT id, kaynak_tablo, kaynak_id, islem_tipi, durum,
                                   hata_mesaji, deneme_sayisi, olusturma_tarihi, aktarim_tarihi
                            FROM b2b_logo_kuyrugu
                            ORDER BY id DESC LIMIT 100
                        """)
                    rows = cur.fetchall()
                    for r in rows:
                        for k in ("olusturma_tarihi", "aktarim_tarihi"):
                            if r.get(k) is not None:
                                r[k] = str(r[k])[:19]
                    return jsonify({"ok": True, "rows": rows})
        except Exception as e:
            return jsonify({"ok": False, "error": str(e)}), 500
        finally:
            if conn:
                conn.close()

    @bp.route("/api/logo-queue/<int:queue_id>/retry", methods=["POST"])
    @barkod_auth_required
    def api_logo_queue_retry(queue_id):
        conn = None
        try:
            conn = get_pg_conn()
            with conn:
                with conn.cursor() as cur:
                    ensure_schema_fn(cur)
                    cur.execute("""
                        UPDATE b2b_logo_kuyrugu
                        SET durum = 'bekliyor', hata_mesaji = NULL
                        WHERE id = %s
                    """, (queue_id,))
                    if cur.rowcount == 0:
                        return jsonify({"ok": False, "error": "Kayıt bulunamadı"}), 404
            return jsonify({"ok": True, "id": queue_id})
        except Exception as e:
            return jsonify({"ok": False, "error": str(e)}), 500
        finally:
            if conn:
                conn.close()

    @bp.route("/api/counts", methods=["GET"])
    @barkod_auth_required
    def api_counts():
        conn = None
        try:
            conn = get_pg_conn()
            with conn:
                with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                    ensure_schema_fn(cur)
                    cur.execute("""
                        SELECT h.id, h.referans_no, h.miktar AS fark, h.aciklama, h.olusturma_tarihi,
                               u.stok_kodu, u.urun_adi, u.stok_adedi AS guncel_stok
                        FROM b2b_stok_hareketleri h
                        LEFT JOIN b2b_urunler u ON u.id = h.urun_id
                        WHERE h.hareket_tipi = 'SAYIM_FARK'
                        ORDER BY h.id DESC LIMIT 100
                    """)
                    rows = cur.fetchall()
                    for r in rows:
                        if r.get("olusturma_tarihi") is not None:
                            r["olusturma_tarihi"] = str(r["olusturma_tarihi"])[:19]
                    return jsonify({"ok": True, "rows": rows})
        except Exception as e:
            return jsonify({"ok": False, "error": str(e)}), 500
        finally:
            if conn:
                conn.close()
