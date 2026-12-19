from flask import Blueprint
from .app import bp as duzgunler_bp

try:
    from barkod.app import register_barkod_to_blueprint
    register_barkod_to_blueprint(duzgunler_bp)
except Exception:
    pass

__all__ = ["duzgunler_bp"]
