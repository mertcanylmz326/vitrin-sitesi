import json
from datetime import datetime
from flask import Blueprint, jsonify, request


def _serialize_row(row: dict) -> dict:
    out = {}
    for k, v in row.items():
        if isinstance(v, datetime):
            out[k] = v.strftime("%d.%m.%Y %H:%M:%S")
        else:
            out[k] = v
    if isinstance(out.get("payload_json"), str):
        try:
            out["payload"] = json.loads(out["payload_json"])
        except Exception:
            out["payload"] = out["payload_json"]
    return out


def fetch_logo_queue(get_conn, ensure_schema=None, durum=None, limit=200):
    if ensure_schema:
        try:
            ensure_schema()
        except Exception:
            pass
    conn = get_conn()
    cur = conn.cursor()
    try:
        durum_clean = (durum or "").strip().lower()
        if durum_clean in {"bekliyor", "aktarildi", "hatali"}:
            cur.execute(
                """
                SELECT * FROM b2b_logo_kuyrugu
                WHERE LOWER(durum) = %s
                ORDER BY id DESC
                LIMIT %s
                """,
                (durum_clean, int(limit)),
            )
        else:
            cur.execute(
                """
                SELECT * FROM b2b_logo_kuyrugu
                ORDER BY id DESC
                LIMIT %s
                """,
                (int(limit),),
            )
        return [_serialize_row(dict(r)) for r in cur.fetchall()]
    finally:
        cur.close()
        conn.close()


def transfer_logo_queue_ids(get_conn, ensure_schema, ids, is_retry=False):
    if ensure_schema:
        try:
            ensure_schema()
        except Exception:
            pass
    clean_ids = []
    for x in (ids or []):
        try:
            iv = int(x)
            if iv > 0:
                clean_ids.append(iv)
        except (TypeError, ValueError):
            continue

    conn = get_conn()
    cur = conn.cursor()
    try:
        if clean_ids:
            if is_retry:
                cur.execute(
                    """
                    UPDATE b2b_logo_kuyrugu
                    SET durum = 'bekliyor',
                        hata_mesaji = NULL,
                        deneme_sayisi = COALESCE(deneme_sayisi, 0) + 1
                    WHERE id = ANY(%s)
                    RETURNING id, durum
                    """,
                    (clean_ids,),
                )
            else:
                cur.execute(
                    """
                    UPDATE b2b_logo_kuyrugu
                    SET durum = 'aktarildi',
                        hata_mesaji = NULL,
                        deneme_sayisi = COALESCE(deneme_sayisi, 0) + 1,
                        aktarim_tarihi = CURRENT_TIMESTAMP
                    WHERE id = ANY(%s)
                    RETURNING id, durum
                    """,
                    (clean_ids,),
                )
        else:
            cur.execute(
                """
                UPDATE b2b_logo_kuyrugu
                SET durum = 'aktarildi',
                    hata_mesaji = NULL,
                    deneme_sayisi = COALESCE(deneme_sayisi, 0) + 1,
                    aktarim_tarihi = CURRENT_TIMESTAMP
                WHERE LOWER(durum) = 'bekliyor'
                RETURNING id, durum
                """
            )
        updated = cur.fetchall()
        conn.commit()
        return [dict(r) for r in updated]
    except Exception:
        conn.rollback()
        raise
    finally:
        cur.close()
        conn.close()


def create_logo_queue_blueprint(get_conn, ensure_schema=None, url_prefix="/duzgunler/barkod/queue-api"):
    q_bp = Blueprint("duzgunler_barkod_queue_api", __name__, url_prefix=url_prefix)

    @q_bp.route("/logo-queue", methods=["GET"])
    def api_logo_queue_list():
        durum = request.args.get("durum", "")
        items = fetch_logo_queue(get_conn, ensure_schema, durum=durum)
        return jsonify({"ok": True, "items": items})

    @q_bp.route("/logo-queue/transfer", methods=["POST"])
    def api_logo_queue_transfer():
        data = request.get_json(silent=True) or {}
        ids = data.get("ids") or []
        transfer_all = bool(data.get("all"))
        if not transfer_all and not ids:
            return jsonify({"ok": False, "mesaj": "Aktarılacak kayıt seçilmedi."}), 400
        updated = transfer_logo_queue_ids(
            get_conn,
            ensure_schema,
            [] if transfer_all else ids,
            is_retry=False,
        )
        return jsonify({"ok": True, "updated_count": len(updated), "items": updated})

    @q_bp.route("/logo-queue/retry", methods=["POST"])
    def api_logo_queue_retry():
        data = request.get_json(silent=True) or {}
        ids = data.get("ids") or []
        if not ids:
            return jsonify({"ok": False, "mesaj": "Tekrar denenecek kayıt seçilmedi."}), 400
        updated = transfer_logo_queue_ids(get_conn, ensure_schema, ids, is_retry=True)
        return jsonify({"ok": True, "updated_count": len(updated), "items": updated})

    return q_bp


def register_barkod_queue_routes(bp, get_conn, ensure_schema=None):
    # Blueprint zaten kaydedildiyse üzerine route ekleme (AssertionError önlemi)
    if getattr(bp, "_dzg_queue_registered", False):
        return
    setattr(bp, "_dzg_queue_registered", True)

    @bp.route("/api/logo-queue", methods=["GET"])
    def _bp_logo_queue():
        items = fetch_logo_queue(get_conn, ensure_schema, durum=request.args.get("durum", ""))
        return jsonify({"ok": True, "items": items})
