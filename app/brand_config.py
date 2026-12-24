"""Per-brand configuration store and seeding (G2)."""

from __future__ import annotations

from typing import Any

from app.db import Database

DEFAULT_BRAND_CONFIGS: list[dict[str, Any]] = [
    {
        "brand": "Bewakoof",
        "tone": "youthful",
        "allowed_actions": ["reattempt", "address_update", "prepaid", "rto"],
        "languages": ["en", "hi", "hinglish", "ta"],
        "voice_fallback_enabled": True,
        "max_reattempt_days": 3,
        "ops_escalation_note": "Youth apparel D2C — casual Hinglish welcome.",
    },
    {
        "brand": "boAt",
        "tone": "youthful",
        "allowed_actions": ["reattempt", "address_update", "prepaid", "rto"],
        "languages": ["en", "hi", "hinglish", "ta"],
        "voice_fallback_enabled": True,
        "max_reattempt_days": 3,
        "ops_escalation_note": "Audio/wearables — encourage prepaid conversion on COD_NOT_READY.",
    },
    {
        "brand": "Mamaearth",
        "tone": "friendly",
        "allowed_actions": ["reattempt", "address_update", "prepaid", "rto"],
        "languages": ["en", "hi", "hinglish", "ta"],
        "voice_fallback_enabled": True,
        "max_reattempt_days": 3,
        "ops_escalation_note": "Personal care — warm and reassuring tone.",
    },
    {
        "brand": "Plum",
        "tone": "friendly",
        "allowed_actions": ["reattempt", "address_update", "prepaid", "rto"],
        "languages": ["en", "hi", "hinglish", "ta"],
        "voice_fallback_enabled": True,
        "max_reattempt_days": 3,
        "ops_escalation_note": "Skincare D2C — polite, empathetic tone.",
    },
    {
        "brand": "Snitch",
        "tone": "youthful",
        "allowed_actions": ["reattempt", "address_update", "prepaid", "rto"],
        "languages": ["en", "hi", "hinglish", "ta"],
        "voice_fallback_enabled": True,
        "max_reattempt_days": 3,
        "ops_escalation_note": "Menswear D2C — crisp, direct tone.",
    },
    {
        "brand": "Wakefit",
        "tone": "formal",
        "allowed_actions": ["reattempt", "address_update", "prepaid", "rto"],
        "languages": ["en", "hi", "hinglish", "ta"],
        "voice_fallback_enabled": True,
        "max_reattempt_days": 3,
        "ops_escalation_note": "Home & sleep — structured slot confirmation.",
    },
    {
        "brand": "Sugar Cosmetics",
        "tone": "friendly",
        "allowed_actions": ["reattempt", "address_update", "prepaid", "rto"],
        "languages": ["en", "hi", "hinglish", "ta"],
        "voice_fallback_enabled": True,
        "max_reattempt_days": 3,
        "ops_escalation_note": "Beauty D2C — friendly, fast resolution.",
    },
    {
        "brand": "Bombay Shaving Co",
        "tone": "formal",
        "allowed_actions": ["reattempt", "address_update", "prepaid", "rto"],
        "languages": ["en", "hi", "hinglish", "ta"],
        "voice_fallback_enabled": True,
        "max_reattempt_days": 3,
        "ops_escalation_note": "Grooming D2C — crisp professional tone.",
    },
    {
        "brand": "Lenskart Lite",
        "tone": "formal",
        "allowed_actions": ["reattempt", "address_update", "prepaid", "rto"],
        "languages": ["en", "hi", "hinglish", "ta"],
        "voice_fallback_enabled": True,
        "max_reattempt_days": 3,
        "ops_escalation_note": "Eyewear — verify address landmark carefully.",
    },
    {
        "brand": "The Souled Store",
        "tone": "youthful",
        "allowed_actions": ["reattempt", "address_update", "prepaid", "rto"],
        "languages": ["en", "hi", "hinglish", "ta"],
        "voice_fallback_enabled": True,
        "max_reattempt_days": 3,
        "ops_escalation_note": "Pop-culture apparel — friendly casual tone.",
    },
]


def seed_brand_configs(db: Database) -> None:
    """Ensure all known pilot brands have initial configurations in SQLite."""
    existing = {c["brand"] for c in db.list_brand_configs()}
    for cfg in DEFAULT_BRAND_CONFIGS:
        if cfg["brand"] not in existing:
            db.upsert_brand_config(cfg)


def get_effective_brand_config(db: Database, brand: str) -> dict[str, Any]:
    """Return configured brand settings or a sensible default."""
    cfg = db.get_brand_config(brand)
    if cfg is not None:
        return cfg
    return {
        "brand": brand,
        "tone": "friendly",
        "allowed_actions": ["reattempt", "address_update", "prepaid", "rto"],
        "languages": ["en", "hi", "hinglish", "ta"],
        "voice_fallback_enabled": True,
        "max_reattempt_days": 3,
        "ops_escalation_note": "",
    }
