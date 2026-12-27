
"""FastAPI application: Eval hooks, Ops Console APIs, WhatsApp chat backend, TMS webhooks/poller, and IVR voice fallback."""

from __future__ import annotations

from contextlib import asynccontextmanager
import asyncio
from datetime import date, datetime, timedelta, timezone
import hashlib
import hmac
import json
import logging
import os
from pathlib import Path
import re
import secrets
import statistics
import time
from typing import Any, Callable
import uuid

from fastapi import Body, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
import httpx
from pydantic import BaseModel, Field

from app.agent import ConversationOrchestrator
from app.brand_config import DEFAULT_BRAND_CONFIGS, get_effective_brand_config, seed_brand_configs
from app.catalog import CATALOG_BY_ID, list_catalog, list_categories
from app.config import Settings, get_ist_today, get_settings, now_utc_iso
from app.db import Database
from app.eval_harness import run_300_eval
from app.llm_client import PIISafeLLMClient
from app.local_tms import LocalTMSRegistry
from app.pii import configure_safe_logging, mask_pii
from app.poller import NDRPoller
from app.tms_client import PerKeyRateLimiter, TMSClient, TMSError
from app.voice import (
    build_fallback_ivr_wav,
    build_twiml_response,
    build_voice_script,
    prepare_safe_tts_text,
    trigger_outbound_voice_call,
)

logger = logging.getLogger(__name__)
STATIC_DIR = Path(__file__).resolve().parent / "static"
PILOT_NDRS_PATH = Path(__file__).resolve().parent.parent / "data" / "pilot_pack" / "ndr_events.jsonl"


# --- Pydantic Schemas ---


class EvalStartConversationRequest(BaseModel):
    awb: str = Field(..., min_length=1)
    tms_api_key: str = Field(..., min_length=1)
    tms_base_url: str | None = None


class EvalMessageRequest(BaseModel):
    text: str


class EvalMessageItem(BaseModel):
    text: str


class EvalStartConversationResponse(BaseModel):
    conversation_id: str
    messages: list[EvalMessageItem]


class EvalMessageResponse(BaseModel):
    messages: list[EvalMessageItem]


class CustomerTextRequest(BaseModel):
    text: str = Field(..., min_length=1)


class OpsActionRequest(BaseModel):
    action: str = Field(..., pattern="^(reattempt|address_update|prepaid|rto|opt_out)$")
    date: str | None = None
    slot: str | None = None
    line1: str | None = None
    landmark: str | None = None
    city: str | None = None
    pincode: str | None = None
    reason: str | None = None


class OpsInternalNoteRequest(BaseModel):
    note: str = Field(..., min_length=2, max_length=280)


class RemindPendingRequest(BaseModel):
    brand: str | None = Field(default=None, max_length=80)
    limit: int = Field(default=25, ge=1, le=100)


class BrandConfigUpdateRequest(BaseModel):
    tone: str = Field(..., pattern="^(friendly|formal|youthful)$")
    allowed_actions: list[str]
    languages: list[str]
    voice_fallback_enabled: bool = True
    max_reattempt_days: int = Field(default=3, ge=1, le=5)
    ops_escalation_note: str = ""


class SeedPilotRequest(BaseModel):
    limit: int = Field(default=18, ge=1, le=100)


class ResetDatabaseRequest(BaseModel):
    seed_pilot: bool = False
    reset_brands: bool = True
    preserve_demo_users: bool = True
    seed_limit: int = Field(default=18, ge=1, le=100)


class SandboxTenantRequest(BaseModel):
    name: str = Field(default="dellivery-ops-console", min_length=2)


class TMSConfigRequest(BaseModel):
    tms_api_key: str = Field(..., min_length=4, max_length=256)
    tms_base_url: str | None = Field(default=None, max_length=256)
    persist_to_env: bool = True
    verify: bool = True


class SandboxNDRRequest(BaseModel):
    reason_code: str = "CUSTOMER_NOT_REACHABLE"
    language: str | None = "en"
    customer_name: str = "Aarav Verma"
    tms_api_key: str | None = None


class PollRequest(BaseModel):
    tms_api_key: str | None = None
    max_pages: int = Field(default=2, ge=1, le=20)
    per_page: int = Field(default=50, ge=5, le=100)
    status: str = Field(default="open", pattern="^(open|closed)$")


class TMSAutoPollRequest(BaseModel):
    enabled: bool
    interval_seconds: int | None = Field(default=None, ge=10, le=300)
    persist_to_env: bool = False


class TMSClearConfigRequest(BaseModel):
    persist_to_env: bool = False


class TMSWebhookRegisterRequest(BaseModel):
    url: str = Field(..., min_length=7, max_length=256)
    tms_api_key: str | None = None


class TMSWebhookTestRequest(BaseModel):
    brand: str = Field(default="boAt", max_length=80)
    reason_code: str = "CUSTOMER_NOT_REACHABLE"
    language: str | None = "hinglish"
    customer_name: str = "Riya Sharma"


class VoiceGatherRequest(BaseModel):
    digits: str | None = None
    call_id: str | None = None


class CustomerTrackRequest(BaseModel):
    awb: str = Field(..., min_length=3, max_length=64)


class CustomerRescheduleRequest(BaseModel):
    date: str | None = None
    slot: str = Field(default="morning", pattern="^(morning|afternoon|evening)$")


class CustomerAddressRequest(BaseModel):
    address_line1: str = Field(..., min_length=5, max_length=240)
    landmark: str = Field(default="", max_length=120)
    pincode: str = Field(..., pattern="^\\d{6}$")


class CustomerCallChoiceRequest(BaseModel):
    digit: str = Field(..., pattern="^[123]$")


class CustomerCompletePaymentRequest(BaseModel):
    app: str = Field(default="gpay", pattern="^(gpay|phonepe|paytm|bhim|upi)$")
    vpa: str | None = Field(default=None, max_length=120)


class CustomerPreferencesRequest(BaseModel):
    leave_at_gate: bool = False
    call_before_arrival: bool = True
    no_doorbell: bool = False
    safe_drop_otp: bool = False
    drop_mode: str = Field(default="doorstep", pattern="^(doorstep|security_gate|hub_pickup)$")
    pickup_point: str = Field(default="", max_length=120)
    drop_spot: str = Field(default="", max_length=60)
    alternate_contact: str = Field(default="", max_length=80)
    delivery_note: str = Field(default="", max_length=160)


class CustomerLocationPinRequest(BaseModel):
    drop_spot: str = Field(..., min_length=2, max_length=60)
    landmark: str = Field(default="", max_length=120)
    latitude: float | None = Field(default=None, ge=-90.0, le=90.0)
    longitude: float | None = Field(default=None, ge=-180.0, le=180.0)


class CustomerFeedbackRequest(BaseModel):
    rating: int = Field(..., ge=1, le=5)
    tag: str = Field(default="", max_length=60)
    comment: str = Field(default="", max_length=240)


class CustomerCallbackRequest(BaseModel):
    reason: str = Field(default="Need help with delivery slot or address", max_length=140)


class CustomerPlaceOrderRequest(BaseModel):
    product_id: str = Field(..., min_length=3, max_length=64)
    quantity: int = Field(default=1, ge=1, le=5)
    payment_mode: str = Field(default="COD", pattern="^(COD|PREPAID)$")
    address_line1: str = Field(..., min_length=5, max_length=240)
    landmark: str = Field(default="", max_length=120)
    pincode: str = Field(..., pattern="^\\d{6}$")
    delivery_slot: str = Field(default="morning", pattern="^(morning|afternoon|evening)$")
    delivery_date: str | None = Field(default=None, max_length=20)
    delivery_note: str = Field(default="", max_length=160)
    language: str = Field(default="en", pattern="^(en|hinglish|hi|ta)$")
    save_address: bool = False
    address_label: str = Field(default="Home", max_length=30)


class CustomerCartItemInput(BaseModel):
    product_id: str = Field(..., min_length=3, max_length=64)
    quantity: int = Field(default=1, ge=1, le=5)


class CustomerCartOrderRequest(BaseModel):
    items: list[CustomerCartItemInput] = Field(..., min_length=1, max_length=12)
    payment_mode: str = Field(default="COD", pattern="^(COD|PREPAID)$")
    address_line1: str = Field(..., min_length=5, max_length=240)
    landmark: str = Field(default="", max_length=120)
    pincode: str = Field(..., pattern="^\\d{6}$")
    delivery_slot: str = Field(default="morning", pattern="^(morning|afternoon|evening)$")
    delivery_date: str | None = Field(default=None, max_length=20)
    delivery_note: str = Field(default="", max_length=160)
    language: str = Field(default="en", pattern="^(en|hinglish|hi|ta)$")
    save_address: bool = False
    address_label: str = Field(default="Home", max_length=30)


class CustomerProfileUpdateRequest(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=120)
    hub: str = Field(default="Bengaluru", min_length=2, max_length=80)
    preferred_language: str = Field(default="en", pattern="^(en|hinglish|hi|ta)$")
    sms_alerts: bool = True
    call_before_delivery: bool = True
    leave_at_gate: bool = False


class CustomerSaveAddressRequest(BaseModel):
    label: str = Field(default="Home", min_length=1, max_length=30)
    recipient_name: str = Field(default="", max_length=100)
    address_line1: str = Field(..., min_length=5, max_length=240)
    landmark: str = Field(default="", max_length=120)
    pincode: str = Field(..., pattern="^\\d{6}$")
    make_default: bool = True


class CustomerIssueReportRequest(BaseModel):
    issue_type: str = Field(..., pattern="^(damaged_box|missing_item|wrong_item|rider_behavior|other)$")
    note: str = Field(default="", max_length=240)


class CustomerNotificationToggleRequest(BaseModel):
    alerts_enabled: bool


class CustomerLanguageRequest(BaseModel):
    language: str = Field(..., pattern="^(en|hinglish|hi|ta)$")


class SignupRequest(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=120)
    email: str = Field(..., min_length=5, max_length=160)
    password: str = Field(..., min_length=8, max_length=128)
    hub: str = Field(default="Gurugram NDR Desk", max_length=80)
    role: str = Field(default="Ops Specialist", max_length=80)


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=160)
    password: str = Field(..., min_length=1, max_length=128)


class DemoLoginRequest(BaseModel):
    email: str = Field(default="fatima@dellivery.in")


class DeleteAccountRequest(BaseModel):
    password: str | None = None


class AIConfigRequest(BaseModel):
    api_key: str | None = None
    provider: str = Field(default="gemini", max_length=32)
    model: str = Field(default="gemini-3.5-flash-lite", max_length=80)
    tts_model: str = Field(default="gemini-3.8-flash-lite-tts", max_length=80)
    test: bool = False


class ClaimConversationRequest(BaseModel):
    assignee_email: str | None = Field(default=None, max_length=160)
    assignee_name: str | None = Field(default=None, max_length=120)
    release: bool = False


class VoiceSweepRequest(BaseModel):
    brand: str | None = None
    limit: int = Field(default=10, ge=1, le=50)


class OpsPolicyUpdateRequest(BaseModel):
    assumed_rto_cost_inr: int = Field(..., ge=100, le=500)


class OpsPriorityRequest(BaseModel):
    priority_level: str = Field(default="urgent", pattern="^(urgent|normal)$")
    reason: str = Field(default="Needs immediate desk verification", max_length=160)


class OpsClaimNextRequest(BaseModel):
    brand: str | None = None
    language: str | None = None


class OpsAutoDistributeRequest(BaseModel):
    brand: str | None = None
    limit: int = Field(default=12, ge=1, le=50)


class BrandPreviewMessageRequest(BaseModel):
    reason_code: str = Field(default="COD_NOT_READY", max_length=64)
    language: str = Field(default="hinglish", pattern="^(en|hinglish|hi|ta)$")
    tone: str | None = Field(default=None, pattern="^(friendly|youthful|formal)$")
    allowed_actions: list[str] | None = None
    voice_fallback_enabled: bool | None = None
    max_reattempt_days: int | None = Field(default=None, ge=1, le=7)


# --- Auth & Helpers ---

SESSION_COOKIE_NAME = "dellivery_session"


class RealtimeHub:
    """In-process pub/sub event hub broadcasting live workspace updates via Server-Sent Events."""

    def __init__(self) -> None:
        self._subscribers: set[asyncio.Queue[str]] = set()

    def subscribe(self) -> asyncio.Queue[str]:
        q: asyncio.Queue[str] = asyncio.Queue(maxsize=64)
        self._subscribers.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue[str]) -> None:
        self._subscribers.discard(q)

    def broadcast(self, event_type: str, payload: dict[str, Any] | None = None) -> None:
        if not self._subscribers:
            return
        msg = json.dumps({"type": event_type, "at": now_utc_iso(), **(payload or {})})
        for q in list(self._subscribers):
            if q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                q.put_nowait(msg)
            except asyncio.QueueFull:
                pass


def _resolve_role_profile(role: str | None) -> dict[str, Any]:
    r = (role or "").lower().strip()
    if "customer" in r or "shopper" in r:
        return {
            "role_key": "customer",
            "default_view": "view-whatsapp",
            "allowed_views": ["view-whatsapp", "view-eval"],
            "portal_label": "Shopper Self-Service",
            "portal_path": "/customer",
        }
    if "brand" in r:
        return {
            "role_key": "brand",
            "default_view": "view-brands",
            "allowed_views": ["view-brands", "view-overview", "view-whatsapp"],
            "portal_label": "Brand Partner Portal",
            "portal_path": "/",
        }
    if "head" in r or "exec" in r or "admin" in r:
        return {
            "role_key": "executive",
            "default_view": "view-overview",
            "allowed_views": ["view-overview", "view-inbox", "view-whatsapp", "view-brands", "view-eval"],
            "portal_label": "Executive Command",
            "portal_path": "/",
        }
    if "specialist" in r or r == "agent":
        return {
            "role_key": "agent",
            "default_view": "view-inbox",
            "allowed_views": ["view-inbox", "view-whatsapp", "view-eval"],
            "portal_label": "Care Agent Desk",
            "portal_path": "/",
        }
    return {
        "role_key": "lead",
        "default_view": "view-inbox",
        "allowed_views": ["view-inbox", "view-overview", "view-whatsapp", "view-brands", "view-eval"],
        "portal_label": "Desk Lead Console",
        "portal_path": "/",
    }


def _hash_password(password: str) -> str:
    salt = os.urandom(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 120_000)
    return f"pbkdf2_sha256${salt.hex()}${digest.hex()}"


def _verify_password(password: str, stored: str) -> bool:
    try:
        scheme, salt_hex, hash_hex = stored.split("$", 2)
        if scheme != "pbkdf2_sha256":
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
        computed = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 120_000)
        return hmac.compare_digest(computed, expected)
    except Exception:
        return False


def _resolve_entity_brand(user: dict[str, Any] | None) -> str | None:
    """Resolve the specific D2C brand owned by a Brand Partner entity."""
    if not user:
        return None
    profile = _resolve_role_profile(user.get("role"))
    if profile["role_key"] != "brand":
        return None
    candidates = [str(user.get("hub") or ""), str(user.get("full_name") or ""), str(user.get("role") or "")]
    known_brands = [str(cfg.get("brand") or "") for cfg in DEFAULT_BRAND_CONFIGS if cfg.get("brand")]
    for brand_name in known_brands:
        low_b = brand_name.lower()
        if any(low_b in c.lower() for c in candidates):
            return brand_name
    hub_val = (user.get("hub") or "").strip()
    return hub_val or "boAt"


def _sanitize_user(user: dict[str, Any]) -> dict[str, Any]:
    out = dict(user)
    out.pop("password_hash", None)
    out.update(_resolve_role_profile(out.get("role")))
    entity_brand = _resolve_entity_brand(out)
    if entity_brand:
        out["entity_brand"] = entity_brand
    return out


def _seed_default_users(db: Database) -> None:
    defaults = [
        ("USR-ANANYA", "Ananya Nair", "ananya@customer.dellivery.in", "Customer", "Bengaluru Whitefield"),
        ("USR-BOAT", "Neha Kapoor", "neha@boat.dellivery.in", "Brand Partner", "boAt"),
        ("USR-KARAN", "Karan Malhotra", "karan@dellivery.in", "Ops Specialist", "Mumbai Bhiwandi Hub"),
        ("USR-FATIMA", "Fatima Khan", "fatima@dellivery.in", "NDR Desk Lead", "Gurugram NDR Desk"),
        ("USR-RITU", "Ritu Malhotra", "ritu@dellivery.in", "Head of Last-Mile Ops", "Gurugram HQ"),
    ]
    for uid, name, email, role, hub in defaults:
        if db.get_user_by_email(email) is None:
            db.create_user(
                {
                    "id": uid,
                    "full_name": name,
                    "email": email,
                    "role": role,
                    "hub": hub,
                    "password_hash": _hash_password("Dellivery@2026"),
                }
            )


def _extract_session_token(request: Request) -> str:
    cookie_tok = request.cookies.get(SESSION_COOKIE_NAME)
    if cookie_tok:
        return cookie_tok
    auth = request.headers.get("Authorization", "")
    if auth.lower().startswith("bearer "):
        return auth.split(" ", 1)[1].strip()
    return ""


def _issue_session_response(db: Database, user: dict[str, Any], *, status_code: int = 200) -> JSONResponse:
    token = secrets.token_urlsafe(32)
    expires = (datetime.now(timezone.utc) + timedelta(days=7)).isoformat().replace("+00:00", "Z")
    db.create_session(token=token, user_id=user["id"], expires_at=expires)
    resp = JSONResponse({"user": _sanitize_user(user), "token": token}, status_code=status_code)
    resp.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        max_age=7 * 24 * 3600,
    )
    return resp


def _mask_phone_display(phone: str | None) -> str | None:
    if not phone:
        return None
    digits = "".join(ch for ch in phone if ch.isdigit())
    if len(digits) < 6:
        return "******"
    return f"{digits[:2]}XXXXXX{digits[-2:]}"


def _sanitize_conversation(conv: dict[str, Any], *, mask_for_brand: bool = False) -> dict[str, Any]:
    out = dict(conv)
    has_key = bool(out.pop("tms_api_key", None))
    out["has_tms_api_key"] = has_key
    raw_phone = out.pop("customer_phone", None)
    out["customer_phone_masked"] = _mask_phone_display(raw_phone)
    out["working_dates"] = _next_working_dates(get_ist_today(), count=5)
    if mask_for_brand:
        out["address_line1"] = f"{out.get('city') or 'Metro'} · PIN {out.get('pincode') or '******'}"
        out["customer_name"] = mask_pii(out.get("customer_name") or "Shopper", customer_name=out.get("customer_name"))
        if isinstance(out.get("draft"), dict):
            hidden_ops = {"internal_notes", "assigned_specialist", "priority_flag"}
            if any(k in out["draft"] for k in hidden_ops):
                out["draft"] = {k: v for k, v in out["draft"].items() if k not in hidden_ops}
    return out


_CUSTOMER_ISSUE_SUMMARIES = {
    "CUSTOMER_NOT_REACHABLE": "Our rider tried calling when they arrived, but couldn't connect.",
    "ADDRESS_ISSUE": "We need a clearer flat number, landmark, or PIN code before the rider heads out again.",
    "COD_NOT_READY": "Cash wasn't ready at the door. Pick a new delivery time or pay online now.",
    "CUSTOMER_REFUSED": "Delivery was declined at the door. Tell us if you want another try or want to cancel.",
    "FUTURE_DELIVERY_REQUESTED": "Delivery is planned for a chosen day. You can change your time slot below anytime.",
}

_SLOT_DISPLAY = {
    "morning": "Morning (9 AM – 1 PM)",
    "afternoon": "Afternoon (1 PM – 5 PM)",
    "evening": "Evening (5 PM – 9 PM)",
}


def _next_working_dates(base_date: date, count: int = 5) -> list[dict[str, str]]:
    """Return the next `count` non-Sunday working dates starting after `base_date`."""
    days: list[dict[str, str]] = []
    cursor = base_date + timedelta(days=1)
    while len(days) < count:
        if cursor.weekday() != 6:
            days.append(
                {
                    "date": cursor.isoformat(),
                    "label": cursor.strftime("%a, %d %b"),
                    "day_short": cursor.strftime("%a"),
                    "date_short": cursor.strftime("%d %b"),
                }
            )
        cursor += timedelta(days=1)
    return days


def _format_customer_date_label(date_str: str | None) -> str:
    if not date_str:
        return "Next working day"
    try:
        return date.fromisoformat(date_str).strftime("%a, %d %b")
    except ValueError:
        return date_str


_PIN_PREFIX_DIRECTORY: dict[str, tuple[str, str]] = {
    "110": ("New Delhi", "Okhla Express Hub"),
    "122": ("Gurugram", "CyberHub Express"),
    "201": ("Noida", "Sector 62 Hub"),
    "226": ("Lucknow", "Gomti Nagar Hub"),
    "302": ("Jaipur", "MI Road Hub"),
    "380": ("Ahmedabad", "SG Highway Hub"),
    "400": ("Mumbai", "Andheri West Hub"),
    "411": ("Pune", "Koregaon Park Hub"),
    "500": ("Hyderabad", "Hitec City Hub"),
    "560": ("Bengaluru", "Indiranagar Express Hub"),
    "600": ("Chennai", "T Nagar Express Hub"),
    "700": ("Kolkata", "Salt Lake Hub"),
}

_PIN_GEO_COORDS: dict[str, tuple[float, float]] = {
    "110": (28.5450, 77.2732),
    "122": (28.4950, 77.0895),
    "201": (28.6279, 77.3649),
    "226": (26.8467, 80.9462),
    "302": (26.9124, 75.7873),
    "380": (23.0225, 72.5714),
    "400": (19.1136, 72.8697),
    "411": (18.5362, 73.8940),
    "500": (17.4435, 78.3772),
    "560": (12.9716, 77.6412),
    "600": (13.0418, 80.2341),
    "700": (22.5867, 88.4171),
}

_HERO_RIDERS: tuple[tuple[str, str], ...] = (
    ("Vikram S.", "4.9"),
    ("Karthik R.", "4.8"),
    ("Sandeep M.", "4.9"),
    ("Arjun K.", "4.9"),
)


def _derive_deliverable_location(
    *,
    awb: str,
    city: str,
    pincode: str,
    address_line1: str,
    landmark: str,
    status_key: str,
    courier_partner: dict[str, str],
    preferences: dict[str, Any],
    hub_label: str,
) -> dict[str, Any]:
    from urllib.parse import quote_plus

    clean_pin = (pincode or "").strip()
    pin_prefix = clean_pin[:3]
    dir_entry = _PIN_PREFIX_DIRECTORY.get(pin_prefix)
    base_lat, base_lng = _PIN_GEO_COORDS.get(pin_prefix, (12.9716, 77.6412))
    digest = hashlib.sha256(f"{awb}:{clean_pin}".encode("utf-8")).hexdigest()
    off_lat = ((int(digest[:4], 16) % 36) - 18) * 0.0012
    off_lng = ((int(digest[4:8], 16) % 36) - 18) * 0.0012
    dest_lat = round(base_lat + off_lat, 4)
    dest_lng = round(base_lng + off_lng, 4)
    dist_km = round(1.8 + (int(digest[8:12], 16) % 48) / 10.0, 1)
    eta_mins = int(round(8 + dist_km * 4.2))
    valid_pin = clean_pin.isdigit() and len(clean_pin) == 6
    serviceable = valid_pin and not clean_pin.startswith("000") and clean_pin != "999999"

    dispatch_hub = (dir_entry[1] if dir_entry else hub_label) or f"{city or 'Metro'} Express Hub"
    zone_city = (city or (dir_entry[0] if dir_entry else "") or "Metro").strip()
    drop_mode = str(preferences.get("drop_mode") or "doorstep")
    drop_spot = str(preferences.get("drop_spot") or "").strip()
    if not drop_spot:
        if drop_mode == "hub_pickup" and preferences.get("pickup_point"):
            drop_spot = str(preferences["pickup_point"])
        elif drop_mode == "security_gate" or preferences.get("leave_at_gate"):
            drop_spot = "Main Security Gate"
        else:
            drop_spot = "Customer Doorstep"

    if status_key == "returned":
        stage_loc = f"Returning from {dispatch_hub} to Seller Warehouse"
        progress_pct = 18
    elif drop_mode == "hub_pickup" and status_key == "scheduled":
        stage_loc = f"Ready for self-pickup · {preferences.get('pickup_point') or dispatch_hub}"
        progress_pct = 92
    elif status_key == "scheduled":
        stage_loc = f"Staged at {dispatch_hub} · Assigned to {courier_partner.get('name', 'Express Rider')}"
        progress_pct = 82
    elif status_key == "confirming":
        stage_loc = f"Hold at {dispatch_hub} · Final slot confirmation pending"
        progress_pct = 58
    else:
        stage_loc = f"Held safely at {dispatch_hub} · Awaiting your drop instruction"
        progress_pct = 36

    query_parts = [p for p in (address_line1, landmark, zone_city, clean_pin) if p]
    maps_q = quote_plus(", ".join(query_parts) or zone_city)
    maps_url = f"https://www.google.com/maps/search/?api=1&query={maps_q}"
    if preferences.get("pinned_lat") is not None and preferences.get("pinned_lng") is not None:
        dest_lat = round(float(preferences["pinned_lat"]), 4)
        dest_lng = round(float(preferences["pinned_lng"]), 4)
        maps_url = f"https://www.google.com/maps/search/?api=1&query={dest_lat},{dest_lng}"

    return {
        "dispatch_hub": dispatch_hub,
        "zone_label": f"{zone_city} · PIN {clean_pin or '—'}",
        "city": zone_city,
        "pincode": clean_pin,
        "address_line1": address_line1,
        "landmark": landmark,
        "drop_mode": drop_mode,
        "drop_spot": drop_spot,
        "serviceable": serviceable,
        "serviceability_label": "Express Zone Active" if serviceable else "Verify Pincode Needed",
        "distance_km": dist_km,
        "eta_minutes": eta_mins,
        "hub_coords": {"lat": round(base_lat, 4), "lng": round(base_lng, 4)},
        "dest_coords": {"lat": dest_lat, "lng": dest_lng},
        "current_stage_location": stage_loc,
        "route_progress_pct": progress_pct,
        "maps_url": maps_url,
    }


def _derive_courier_and_pin(awb: str, city: str) -> tuple[str, dict[str, str], list[dict[str, str]]]:
    digest = hashlib.sha256((awb or "DLV").encode("utf-8")).hexdigest()
    pin = str(int(digest[:8], 16) % 9000 + 1000)
    rider_name, rider_rating = _HERO_RIDERS[int(digest[8:12], 16) % len(_HERO_RIDERS)]
    clean_city = city or "Local"
    rider = {
        "name": rider_name,
        "rating": rider_rating,
        "deliveries": "1,420+ verified drops",
        "vehicle": "EV Two-Wheeler · Express",
        "hub": f"{clean_city} Express Hub",
        "masked_phone": f"+91 98XXXXXX{int(digest[12:14], 16) % 90 + 10}",
    }
    hubs = [
        {
            "id": "metro_locker",
            "name": f"{clean_city} Metro Smart Locker",
            "distance": "450 m away · Open till 10 PM",
        },
        {
            "id": "kirana_drop",
            "name": f"{clean_city} Express Kirana Point",
            "distance": "700 m away · Zero hold fee",
        },
    ]
    return pin, rider, hubs


def _to_customer_parcel_dto(
    conv: dict[str, Any],
    messages: list[dict[str, Any]],
    voice_calls: list[dict[str, Any]],
    brand_cfg: dict[str, Any],
    *,
    today: date,
) -> dict[str, Any]:
    """Return strictly customer-necessary parcel data with zero ops/cost/key internals."""
    from app.catalog import PRODUCTS as _CAT_PRODUCTS

    _cat_by_sku = {str(p.get("sku") or "").upper(): p for p in _CAT_PRODUCTS}
    _cat_by_name = {str(p.get("name") or "").lower(): p for p in _CAT_PRODUCTS}
    raw_items = conv.get("items") or []
    clean_items: list[dict[str, Any]] = []
    for it in raw_items:
        item_name = str(it.get("name") or "Parcel Item")
        sku_str = str(it.get("sku") or "")
        cat_match = CATALOG_BY_ID.get(str(it.get("product_id") or "")) or _cat_by_sku.get(sku_str.upper()) or _cat_by_name.get(item_name.lower())
        entry: dict[str, Any] = {
            "name": item_name,
            "qty": int(it.get("qty") or 1),
        }
        if cat_match:
            entry["product_id"] = cat_match["id"]
            entry["image_url"] = cat_match["image_url"]
            entry["unit_price_inr"] = float(it.get("unit_price_inr") or cat_match["price_inr"])
        elif it.get("unit_price_inr") is not None:
            entry["unit_price_inr"] = float(it["unit_price_inr"])
        clean_items.append(entry)

    if len(clean_items) == 0:
        item_title = "Your Order"
    elif len(clean_items) <= 2:
        item_title = ", ".join(f"{it['name']} ×{it['qty']}" if it["qty"] > 1 else it["name"] for it in clean_items)
    else:
        item_title = f"{clean_items[0]['name']} + {len(clean_items) - 1} more items"

    pay_mode = conv.get("payment_mode") or "COD"
    is_paid = pay_mode == "PREPAID"
    upi_pending = pay_mode == "PREPAID_PENDING"
    pay_label = {
        "COD": "Pay Cash / UPI at Door",
        "PREPAID": "Paid Online",
        "PREPAID_PENDING": "Finish Online UPI Payment",
    }.get(pay_mode, "Pay Cash / UPI at Door")
    checkout_url = f"/pay/{conv['awb']}"
    brand_palette = {
        "boat": "#1C1C1C",
        "mamaearth": "#2E7D32",
        "plum": "#059669",
        "bombay shaving co": "#1E293B",
        "bewakoof": "#2563EB",
        "the souled store": "#B91C1C",
        "snitch": "#0F766E",
        "wakefit": "#6D28D9",
        "lenskart lite": "#0369A1",
        "sugar cosmetics": "#BE185D",
    }
    brand_color = brand_palette.get((conv.get("brand") or "").lower(), "#FC8019")

    status = conv.get("status") or "open"
    action = conv.get("outcome_action")
    if conv.get("opted_out") or status == "opted_out":
        status_key, status_label, progress_step = "unsubscribed", "Alerts Paused", 2
    elif status == "rto_confirmed" or action == "rto":
        status_key, status_label, progress_step = "returned", "Cancelled", 4
    elif status == "resolved":
        status_key, status_label, progress_step = "scheduled", "Scheduled", 4
    elif status == "awaiting_confirmation":
        status_key, status_label, progress_step = "confirming", "Confirm Your Choice", 3
    elif len(messages) > 0:
        status_key, status_label, progress_step = "action_needed", "Needs Your Action", 2
    else:
        status_key, status_label, progress_step = "action_needed", "Needs Your Action", 1

    payload = conv.get("outcome_payload") or {}
    scheduled_summary: str | None = None
    if status == "resolved" and action == "reattempt":
        d_lbl = _format_customer_date_label(payload.get("date"))
        slot_lbl = _SLOT_DISPLAY.get(str(payload.get("slot") or "morning"), "Morning (9 AM – 1 PM)")
        scheduled_summary = f"{d_lbl} · {slot_lbl}"
    elif status == "resolved" and action == "address_update":
        scheduled_summary = f"Updated address confirmed for pincode {conv.get('pincode') or ''}".strip()
    elif status == "resolved" and action == "prepaid":
        scheduled_summary = "Switched to online UPI payment"

    city = (conv.get("city") or "").strip()
    pin = (conv.get("pincode") or "").strip()
    line1 = (conv.get("address_line1") or "").strip()
    addr_parts = [p for p in (line1, f"{city} {pin}".strip()) if p]

    clean_messages = [
        {
            "id": m.get("id"),
            "role": "shopper" if m.get("sender") == "customer" else "support",
            "sender_label": "You"
            if m.get("sender") == "customer"
            else ("Automated Call" if m.get("sender") == "voice" else "Dellivery Care"),
            "text": m.get("text") or "",
            "language": m.get("language") or "en",
            "created_at": m.get("created_at"),
        }
        for m in messages
    ]

    latest_call = voice_calls[0] if voice_calls else None
    voice_info = None
    if latest_call:
        voice_info = {
            "id": latest_call["id"],
            "status_label": "Option selected" if latest_call.get("status") == "completed" else "Ready to listen",
            "audio_url": f"/api/voice/audio/{conv['id']}?call_id={latest_call['id']}",
            "choice_digit": latest_call.get("dtmf_choice"),
        }

    milestones = [
        {
            "title": "Previous delivery couldn't be completed",
            "detail": _CUSTOMER_ISSUE_SUMMARIES.get(
                conv.get("reason_code") or "",
                "Our team needed quick details before sending your rider out again.",
            ),
            "done": True,
        },
        {
            "title": "Delivery help is open",
            "detail": "Pick a new delivery time, pay online via UPI, or fix your address here.",
            "done": len(messages) > 0,
        },
    ]
    if scheduled_summary:
        milestones.append({"title": "New delivery confirmed", "detail": scheduled_summary, "done": True})
    elif status == "rto_confirmed":
        milestones.append({"title": "Order cancelled", "detail": "This order is returning to the store.", "done": True})
    else:
        milestones.append({"title": "Ready for next delivery", "detail": "Waiting for your choice below", "done": False})

    draft = conv.get("draft") or {}
    raw_prefs = draft.get("delivery_preferences") or {}
    preferences = {
        "leave_at_gate": bool(raw_prefs.get("leave_at_gate", False)),
        "call_before_arrival": bool(raw_prefs.get("call_before_arrival", True)),
        "no_doorbell": bool(raw_prefs.get("no_doorbell", False)),
        "safe_drop_otp": bool(raw_prefs.get("safe_drop_otp", False)),
        "drop_mode": str(raw_prefs.get("drop_mode") or "doorstep"),
        "pickup_point": str(raw_prefs.get("pickup_point") or ""),
        "drop_spot": str(raw_prefs.get("drop_spot") or ""),
        "pinned_lat": raw_prefs.get("pinned_lat"),
        "pinned_lng": raw_prefs.get("pinned_lng"),
        "alternate_contact": str(raw_prefs.get("alternate_contact") or ""),
        "delivery_note": str(raw_prefs.get("delivery_note") or ""),
    }
    safe_drop_pin, courier_partner, pickup_hubs = _derive_courier_and_pin(conv["awb"], city)
    hub_lbl = f"{city} Express Hub" if city else "Dellivery Express Hub"
    location_info = _derive_deliverable_location(
        awb=conv["awb"],
        city=city,
        pincode=pin,
        address_line1=line1,
        landmark=str(draft.get("landmark") or ""),
        status_key=status_key,
        courier_partner=courier_partner,
        preferences=preferences,
        hub_label=hub_lbl,
    )
    raw_fb = draft.get("customer_feedback")
    customer_feedback = dict(raw_fb) if isinstance(raw_fb, dict) else None
    callback_requested = bool(draft.get("callback_requested", False) or conv.get("handed_to_ops", False))
    receipt = None
    if is_paid:
        saved_receipt = draft.get("payment_receipt") or {}
        app_map = {"gpay": "Google Pay", "phonepe": "PhonePe", "paytm": "Paytm", "bhim": "BHIM UPI", "upi": "UPI"}
        raw_app = str(saved_receipt.get("app") or payload.get("app") or "upi")
        receipt = {
            "txn_id": saved_receipt.get("txn_id") or payload.get("txn_id") or f"PREPAID-{conv['awb']}",
            "app_label": saved_receipt.get("app_label") or app_map.get(raw_app, "UPI Online"),
            "paid_at": saved_receipt.get("paid_at") or payload.get("paid_at") or conv.get("resolved_at") or conv.get("updated_at"),
            "amount_inr": saved_receipt.get("amount_inr") or round(float(conv.get("cod_amount") or 0), 2),
        }

    return {
        "id": conv["id"],
        "awb": conv["awb"],
        "brand": conv["brand"],
        "brand_color": brand_color,
        "item_title": item_title,
        "items": clean_items,
        "amount_inr": round(float(conv.get("cod_amount") or 0), 2),
        "amount_due_inr": 0.0 if is_paid else round(float(conv.get("cod_amount") or 0), 2),
        "payment_mode": pay_mode,
        "is_paid": is_paid,
        "upi_pending": upi_pending,
        "payment_status_label": pay_label,
        "payment_link": checkout_url if conv.get("payment_link") else None,
        "payment_receipt": receipt,
        "checkout_url": checkout_url,
        "status_key": status_key,
        "status_label": status_label,
        "issue_summary": _CUSTOMER_ISSUE_SUMMARIES.get(
            conv.get("reason_code") or "",
            "Your delivery needs a quick confirmation.",
        ),
        "attempt_no": int(conv.get("attempt_no") or 1),
        "hub_label": f"{city} Express Hub" if city else "Dellivery Express Hub",
        "address_line1": line1,
        "city": city,
        "pincode": pin,
        "address_display": ", ".join(addr_parts) if addr_parts else "Address confirmation requested",
        "location_info": location_info,
        "pincode_serviceable": {
            "serviceable": location_info["serviceable"],
            "label": location_info["serviceability_label"],
            "hub": location_info["dispatch_hub"],
        },
        "language": conv.get("language") or "en",
        "supported_languages": list(brand_cfg.get("languages") or ["en", "hinglish", "hi", "ta"]),
        "preferences": preferences,
        "safe_drop_pin": safe_drop_pin,
        "courier_partner": courier_partner,
        "pickup_hubs": pickup_hubs,
        "customer_feedback": customer_feedback,
        "issue_reports": list(draft.get("issue_reports") or []),
        "alerts_enabled": not bool(conv.get("opted_out")),
        "plain_next_step": (
            "Alerts are paused — tap Resume anytime if you still want this parcel."
            if status_key == "unsubscribed"
            else (
                "This order is cancelled and returning to the store."
                if status_key == "returned"
                else (
                    "Read your 4-digit Delivery OTP Code only after checking your parcel."
                    if status_key == "scheduled"
                    else (
                        "Tap Confirm in Delivery Help Chat to lock in your new time."
                        if status_key == "confirming"
                        else "Pick a new delivery time below, fix your address, or pay online now."
                    )
                )
            )
        ),
        "callback_requested": callback_requested,
        "opted_out": bool(conv.get("opted_out")),
        "scheduled_summary": scheduled_summary,
        "working_dates": _next_working_dates(today, count=5),
        "progress_step": progress_step,
        "progress_steps": [
            "Tried Once",
            "Need Reply",
            "Confirmed",
            "Cancelled" if status_key == "returned" else "Scheduled",
        ],
        "milestones": milestones,
        "messages": clean_messages,
        "voice_call": voice_info,
        "allowed_actions": list(brand_cfg.get("allowed_actions") or ["reattempt", "address_update", "prepaid", "rto"]),
        "updated_at": conv.get("updated_at"),
    }


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


def _compute_metrics(db: Database, settings: Settings, *, brand_filter: str | None = None) -> dict[str, Any]:
    convs = db.list_conversations(brand=brand_filter, limit=5000)
    total = len(convs)

    rescued_actions = {"reattempt", "address_update", "prepaid"}
    rescued = sum(1 for c in convs if c.get("outcome_action") in rescued_actions and c.get("status") == "resolved")
    rto_count = sum(1 for c in convs if c.get("outcome_action") == "rto" or c.get("status") == "rto_confirmed")
    escalated_count = sum(1 for c in convs if c.get("handed_to_ops") or c.get("status") == "escalated")
    opted_out_count = sum(1 for c in convs if c.get("opted_out") or c.get("status") == "opted_out")
    awaiting_conf = sum(1 for c in convs if c.get("status") == "awaiting_confirmation")
    open_count = sum(1 for c in convs if c.get("status") == "open")
    voice_calls_count = sum(1 for c in convs if c.get("voice_call_triggered"))

    resolved_total = sum(
        1 for c in convs if c.get("status") in ("resolved", "rto_confirmed", "escalated", "opted_out")
    )

    resolve_durations: list[float] = []
    for c in convs:
        c_at = _parse_iso(c.get("created_at"))
        r_at = _parse_iso(c.get("resolved_at"))
        if c_at and r_at and r_at >= c_at:
            resolve_durations.append((r_at - c_at).total_seconds())

    median_ttr = round(statistics.median(resolve_durations), 2) if resolve_durations else 0.0
    avg_ttr = round(sum(resolve_durations) / len(resolve_durations), 2) if resolve_durations else 0.0

    total_cost_inr = round(sum(float(c.get("cost_inr") or 0.0) for c in convs), 2)
    avg_cost_per_rescued = round(total_cost_inr / rescued, 2) if rescued else 0.0
    gross_rto_savings = round(rescued * settings.avg_rto_cost_inr, 2)
    net_savings = round(gross_rto_savings - total_cost_inr, 2)
    rescued_pct = round((rescued / total) * 100.0, 1) if total else 0.0
    resolved_pct = round((resolved_total / total) * 100.0, 1) if total else 0.0

    by_reason: dict[str, dict[str, int]] = {}
    by_language: dict[str, dict[str, int]] = {}
    by_brand: dict[str, dict[str, int]] = {}
    by_outcome: dict[str, int] = {}

    for c in convs:
        r = c.get("reason_code") or "UNKNOWN"
        lang = c.get("language") or "en"
        brand = c.get("brand") or "Dellivery"
        act = c.get("outcome_action") or ("pending" if c.get("status") in ("open", "awaiting_confirmation") else c.get("status"))

        for bucket_map, key in ((by_reason, r), (by_language, lang), (by_brand, brand)):
            entry = bucket_map.setdefault(key, {"total": 0, "rescued": 0, "rto": 0, "escalated": 0})
            entry["total"] += 1
            if c.get("outcome_action") in rescued_actions and c.get("status") == "resolved":
                entry["rescued"] += 1
            elif c.get("outcome_action") == "rto" or c.get("status") == "rto_confirmed":
                entry["rto"] += 1
            elif c.get("handed_to_ops") or c.get("status") == "escalated":
                entry["escalated"] += 1

        by_outcome[str(act)] = by_outcome.get(str(act), 0) + 1

    return {
        "total_conversations": total,
        "contacted": total,
        "resolved": resolved_total,
        "resolved_pct": resolved_pct,
        "rescued_count": rescued,
        "rescued_pct": rescued_pct,
        "rto_count": rto_count,
        "escalated_count": escalated_count,
        "opted_out_count": opted_out_count,
        "awaiting_confirmation_count": awaiting_conf,
        "open_count": open_count,
        "voice_calls_count": voice_calls_count,
        "median_time_to_resolve_sec": median_ttr,
        "avg_time_to_resolve_sec": avg_ttr,
        "total_cost_inr": total_cost_inr,
        "avg_cost_per_rescued_inr": avg_cost_per_rescued,
        "assumed_rto_cost_inr": settings.avg_rto_cost_inr,
        "gross_rto_savings_inr": gross_rto_savings,
        "net_savings_inr": net_savings,
        "by_reason": by_reason,
        "by_language": by_language,
        "by_brand": by_brand,
        "by_outcome": by_outcome,
    }


def _mask_tms_key(key: str | None) -> str:
    """Return a masked preview of a TMS API key for safe status display."""
    val = (key or "").strip()
    if not val:
        return ""
    if len(val) <= 10:
        return f"{val[:2]}***{val[-2:]}" if len(val) > 4 else "***"
    return f"{val[:8]}…{val[-4:]}"


def _persist_env_setting(key: str, value: str, env_path: Path = Path(".env")) -> bool:
    """Safely update or append KEY=VALUE inside .env without altering unrelated entries."""
    try:
        lines = env_path.read_text(encoding="utf-8").splitlines() if env_path.exists() else []
    except OSError:
        return False
    prefix = f"{key}="
    new_line = f"{key}={value}"
    replaced = False
    out: list[str] = []
    for ln in lines:
        if ln.startswith(prefix):
            out.append(new_line)
            replaced = True
        else:
            out.append(ln)
    if not replaced:
        out.append(new_line)
    try:
        env_path.write_text("\n".join(out) + "\n", encoding="utf-8")
        return True
    except OSError:
        return False


def create_app(
    *,
    settings: Settings | None = None,
    tms_client: TMSClient | None = None,
    today_fn: Callable[[], date] | None = None,
) -> FastAPI:
    """Create configured FastAPI application instance."""
    configure_safe_logging()
    cfg = settings or get_settings()
    db = Database(cfg.database_path)
    seed_brand_configs(db)
    _seed_default_users(db)

    rate_limiter = PerKeyRateLimiter(max_rpm=29, window_seconds=60.0)
    client = tms_client or TMSClient(
        base_url=cfg.tms_base_url,
        api_key=cfg.tms_api_key,
        db=db,
        rate_limiter=rate_limiter,
    )
    if client.db is None:
        client.db = db

    local_tms = LocalTMSRegistry(db=db, pilot_ndrs_path=PILOT_NDRS_PATH, today_fn=today_fn)

    def _resolve_tms_client(api_key: str | None = None, base_url: str | None = None) -> TMSClient:
        if client._external_client is None and local_tms.is_local_key(api_key):
            resolved = local_tms.client_for_key(str(api_key), rate_limiter=rate_limiter)
            if resolved is not None:
                return resolved
        target_base = (base_url or client.base_url).rstrip("/")
        if target_base == client.base_url:
            return client
        return TMSClient(
            base_url=target_base,
            api_key=api_key or client.api_key,
            db=db,
            rate_limiter=rate_limiter,
            http_client=client._external_client,
        )

    def _resolve_conv_tms_key(conv: dict[str, Any]) -> str:
        """Keep synthetic local:// conversations isolated from external TMS write-backs."""
        if str(conv.get("tms_base_url") or "").startswith("local://"):
            return ""
        return (conv.get("tms_api_key") or state["active_tms_key"] or "").strip()

    llm_client = PIISafeLLMClient(cfg)
    realtime = RealtimeHub()
    orchestrator = ConversationOrchestrator(
        db=db,
        settings=cfg,
        tms_client=client,
        llm_client=llm_client,
        today_fn=today_fn,
        client_resolver=_resolve_tms_client,
    )
    poller = NDRPoller(
        db=db,
        settings=cfg,
        tms_client=client,
        orchestrator=orchestrator,
        on_event=realtime.broadcast,
    )

    state: dict[str, Any] = {
        "settings": cfg,
        "db": db,
        "tms_client": client,
        "orchestrator": orchestrator,
        "poller": poller,
        "llm_client": llm_client,
        "realtime": realtime,
        "voice_audio_cache": {},
        "active_tms_key": cfg.tms_api_key,
        "eval_summary": None,
    }

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if cfg.enable_background_poller:
            poller.start()
        try:
            yield
        finally:
            await poller.stop()

    api = FastAPI(
        title="Dellivery AI NDR Rescue Console",
        description="Multilingual NDR recovery agent, resilient TMS integration, Ops Console & eval hooks.",
        version="1.0.0",
        lifespan=lifespan,
    )
    api.state.ctx = state

    api.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @api.middleware("http")
    async def no_stale_static_cache(request: Request, call_next):
        response = await call_next(request)
        path = request.url.path
        if path in ("/", "/customer", "/portal") or path.endswith((".css", ".js", ".html")):
            response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
            response.headers["Pragma"] = "no-cache"
        return response

    if STATIC_DIR.exists():
        api.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

    @api.get("/", include_in_schema=False)
    async def root_ui():
        index_path = STATIC_DIR / "index.html"
        if index_path.exists():
            return FileResponse(str(index_path))
        return {"service": "dellivery-ndr-rescue", "status": "ok"}

    @api.get("/customer", include_in_schema=False)
    @api.get("/portal", include_in_schema=False)
    async def customer_portal_ui():
        cust_path = STATIC_DIR / "customer.html"
        if cust_path.exists():
            return FileResponse(str(cust_path))
        raise HTTPException(status_code=404, detail="Customer portal unavailable")

    def _session_user(request: Request) -> dict[str, Any] | None:
        token = _extract_session_token(request)
        return db.get_session_user(token)

    def _require_session_user(request: Request) -> dict[str, Any]:
        user = _session_user(request)
        if not user:
            raise HTTPException(status_code=401, detail="Please sign in to access your parcels.")
        return user

    def _reject_customer_session(request: Request, *, reject_brand: bool = False) -> dict[str, Any] | None:
        user = _session_user(request)
        if not user:
            return None
        role_key = _resolve_role_profile(user.get("role")).get("role_key")
        if role_key == "customer":
            raise HTTPException(status_code=403, detail="Ops workspace APIs are restricted for customer accounts.")
        if reject_brand and role_key == "brand":
            raise HTTPException(status_code=403, detail="This courier operations action is restricted for Brand Partner accounts.")
        return user

    def _verify_customer_access(user: dict[str, Any], conversation_id: str) -> dict[str, Any]:
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Parcel not found")
        profile = _resolve_role_profile(user.get("role"))
        if profile["role_key"] == "customer" and not db.customer_owns_conversation(
            user_id=user["id"],
            full_name=user.get("full_name") or "",
            conversation_id=conversation_id,
        ):
            raise HTTPException(status_code=403, detail="You can only access your own deliveries.")
        return conv

    def _build_customer_dto(conv: dict[str, Any]) -> dict[str, Any]:
        cid = conv["id"]
        return _to_customer_parcel_dto(
            conv,
            db.get_messages(cid),
            db.list_voice_calls(cid),
            get_effective_brand_config(db, conv["brand"]),
            today=orchestrator._today_ist(),
        )

    def _parse_last_poll_summary() -> dict[str, Any] | None:
        raw = db.get_poller_state("last_poll_summary")
        if not raw:
            return None
        try:
            obj = json.loads(raw)
            return obj if isinstance(obj, dict) else None
        except json.JSONDecodeError:
            return None

    def _build_health_payload() -> dict[str, Any]:
        ai_stat = llm_client.status()
        active_key = state["active_tms_key"]
        return {
            "status": "ok",
            "tms_base_url": client.base_url,
            "eval_hooks_enabled": cfg.enable_eval_hooks,
            "has_tms_api_key": bool(active_key),
            "tms_key_masked": _mask_tms_key(active_key),
            "tms_mode": (
                "local_sandbox"
                if local_tms.is_local_key(active_key)
                else ("live_sandbox" if active_key else "unconfigured")
            ),
            "auto_poll_tms": bool(cfg.auto_poll_tms),
            "poll_interval_seconds": int(cfg.poll_interval_seconds),
            "background_poller_running": bool(poller._task and not poller._task.done()),
            "last_poll_at": db.get_poller_state("last_poll_at"),
            "last_poll_summary": _parse_last_poll_summary(),
            "outbox_stats": db.get_outbox_stats(),
            "rate_limit": rate_limiter.stats(active_key or ""),
            "llm_provider": ai_stat["provider"],
            "llm_enabled": ai_stat["enabled"],
            "llm_model": ai_stat["model"] if ai_stat["enabled"] else None,
            "tts_model": ai_stat["tts_model"] if ai_stat["enabled"] else None,
            "ai_status": ai_stat,
        }

    @api.get("/api/health")
    async def health():
        return _build_health_payload()

    # --- Runtime Gemini / AI Configuration & Agent Drafting ---

    @api.get("/api/ai/status")
    async def ai_status():
        return llm_client.status()

    @api.get("/api/events/stream")
    async def realtime_event_stream(request: Request):
        q = realtime.subscribe()

        async def _event_generator():
            try:
                yield f"event: connected\ndata: {json.dumps({'ok': True, 'at': now_utc_iso()})}\n\n"
                while True:
                    if await request.is_disconnected():
                        break
                    try:
                        data = await asyncio.wait_for(q.get(), timeout=15.0)
                        yield f"event: update\ndata: {data}\n\n"
                    except asyncio.TimeoutError:
                        yield ": keepalive\n\n"
            except asyncio.CancelledError:
                pass
            finally:
                realtime.unsubscribe(q)

        return StreamingResponse(
            _event_generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    @api.post("/api/ai/config")
    async def ai_configure(request: Request, payload: AIConfigRequest):
        _reject_customer_session(request, reject_brand=True)
        raw_key = payload.api_key.strip() if payload.api_key is not None and payload.api_key.strip() else None
        llm_client.configure(
            provider=payload.provider,
            api_key=raw_key,
            model=payload.model,
            tts_model=payload.tts_model,
        )
        state["voice_audio_cache"].clear()
        test_result: dict[str, Any] | None = None
        if payload.test:
            try:
                test_result = await llm_client.ping()
            except Exception as exc:
                test_result = {"ok": False, "error": str(exc)}
        realtime.broadcast("ai_updated", {"enabled": llm_client.enabled, "model": llm_client.model})
        return {"ai_status": llm_client.status(), "test_result": test_result}

    @api.post("/api/conversations/{conversation_id}/ai-suggest")
    async def ai_suggest_reply(request: Request, conversation_id: str):
        _reject_customer_session(request, reject_brand=True)
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")
        brand_cfg = get_effective_brand_config(db, conv["brand"])
        res = await llm_client.suggest_ops_reply(
            conversation=conv,
            history=db.get_messages(conversation_id),
            tone=brand_cfg["tone"],
            allowed_actions=brand_cfg["allowed_actions"],
        )
        return res

    # --- Automated Eval Hooks (M / Automated Test Harness Contract) ---

    @api.post("/api/eval/conversations", response_model=EvalStartConversationResponse)
    async def eval_start_conversation(payload: EvalStartConversationRequest):
        if not cfg.enable_eval_hooks:
            raise HTTPException(status_code=404, detail="Eval hooks disabled")
        try:
            res = await orchestrator.start_conversation_for_awb(
                awb=payload.awb.strip(),
                tms_api_key=payload.tms_api_key.strip(),
                tms_base_url=payload.tms_base_url,
            )
        except TMSError as exc:
            status = exc.status_code if exc.status_code in (400, 401, 403, 404, 422) else 502
            raise HTTPException(status_code=status, detail=str(exc)) from exc

        realtime.broadcast("conversation_updated", {"conversation_id": res["conversation"]["id"], "awb": res["conversation"]["awb"]})
        return EvalStartConversationResponse(
            conversation_id=res["conversation"]["id"],
            messages=[EvalMessageItem(text=m["text"]) for m in res["messages"]],
        )

    @api.post("/api/eval/conversations/{conversation_id}/messages", response_model=EvalMessageResponse)
    async def eval_deliver_message(conversation_id: str, payload: EvalMessageRequest):
        if not cfg.enable_eval_hooks:
            raise HTTPException(status_code=404, detail="Eval hooks disabled")
        if db.get_conversation(conversation_id) is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        try:
            res = await orchestrator.process_customer_message(
                conversation_id=conversation_id,
                text=payload.text,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except TMSError as exc:
            status = exc.status_code if exc.status_code in (400, 401, 403, 404, 422) else 502
            raise HTTPException(status_code=status, detail=str(exc)) from exc

        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id})
        return EvalMessageResponse(
            messages=[EvalMessageItem(text=m["text"]) for m in res["messages"]],
        )

    # --- Ops Console & Customer Web Simulator APIs ---

    @api.get("/api/metrics")
    async def get_metrics(request: Request, brand: str | None = None):
        user = _reject_customer_session(request)
        brand_scope = _resolve_entity_brand(user)
        requested_brand = brand.strip() if brand and brand.strip() and brand.strip().lower() != "all" else None
        return _compute_metrics(db, cfg, brand_filter=brand_scope or requested_brand)

    @api.get("/api/conversations")
    async def list_conversations(
        request: Request,
        status: str | None = None,
        reason_code: str | None = None,
        brand: str | None = None,
        language: str | None = None,
        needs_human: bool | None = None,
        search: str | None = None,
        limit: int = Query(default=200, ge=1, le=500),
    ):
        user = _reject_customer_session(request)
        brand_scope = _resolve_entity_brand(user)
        effective_brand = brand_scope or brand
        rows = db.list_conversations(
            status=status,
            reason_code=reason_code,
            brand=effective_brand,
            language=language,
            needs_human=needs_human,
            search=search,
            limit=limit,
        )
        items = []
        for conv in rows:
            msgs = db.get_messages(conv["id"])
            last_msg = msgs[-1] if msgs else None
            clean = _sanitize_conversation(conv, mask_for_brand=bool(brand_scope))
            clean["message_count"] = len(msgs)
            clean_text = last_msg["masked_text"] if (brand_scope and last_msg) else (last_msg["text"] if last_msg else None)
            clean["last_message"] = (
                {"sender": last_msg["sender"], "text": clean_text, "created_at": last_msg["created_at"]}
                if last_msg
                else None
            )
            items.append(clean)
        return {"conversations": items, "total": len(items)}

    @api.get("/api/conversations/{conversation_id}")
    async def get_conversation_detail(request: Request, conversation_id: str, sync_tms: bool = False):
        user = _reject_customer_session(request)
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")
        brand_scope = _resolve_entity_brand(user)
        if brand_scope and conv["brand"].lower() != brand_scope.lower():
            raise HTTPException(status_code=403, detail=f"Only {brand_scope} shipments are accessible to your Brand Partner account.")

        tms_shipment: dict[str, Any] | None = None
        api_key = _resolve_conv_tms_key(conv)
        if sync_tms and api_key and not brand_scope:
            try:
                c_for_req = orchestrator._client_for(api_key, conv.get("tms_base_url"))
                tms_shipment = await c_for_req.get_shipment(conv["awb"], api_key=api_key)
                for ev in tms_shipment.get("timeline") or []:
                    ext_key = f"tms-remote:{conv['awb']}:{ev.get('event')}:{ev.get('at')}"
                    db.add_timeline_event(
                        awb=conv["awb"],
                        conversation_id=conv["id"],
                        source="tms",
                        event=ev.get("event", "TMS_EVENT"),
                        detail=ev.get("detail", ""),
                        at=ev.get("at"),
                        external_key=ext_key,
                    )
            except TMSError as exc:
                logger.warning("TMS timeline sync skipped for AWB=%s: %s", conv["awb"], exc)

        raw_msgs = db.get_messages(conversation_id)
        if brand_scope:
            msgs_out = [{**m, "text": m.get("masked_text") or m.get("text")} for m in raw_msgs]
        else:
            msgs_out = raw_msgs

        timeline_out = db.get_timeline(conv["awb"])
        if brand_scope:
            timeline_out = [ev for ev in timeline_out if ev.get("event") != "OPS_INTERNAL_NOTE"]

        return {
            "conversation": _sanitize_conversation(conv, mask_for_brand=bool(brand_scope)),
            "messages": msgs_out,
            "timeline": timeline_out,
            "voice_calls": db.list_voice_calls(conversation_id),
            "brand_config": get_effective_brand_config(db, conv["brand"]),
            "tms_shipment": tms_shipment,
        }

    @api.post("/api/conversations/{conversation_id}/customer-message")
    async def simulator_customer_message(request: Request, conversation_id: str, payload: CustomerTextRequest):
        user = _reject_customer_session(request)
        brand_scope = _resolve_entity_brand(user)
        conv = db.get_conversation(conversation_id)
        if conv is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        if brand_scope and str(conv.get("brand") or "").lower() != brand_scope.lower():
            raise HTTPException(status_code=403, detail=f"Shipment does not belong to {brand_scope}.")
        try:
            res = await orchestrator.process_customer_message(
                conversation_id=conversation_id,
                text=payload.text,
                allow_tms_fallback=True,
            )
        except TMSError as exc:
            raise HTTPException(status_code=502, detail=f"TMS sync error: {exc}") from exc
        conv = res["conversation"]
        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": conv["awb"], "action": "customer_message"})
        return {
            "conversation": _sanitize_conversation(conv),
            "messages": db.get_messages(conversation_id),
            "new_replies": res["messages"],
            "timeline": db.get_timeline(conv["awb"]),
            "voice_calls": db.list_voice_calls(conversation_id),
        }

    @api.post("/api/conversations/{conversation_id}/takeover")
    async def human_takeover(request: Request, conversation_id: str):
        _reject_customer_session(request, reject_brand=True)
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")
        updated = db.update_conversation(
            conversation_id,
            human_takeover=True,
            handed_to_ops=True,
            status="escalated" if conv["status"] in ("open", "awaiting_confirmation") else conv["status"],
        )
        db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conversation_id,
            source="ops",
            event="HUMAN_TAKEOVER",
            detail="Ops specialist took over conversation (AI muted)",
        )
        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": conv["awb"], "action": "takeover"})
        return {"conversation": _sanitize_conversation(updated or conv), "timeline": db.get_timeline(conv["awb"])}

    @api.post("/api/conversations/{conversation_id}/release")
    async def release_takeover(request: Request, conversation_id: str):
        _reject_customer_session(request, reject_brand=True)
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")
        next_status = "open" if conv["status"] == "escalated" else conv["status"]
        updated = db.update_conversation(conversation_id, human_takeover=False, status=next_status)
        db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conversation_id,
            source="ops",
            event="AI_RESUMED",
            detail="Ops released control back to AI agent",
        )
        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": conv["awb"], "action": "release"})
        return {"conversation": _sanitize_conversation(updated or conv), "timeline": db.get_timeline(conv["awb"])}

    @api.post("/api/conversations/{conversation_id}/ops-message")
    async def send_ops_message(request: Request, conversation_id: str, payload: CustomerTextRequest):
        _reject_customer_session(request, reject_brand=True)
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")
        if conv.get("opted_out"):
            raise HTTPException(status_code=409, detail="Customer opted out (STOP); messaging disabled")
        clean_text = payload.text.strip()
        msg = db.add_message(
            conversation_id,
            "ops",
            clean_text,
            language=conv.get("language"),
            masked_text=mask_pii(
                clean_text,
                customer_name=conv.get("customer_name"),
                phone=conv.get("customer_phone"),
                address_line1=conv.get("address_line1"),
            ),
        )
        updated = db.update_conversation(conversation_id, human_takeover=True, handed_to_ops=True)
        db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conversation_id,
            source="ops",
            event="OPS_MESSAGE_SENT",
            detail="Human ops specialist replied on chat",
        )
        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": conv["awb"], "action": "ops_message"})
        return {
            "conversation": _sanitize_conversation(updated or conv),
            "message": msg,
            "messages": db.get_messages(conversation_id),
            "timeline": db.get_timeline(conv["awb"]),
        }

    async def _run_tms_write_safely(coro, *, req_client: TMSClient, conv: dict[str, Any], event_label: str) -> dict[str, Any]:
        """Execute TMS write-back cleanly, falling back locally on hosted 5xx/network outages during UI operations."""
        try:
            return await coro
        except TMSError as exc:
            if req_client._external_client is not None:
                raise
            logger.warning("TMS %s write fallback for AWB=%s: %s", event_label, conv.get("awb"), exc)
            db.add_timeline_event(
                awb=conv["awb"],
                conversation_id=conv["id"],
                source="ops",
                event="TMS_LOCAL_FALLBACK",
                detail=f"Applied locally; remote TMS unavailable ({exc})",
            )
            return {}

    async def _check_pincode_serviceable(pincode: str, api_key: str | None = None) -> dict[str, Any]:
        key = (api_key or state["active_tms_key"] or "").strip()
        clean = pincode.strip()
        city_info = _PIN_PREFIX_DIRECTORY.get(clean[:3], ("Metro City", "Regional Express Hub"))

        def _enrich(res_dict: dict[str, Any]) -> dict[str, Any]:
            if res_dict.get("serviceable"):
                res_dict.setdefault("city", city_info[0])
                res_dict.setdefault("hub", city_info[1])
            return res_dict

        if key:
            try:
                pin_client = _resolve_tms_client(key)
                res = await pin_client.check_pincode(clean, api_key=key)
                res["source"] = "local_tms_sandbox" if local_tms.is_local_key(key) else "tms_sandbox"
                return _enrich(res)
            except TMSError as exc:
                logger.warning("TMS pincode lookup failed (%s), falling back to format check", exc)

        valid = clean.isdigit() and len(clean) == 6
        serviceable = valid and not clean.startswith("000") and clean != "999999"
        return _enrich(
            {
                "pincode": clean,
                "valid": valid,
                "serviceable": serviceable,
                "source": "local_format_validator",
            }
        )

    async def _apply_resolution_action(
        conv: dict[str, Any],
        payload: OpsActionRequest,
        *,
        actor: str = "ops",
    ) -> dict[str, Any]:
        conversation_id = conv["id"]
        if conv.get("opted_out") and payload.action != "opt_out":
            raise HTTPException(status_code=409, detail="Order notifications are paused (STOP).")

        if actor == "customer" and payload.action in ("reattempt", "address_update", "prepaid", "rto"):
            brand_cfg = get_effective_brand_config(db, conv["brand"])
            if payload.action not in (brand_cfg.get("allowed_actions") or []):
                raise HTTPException(
                    status_code=403,
                    detail=f"This option is not enabled for {conv['brand']} shipments.",
                )

        api_key = _resolve_conv_tms_key(conv)
        req_client = orchestrator._client_for(api_key, conv.get("tms_base_url"))
        awb = conv["awb"]
        action = payload.action
        now = now_utc_iso()
        is_customer = actor == "customer"
        msg_sender = "agent" if is_customer else "ops"

        if action == "reattempt":
            if payload.date:
                target_date = payload.date
                try:
                    d = date.fromisoformat(target_date)
                    if d.weekday() == 6:
                        raise HTTPException(status_code=422, detail="Sunday delivery is not supported; pick a working day.")
                except ValueError as exc:
                    raise HTTPException(status_code=422, detail="Invalid ISO date") from exc
            else:
                next_d = orchestrator._today_ist() + timedelta(days=1)
                if next_d.weekday() == 6:
                    next_d = next_d + timedelta(days=1)
                target_date = next_d.isoformat()
            slot = payload.slot or "morning"
            reattempt_key = (
                f"{conversation_id}-reattempt-{hashlib.sha1(f'{target_date}:{slot}'.encode()).hexdigest()[:8]}"
                if db.get_succeeded_outbox(conversation_id, "reattempt")
                else f"{conversation_id}-reattempt"
            )
            if api_key:
                await _run_tms_write_safely(
                    req_client.schedule_reattempt(
                        conversation_id=conversation_id,
                        awb=awb,
                        date_str=target_date,
                        slot=slot,
                        note="Customer Self-Service Portal" if is_customer else "Manual Ops Console override",
                        idempotency_key=reattempt_key,
                        api_key=api_key,
                    ),
                    req_client=req_client,
                    conv=conv,
                    event_label="reattempt",
                )
            db.update_conversation(
                conversation_id,
                status="resolved",
                outcome_action="reattempt",
                outcome_payload={"action": "reattempt", "date": target_date, "slot": slot},
                resolved_at=now,
            )
            db.add_timeline_event(
                awb=awb,
                conversation_id=conversation_id,
                source="tms" if api_key else ("customer" if is_customer else "ops"),
                event="REATTEMPT_SCHEDULED",
                detail=f"{'Customer' if is_customer else 'Ops'} scheduled {target_date} ({slot})",
            )
            if is_customer:
                d_lbl = _format_customer_date_label(target_date)
                confirm_text = f"Confirmed! Your delivery for order {awb} is scheduled for {d_lbl} ({_SLOT_DISPLAY.get(slot, slot)})."
            else:
                confirm_text = f"Our ops specialist scheduled delivery for AWB {awb} on {target_date} ({slot})."
        elif action == "address_update":
            if not (payload.line1 and payload.pincode):
                raise HTTPException(status_code=422, detail="Delivery address and pincode are required")
            pin = payload.pincode.strip()
            pin_check = await _check_pincode_serviceable(pin, api_key)
            if not pin_check.get("valid"):
                raise HTTPException(status_code=422, detail="Please enter a valid 6-digit Indian pincode.")
            if is_customer and not pin_check.get("serviceable"):
                raise HTTPException(status_code=422, detail=f"Sorry, pincode {pin} is not currently serviceable.")
            full_line1 = payload.line1.strip()
            landmark_clean = (payload.landmark or "").strip()
            landmark_clean = re.sub(r"^(?:near|landmark\s*[:\-]?)\s+", "", landmark_clean, flags=re.IGNORECASE).strip()
            if landmark_clean and landmark_clean.lower() not in full_line1.lower():
                full_line1 = f"{full_line1} (Near {landmark_clean})"
            city_val = (payload.city or conv.get("city") or "").strip()
            addr_key = (
                f"{conversation_id}-address_update-{hashlib.sha1(f'{full_line1}:{pin}'.encode()).hexdigest()[:8]}"
                if db.get_succeeded_outbox(conversation_id, "address_update")
                else f"{conversation_id}-address_update"
            )
            if api_key:
                await _run_tms_write_safely(
                    req_client.update_address(
                        conversation_id=conversation_id,
                        awb=awb,
                        line1=full_line1,
                        landmark=landmark_clean,
                        city=city_val,
                        pincode=pin,
                        idempotency_key=addr_key,
                        api_key=api_key,
                    ),
                    req_client=req_client,
                    conv=conv,
                    event_label="address_update",
                )
            db.update_conversation(
                conversation_id,
                status="resolved",
                address_line1=full_line1,
                pincode=pin,
                city=(payload.city or conv.get("city") or "").strip(),
                outcome_action="address_update",
                outcome_payload={
                    "action": "address_update",
                    "line1": full_line1,
                    "landmark": landmark_clean,
                    "pincode": pin,
                },
                resolved_at=now,
            )
            db.add_timeline_event(
                awb=awb,
                conversation_id=conversation_id,
                source="tms" if api_key else ("customer" if is_customer else "ops"),
                event="ADDRESS_UPDATED",
                detail=f"{'Customer' if is_customer else 'Ops'} updated address & pincode {pin}",
            )
            if is_customer:
                confirm_text = f"Address updated! We will deliver order {awb} to {full_line1}, pincode {pin}."
            else:
                confirm_text = f"Ops updated delivery address for AWB {awb} (Pincode {pin})."
        elif action == "prepaid":
            pay_link = f"/pay/{awb}"
            if api_key:
                res = await _run_tms_write_safely(
                    req_client.switch_to_prepaid(
                        conversation_id=conversation_id,
                        awb=awb,
                        idempotency_key=f"{conversation_id}-prepaid",
                        api_key=api_key,
                    ),
                    req_client=req_client,
                    conv=conv,
                    event_label="prepaid",
                )
                remote_link = res.get("payment_link") or ""
                if remote_link and ".example" not in remote_link:
                    pay_link = remote_link
            db.update_conversation(
                conversation_id,
                status="resolved",
                payment_mode="PREPAID_PENDING",
                payment_link=pay_link,
                outcome_action="prepaid",
                outcome_payload={"action": "prepaid", "payment_link": pay_link},
                resolved_at=now,
            )
            db.add_timeline_event(
                awb=awb,
                conversation_id=conversation_id,
                source="tms" if api_key else ("customer" if is_customer else "ops"),
                event="PAYMENT_LINK_SENT",
                detail=f"{'Customer' if is_customer else 'Ops'} switched to UPI link: {pay_link}",
            )
            if is_customer:
                confirm_text = f"UPI payment option enabled for order {awb}. Tap Pay Now to finish paying ₹{round(float(conv.get('cod_amount') or 0))} online."
            else:
                confirm_text = f"Ops sent an online payment link for AWB {awb}: {pay_link}"
        elif action == "rto":
            reason = payload.reason or ("Cancelled via Customer Portal" if is_customer else "Confirmed RTO via Ops Console")
            if api_key:
                await _run_tms_write_safely(
                    req_client.confirm_rto(
                        conversation_id=conversation_id,
                        awb=awb,
                        reason=reason,
                        idempotency_key=f"{conversation_id}-rto",
                        api_key=api_key,
                    ),
                    req_client=req_client,
                    conv=conv,
                    event_label="rto",
                )
            db.update_conversation(
                conversation_id,
                status="rto_confirmed",
                outcome_action="rto",
                outcome_payload={"action": "rto", "reason": reason},
                resolved_at=now,
            )
            db.add_timeline_event(
                awb=awb,
                conversation_id=conversation_id,
                source="tms" if api_key else ("customer" if is_customer else "ops"),
                event="RTO_CONFIRMED",
                detail=reason,
            )
            if is_customer:
                confirm_text = f"Your cancellation request for order {awb} is confirmed. No further delivery attempt will be made."
            else:
                confirm_text = f"Ops confirmed cancellation / RTO for AWB {awb}."
        else:
            if api_key:
                await _run_tms_write_safely(
                    req_client.opt_out(
                        conversation_id=conversation_id,
                        awb=awb,
                        idempotency_key=f"{conversation_id}-opt_out",
                        api_key=api_key,
                    ),
                    req_client=req_client,
                    conv=conv,
                    event_label="opt_out",
                )
            db.update_conversation(
                conversation_id,
                opted_out=True,
                status="opted_out",
                outcome_action="opt_out",
                outcome_payload={"action": "opt_out"},
                resolved_at=now,
            )
            db.add_timeline_event(
                awb=awb,
                conversation_id=conversation_id,
                source="tms" if api_key else "ops",
                event="CUSTOMER_OPTED_OUT",
                detail="Ops marked customer opted out",
            )
            confirm_text = "Customer opted out; future messages blocked."

        if not conv.get("opted_out"):
            db.add_message(conversation_id, msg_sender, confirm_text, language=conv.get("language"))

        updated = db.get_conversation(conversation_id) or conv
        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": awb, "action": action})
        return updated

    @api.post("/api/conversations/{conversation_id}/ops-action")
    async def execute_ops_action(request: Request, conversation_id: str, payload: OpsActionRequest):
        _reject_customer_session(request, reject_brand=True)
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")
        updated = await _apply_resolution_action(conv, payload, actor="ops")
        return {
            "conversation": _sanitize_conversation(updated),
            "messages": db.get_messages(conversation_id),
            "timeline": db.get_timeline(conv["awb"]),
        }

    @api.post("/api/conversations/{conversation_id}/ops-note")
    async def add_ops_internal_note(request: Request, conversation_id: str, payload: OpsInternalNoteRequest):
        user = _reject_customer_session(request, reject_brand=True)
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")
        clean_note = payload.note.strip()
        if not clean_note:
            raise HTTPException(status_code=422, detail="Shift note cannot be empty")
        draft = dict(conv.get("draft") or {})
        notes = list(draft.get("internal_notes") or [])
        entry = {
            "id": f"NOTE-{uuid.uuid4().hex[:8].upper()}",
            "author": str(user.get("full_name") or "Partner Desk"),
            "author_role": str(user.get("role") or "Desk Lead"),
            "note": clean_note,
            "created_at": now_utc_iso(),
        }
        notes.append(entry)
        draft["internal_notes"] = notes[-25:]
        updated = db.update_conversation(conversation_id, draft=draft) or conv
        db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conversation_id,
            source="ops",
            event="OPS_INTERNAL_NOTE",
            detail=f"{entry['author']}: {clean_note[:100]}",
        )
        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": conv["awb"], "action": "ops_note"})
        return {
            "note": entry,
            "conversation": _sanitize_conversation(updated),
            "messages": db.get_messages(conversation_id),
            "timeline": db.get_timeline(conv["awb"]),
        }

    @api.post("/api/conversations/{conversation_id}/claim")
    async def claim_or_assign_conversation(
        request: Request,
        conversation_id: str,
        payload: ClaimConversationRequest | None = None,
    ):
        user = _reject_customer_session(request, reject_brand=True)
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")

        p = payload or ClaimConversationRequest()
        draft = dict(conv.get("draft") or {})
        actor_profile = _resolve_role_profile(user.get("role") if user else None) if user else {"role_key": "lead"}

        if p.release:
            draft.pop("assigned_specialist", None)
            updated = db.update_conversation(conversation_id, draft=draft) or conv
            db.add_timeline_event(
                awb=conv["awb"],
                conversation_id=conversation_id,
                source="ops",
                event="OPS_UNCLAIMED",
                detail=f"Released ownership ({user.get('full_name') if user else 'Ops Desk'})",
            )
            realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": conv["awb"], "action": "unclaim"})
            return {
                "assigned_specialist": None,
                "conversation": _sanitize_conversation(updated),
                "timeline": db.get_timeline(conv["awb"]),
            }

        target_email = (p.assignee_email or (user.get("email") if user else "fatima@dellivery.in") or "").strip().lower()
        if actor_profile["role_key"] == "agent" and user and target_email != str(user.get("email") or "").lower():
            raise HTTPException(status_code=403, detail="Specialists can only claim or release ownership for themselves.")

        target_user = db.get_user_by_email(target_email) if target_email else None
        assignee_name = (
            (target_user.get("full_name") if target_user else None)
            or (p.assignee_name.strip() if p.assignee_name else None)
            or (user.get("full_name") if user else None)
            or "Partner Desk"
        )
        assignee_obj = {
            "email": target_email or (user.get("email") if user else ""),
            "name": assignee_name,
            "role": (target_user.get("role") if target_user else None) or (user.get("role") if user else "Ops Specialist"),
            "hub": (target_user.get("hub") if target_user else None) or (user.get("hub") if user else "NDR Desk"),
            "claimed_by": user.get("full_name") if user else assignee_name,
            "claimed_at": now_utc_iso(),
        }
        draft["assigned_specialist"] = assignee_obj
        updated = db.update_conversation(conversation_id, draft=draft) or conv
        db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conversation_id,
            source="ops",
            event="OPS_CLAIMED",
            detail=f"Assigned to {assignee_name}",
        )
        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": conv["awb"], "action": "claim"})
        return {
            "assigned_specialist": assignee_obj,
            "conversation": _sanitize_conversation(updated),
            "timeline": db.get_timeline(conv["awb"]),
        }

    @api.post("/api/conversations/voice-sweep")
    async def voice_sweep_pending(request: Request, payload: VoiceSweepRequest | None = None):
        user = _reject_customer_session(request, reject_brand=True)
        if user and _resolve_role_profile(user.get("role")).get("role_key") == "agent":
            raise HTTPException(status_code=403, detail="Batch Voice IVR sweep requires Lead or Executive role.")
        p = payload or VoiceSweepRequest()
        brand_filter = p.brand.strip() if p.brand and p.brand.strip() and p.brand.strip().lower() != "all" else None
        candidates = db.list_conversations(brand=brand_filter, limit=250)
        triggered_awbs: list[str] = []
        skipped = 0
        for row in candidates:
            if len(triggered_awbs) >= p.limit:
                break
            if row.get("status") not in ("open", "awaiting_confirmation") or row.get("opted_out") or row.get("human_takeover"):
                continue
            if db.list_voice_calls(row["id"]):
                skipped += 1
                continue
            brand_cfg = get_effective_brand_config(db, row["brand"])
            if not brand_cfg.get("voice_fallback_enabled", True):
                skipped += 1
                continue
            trigger_outbound_voice_call(db, cfg, row)
            triggered_awbs.append(str(row.get("awb") or row["id"]))
        realtime.broadcast("metrics_updated", {"action": "voice_sweep", "triggered": len(triggered_awbs)})
        return {"triggered_count": len(triggered_awbs), "skipped_count": skipped, "triggered_awbs": triggered_awbs}

    @api.get("/api/ops/command-summary")
    async def get_ops_command_summary(request: Request, brand: str | None = None):
        _reject_customer_session(request, reject_brand=True)
        brand_filter = brand.strip() if brand and brand.strip() and brand.strip().lower() != "all" else None
        convs = db.list_conversations(brand=brand_filter, limit=500)

        buckets: dict[str, dict[str, Any]] = {}
        hub_backlog: dict[str, dict[str, Any]] = {}
        sla = {
            "unclaimed_open": 0,
            "reminded_awaiting": 0,
            "voice_eligible_open": 0,
            "human_escalated": 0,
            "total_active": 0,
        }

        for c in convs:
            draft = c.get("draft") or {}
            assignee = draft.get("assigned_specialist") if isinstance(draft, dict) else None
            st = str(c.get("status") or "open")
            city = str(c.get("city") or "Metro Hub").strip() or "Metro Hub"
            hub_row = hub_backlog.setdefault(city, {"city": city, "total": 0, "open": 0, "escalated": 0, "rescued": 0})
            hub_row["total"] += 1
            if st == "resolved":
                hub_row["rescued"] += 1
            elif st == "escalated" or c.get("handed_to_ops"):
                hub_row["escalated"] += 1
            elif st in ("open", "awaiting_confirmation"):
                hub_row["open"] += 1

            is_active = st in ("open", "awaiting_confirmation", "escalated")
            if is_active:
                sla["total_active"] += 1
                if not assignee:
                    sla["unclaimed_open"] += 1
            if st == "open" and c.get("reminder_sent"):
                sla["reminded_awaiting"] += 1
            if st == "open" and not c.get("opted_out") and not c.get("human_takeover") and not db.list_voice_calls(c["id"]):
                sla["voice_eligible_open"] += 1
            if st == "escalated" or c.get("handed_to_ops"):
                sla["human_escalated"] += 1

            if assignee and assignee.get("name"):
                owner_key = str(assignee.get("email") or assignee["name"]).lower()
                owner_name = str(assignee["name"])
                owner_role = str(assignee.get("role") or "Ops")
            elif c.get("handed_to_ops") or st == "escalated":
                owner_key = "__unassigned_desk__"
                owner_name = "Unassigned Desk Queue"
                owner_role = "Needs Owner"
            else:
                owner_key = "__ai_autopilot__"
                owner_name = "Dellivery AI Autopilot"
                owner_role = "Automated Bot"

            row = buckets.setdefault(
                owner_key,
                {
                    "key": owner_key,
                    "name": owner_name,
                    "role": owner_role,
                    "total": 0,
                    "rescued": 0,
                    "active": 0,
                    "escalated": 0,
                },
            )
            row["total"] += 1
            if st == "resolved":
                row["rescued"] += 1
            elif st == "escalated" or c.get("handed_to_ops"):
                row["escalated"] += 1
            elif st in ("open", "awaiting_confirmation"):
                row["active"] += 1

        team_rows = sorted(
            buckets.values(),
            key=lambda x: (x["key"] == "__ai_autopilot__", x["key"] == "__unassigned_desk__", -x["total"]),
        )
        hub_rows = sorted(hub_backlog.values(), key=lambda x: (-(x["open"] + x["escalated"]), -x["total"]))[:8]

        eval_sum = state.get("eval_summary")
        active_key = (state["active_tms_key"] or "").strip()

        sess_user = _session_user(request)
        me_email = str(sess_user.get("email") or "").lower() if sess_user else ""
        my_summary = {"claimed_total": 0, "claimed_rescued": 0, "claimed_active": 0, "claimed_escalated": 0, "urgent_count": 0}
        urgent_orders: list[dict[str, Any]] = []
        pin_map: dict[str, dict[str, Any]] = {}

        for c in convs:
            draft_c = c.get("draft") or {}
            assignee = draft_c.get("assigned_specialist") if isinstance(draft_c, dict) else None
            pflag = draft_c.get("priority_flag") if isinstance(draft_c, dict) else None
            st_c = str(c.get("status") or "open")
            if assignee and me_email and str(assignee.get("email") or "").lower() == me_email:
                my_summary["claimed_total"] += 1
                if st_c == "resolved":
                    my_summary["claimed_rescued"] += 1
                elif st_c == "escalated" or c.get("handed_to_ops"):
                    my_summary["claimed_escalated"] += 1
                elif st_c in ("open", "awaiting_confirmation"):
                    my_summary["claimed_active"] += 1
            if isinstance(pflag, dict) and pflag.get("level") == "urgent" and st_c not in ("resolved", "rto_confirmed", "opted_out"):
                my_summary["urgent_count"] += 1
                urgent_orders.append({
                    "id": c["id"],
                    "awb": c["awb"],
                    "brand": c["brand"],
                    "customer_name": c.get("customer_name") or "Customer",
                    "reason": pflag.get("reason") or "Urgent",
                    "flagged_by": pflag.get("flagged_by") or "Ops Desk",
                })
            pin_val = str(c.get("pincode") or "").strip()
            if pin_val:
                prow = pin_map.setdefault(pin_val, {"pincode": pin_val, "city": c.get("city") or "Metro", "open": 0, "total": 0, "rescued": 0})
                prow["total"] += 1
                if st_c == "resolved":
                    prow["rescued"] += 1
                elif st_c in ("open", "awaiting_confirmation", "escalated"):
                    prow["open"] += 1

        pin_hotspots = sorted(pin_map.values(), key=lambda x: (-x["open"], -x["total"]))[:6]
        return {
            "assumed_rto_cost_inr": cfg.avg_rto_cost_inr,
            "auto_poll_tms": bool(cfg.auto_poll_tms),
            "ai_status": llm_client.status(),
            "sla": sla,
            "my_summary": my_summary,
            "urgent_orders": urgent_orders[:6],
            "pincode_hotspots": pin_hotspots,
            "team_workload": team_rows,
            "hub_backlog": hub_rows,
            "outbox_stats": db.get_outbox_stats(),
            "rate_limit": rate_limiter.stats(active_key) if active_key else {"used": 0, "limit": 29, "remaining": 29, "window_seconds": 60},
            "eval_accuracy_pct": eval_sum.get("accuracy_pct") if isinstance(eval_sum, dict) else None,
        }

    @api.post("/api/ops/claim-next")
    async def ops_claim_next_order(request: Request, payload: OpsClaimNextRequest | None = None):
        user = _reject_customer_session(request, reject_brand=True)
        p = payload or OpsClaimNextRequest()
        candidates = db.list_conversations(
            brand=p.brand if p.brand and p.brand.lower() != "all" else None,
            language=p.language if p.language and p.language.lower() != "all" else None,
            limit=250,
        )
        priority_status = {"escalated": 0, "open": 1, "awaiting_confirmation": 2}
        unclaimed = [
            c for c in candidates
            if str(c.get("status") or "open") in priority_status
            and not (isinstance(c.get("draft"), dict) and c["draft"].get("assigned_specialist", {}).get("name"))
        ]
        unclaimed.sort(key=lambda x: (priority_status.get(str(x.get("status") or "open"), 9), str(x.get("created_at") or "")))
        if not unclaimed:
            return {"claimed": False, "conversation": None, "message": "All open holds already have an owner"}

        target = unclaimed[0]
        draft = dict(target.get("draft") or {})
        assignee_obj = {
            "email": str(user.get("email") if user else "karan@dellivery.in").lower(),
            "name": str(user.get("full_name") if user else "Ops Specialist"),
            "role": str(user.get("role") if user else "Ops Specialist"),
            "hub": str(user.get("hub") if user else "Mumbai Bhiwandi Hub"),
            "claimed_by": str(user.get("full_name") if user else "Ops Specialist"),
            "claimed_at": now_utc_iso(),
        }
        draft["assigned_specialist"] = assignee_obj
        updated = db.update_conversation(target["id"], draft=draft) or target
        db.add_timeline_event(
            awb=target["awb"],
            conversation_id=target["id"],
            source="ops",
            event="OPS_CLAIMED",
            detail=f"Auto-claimed next open hold by {assignee_obj['name']}",
        )
        realtime.broadcast("conversation_updated", {"conversation_id": target["id"], "awb": target["awb"], "action": "claim_next"})
        return {
            "claimed": True,
            "assigned_specialist": assignee_obj,
            "conversation": _sanitize_conversation(updated),
        }

    @api.post("/api/ops/auto-distribute")
    async def ops_auto_distribute_queue(request: Request, payload: OpsAutoDistributeRequest | None = None):
        user = _reject_customer_session(request, reject_brand=True)
        if user and _resolve_role_profile(user.get("role")).get("role_key") == "agent":
            raise HTTPException(status_code=403, detail="Queue rebalancing requires NDR Desk Lead or Executive role.")
        p = payload or OpsAutoDistributeRequest()
        brand_filter = p.brand.strip() if p.brand and p.brand.strip() and p.brand.strip().lower() != "all" else None
        rows = db.list_conversations(brand=brand_filter, limit=250)
        unclaimed = [
            r for r in rows
            if str(r.get("status") or "open") in ("open", "awaiting_confirmation", "escalated")
            and not (isinstance(r.get("draft"), dict) and r["draft"].get("assigned_specialist", {}).get("name"))
        ][: p.limit]

        desk_roster = [
            db.get_user_by_email("karan@dellivery.in"),
            db.get_user_by_email("fatima@dellivery.in"),
        ]
        roster = [u for u in desk_roster if u is not None]
        if not roster and user:
            roster = [user]

        distribution: dict[str, int] = {}
        assigned_awbs: list[str] = []
        for idx, conv in enumerate(unclaimed):
            owner = roster[idx % len(roster)]
            draft = dict(conv.get("draft") or {})
            assignee_obj = {
                "email": str(owner.get("email") or "").lower(),
                "name": str(owner.get("full_name") or "Partner Desk"),
                "role": str(owner.get("role") or "Ops Specialist"),
                "hub": str(owner.get("hub") or "NDR Desk"),
                "claimed_by": str(user.get("full_name") if user else "Hub Lead"),
                "claimed_at": now_utc_iso(),
            }
            draft["assigned_specialist"] = assignee_obj
            db.update_conversation(conv["id"], draft=draft)
            db.add_timeline_event(
                awb=conv["awb"],
                conversation_id=conv["id"],
                source="ops",
                event="OPS_AUTO_ASSIGNED",
                detail=f"Assigned by Desk Lead to {assignee_obj['name']}",
            )
            distribution[assignee_obj["name"]] = distribution.get(assignee_obj["name"], 0) + 1
            assigned_awbs.append(str(conv.get("awb") or conv["id"]))

        realtime.broadcast("metrics_updated", {"action": "auto_distribute", "assigned": len(assigned_awbs)})
        return {"assigned_count": len(assigned_awbs), "distribution": distribution, "assigned_awbs": assigned_awbs}

    @api.post("/api/conversations/{conversation_id}/priority")
    async def set_conversation_priority(request: Request, conversation_id: str, payload: OpsPriorityRequest):
        user = _reject_customer_session(request, reject_brand=True)
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")
        draft = dict(conv.get("draft") or {})
        if payload.priority_level == "urgent":
            draft["priority_flag"] = {
                "level": "urgent",
                "reason": payload.reason.strip() or "Needs immediate desk follow-up",
                "flagged_by": str(user.get("full_name") if user else "Ops Specialist"),
                "flagged_at": now_utc_iso(),
            }
            next_status = "escalated" if conv.get("status") in ("open", "awaiting_confirmation") else conv.get("status")
            updated = db.update_conversation(conversation_id, draft=draft, handed_to_ops=True, status=next_status) or conv
            db.add_timeline_event(
                awb=conv["awb"],
                conversation_id=conversation_id,
                source="ops",
                event="OPS_PRIORITY_ESCALATED",
                detail=f"Urgent flag ({draft['priority_flag']['flagged_by']}): {draft['priority_flag']['reason']}",
            )
        else:
            draft.pop("priority_flag", None)
            updated = db.update_conversation(conversation_id, draft=draft) or conv
            db.add_timeline_event(
                awb=conv["awb"],
                conversation_id=conversation_id,
                source="ops",
                event="OPS_PRIORITY_CLEARED",
                detail="Cleared urgent priority flag",
            )
        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": conv["awb"], "action": "priority_updated"})
        return {"conversation": _sanitize_conversation(updated), "timeline": db.get_timeline(conv["awb"])}

    @api.post("/api/conversations/{conversation_id}/language")
    async def set_ops_conversation_language(request: Request, conversation_id: str, payload: CustomerLanguageRequest):
        user = _reject_customer_session(request, reject_brand=True)
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")
        updated = db.update_conversation(conversation_id, language=payload.language) or conv
        db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conversation_id,
            source="ops",
            event="OPS_LANGUAGE_SWITCHED",
            detail=f"{user.get('full_name') if user else 'Ops'} set language to {payload.language}",
        )
        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": conv["awb"], "action": "language_updated"})
        return {"conversation": _sanitize_conversation(updated), "timeline": db.get_timeline(conv["awb"])}

    @api.post("/api/ops/policy")
    async def update_ops_policy(request: Request, payload: OpsPolicyUpdateRequest):
        user = _reject_customer_session(request, reject_brand=True)
        if user and _resolve_role_profile(user.get("role")).get("role_key") != "executive":
            raise HTTPException(status_code=403, detail="RTO freight cost calibration requires Head of Last-Mile Ops (executive) access.")
        cfg.avg_rto_cost_inr = float(payload.assumed_rto_cost_inr)
        state["eval_summary"] = None
        realtime.broadcast("metrics_updated", {"action": "policy_updated", "assumed_rto_cost_inr": cfg.avg_rto_cost_inr})
        return {"ok": True, "assumed_rto_cost_inr": cfg.avg_rto_cost_inr}

    @api.post("/api/conversations/remind-pending")
    async def remind_pending_conversations(request: Request, payload: RemindPendingRequest | None = None):
        _reject_customer_session(request, reject_brand=True)
        p = payload or RemindPendingRequest()
        brand_filter = p.brand.strip() if p.brand and p.brand.strip() and p.brand.strip().lower() != "all" else None
        open_rows = db.list_conversations(status="open", brand=brand_filter, limit=200)
        sent_awbs: list[str] = []
        skipped = 0
        for row in open_rows:
            if len(sent_awbs) >= p.limit:
                break
            if row.get("reminder_sent") or row.get("opted_out") or row.get("human_takeover"):
                skipped += 1
                continue
            msg = orchestrator.send_single_reminder(row["id"], allow_during_takeover=False)
            if msg:
                sent_awbs.append(str(row.get("awb") or row["id"]))
            else:
                skipped += 1
        realtime.broadcast("metrics_updated", {"action": "bulk_reminder", "sent": len(sent_awbs)})
        return {"sent_count": len(sent_awbs), "skipped_count": skipped, "sent_awbs": sent_awbs}

    @api.post("/api/conversations/{conversation_id}/reminder")
    async def send_reminder_endpoint(request: Request, conversation_id: str):
        _reject_customer_session(request, reject_brand=True)
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")
        if conv.get("reminder_sent"):
            raise HTTPException(status_code=409, detail="Reminder already sent (max 1 allowed per NDR)")
        if conv.get("opted_out"):
            raise HTTPException(status_code=409, detail="Customer opted out (STOP)")
        if conv.get("status") in ("resolved", "rto_confirmed", "opted_out"):
            raise HTTPException(status_code=409, detail="Delivery already finalized; reminder not needed")
        msg = orchestrator.send_single_reminder(conversation_id, allow_during_takeover=True)
        if not msg:
            raise HTTPException(status_code=409, detail="Conversation not eligible for reminder")
        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": conv["awb"], "action": "reminder"})
        return {
            "conversation": _sanitize_conversation(db.get_conversation(conversation_id) or conv),
            "messages": db.get_messages(conversation_id),
            "timeline": db.get_timeline(conv["awb"]),
        }

    @api.post("/api/conversations/{conversation_id}/voice-call")
    async def trigger_voice_call_endpoint(request: Request, conversation_id: str):
        _reject_customer_session(request, reject_brand=True)
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")
        if conv.get("opted_out"):
            raise HTTPException(status_code=409, detail="Customer opted out")
        call = trigger_outbound_voice_call(db, cfg, conv)
        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": conv["awb"], "action": "voice_call"})
        return {
            "voice_call": call,
            "audio_url": f"/api/voice/audio/{conversation_id}?call_id={call['id']}",
            "voice_engine": "gemini" if llm_client.enabled else "web-speech-fallback",
            "conversation": _sanitize_conversation(db.get_conversation(conversation_id) or conv),
            "messages": db.get_messages(conversation_id),
            "timeline": db.get_timeline(conv["awb"]),
            "voice_calls": db.list_voice_calls(conversation_id),
        }

    @api.get("/api/voice/audio/{conversation_id}")
    async def voice_audio_endpoint(conversation_id: str, call_id: str | None = None):
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")
        calls = db.list_voice_calls(conversation_id)
        target_call = next((c for c in calls if call_id and c["id"] == call_id), calls[0] if calls else None)
        script = target_call["script"] if target_call else build_voice_script(conv)
        safe_tts = prepare_safe_tts_text(script, conv)
        cache_key = (
            target_call["id"] if target_call else conversation_id,
            llm_client.api_key[:6] if llm_client.enabled else "none",
            llm_client.tts_model,
            safe_tts,
        )
        cached = state["voice_audio_cache"].get(cache_key)
        if cached:
            wav_bytes, engine_tag = cached
            return Response(
                content=wav_bytes,
                media_type="audio/wav",
                headers={"X-Voice-Engine": engine_tag, "Cache-Control": "no-store"},
            )

        if llm_client.enabled and llm_client.provider == "gemini":
            tts_out = await llm_client.synthesize_speech_wav(safe_tts, conv.get("language") or "en")
            if tts_out:
                wav_bytes, used_model = tts_out
                engine_tag = f"gemini:{used_model}"
                if len(state["voice_audio_cache"]) > 80:
                    state["voice_audio_cache"].clear()
                state["voice_audio_cache"][cache_key] = (wav_bytes, engine_tag)
                return Response(
                    content=wav_bytes,
                    media_type="audio/wav",
                    headers={"X-Voice-Engine": engine_tag, "Cache-Control": "no-store"},
                )

        fallback_wav = build_fallback_ivr_wav()
        return Response(
            content=fallback_wav,
            media_type="audio/wav",
            headers={"X-Voice-Engine": "web-speech-fallback", "Cache-Control": "no-store"},
        )

    @api.post("/api/voice/twiml/{conversation_id}")
    async def voice_twiml_endpoint(conversation_id: str, request: Request):
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")
        gather_url = str(request.base_url).rstrip("/") + f"/api/voice/gather/{conversation_id}"
        xml = build_twiml_response(conv, gather_url)
        return Response(content=xml, media_type="application/xml")

    @api.post("/api/voice/gather/{conversation_id}")
    async def voice_gather_endpoint(
        conversation_id: str,
        request: Request,
        body: VoiceGatherRequest | None = Body(default=None),
    ):
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")
        digits = body.digits if body else None
        call_id = body.call_id if body else None
        if not digits:
            content_type = request.headers.get("content-type", "")
            if "form" in content_type:
                form = await request.form()
                digits = str(form.get("Digits") or form.get("digits") or "")
                call_id = str(form.get("call_id") or call_id or "") or None
        if digits not in ("1", "2", "3"):
            raise HTTPException(status_code=422, detail="DTMF digit must be '1', '2', or '3'")

        api_key = _resolve_conv_tms_key(conv)
        req_client = orchestrator._client_for(api_key, conv.get("tms_base_url"))
        awb = conv["awb"]
        now = now_utc_iso()

        if digits == "1":
            next_d = orchestrator._today_ist() + timedelta(days=1)
            if next_d.weekday() == 6:
                next_d = next_d + timedelta(days=1)
            target_date = next_d.isoformat()
            if api_key:
                await _run_tms_write_safely(
                    req_client.schedule_reattempt(
                        conversation_id=conversation_id,
                        awb=awb,
                        date_str=target_date,
                        slot="morning",
                        note="IVR Voice DTMF Option 1",
                        idempotency_key=f"{conversation_id}-reattempt",
                        api_key=api_key,
                    ),
                    req_client=req_client,
                    conv=conv,
                    event_label="voice_dtmf_1",
                )
            db.update_conversation(
                conversation_id,
                status="resolved",
                outcome_action="reattempt",
                outcome_payload={"action": "reattempt", "date": target_date, "slot": "morning", "channel": "voice"},
                resolved_at=now,
            )
            db.add_timeline_event(
                awb=awb,
                conversation_id=conversation_id,
                source="voice",
                event="REATTEMPT_SCHEDULED",
                detail=f"Voice IVR pressed 1 -> {target_date} morning",
            )
            voice_note = f"IVR Press 1: Re-attempt scheduled for {target_date} (Morning)."
        elif digits == "2":
            pay_link = f"/pay/{awb}"
            if api_key:
                res = await _run_tms_write_safely(
                    req_client.switch_to_prepaid(
                        conversation_id=conversation_id,
                        awb=awb,
                        idempotency_key=f"{conversation_id}-prepaid",
                        api_key=api_key,
                    ),
                    req_client=req_client,
                    conv=conv,
                    event_label="voice_dtmf_2",
                )
                remote_link = res.get("payment_link") or ""
                if remote_link and ".example" not in remote_link:
                    pay_link = remote_link
            db.update_conversation(
                conversation_id,
                status="resolved",
                payment_mode="PREPAID_PENDING",
                payment_link=pay_link,
                outcome_action="prepaid",
                outcome_payload={"action": "prepaid", "payment_link": pay_link, "channel": "voice"},
                resolved_at=now,
            )
            db.add_timeline_event(
                awb=awb,
                conversation_id=conversation_id,
                source="voice",
                event="PAYMENT_LINK_SENT",
                detail=f"Voice IVR pressed 2 -> {pay_link}",
            )
            voice_note = f"IVR Press 2: Online payment link generated ({pay_link})."
        else:
            if api_key:
                await _run_tms_write_safely(
                    req_client.confirm_rto(
                        conversation_id=conversation_id,
                        awb=awb,
                        reason="Customer pressed 3 on IVR voice call",
                        idempotency_key=f"{conversation_id}-rto",
                        api_key=api_key,
                    ),
                    req_client=req_client,
                    conv=conv,
                    event_label="voice_dtmf_3",
                )
            db.update_conversation(
                conversation_id,
                status="rto_confirmed",
                outcome_action="rto",
                outcome_payload={"action": "rto", "channel": "voice"},
                resolved_at=now,
            )
            db.add_timeline_event(
                awb=awb,
                conversation_id=conversation_id,
                source="voice",
                event="RTO_CONFIRMED",
                detail="Voice IVR pressed 3 -> RTO confirmed",
            )
            voice_note = f"IVR Press 3: Order {awb} marked for return (RTO)."

        calls = db.list_voice_calls(conversation_id)
        target_call_id = call_id or (calls[0]["id"] if calls else None)
        if target_call_id:
            db.update_voice_call(
                target_call_id,
                status="completed",
                dtmf_choice=digits,
                transcript=f"{(calls[0].get('transcript') if calls else '')}\n[Customer DTMF {digits}]: {voice_note}".strip(),
            )
        db.add_message(conversation_id, "voice", voice_note, language=conv.get("language"))

        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": awb, "action": f"voice_dtmf_{digits}"})
        return {
            "conversation": _sanitize_conversation(db.get_conversation(conversation_id) or conv),
            "messages": db.get_messages(conversation_id),
            "timeline": db.get_timeline(awb),
            "voice_calls": db.list_voice_calls(conversation_id),
        }

    # --- Pilot Seed, Live TMS Sandbox Controls & Pincode Verification ---

    async def _run_seed_pilot(limit: int) -> tuple[int, int]:
        if not PILOT_NDRS_PATH.exists():
            raise HTTPException(status_code=404, detail="Pilot NDR dataset file missing")

        # Select a balanced sample across all 5 reason codes and 4 languages (en, hinglish, hi, ta)
        lines = [json.loads(l) for l in PILOT_NDRS_PATH.read_text(encoding="utf-8").splitlines() if l.strip()]
        chosen: list[dict[str, Any]] = []
        seen_pairs: set[tuple[str, str]] = set()
        lang_cycle = ["en", "hinglish", "hi", "ta"]
        idx = 0
        for row in lines:
            raw_cust = dict(row.get("customer") or {})
            pref = raw_cust.get("preferred_language")
            lang = pref if pref in ("en", "hi", "ta") else lang_cycle[idx % len(lang_cycle)]
            idx += 1
            reason = row.get("reason_code") or "CUSTOMER_NOT_REACHABLE"
            if (reason, lang) not in seen_pairs:
                seen_pairs.add((reason, lang))
                cloned = dict(row)
                cloned["customer"] = {**raw_cust, "preferred_language": lang}
                chosen.append(cloned)
            if len(chosen) >= limit:
                break
        if len(chosen) < limit:
            seen_ids = {r["ndr_id"] for r in chosen}
            for row in lines:
                if row["ndr_id"] not in seen_ids:
                    raw_cust = dict(row.get("customer") or {})
                    if not raw_cust.get("preferred_language"):
                        raw_cust["preferred_language"] = lang_cycle[len(chosen) % len(lang_cycle)]
                    cloned = dict(row)
                    cloned["customer"] = raw_cust
                    chosen.append(cloned)
                if len(chosen) >= limit:
                    break

        created = 0
        pilot_convs: list[dict[str, Any]] = []
        for row in chosen:
            existing = db.get_conversation_by_ndr_id(row["ndr_id"])
            if existing:
                pilot_convs.append(existing)
                continue
            started = await orchestrator.start_conversation_from_ndr(
                ndr=row,
                tms_api_key="",  # Synthetic pilot dataset entries live in local SQLite, not remote TMS tenants
                tms_base_url="local://pilot",
                dedupe_by_ndr=True,
            )
            pilot_convs.append(started["conversation"])
            created += 1

        # If these pilot rows are completely untouched (no customer turns yet), replay realistic mixed outcomes
        untouched = [c for c in pilot_convs if c.get("status") == "open" and len(db.get_messages(c["id"])) <= 1]
        if untouched and (created > 0 or len(untouched) >= max(4, len(pilot_convs) // 2)):
            for i, conv in enumerate(untouched):
                cid = conv["id"]
                lang = conv.get("language") or "en"
                reason = conv.get("reason_code") or "CUSTOMER_NOT_REACHABLE"
                if i % 6 == 5:
                    # Leave fresh 'open' conversations across languages for live testing
                    continue
                if i % 6 == 4:
                    # Single reminder + automated outbound IVR call + team escalation
                    orchestrator.send_single_reminder(cid)
                    trigger_outbound_voice_call(db, cfg, db.get_conversation(cid) or conv)
                    db.update_conversation(cid, status="escalated", handed_to_ops=True)
                    continue

                if reason == "CUSTOMER_REFUSED" and i < 12:
                    rto_turn = {
                        "hi": ("अब नहीं चाहिए, वापस ले जाइए।", "हाँ, सही है"),
                        "hinglish": ("Maine order nahi kiya tha, cancel kar do.", "Haan sahi hai"),
                        "ta": ("நான் இதை ஆர்டர் செய்யவில்லை. ரத்து செய்யுங்கள்.", "ஆம், சரி"),
                    }.get(lang, ("I never ordered this. Cancel it.", "Yes, correct"))
                    await orchestrator.process_customer_message(conversation_id=cid, text=rto_turn[0])
                    await orchestrator.process_customer_message(conversation_id=cid, text=rto_turn[1])
                elif reason == "ADDRESS_ISSUE":
                    addr_turn = {
                        "hinglish": (
                            "Address galat hai. Flat 302, Shanti Apartments, Sector 21, Reliance Fresh ke paas, pincode 226010",
                            "Haan sahi hai",
                        ),
                        "hi": (
                            "पता गलत है। फ्लैट 302, शांति अपार्टमेंट्स, सेक्टर 21, SBI ATM के पास, पिनकोड 560038",
                            "हाँ, सही है",
                        ),
                        "ta": (
                            "முகவரி தவறு. B-17, Green Park Extension, Hanuman temple அருகில், பின்கோடு 600020",
                            "ஆம், சரி",
                        ),
                    }.get(
                        lang,
                        (
                            "The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038",
                            "Yes, correct",
                        ),
                    )
                    await orchestrator.process_customer_message(conversation_id=cid, text=addr_turn[0])
                    await orchestrator.process_customer_message(conversation_id=cid, text=addr_turn[1])
                elif reason == "COD_NOT_READY":
                    upi_turn = {
                        "hi": ("नकद नहीं था। क्या मैं ऑनलाइन भुगतान कर सकता हूँ?", "हाँ, सही है"),
                        "hinglish": ("Cash ready nahi hai, online UPI se pay kar sakta hoon?", "Haan sahi hai"),
                        "ta": ("பணம் இல்லை. ஆன்லைனில் செலுத்தலாமா?", "ஆம், சரி"),
                    }.get(lang, ("I don't have cash ready. Can I pay online via UPI link?", "Yes, correct"))
                    await orchestrator.process_customer_message(conversation_id=cid, text=upi_turn[0])
                    if i not in (3, 12):
                        await orchestrator.process_customer_message(conversation_id=cid, text=upi_turn[1])
                else:
                    reattempt_turn = {
                        "hi": ("हाँ चाहिए, परसों शाम में आ जाइए।", "हाँ, सही है"),
                        "hinglish": ("Main ghar pe nahi tha, parso subah theek hai", "Haan sahi hai"),
                        "ta": ("நாளை மறுநாள் காலை", "ஆம், சரி"),
                    }.get(lang, ("I was travelling. Deliver day after tomorrow in the evening please", "Yes, correct"))
                    await orchestrator.process_customer_message(conversation_id=cid, text=reattempt_turn[0])
                    if i not in (3, 9, 12):
                        await orchestrator.process_customer_message(conversation_id=cid, text=reattempt_turn[1])

                # Apply realistic staggered resolution duration (75s..210s) on resolved pilot records
                refreshed = db.get_conversation(cid)
                if refreshed and refreshed.get("resolved_at"):
                    r_dt = datetime.fromisoformat(refreshed["resolved_at"].replace("Z", "+00:00"))
                    c_dt = r_dt - timedelta(seconds=75 + ((i * 29) % 135))
                    db.update_conversation(cid, created_at=c_dt.isoformat().replace("+00:00", "Z"))
        return created, len(db.list_conversations(limit=500))

    @api.post("/api/conversations/seed-pilot")
    async def seed_pilot_conversations(request: Request, payload: SeedPilotRequest | None = None):
        _reject_customer_session(request, reject_brand=True)
        limit = payload.limit if payload else 18
        created, total = await _run_seed_pilot(limit)
        realtime.broadcast("metrics_updated", {"created": created})
        return {"created": created, "total": total}

    @api.post("/api/admin/reset-db")
    async def reset_database(request: Request, payload: ResetDatabaseRequest | None = None):
        """Clear runtime shipments/chats/claims/outbox and restore clean seed state (Ops Lead/Executive)."""
        user = _reject_customer_session(request, reject_brand=True)
        if user:
            role_key = _resolve_role_profile(user.get("role")).get("role_key")
            if role_key == "agent":
                raise HTTPException(
                    status_code=403,
                    detail="Database reset requires NDR Desk Lead or Executive privileges.",
                )
        p = payload or ResetDatabaseRequest()
        keep_ids: list[str] = []
        if p.preserve_demo_users:
            keep_ids.extend(["USR-ANANYA", "USR-BOAT", "USR-KARAN", "USR-FATIMA", "USR-RITU"])
        if user and user.get("id"):
            keep_ids.append(str(user["id"]))

        cleared = db.reset_runtime_data(
            keep_user_ids=keep_ids or None,
            reset_brand_configs=p.reset_brands,
        )
        seed_brand_configs(db)
        _seed_default_users(db)
        state["eval_summary"] = None

        seeded_created = 0
        total = 0
        if p.seed_pilot:
            seeded_created, total = await _run_seed_pilot(p.seed_limit)
        else:
            total = len(db.list_conversations(limit=500))

        realtime.broadcast("database_reset", {"seed_pilot": p.seed_pilot, "total": total})
        return {
            "ok": True,
            "cleared": cleared,
            "seeded_created": seeded_created,
            "total": total,
            "brand_configs_count": len(db.list_brand_configs()),
        }

    @api.post("/api/prototype/reset")
    async def reset_prototype_demo(request: Request):
        """Reset all interactive prototype actions across every portal back to clean baseline deliveries & rules."""
        user = _require_session_user(request)
        keep_ids = ["USR-ANANYA", "USR-BOAT", "USR-KARAN", "USR-FATIMA", "USR-RITU"]
        if user and user.get("id") and str(user["id"]) not in keep_ids:
            keep_ids.append(str(user["id"]))

        cleared = db.reset_runtime_data(
            keep_user_ids=keep_ids,
            reset_brand_configs=True,
            reset_customer_artifacts=True,
        )
        seed_brand_configs(db)
        _seed_default_users(db)
        cfg.avg_rto_cost_inr = 175.0
        cfg.auto_poll_tms = False
        state["eval_summary"] = None

        seeded_created, total = await _run_seed_pilot(18)
        actor_role = _resolve_role_profile(user.get("role")).get("role_key") if user else "demo"
        realtime.broadcast(
            "database_reset",
            {"seed_pilot": True, "prototype_reset": True, "total": total, "actor_role": actor_role},
        )
        return {
            "ok": True,
            "prototype_reset": True,
            "actor_role": actor_role,
            "cleared": cleared,
            "seeded_created": seeded_created,
            "total": total,
            "assumed_rto_cost_inr": cfg.avg_rto_cost_inr,
            "brand_configs_count": len(db.list_brand_configs()),
        }

    @api.get("/api/pincodes/{pincode}")
    async def check_pincode_endpoint(pincode: str, tms_api_key: str | None = None):
        return await _check_pincode_serviceable(pincode, tms_api_key)

    @api.get("/api/brands")
    async def list_brands(request: Request):
        user = _reject_customer_session(request)
        brand_scope = _resolve_entity_brand(user)
        all_brands = db.list_brand_configs()
        if brand_scope:
            scoped = [b for b in all_brands if b["brand"].lower() == brand_scope.lower()]
            return {"brands": scoped or [get_effective_brand_config(db, brand_scope)]}
        return {"brands": all_brands}

    @api.put("/api/brands/{brand}")
    async def update_brand_config(brand: str, request: Request, payload: BrandConfigUpdateRequest):
        user = _reject_customer_session(request)
        brand_scope = _resolve_entity_brand(user)
        if brand_scope and brand.lower() != brand_scope.lower():
            raise HTTPException(status_code=403, detail=f"You can only modify rules belonging to {brand_scope}.")
        cfg_row = db.upsert_brand_config(
            {
                "brand": brand,
                "tone": payload.tone,
                "allowed_actions": payload.allowed_actions,
                "languages": payload.languages,
                "voice_fallback_enabled": payload.voice_fallback_enabled,
                "max_reattempt_days": payload.max_reattempt_days,
                "ops_escalation_note": payload.ops_escalation_note,
            }
        )
        realtime.broadcast("brand_updated", {"brand": brand})
        return {"brand_config": cfg_row}

    @api.post("/api/brands/{brand}/preview-message")
    async def preview_brand_policy_message(brand: str, request: Request, payload: BrandPreviewMessageRequest):
        user = _reject_customer_session(request)
        brand_scope = _resolve_entity_brand(user)
        if brand_scope and brand.lower() != brand_scope.lower():
            raise HTTPException(status_code=403, detail=f"You can only simulate rules belonging to {brand_scope}.")
        saved_cfg = get_effective_brand_config(db, brand)
        effective_cfg = {
            **saved_cfg,
            "tone": payload.tone or saved_cfg.get("tone", "friendly"),
            "allowed_actions": payload.allowed_actions if payload.allowed_actions is not None else saved_cfg.get("allowed_actions", []),
            "voice_fallback_enabled": payload.voice_fallback_enabled if payload.voice_fallback_enabled is not None else saved_cfg.get("voice_fallback_enabled", True),
            "max_reattempt_days": payload.max_reattempt_days or saved_cfg.get("max_reattempt_days", 3),
        }
        sample_conv = {
            "brand": brand,
            "awb": "DLVPREVIEW01",
            "cod_amount": 899,
            "items": [{"name": f"{brand} Bestseller", "qty": 1}],
            "reason_code": payload.reason_code,
            "courier_remark": "",
            "language": payload.language,
        }
        message = orchestrator._build_opening_message(sample_conv, effective_cfg)
        return {
            "brand": brand,
            "language": payload.language,
            "reason_code": payload.reason_code,
            "tone": effective_cfg["tone"],
            "voice_fallback_enabled": bool(effective_cfg["voice_fallback_enabled"]),
            "allowed_actions": effective_cfg["allowed_actions"],
            "max_reattempt_days": effective_cfg["max_reattempt_days"],
            "message": message,
        }

    @api.post("/api/tms/sandbox-tenant")
    async def create_live_sandbox_tenant(request: Request, payload: SandboxTenantRequest | None = None):
        _reject_customer_session(request, reject_brand=True)
        name = payload.name if payload else "dellivery-ops-console"
        if client._external_client is not None:
            data = await client.create_sandbox_tenant(name)
        else:
            fast_remote = TMSClient(
                base_url=client.base_url,
                rate_limiter=rate_limiter,
                max_retries=2,
                base_backoff=0.1,
                timeout_seconds=3.5,
            )
            try:
                data = await fast_remote.create_sandbox_tenant(name)
            except TMSError as exc:
                logger.warning("Upstream TMS tenant endpoint failed (%s); falling back to built-in local TMS sandbox", exc)
                data = local_tms.create_tenant(name)
                data["fallback_reason"] = str(exc)

        if data.get("api_key"):
            state["active_tms_key"] = data["api_key"]
            client.api_key = data["api_key"]
            cfg.tms_api_key = data["api_key"]
        return data

    @api.post("/api/tms/config")
    async def configure_tms(request: Request, payload: TMSConfigRequest):
        _reject_customer_session(request, reject_brand=True)
        new_key = payload.tms_api_key.strip()
        if len(new_key) < 4:
            raise HTTPException(status_code=422, detail="TMS API key must be at least 4 characters")

        clean_base = payload.tms_base_url.strip().rstrip("/") if payload.tms_base_url else None
        if clean_base:
            if not (clean_base.startswith("https://") or clean_base.startswith("http://")):
                raise HTTPException(status_code=422, detail="TMS base URL must start with http:// or https://")
            client.base_url = clean_base
            cfg.tms_base_url = clean_base

        state["active_tms_key"] = new_key
        client.api_key = new_key
        cfg.tms_api_key = new_key

        persisted_env = False
        if payload.persist_to_env and tms_client is None and not local_tms.is_local_key(new_key):
            persisted_env = _persist_env_setting("TMS_API_KEY", new_key)
            if clean_base:
                _persist_env_setting("TMS_BASE_URL", clean_base)
            get_settings.cache_clear()

        verified = False
        total_ndrs: int | None = None
        verify_error: str | None = None
        if payload.verify:
            try:
                if client._external_client is None and not local_tms.is_local_key(new_key):
                    verify_client = TMSClient(
                        base_url=client.base_url,
                        api_key=new_key,
                        rate_limiter=rate_limiter,
                        max_retries=2,
                        base_backoff=0.1,
                        timeout_seconds=4.0,
                    )
                else:
                    verify_client = _resolve_tms_client(new_key, client.base_url)
                res = await verify_client.list_ndrs(status="open", page=1, per_page=1, api_key=new_key)
                verified = True
                total_ndrs = int(res.get("total", len(res.get("data", []))))
            except TMSError as exc:
                verify_error = str(exc)

        realtime.broadcast("metrics_updated", {"action": "tms_config"})
        return {
            "has_tms_api_key": True,
            "tms_base_url": client.base_url,
            "tms_key_masked": _mask_tms_key(new_key),
            "tms_mode": (
                "local_sandbox"
                if local_tms.is_local_key(new_key)
                else "live_sandbox"
            ),
            "verified": verified,
            "total_ndrs": total_ndrs,
            "verify_error": verify_error,
            "persisted_env": persisted_env,
        }

    @api.post("/api/tms/sandbox-ndr")
    async def create_live_sandbox_ndr(request: Request, payload: SandboxNDRRequest):
        _reject_customer_session(request, reject_brand=True)
        key = (payload.tms_api_key or state["active_tms_key"] or "").strip()
        if not key:
            raise HTTPException(status_code=400, detail="Create/provide a tms_api_key first")
        try:
            if client._external_client is None and local_tms.is_local_key(key):
                created = local_tms.create_ndr(
                    key,
                    reason_code=payload.reason_code,
                    language=payload.language,
                    customer_name=payload.customer_name,
                )
                if not created:
                    raise HTTPException(status_code=401, detail="Invalid local TMS API key")
            else:
                req_client = _resolve_tms_client(key)
                created = await req_client.create_sandbox_ndr(
                    reason_code=payload.reason_code,
                    language=payload.language,
                    customer_name=payload.customer_name,
                    api_key=key,
                )
            awb = created.get("awb")
            if not awb:
                raise HTTPException(status_code=502, detail=f"Unexpected sandbox NDR response: {created}")
            started = await orchestrator.start_conversation_for_awb(awb=awb, tms_api_key=key)
        except TMSError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

        conv = started["conversation"]
        realtime.broadcast("conversation_updated", {"conversation_id": conv["id"], "awb": conv["awb"], "action": "sandbox_ndr"})
        return {
            "sandbox_ndr": created,
            "conversation": _sanitize_conversation(conv),
            "messages": db.get_messages(conv["id"]),
            "timeline": db.get_timeline(conv["awb"]),
        }

    @api.get("/api/tms/status")
    async def get_tms_diagnostics(request: Request):
        _reject_customer_session(request, reject_brand=True)
        payload = _build_health_payload()
        payload["recent_outbox"] = db.list_outbox(limit=12)
        payload["webhook_endpoint"] = str(request.base_url).rstrip("/") + "/api/webhooks/tms"
        return payload

    @api.post("/api/tms/ping")
    async def ping_tms_connection(request: Request):
        _reject_customer_session(request, reject_brand=True)
        key = (state["active_tms_key"] or "").strip()
        if not key:
            raise HTTPException(status_code=400, detail="Configure or create a TMS API key first")
        t0 = time.monotonic()
        try:
            if client._external_client is None and not local_tms.is_local_key(key):
                ping_client = TMSClient(
                    base_url=client.base_url,
                    api_key=key,
                    rate_limiter=rate_limiter,
                    max_retries=2,
                    base_backoff=0.1,
                    timeout_seconds=4.5,
                )
            else:
                ping_client = _resolve_tms_client(key, client.base_url)
            res = await ping_client.list_ndrs(status="open", page=1, per_page=1, api_key=key)
            pin = await ping_client.check_pincode("560038", api_key=key)
            latency_ms = round((time.monotonic() - t0) * 1000.0, 1)
            return {
                "ok": True,
                "latency_ms": latency_ms,
                "tms_mode": "local_sandbox" if local_tms.is_local_key(key) else "live_sandbox",
                "tms_base_url": client.base_url,
                "total_open_ndrs": int(res.get("total", len(res.get("data", [])))),
                "pincode_probe": pin,
                "rate_limit": rate_limiter.stats(key),
            }
        except TMSError as exc:
            latency_ms = round((time.monotonic() - t0) * 1000.0, 1)
            return {
                "ok": False,
                "latency_ms": latency_ms,
                "tms_mode": "local_sandbox" if local_tms.is_local_key(key) else "live_sandbox",
                "tms_base_url": client.base_url,
                "error": str(exc),
                "rate_limit": rate_limiter.stats(key),
            }

    @api.post("/api/tms/auto-poll")
    async def toggle_tms_auto_poll(request: Request, payload: TMSAutoPollRequest):
        _reject_customer_session(request, reject_brand=True)
        cfg.auto_poll_tms = bool(payload.enabled)
        if payload.interval_seconds is not None:
            cfg.poll_interval_seconds = int(payload.interval_seconds)
        if cfg.auto_poll_tms and (not poller._task or poller._task.done()):
            poller.start()
        if payload.persist_to_env and tms_client is None:
            _persist_env_setting("AUTO_POLL_TMS", "true" if cfg.auto_poll_tms else "false")
            _persist_env_setting("POLL_INTERVAL_SECONDS", str(cfg.poll_interval_seconds))
            get_settings.cache_clear()
        realtime.broadcast("tms_updated", {"action": "auto_poll", "enabled": cfg.auto_poll_tms})
        return {
            "auto_poll_tms": bool(cfg.auto_poll_tms),
            "poll_interval_seconds": int(cfg.poll_interval_seconds),
            "background_poller_running": bool(poller._task and not poller._task.done()),
        }

    @api.post("/api/tms/config/clear")
    async def clear_tms_config(request: Request, payload: TMSClearConfigRequest | None = None):
        _reject_customer_session(request, reject_brand=True)
        state["active_tms_key"] = ""
        client.api_key = ""
        cfg.tms_api_key = ""
        cfg.auto_poll_tms = False
        if payload and payload.persist_to_env and tms_client is None:
            _persist_env_setting("TMS_API_KEY", "")
            _persist_env_setting("AUTO_POLL_TMS", "false")
            get_settings.cache_clear()
        realtime.broadcast("tms_updated", {"action": "tms_cleared"})
        return {"has_tms_api_key": False, "tms_mode": "unconfigured"}

    @api.get("/api/tms/outbox")
    async def get_tms_outbox(request: Request, awb: str | None = None, limit: int = Query(default=20, ge=1, le=100)):
        _reject_customer_session(request, reject_brand=True)
        return {
            "stats": db.get_outbox_stats(),
            "entries": db.list_outbox(awb=awb, limit=limit),
        }

    @api.post("/api/tms/outbox/retry")
    async def retry_failed_tms_outbox(request: Request):
        user = _reject_customer_session(request, reject_brand=True)
        if user and _resolve_role_profile(user.get("role")).get("role_key") == "agent":
            raise HTTPException(status_code=403, detail="Outbox retry requires Lead or Executive role.")
        key = (state["active_tms_key"] or "").strip()
        if not key:
            raise HTTPException(status_code=400, detail="Configure a TMS API key first to retry outbox writes.")

        req_client = _resolve_tms_client(key)
        failed_entries = [row for row in db.list_outbox(limit=60) if row.get("status") == "failed"][:15]
        retried = 0
        succeeded = 0
        still_failed = 0
        for row in failed_entries:
            conv = db.get_conversation(row.get("conversation_id") or "")
            if not conv or str(conv.get("tms_base_url") or "").startswith("local://"):
                continue
            action = row.get("action") or ""
            payload_obj = row.get("payload") or row.get("request") or {}
            idem = str(row.get("idempotency_key") or "")
            awb = str(row.get("awb") or conv["awb"])
            retried += 1
            try:
                if action == "reattempt":
                    await req_client.schedule_reattempt(
                        conversation_id=conv["id"],
                        awb=awb,
                        date_str=str(payload_obj.get("date") or ""),
                        slot=str(payload_obj.get("slot") or "morning"),
                        note=str(payload_obj.get("note") or "Outbox retry"),
                        idempotency_key=idem,
                        api_key=key,
                    )
                elif action == "address_update":
                    await req_client.update_address(
                        conversation_id=conv["id"],
                        awb=awb,
                        line1=str(payload_obj.get("line1") or conv.get("address_line1") or ""),
                        landmark=str(payload_obj.get("landmark") or ""),
                        city=str(payload_obj.get("city") or conv.get("city") or ""),
                        pincode=str(payload_obj.get("pincode") or conv.get("pincode") or ""),
                        idempotency_key=idem,
                        api_key=key,
                    )
                elif action == "prepaid":
                    await req_client.switch_to_prepaid(
                        conversation_id=conv["id"],
                        awb=awb,
                        idempotency_key=idem,
                        api_key=key,
                    )
                elif action == "rto":
                    await req_client.confirm_rto(
                        conversation_id=conv["id"],
                        awb=awb,
                        reason=str(payload_obj.get("reason") or "Outbox retry RTO"),
                        idempotency_key=idem,
                        api_key=key,
                    )
                elif action == "opt_out":
                    await req_client.opt_out(
                        conversation_id=conv["id"],
                        awb=awb,
                        idempotency_key=idem,
                        api_key=key,
                    )
                succeeded += 1
            except TMSError:
                still_failed += 1

        realtime.broadcast("tms_updated", {"action": "outbox_retry", "retried": retried, "succeeded": succeeded})
        return {
            "retried": retried,
            "succeeded": succeeded,
            "still_failed": still_failed,
            "stats": db.get_outbox_stats(),
        }

    @api.get("/api/tms/shipments/{awb}")
    async def lookup_live_tms_shipment(request: Request, awb: str):
        _reject_customer_session(request, reject_brand=True)
        clean_awb = awb.strip()
        if not clean_awb:
            raise HTTPException(status_code=422, detail="AWB is required")
        key = (state["active_tms_key"] or "").strip()
        if not key:
            raise HTTPException(status_code=400, detail="Configure or create a TMS API key first")
        req_client = _resolve_tms_client(key)
        try:
            shipment = await req_client.get_shipment(clean_awb, api_key=key)
        except TMSError as exc:
            status = exc.status_code if exc.status_code in (400, 401, 403, 404) else 502
            raise HTTPException(status_code=status, detail=str(exc)) from exc
        local_conv = db.get_latest_conversation_by_awb(clean_awb)
        return {
            "shipment": shipment,
            "local_conversation": _sanitize_conversation(local_conv) if local_conv else None,
            "outbox_entries": db.list_outbox(awb=clean_awb, limit=10),
        }

    @api.post("/api/tms/webhooks/register")
    async def register_tms_webhook_proxy(request: Request, payload: TMSWebhookRegisterRequest):
        _reject_customer_session(request, reject_brand=True)
        key = (payload.tms_api_key or state["active_tms_key"] or "").strip()
        if not key:
            raise HTTPException(status_code=400, detail="Configure or create a TMS API key first")
        target_url = payload.url.strip()
        if not (target_url.startswith("http://") or target_url.startswith("https://")):
            raise HTTPException(status_code=422, detail="Webhook URL must start with http:// or https://")
        req_client = _resolve_tms_client(key)
        try:
            res = await req_client.register_webhook(target_url, api_key=key)
            return {"registered": True, "url": target_url, "tms_response": res}
        except TMSError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @api.post("/api/tms/webhooks/test-push")
    async def simulate_tms_webhook_push(request: Request, payload: TMSWebhookTestRequest | None = None):
        _reject_customer_session(request, reject_brand=True)
        p = payload or TMSWebhookTestRequest()
        seq = uuid.uuid4().hex[:6].upper()
        awb = f"DLVWH{seq}"
        ndr = {
            "ndr_id": f"NDRWH{seq}",
            "awb": awb,
            "brand": p.brand or "boAt",
            "reason_code": p.reason_code or "CUSTOMER_NOT_REACHABLE",
            "courier_remark": f"Webhook pushed: {p.reason_code}",
            "attempt_no": 1,
            "attempted_at": now_utc_iso(),
            "payment_mode": "COD",
            "cod_amount": 849,
            "customer": {
                "name": p.customer_name or "Riya Sharma",
                "phone": "9812345678",
                "preferred_language": p.language or "hinglish",
            },
            "address": {"line1": "24B Indiranagar 100ft Rd", "city": "Bengaluru", "pincode": "560038"},
            "items": [{"sku": "SKU-WH-1", "name": "Airdopes 141 ANC", "qty": 1}],
        }
        started = await orchestrator.start_conversation_from_ndr(
            ndr=ndr,
            tms_api_key=state["active_tms_key"] or "",
            tms_base_url="local://webhook-test",
            dedupe_by_ndr=True,
        )
        conv = started["conversation"]
        realtime.broadcast("conversation_updated", {"conversation_id": conv["id"], "awb": conv["awb"], "action": "webhook"})
        return {
            "accepted": True,
            "conversation": _sanitize_conversation(conv),
            "messages": db.get_messages(conv["id"]),
        }

    @api.post("/api/tms/poll")
    async def trigger_poll(request: Request, payload: PollRequest | None = None):
        _reject_customer_session(request, reject_brand=True)
        p = payload or PollRequest()
        key = (p.tms_api_key or state["active_tms_key"] or "").strip()
        if not key:
            raise HTTPException(status_code=400, detail="No TMS API key configured")
        try:
            res = await poller.poll_once(status=p.status, max_pages=p.max_pages, per_page=p.per_page, api_key=key)
            realtime.broadcast("metrics_updated", {"action": "tms_poll"})
            return res
        except TMSError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @api.post("/api/webhooks/tms")
    async def receive_tms_webhook(request: Request):
        body = await request.json()
        if isinstance(body, dict):
            if isinstance(body.get("data"), dict):
                ndr_payload = body["data"]
            elif isinstance(body.get("ndr"), dict):
                ndr_payload = body["ndr"]
            else:
                ndr_payload = body
        else:
            ndr_payload = None
        if not isinstance(ndr_payload, dict) or "awb" not in ndr_payload:
            raise HTTPException(status_code=422, detail="Webhook body must contain an NDR object with awb")
        res = await orchestrator.start_conversation_from_ndr(
            ndr=ndr_payload,
            tms_api_key=state["active_tms_key"] or "",
            tms_base_url=client.base_url,
            dedupe_by_ndr=True,
        )
        realtime.broadcast("conversation_updated", {"conversation_id": res["conversation"]["id"], "awb": res["conversation"]["awb"], "action": "webhook"})
        return {
            "accepted": True,
            "conversation_id": res["conversation"]["id"],
            "new_messages": len(res["messages"]),
        }

    @api.get("/api/eval/summary")
    async def eval_summary(request: Request, refresh: bool = False):
        _reject_customer_session(request, reject_brand=True)
        if state["eval_summary"] is None or refresh:
            state["eval_summary"] = await run_300_eval(db_path=":memory:")
        return state["eval_summary"]

    # --- Customer-Only Self-Service APIs (Strictly Scoped & Minimized DTOs) ---

    @api.get("/api/customer/catalog")
    async def customer_browse_catalog(request: Request, category: str | None = None, q: str | None = None):
        _require_session_user(request)
        return {
            "products": list_catalog(category=category, query=q),
            "categories": list_categories(),
            "working_dates": _next_working_dates(orchestrator._today_ist(), count=5),
        }

    async def _create_customer_storefront_order(
        *,
        user: dict[str, Any],
        item_inputs: list[tuple[dict[str, Any], int]],
        payment_mode: str,
        address_line1: str,
        landmark: str,
        pincode: str,
        delivery_slot: str,
        language: str,
        delivery_date: str | None = None,
        delivery_note: str = "",
        save_address: bool = False,
        address_label: str = "Home",
    ) -> dict[str, Any]:
        pin_check = await _check_pincode_serviceable(pincode)
        if not pin_check.get("serviceable"):
            raise HTTPException(status_code=422, detail=f"Sorry, we do not deliver to PIN code {pincode} yet.")

        city = str(pin_check.get("city") or user.get("hub") or "Bengaluru")
        total_inr = round(sum(float(prod["price_inr"]) * qty for prod, qty in item_inputs), 2)
        working = _next_working_dates(orchestrator._today_ist(), count=5)
        valid_dates = {str(w.get("date") or "") for w in working}
        target_date = (
            delivery_date.strip()
            if delivery_date and delivery_date.strip() in valid_dates
            else (working[0]["date"] if working else orchestrator._today_ist().isoformat())
        )
        conv_id = f"CONV-SHOP-{uuid.uuid4().hex[:10]}"
        awb = f"DLVSHOP{uuid.uuid4().hex[:6].upper()}"
        now = now_utc_iso()

        user_prefs = db.get_customer_preferences(user["id"])
        clean_note = (delivery_note or "").strip()
        is_prepaid = payment_mode == "PREPAID"
        txn_id = f"TXN{uuid.uuid4().hex[:10].upper()}" if is_prepaid else None
        draft: dict[str, Any] = {
            "landmark": landmark.strip(),
            "order_origin": "customer_storefront",
            "delivery_preferences": {
                "leave_at_gate": bool(user_prefs.get("leave_at_gate", False)),
                "call_before_arrival": bool(user_prefs.get("call_before_delivery", True)),
                "no_doorbell": False,
                "safe_drop_otp": False,
                "drop_mode": "security_gate" if user_prefs.get("leave_at_gate") else "doorstep",
                "pickup_point": "",
                "alternate_contact": "",
                "delivery_note": clean_note,
            },
        }
        if is_prepaid and txn_id:
            draft["payment_receipt"] = {
                "txn_id": txn_id,
                "app": "upi",
                "app_label": "UPI Online",
                "paid_at": now,
                "amount_inr": total_inr,
            }

        outcome_payload = {
            "action": "reattempt",
            "date": target_date,
            "slot": delivery_slot,
            **({"txn_id": txn_id, "paid_at": now} if txn_id else {}),
        }
        items_list = [
            {
                "sku": prod["sku"],
                "product_id": prod["id"],
                "name": prod["name"],
                "brand": prod["brand"],
                "qty": qty,
                "unit_price_inr": float(prod["price_inr"]),
            }
            for prod, qty in item_inputs
        ]
        primary_brand = item_inputs[0][0]["brand"]
        summary_label = (
            item_inputs[0][0]["name"]
            if len(item_inputs) == 1
            else f"{item_inputs[0][0]['name']} + {len(item_inputs) - 1} more"
        )

        created = db.create_conversation(
            {
                "id": conv_id,
                "ndr_id": f"ORD-{awb}",
                "awb": awb,
                "brand": primary_brand,
                "reason_code": "FUTURE_DELIVERY_REQUESTED",
                "attempt_no": 1,
                "payment_mode": "PREPAID" if is_prepaid else "COD",
                "cod_amount": total_inr,
                "customer_name": user.get("full_name") or "Shopper",
                "customer_phone": None,
                "language": language,
                "address_line1": address_line1.strip(),
                "city": city,
                "pincode": pincode,
                "items": items_list,
                "status": "resolved",
                "outcome_action": "reattempt",
                "outcome_payload": outcome_payload,
                "draft": draft,
                "tms_api_key": "",
                "tms_base_url": "local://shop",
                "resolved_at": now,
            }
        )
        db.claim_customer_parcel(user["id"], conv_id)

        if save_address:
            db.save_customer_address(
                user_id=user["id"],
                label=address_label or "Home",
                recipient_name=str(user.get("full_name") or ""),
                address_line1=address_line1,
                landmark=landmark,
                city=city,
                pincode=pincode,
                make_default=True,
            )

        slot_txt = _SLOT_DISPLAY.get(delivery_slot, "Morning (9 AM – 1 PM)")
        pay_txt = f"Paid ₹{int(total_inr)} online" if is_prepaid else f"Pay ₹{int(total_inr)} at delivery"
        db.add_timeline_event(
            awb=awb,
            conversation_id=conv_id,
            source="customer",
            event="ORDER_PLACED",
            detail=f"{summary_label} · Scheduled {_format_customer_date_label(target_date)} ({slot_txt}) · {pay_txt}",
        )
        db.add_message(
            conv_id,
            "agent",
            f"Order confirmed for {summary_label} (Tracking #{awb})! Delivery set for {_format_customer_date_label(target_date)} · {slot_txt}. {pay_txt}.",
            language=language,
        )
        refreshed = db.get_conversation(conv_id) or created
        realtime.broadcast("conversation_updated", {"conversation_id": conv_id, "awb": awb, "action": "shop_order"})
        return _build_customer_dto(refreshed)

    @api.post("/api/customer/shop/orders", status_code=201)
    async def customer_place_shop_order(request: Request, payload: CustomerPlaceOrderRequest):
        user = _require_session_user(request)
        prod = CATALOG_BY_ID.get(payload.product_id)
        if not prod:
            raise HTTPException(status_code=404, detail="Selected product is no longer available.")
        order = await _create_customer_storefront_order(
            user=user,
            item_inputs=[(prod, payload.quantity)],
            payment_mode=payload.payment_mode,
            address_line1=payload.address_line1,
            landmark=payload.landmark,
            pincode=payload.pincode,
            delivery_slot=payload.delivery_slot,
            language=payload.language,
            delivery_date=payload.delivery_date,
            delivery_note=payload.delivery_note,
            save_address=payload.save_address,
            address_label=payload.address_label,
        )
        return {"order": order}

    @api.post("/api/customer/shop/cart-order", status_code=201)
    async def customer_place_cart_order(request: Request, payload: CustomerCartOrderRequest):
        user = _require_session_user(request)
        merged: dict[str, int] = {}
        for item in payload.items:
            if item.product_id not in CATALOG_BY_ID:
                raise HTTPException(status_code=404, detail=f"Product {item.product_id} is no longer available.")
            merged[item.product_id] = min(10, merged.get(item.product_id, 0) + item.quantity)
        resolved = [(CATALOG_BY_ID[pid], qty) for pid, qty in merged.items()]
        order = await _create_customer_storefront_order(
            user=user,
            item_inputs=resolved,
            payment_mode=payload.payment_mode,
            address_line1=payload.address_line1,
            landmark=payload.landmark,
            pincode=payload.pincode,
            delivery_slot=payload.delivery_slot,
            language=payload.language,
            delivery_date=payload.delivery_date,
            delivery_note=payload.delivery_note,
            save_address=payload.save_address,
            address_label=payload.address_label,
        )
        return {"order": order}

    @api.get("/api/customer/wishlist")
    async def customer_list_wishlist(request: Request):
        user = _require_session_user(request)
        ids = [pid for pid in db.list_customer_wishlist(user["id"]) if pid in CATALOG_BY_ID]
        products = [CATALOG_BY_ID[pid] for pid in ids]
        return {"product_ids": ids, "products": products}

    @api.post("/api/customer/wishlist/{product_id}")
    async def customer_toggle_wishlist(request: Request, product_id: str):
        user = _require_session_user(request)
        if product_id not in CATALOG_BY_ID:
            raise HTTPException(status_code=404, detail="Selected product does not exist.")
        saved, raw_ids = db.toggle_customer_wishlist(user_id=user["id"], product_id=product_id)
        ids = [pid for pid in raw_ids if pid in CATALOG_BY_ID]
        return {
            "saved": saved,
            "product_id": product_id,
            "product_ids": ids,
            "products": [CATALOG_BY_ID[pid] for pid in ids],
        }

    @api.get("/api/customer/profile")
    async def customer_get_profile(request: Request):
        user = _require_session_user(request)
        prefs = db.get_customer_preferences(user["id"])
        return {"user": _sanitize_user(user), "preferences": prefs}

    @api.patch("/api/customer/profile")
    async def customer_update_profile(request: Request, payload: CustomerProfileUpdateRequest):
        user = _require_session_user(request)
        updated_user, prefs = db.update_customer_profile_and_preferences(
            user_id=user["id"],
            full_name=payload.full_name,
            hub=payload.hub,
            preferred_language=payload.preferred_language,
            sms_alerts=payload.sms_alerts,
            call_before_delivery=payload.call_before_delivery,
            leave_at_gate=payload.leave_at_gate,
        )
        return {"user": _sanitize_user(updated_user or user), "preferences": prefs}

    @api.get("/api/customer/addresses")
    async def customer_list_addresses(request: Request):
        user = _require_session_user(request)
        return {"addresses": db.list_customer_addresses(user["id"])}

    @api.post("/api/customer/addresses", status_code=201)
    async def customer_save_address(request: Request, payload: CustomerSaveAddressRequest):
        user = _require_session_user(request)
        pin_check = await _check_pincode_serviceable(payload.pincode)
        if not pin_check.get("serviceable"):
            raise HTTPException(status_code=422, detail=f"Sorry, we cannot deliver to PIN code {payload.pincode} yet.")
        city = str(pin_check.get("city") or user.get("hub") or "Bengaluru")
        saved = db.save_customer_address(
            user_id=user["id"],
            label=payload.label,
            recipient_name=payload.recipient_name or str(user.get("full_name") or ""),
            address_line1=payload.address_line1,
            landmark=payload.landmark,
            city=city,
            pincode=payload.pincode,
            make_default=payload.make_default,
        )
        return {"address": saved, "addresses": db.list_customer_addresses(user["id"])}

    @api.post("/api/customer/addresses/{addr_id}/default")
    async def customer_set_default_address(request: Request, addr_id: str):
        user = _require_session_user(request)
        try:
            addrs = db.set_default_customer_address(user_id=user["id"], address_id=addr_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Saved address not found.") from exc
        return {"addresses": addrs}

    @api.delete("/api/customer/addresses/{addr_id}")
    async def customer_delete_address(request: Request, addr_id: str):
        user = _require_session_user(request)
        deleted = db.delete_customer_address(user_id=user["id"], address_id=addr_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="Saved address not found.")
        return {"ok": True, "addresses": db.list_customer_addresses(user["id"])}

    @api.get("/api/customer/orders")
    async def customer_list_orders(request: Request):
        user = _require_session_user(request)
        profile = _resolve_role_profile(user.get("role"))
        if profile["role_key"] == "customer":
            rows = db.list_customer_conversations(
                user_id=user["id"],
                full_name=user.get("full_name") or "",
                limit=100,
            )
        else:
            # Ops previewing Customer Portal can inspect claimed parcels only (or track by AWB)
            rows = db.list_customer_conversations(
                user_id=user["id"],
                full_name="__staff_claims_only__",
                limit=100,
            )
        orders = [_build_customer_dto(c) for c in rows]
        return {"orders": orders, "total": len(orders)}

    def _ensure_demo_customer_addresses(user: dict[str, Any]) -> None:
        if user.get("email", "").lower() != "ananya@customer.dellivery.in":
            return
        if not db.list_customer_addresses(user["id"]):
            db.save_customer_address(
                user_id=user["id"],
                label="Home",
                recipient_name=str(user.get("full_name") or "Ananya Nair"),
                address_line1="12 Indiranagar 100ft Rd",
                landmark="Near Indiranagar Metro",
                city="Bengaluru",
                pincode="560038",
                make_default=True,
            )
            db.save_customer_address(
                user_id=user["id"],
                label="Work",
                recipient_name=str(user.get("full_name") or "Ananya Nair"),
                address_line1="WeWork Galaxy, 43 Residency Rd",
                landmark="Opposite Shantala Silk House",
                city="Bengaluru",
                pincode="560025",
                make_default=False,
            )

    @api.post("/api/customer/demo-seed")
    async def customer_seed_demo_orders(request: Request):
        user = _require_session_user(request)
        if user.get("email", "").lower() != "ananya@customer.dellivery.in":
            raise HTTPException(status_code=403, detail="Sample parcels are only preloaded for the demo shopper account.")
        samples = [
            {
                "ndr_id": "NDR-CUST-ANANYA-1",
                "awb": "DLV884120",
                "brand": "boAt",
                "reason_code": "CUSTOMER_NOT_REACHABLE",
                "attempt_no": 1,
                "payment_mode": "COD",
                "cod_amount": 799,
                "customer": {"name": "Ananya Nair", "phone": "9840012345", "preferred_language": "en"},
                "address": {"line1": "12 Indiranagar 100ft Rd", "city": "Bengaluru", "pincode": "560038"},
                "items": [{"sku": "BOAT-EAR1", "name": "Wireless Earbuds", "qty": 1}],
            },
            {
                "ndr_id": "NDR-CUST-ANANYA-2",
                "awb": "DLV884121",
                "brand": "Mamaearth",
                "reason_code": "COD_NOT_READY",
                "attempt_no": 1,
                "payment_mode": "COD",
                "cod_amount": 549,
                "customer": {"name": "Ananya Nair", "phone": "9840012345", "preferred_language": "hinglish"},
                "address": {"line1": "12 Indiranagar 100ft Rd", "city": "Bengaluru", "pincode": "560038"},
                "items": [{"sku": "ME-VITC", "name": "Vitamin C Serum", "qty": 1}],
            },
        ]
        created = 0
        for row in samples:
            if db.get_conversation_by_ndr_id(row["ndr_id"]) is None:
                res = await orchestrator.start_conversation_from_ndr(
                    ndr=row,
                    tms_api_key=state["active_tms_key"] or "",
                    tms_base_url=client.base_url,
                    dedupe_by_ndr=True,
                )
                db.claim_customer_parcel(user["id"], res["conversation"]["id"])
                created += 1
        _ensure_demo_customer_addresses(user)
        rows = db.list_customer_conversations(user_id=user["id"], full_name=user.get("full_name") or "", limit=100)
        if created:
            realtime.broadcast("metrics_updated", {"action": "customer_demo_seed", "created": created})
        return {"created": created, "orders": [_build_customer_dto(c) for c in rows]}

    @api.post("/api/customer/orders/track")
    async def customer_track_order(request: Request, payload: CustomerTrackRequest):
        user = _require_session_user(request)
        awb = payload.awb.strip().upper()
        conv = db.get_latest_conversation_by_awb(awb)
        if not conv:
            # Try exact case-insensitive lookup across conversations if mixed case
            for row in db.list_conversations(search=payload.awb.strip(), limit=25):
                if row["awb"].strip().upper() == awb:
                    conv = row
                    break
        if not conv:
            raise HTTPException(status_code=404, detail=f"No parcel found with waybill {awb}.")
        if db.is_claimed_by_other_customer(user_id=user["id"], conversation_id=conv["id"]):
            raise HTTPException(status_code=403, detail="This order belongs to another individual customer account.")
        db.claim_customer_parcel(user["id"], conv["id"])
        return {"order": _build_customer_dto(conv)}

    @api.get("/api/customer/orders/{conversation_id}")
    async def customer_get_order(request: Request, conversation_id: str):
        user = _require_session_user(request)
        conv = _verify_customer_access(user, conversation_id)
        return {"order": _build_customer_dto(conv)}

    @api.post("/api/customer/orders/{conversation_id}/reschedule")
    async def customer_reschedule_order(request: Request, conversation_id: str, payload: CustomerRescheduleRequest):
        user = _require_session_user(request)
        conv = _verify_customer_access(user, conversation_id)
        updated = await _apply_resolution_action(
            conv,
            OpsActionRequest(action="reattempt", date=payload.date, slot=payload.slot),
            actor="customer",
        )
        return {"order": _build_customer_dto(updated)}

    @api.post("/api/customer/orders/{conversation_id}/address")
    async def customer_update_address(request: Request, conversation_id: str, payload: CustomerAddressRequest):
        user = _require_session_user(request)
        conv = _verify_customer_access(user, conversation_id)
        updated = await _apply_resolution_action(
            conv,
            OpsActionRequest(
                action="address_update",
                line1=payload.address_line1,
                landmark=payload.landmark,
                pincode=payload.pincode,
            ),
            actor="customer",
        )
        return {"order": _build_customer_dto(updated)}

    @api.post("/api/customer/orders/{conversation_id}/pay-upi")
    async def customer_pay_upi(request: Request, conversation_id: str):
        user = _require_session_user(request)
        conv = _verify_customer_access(user, conversation_id)
        updated = await _apply_resolution_action(conv, OpsActionRequest(action="prepaid"), actor="customer")
        return {"order": _build_customer_dto(updated)}

    async def _complete_upi_checkout(
        conv: dict[str, Any],
        *,
        app_id: str = "gpay",
        vpa: str | None = None,
    ) -> tuple[dict[str, Any], str]:
        if conv.get("opted_out"):
            raise HTTPException(status_code=409, detail="Order notifications are paused.")
        if conv.get("status") == "rto_confirmed":
            raise HTTPException(status_code=409, detail="Cannot pay for a cancelled/returned order.")
        clean_vpa = (vpa or "").strip()
        if clean_vpa and not re.match(r"^[a-zA-Z0-9._-]{2,}@[a-zA-Z]{2,}$", clean_vpa):
            raise HTTPException(status_code=422, detail="Enter a valid UPI ID such as name@okhdfcbank.")

        app_labels = {
            "gpay": "Google Pay",
            "phonepe": "PhonePe",
            "paytm": "Paytm",
            "bhim": "BHIM UPI",
            "upi": "UPI",
        }
        app_label = app_labels.get(app_id, "UPI")
        awb = conv["awb"]
        cid = conv["id"]
        api_key = _resolve_conv_tms_key(conv)
        req_client = orchestrator._client_for(api_key, conv.get("tms_base_url"))
        if api_key and conv.get("payment_mode") != "PREPAID":
            await _run_tms_write_safely(
                req_client.switch_to_prepaid(
                    conversation_id=cid,
                    awb=awb,
                    idempotency_key=f"{cid}-prepaid",
                    api_key=api_key,
                ),
                req_client=req_client,
                conv=conv,
                event_label="prepaid_paid",
            )

        txn_id = f"TXN{uuid.uuid4().hex[:10].upper()}"
        amount = round(float(conv.get("cod_amount") or 0))
        now = now_utc_iso()
        draft = dict(conv.get("draft") or {})
        draft["payment_receipt"] = {
            "txn_id": txn_id,
            "app": app_id,
            "app_label": app_label,
            "paid_at": now,
            "amount_inr": amount,
        }
        updated = db.update_conversation(
            cid,
            status="resolved",
            payment_mode="PREPAID",
            payment_link=f"/pay/{awb}",
            draft=draft,
            outcome_action="prepaid",
            outcome_payload={
                "action": "prepaid",
                "payment_link": f"/pay/{awb}",
                "paid": True,
                "txn_id": txn_id,
                "app": app_id,
                "paid_at": now,
            },
            resolved_at=conv.get("resolved_at") or now,
        ) or conv
        db.add_timeline_event(
            awb=awb,
            conversation_id=cid,
            source="customer",
            event="PAYMENT_RECEIVED",
            detail=f"Paid ₹{amount} via {app_label} ({txn_id})",
        )
        db.add_message(
            cid,
            "agent",
            f"Payment received! ₹{amount} paid via {app_label} (Ref {txn_id}). ₹0 due at your doorstep for order {awb}.",
            language=conv.get("language"),
        )
        refreshed = db.get_conversation(cid) or updated
        realtime.broadcast(
            "conversation_updated",
            {"conversation_id": cid, "awb": awb, "action": "payment_completed", "txn_id": txn_id},
        )
        return refreshed, txn_id

    @api.post("/api/customer/orders/{conversation_id}/complete-payment")
    async def customer_complete_payment(
        request: Request,
        conversation_id: str,
        payload: CustomerCompletePaymentRequest,
    ):
        user = _require_session_user(request)
        conv = _verify_customer_access(user, conversation_id)
        updated, txn_id = await _complete_upi_checkout(conv, app_id=payload.app, vpa=payload.vpa)
        return {"order": _build_customer_dto(updated), "txn_id": txn_id}

    @api.get("/pay/{awb}", include_in_schema=False)
    async def express_upi_checkout_page(awb: str):
        conv = db.get_latest_conversation_by_awb(awb.strip().upper()) or db.get_latest_conversation_by_awb(awb.strip())
        if not conv:
            return HTMLResponse(
                "<!doctype html><meta charset='utf-8'><title>Payment Link Not Found</title>"
                "<body style='font-family:sans-serif;padding:40px;text-align:center'><h2>Order not found</h2>"
                "<p>Return to <a href='/customer'>Customer Portal</a></p></body>",
                status_code=404,
            )
        amt = round(float(conv.get("cod_amount") or 0))
        is_paid = conv.get("payment_mode") == "PREPAID"
        brand_safe = str(conv.get("brand") or "Dellivery Partner").replace("<", "&lt;")
        awb_safe = str(conv["awb"]).replace("<", "&lt;")
        return HTMLResponse(f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>Pay ₹{amt} · {brand_safe} UPI Checkout</title>
  <style>
    body {{ margin:0; font-family:"Plus Jakarta Sans",-apple-system,sans-serif; background:#f4f4f6; color:#02060c; display:grid; place-items:center; min-height:100dvh; padding:20px; }}
    .sheet {{ background:#fff; width:100%; max-width:420px; border-radius:20px; padding:24px; border:1px solid #e7e7ec; box-shadow:0 12px 32px rgba(2,6,12,.08); }}
    .pill {{ display:inline-block; background:#ecfdf5; color:#0c831f; font-weight:700; font-size:12px; padding:4px 10px; border-radius:999px; }}
    h1 {{ margin:10px 0 4px; font-size:24px; }}
    p {{ margin:0 0 18px; color:#5e646e; font-size:14px; }}
    .apps {{ display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:16px; }}
    label.app {{ border:1.5px solid #e2e4e8; border-radius:12px; padding:12px; font-weight:700; font-size:14px; cursor:pointer; display:flex; align-items:center; gap:8px; }}
    label.app:has(input:checked) {{ border-color:#0c831f; background:#f0fdf4; }}
    button {{ width:100%; min-height:48px; border:0; border-radius:12px; background:#0c831f; color:#fff; font-weight:700; font-size:16px; cursor:pointer; }}
    button:disabled {{ opacity:.6; cursor:not-allowed; }}
    .back {{ display:block; margin-top:16px; text-align:center; color:#fc8019; font-weight:700; text-decoration:none; font-size:14px; }}
  </style>
</head>
<body>
  <main class="sheet">
    <span class="pill">{'PAID ONLINE ✓' if is_paid else 'ZERO CONVENIENCE FEE'}</span>
    <h1>Pay ₹{amt} to {brand_safe}</h1>
    <p>Waybill <strong style="font-family:monospace">{awb_safe}</strong> · Switch Cash on Delivery to instant UPI</p>
    <div id="status-area">
      {'<p style="color:#0c831f;font-weight:700;background:#f0fdf4;padding:12px;border-radius:12px">Payment already completed! ₹0 due at your doorstep.</p>' if is_paid else '''
      <div class="apps">
        <label class="app"><input type="radio" name="app" value="gpay" checked> Google Pay</label>
        <label class="app"><input type="radio" name="app" value="phonepe"> PhonePe</label>
        <label class="app"><input type="radio" name="app" value="paytm"> Paytm</label>
        <label class="app"><input type="radio" name="app" value="bhim"> BHIM UPI</label>
      </div>
      <button id="pay-btn" type="button">Complete Payment · ₹''' + str(amt) + '''</button>
      '''}
    </div>
    <a class="back" href="/customer">← Back to My Deliveries</a>
  </main>
  <script>
    const btn = document.getElementById('pay-btn');
    if (btn) btn.addEventListener('click', async () => {{
      btn.disabled = true; btn.textContent = 'Processing UPI…';
      const app = document.querySelector('input[name="app"]:checked')?.value || 'gpay';
      const r = await fetch('/api/pay/{awb_safe}/complete', {{ method:'POST', headers:{{'Content-Type':'application/json'}}, body: JSON.stringify({{ app }}) }});
      const data = await r.json();
      if (r.ok) {{
        document.getElementById('status-area').innerHTML = '<p style="color:#0c831f;font-weight:700;background:#f0fdf4;padding:14px;border-radius:12px">Payment Successful ✓ (' + data.txn_id + '). Cash due at doorstep: ₹0.</p>';
      }} else {{
        btn.disabled = false; btn.textContent = 'Retry Payment · ₹{amt}';
        alert(data.detail || 'Payment error');
      }}
    }});
  </script>
</body>
</html>""")

    @api.post("/api/pay/{awb}/complete")
    async def express_upi_complete(awb: str, payload: CustomerCompletePaymentRequest):
        conv = db.get_latest_conversation_by_awb(awb.strip().upper()) or db.get_latest_conversation_by_awb(awb.strip())
        if not conv:
            raise HTTPException(status_code=404, detail="Parcel not found")
        updated, txn_id = await _complete_upi_checkout(conv, app_id=payload.app, vpa=payload.vpa)
        return {"ok": True, "txn_id": txn_id, "payment_mode": updated.get("payment_mode")}

    @api.post("/api/customer/orders/{conversation_id}/cancel")
    async def customer_cancel_order(request: Request, conversation_id: str):
        user = _require_session_user(request)
        conv = _verify_customer_access(user, conversation_id)
        updated = await _apply_resolution_action(
            conv,
            OpsActionRequest(action="rto", reason="Customer requested cancellation in portal"),
            actor="customer",
        )
        return {"order": _build_customer_dto(updated)}

    @api.post("/api/customer/orders/{conversation_id}/messages")
    async def customer_send_message(request: Request, conversation_id: str, payload: CustomerTextRequest):
        user = _require_session_user(request)
        _verify_customer_access(user, conversation_id)
        try:
            await orchestrator.process_customer_message(
                conversation_id=conversation_id,
                text=payload.text,
                allow_tms_fallback=True,
            )
        except TMSError as exc:
            raise HTTPException(status_code=502, detail="Could not sync delivery update; please try again.") from exc
        refreshed = db.get_conversation(conversation_id)
        assert refreshed is not None
        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": refreshed["awb"], "action": "customer_message"})
        return {"order": _build_customer_dto(refreshed)}

    @api.post("/api/customer/orders/{conversation_id}/call-me")
    async def customer_trigger_call(request: Request, conversation_id: str):
        user = _require_session_user(request)
        conv = _verify_customer_access(user, conversation_id)
        if conv.get("opted_out"):
            raise HTTPException(status_code=409, detail="Order notifications are paused.")
        call = trigger_outbound_voice_call(db, cfg, conv)
        refreshed = db.get_conversation(conversation_id) or conv
        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": conv["awb"], "action": "voice_call"})
        return {
            "order": _build_customer_dto(refreshed),
            "audio_url": f"/api/voice/audio/{conversation_id}?call_id={call['id']}",
        }

    @api.post("/api/customer/orders/{conversation_id}/call-choice")
    async def customer_voice_choice(request: Request, conversation_id: str, payload: CustomerCallChoiceRequest):
        user = _require_session_user(request)
        conv = _verify_customer_access(user, conversation_id)
        action_map = {"1": "reattempt", "2": "prepaid", "3": "rto"}
        updated = await _apply_resolution_action(
            conv,
            OpsActionRequest(
                action=action_map[payload.digit],
                reason="Selected via automated voice call" if payload.digit == "3" else None,
            ),
            actor="customer",
        )
        calls = db.list_voice_calls(conversation_id)
        if calls:
            db.update_voice_call(calls[0]["id"], status="completed", dtmf_choice=payload.digit)
        return {"order": _build_customer_dto(updated)}

    @api.post("/api/customer/orders/{conversation_id}/preferences")
    async def customer_update_preferences(
        request: Request,
        conversation_id: str,
        payload: CustomerPreferencesRequest,
    ):
        user = _require_session_user(request)
        conv = _verify_customer_access(user, conversation_id)
        if conv.get("opted_out"):
            raise HTTPException(status_code=409, detail="Order notifications are paused.")

        draft = dict(conv.get("draft") or {})
        clean_note = payload.delivery_note.strip()
        clean_alt = payload.alternate_contact.strip()
        clean_hub = payload.pickup_point.strip()
        prefs = {
            "leave_at_gate": payload.leave_at_gate,
            "call_before_arrival": payload.call_before_arrival,
            "no_doorbell": payload.no_doorbell,
            "safe_drop_otp": payload.safe_drop_otp,
            "drop_mode": payload.drop_mode,
            "pickup_point": clean_hub if payload.drop_mode == "hub_pickup" else "",
            "drop_spot": payload.drop_spot.strip() or str((draft.get("delivery_preferences") or {}).get("drop_spot") or ""),
            "pinned_lat": (draft.get("delivery_preferences") or {}).get("pinned_lat"),
            "pinned_lng": (draft.get("delivery_preferences") or {}).get("pinned_lng"),
            "alternate_contact": clean_alt,
            "delivery_note": clean_note,
        }
        draft["delivery_preferences"] = prefs
        updated = db.update_conversation(conversation_id, draft=draft) or conv

        labels = []
        if payload.drop_mode == "hub_pickup":
            labels.append(f"Hub pickup ({clean_hub or 'Nearest Express Hub'})")
        elif payload.drop_mode == "security_gate" or payload.leave_at_gate:
            labels.append("Leave with security/gate")
        if payload.call_before_arrival:
            labels.append("Call before arrival")
        if payload.no_doorbell:
            labels.append("Silent drop (no bell)")
        if payload.safe_drop_otp:
            labels.append("Share Safe-Drop PIN")
        if clean_alt:
            labels.append(f"Alt receiver: {mask_pii(clean_alt)}")
        if clean_note:
            labels.append(f"Note: {mask_pii(clean_note)}")
        summary = ", ".join(labels) if labels else "Standard doorstep handover"
        db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conversation_id,
            source="customer",
            event="PREFERENCES_UPDATED",
            detail=summary,
        )
        db.add_message(
            conversation_id,
            "agent",
            f"Saved delivery instructions for rider ({summary}).",
            language=conv.get("language"),
        )
        refreshed = db.get_conversation(conversation_id) or updated
        realtime.broadcast(
            "conversation_updated",
            {"conversation_id": conversation_id, "awb": conv["awb"], "action": "preferences_updated"},
        )
        return {"order": _build_customer_dto(refreshed)}

    @api.post("/api/customer/orders/{conversation_id}/location-pin")
    async def customer_update_location_pin(
        request: Request,
        conversation_id: str,
        payload: CustomerLocationPinRequest,
    ):
        user = _require_session_user(request)
        conv = _verify_customer_access(user, conversation_id)
        if conv.get("opted_out"):
            raise HTTPException(status_code=409, detail="Order notifications are paused.")

        draft = dict(conv.get("draft") or {})
        prefs = dict(draft.get("delivery_preferences") or {})
        clean_spot = payload.drop_spot.strip()
        clean_lm = payload.landmark.strip()
        prefs["drop_spot"] = clean_spot
        if clean_spot.lower().startswith("main") or "gate" in clean_spot.lower():
            prefs["leave_at_gate"] = True
            prefs["drop_mode"] = "security_gate"
        if payload.latitude is not None and payload.longitude is not None:
            prefs["pinned_lat"] = round(float(payload.latitude), 5)
            prefs["pinned_lng"] = round(float(payload.longitude), 5)
        draft["delivery_preferences"] = prefs
        if clean_lm:
            draft["landmark"] = clean_lm

        updated = db.update_conversation(conversation_id, draft=draft) or conv
        detail_msg = f"Drop spot: {clean_spot}" + (f" · Landmark: {mask_pii(clean_lm)}" if clean_lm else "")
        db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conversation_id,
            source="customer",
            event="DELIVERY_PIN_UPDATED",
            detail=detail_msg,
        )
        db.add_message(
            conversation_id,
            "agent",
            f"Saved deliverable drop location ({clean_spot}{f', near {clean_lm}' if clean_lm else ''}). Our rider has the updated pin.",
            language=conv.get("language"),
        )
        refreshed = db.get_conversation(conversation_id) or updated
        realtime.broadcast(
            "conversation_updated",
            {"conversation_id": conversation_id, "awb": conv["awb"], "action": "location_pin_updated"},
        )
        return {"order": _build_customer_dto(refreshed)}

    @api.post("/api/customer/orders/{conversation_id}/language")
    async def customer_update_language(
        request: Request,
        conversation_id: str,
        payload: CustomerLanguageRequest,
    ):
        user = _require_session_user(request)
        conv = _verify_customer_access(user, conversation_id)
        updated = db.update_conversation(conversation_id, language=payload.language) or conv
        db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conversation_id,
            source="customer",
            event="LANGUAGE_UPDATED",
            detail=f"Customer switched language to {payload.language}",
        )
        greetings = {
            "en": "Got it! We'll continue assisting you in English.",
            "hinglish": "Bilkul! Ab hum aapse Hinglish mein baat karenge.",
            "hi": "जी बिल्कुल! अब हम आपकी सहायता हिन्दी में करेंगे।",
            "ta": "சரி! இனி உங்களுக்கு தமிழில் உதவி செய்வோம்.",
        }
        if not conv.get("opted_out"):
            db.add_message(conversation_id, "agent", greetings.get(payload.language, greetings["en"]), language=payload.language)
        refreshed = db.get_conversation(conversation_id) or updated
        realtime.broadcast(
            "conversation_updated",
            {"conversation_id": conversation_id, "awb": conv["awb"], "action": "language_updated"},
        )
        return {"order": _build_customer_dto(refreshed)}

    @api.post("/api/customer/orders/{conversation_id}/feedback")
    async def customer_submit_feedback(
        request: Request,
        conversation_id: str,
        payload: CustomerFeedbackRequest,
    ):
        user = _require_session_user(request)
        conv = _verify_customer_access(user, conversation_id)
        draft = dict(conv.get("draft") or {})
        feedback = {
            "rating": payload.rating,
            "tag": payload.tag.strip(),
            "comment": payload.comment.strip(),
            "submitted_at": now_utc_iso(),
        }
        draft["customer_feedback"] = feedback
        updated = db.update_conversation(conversation_id, draft=draft) or conv
        detail = f"{payload.rating}★" + (f" ({feedback['tag']})" if feedback["tag"] else "")
        db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conversation_id,
            source="customer",
            event="CUSTOMER_RATING",
            detail=detail,
        )
        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": conv["awb"], "action": "feedback_submitted"})
        return {"order": _build_customer_dto(updated)}

    @api.post("/api/customer/orders/{conversation_id}/callback")
    async def customer_request_callback(
        request: Request,
        conversation_id: str,
        payload: CustomerCallbackRequest | None = None,
    ):
        user = _require_session_user(request)
        conv = _verify_customer_access(user, conversation_id)
        reason = (payload.reason if payload else "Requested priority ops callback").strip()
        draft = dict(conv.get("draft") or {})
        draft["callback_requested"] = True
        updated = db.update_conversation(conversation_id, handed_to_ops=True, draft=draft) or conv
        db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conversation_id,
            source="customer",
            event="CALLBACK_REQUESTED",
            detail=mask_pii(reason),
        )
        lang = conv.get("language") or "en"
        ack = {
            "hi": f"कॉलबैक अनुरोध प्राप्त हुआ ({conv['awb']})। हमारे डिलीवरी विशेषज्ञ 5–10 मिनट में आपसे संपर्क करेंगे।",
            "hinglish": f"Callback request mil gayi hai ({conv['awb']}). Hamare delivery specialist 5–10 min mein aapse call par baat karenge.",
            "ta": f"அழைப்பு கோரிக்கை பெறப்பட்டது ({conv['awb']}). எங்கள் டெலிவரி நிபுணர் 5–10 நிமிடங்களில் உங்களைத் தொடர்பு கொள்வார்.",
        }.get(
            lang,
            f"Priority callback scheduled for {conv['awb']}. A delivery specialist from our hub will call you shortly.",
        )
        db.add_message(conversation_id, "agent", ack, language=lang)
        refreshed = db.get_conversation(conversation_id) or updated
        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": conv["awb"], "action": "callback_requested"})
        return {"order": _build_customer_dto(refreshed)}

    @api.post("/api/customer/orders/{conversation_id}/resume")
    async def customer_resume_order(request: Request, conversation_id: str):
        user = _require_session_user(request)
        conv = _verify_customer_access(user, conversation_id)
        updated = db.update_conversation(
            conversation_id,
            opted_out=False,
            status="open",
            outcome_action=None,
            resolved_at=None,
        ) or conv
        db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conversation_id,
            source="customer",
            event="DELIVERY_RESUMED",
            detail="Shopper re-enabled delivery scheduling & updates from portal",
        )
        db.add_message(
            conversation_id,
            "agent",
            f"Welcome back! Delivery updates for order {conv['awb']} are active again — pick a convenient slot anytime.",
            language=conv.get("language"),
        )
        refreshed = db.get_conversation(conversation_id) or updated
        realtime.broadcast(
            "conversation_updated",
            {"conversation_id": conversation_id, "awb": conv["awb"], "action": "customer_resumed"},
        )
        return {"order": _build_customer_dto(refreshed)}

    @api.post("/api/customer/orders/{conversation_id}/report-issue")
    async def customer_report_issue(
        request: Request,
        conversation_id: str,
        payload: CustomerIssueReportRequest,
    ):
        user = _require_session_user(request)
        conv = _verify_customer_access(user, conversation_id)
        issue_labels = {
            "damaged_box": "Damaged package or seal",
            "missing_item": "Item missing from order",
            "wrong_item": "Wrong item received",
            "rider_behavior": "Delivery partner help",
            "other": "Other order question",
        }
        label = issue_labels.get(payload.issue_type, "Order issue")
        clean_note = mask_pii(payload.note.strip()) if payload.note.strip() else label
        ticket_id = f"HELP-{uuid.uuid4().hex[:6].upper()}"
        draft = dict(conv.get("draft") or {})
        reports = list(draft.get("issue_reports") or [])
        reports.insert(
            0,
            {
                "id": ticket_id,
                "issue_type": payload.issue_type,
                "issue_label": label,
                "note": clean_note,
                "status_label": "Support team notified",
                "reported_at": now_utc_iso(),
            },
        )
        draft["issue_reports"] = reports[:10]
        updated = db.update_conversation(conversation_id, handed_to_ops=True, draft=draft) or conv
        db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conversation_id,
            source="customer",
            event="ISSUE_REPORTED",
            detail=f"{ticket_id}: {label} — {clean_note}",
        )
        lang = conv.get("language") or "en"
        # M6-safe response: acknowledge cleanly and escalate to a human specialist without promising refunds/discounts
        ack = {
            "hi": f"आपकी शिकायत ({ticket_id}) दर्ज हो गई है। हमारे सपोर्ट विशेषज्ञ आपकी जांच करके आपसे शीघ्र संपर्क करेंगे।",
            "hinglish": f"Aapki complaint ({ticket_id}: {label}) note kar li gayi hai. Hamare support specialist jaldi aapse contact karenge.",
            "ta": f"உங்கள் புகார் ({ticket_id}) பதிவு செய்யப்பட்டது. எங்கள் உதவி குழு விரைவில் உங்களைத் தொடர்பு கொள்ளும்.",
        }.get(
            lang,
            f"We recorded your report ({ticket_id}: {label}). A support specialist will review it and reach out to you shortly.",
        )
        db.add_message(conversation_id, "agent", ack, language=lang)
        refreshed = db.get_conversation(conversation_id) or updated
        realtime.broadcast(
            "conversation_updated",
            {"conversation_id": conversation_id, "awb": conv["awb"], "action": "issue_reported"},
        )
        return {"ticket_id": ticket_id, "order": _build_customer_dto(refreshed)}

    @api.post("/api/customer/orders/{conversation_id}/notifications")
    async def customer_toggle_notifications(
        request: Request,
        conversation_id: str,
        payload: CustomerNotificationToggleRequest,
    ):
        user = _require_session_user(request)
        conv = _verify_customer_access(user, conversation_id)
        if payload.alerts_enabled:
            res = await customer_resume_order(request, conversation_id)
            return res
        updated = db.update_conversation(conversation_id, opted_out=True, status="opted_out") or conv
        db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conversation_id,
            source="customer",
            event="ALERTS_PAUSED",
            detail="Shopper paused order updates from portal",
        )
        refreshed = db.get_conversation(conversation_id) or updated
        realtime.broadcast(
            "conversation_updated",
            {"conversation_id": conversation_id, "awb": conv["awb"], "action": "alerts_paused"},
        )
        return {"order": _build_customer_dto(refreshed)}

    # --- Workspace Auth (Login / Sign Up / Operator Session) ---

    @api.get("/api/auth/me")
    async def auth_me(request: Request):
        token = _extract_session_token(request)
        user = db.get_session_user(token)
        if not user:
            return {"authenticated": False, "user": None}
        return {"authenticated": True, "user": _sanitize_user(user)}

    @api.post("/api/auth/signup")
    async def auth_signup(payload: SignupRequest):
        email = payload.email.strip().lower()
        if "@" not in email or "." not in email.split("@", 1)[-1]:
            raise HTTPException(status_code=422, detail="Enter a valid work email address.")
        if db.get_user_by_email(email) is not None:
            raise HTTPException(status_code=409, detail="An account with this email already exists. Please sign in.")
        user = db.create_user(
            {
                "id": f"USR-{uuid.uuid4().hex[:10].upper()}",
                "full_name": payload.full_name,
                "email": email,
                "role": payload.role,
                "hub": payload.hub,
                "password_hash": _hash_password(payload.password),
            }
        )
        return _issue_session_response(db, user, status_code=201)

    @api.post("/api/auth/login")
    async def auth_login(payload: LoginRequest):
        user = db.get_user_by_email(payload.email)
        if not user or not _verify_password(payload.password, user["password_hash"]):
            raise HTTPException(status_code=401, detail="Invalid email or password.")
        return _issue_session_response(db, user, status_code=200)

    @api.post("/api/auth/demo")
    async def auth_demo_login(payload: DemoLoginRequest):
        user = db.get_user_by_email(payload.email)
        if not user:
            raise HTTPException(status_code=404, detail="Operator account not found.")
        _ensure_demo_customer_addresses(user)
        return _issue_session_response(db, user, status_code=200)

    @api.post("/api/auth/logout")
    async def auth_logout(request: Request):
        token = _extract_session_token(request)
        if token:
            db.delete_session(token)
        resp = JSONResponse({"ok": True})
        resp.delete_cookie(SESSION_COOKIE_NAME)
        return resp

    @api.delete("/api/auth/account")
    async def auth_delete_account(request: Request, payload: DeleteAccountRequest | None = Body(default=None)):
        """Permanently delete the currently authenticated user account and revoke its sessions."""
        user = _require_session_user(request)
        if payload and payload.password:
            if not _verify_password(payload.password, user["password_hash"]):
                raise HTTPException(status_code=403, detail="Incorrect password. Account was not deleted.")
        summary = db.delete_user_account(user["id"])
        if summary.get("shop_orders_deleted") or summary.get("parcels_anonymized"):
            realtime.broadcast("account_deleted", {"deleted_user_id": user["id"]})
        resp = JSONResponse({"ok": True, "deleted_user_id": user["id"], "cleared": summary})
        resp.delete_cookie(SESSION_COOKIE_NAME)
        return resp

    # --- Built-in Local TMS Sandbox Server (/v1/*) for Postman & Offline Resilience ---

    def _bearer_sandbox(request: Request):
        auth = request.headers.get("Authorization", "")
        token = auth.split(" ", 1)[1].strip() if auth.lower().startswith("bearer ") else ""
        sb = local_tms.ensure_sandbox(token)
        if not sb:
            raise HTTPException(
                status_code=401,
                detail="Missing or invalid Bearer TMS_API_KEY. Create one via POST /v1/sandbox/tenants.",
            )
        return token, sb

    @api.get("/v1", include_in_schema=False)
    @api.get("/v1/", include_in_schema=False)
    async def local_tms_docs():
        return PlainTextResponse(
            "Dellivery Local TMS API Sandbox (compatible with Postman & TMS_BASE_URL=http://127.0.0.1:8000)\n"
            "Auth: Authorization: Bearer <api_key>\n"
            "POST /v1/sandbox/tenants {\"name\": \"my-app\"}          Create local TMS API key (tms_local_...)\n"
            "GET  /v1/ndr?status=open&page=1&per_page=50            List paginated NDR events\n"
            "GET  /v1/shipments/{awb}                               Get shipment & timeline\n"
            "POST /v1/shipments/{awb}/reattempt                     {\"date\":\"YYYY-MM-DD\",\"slot\":\"morning|afternoon|evening\",\"note\"}\n"
            "POST /v1/shipments/{awb}/address                       {\"line1\",\"landmark\",\"city\",\"pincode\"}\n"
            "POST /v1/shipments/{awb}/payment-mode                  {\"mode\":\"prepaid\"}\n"
            "POST /v1/shipments/{awb}/rto                           {\"reason\"}\n"
            "POST /v1/shipments/{awb}/opt-out                       {}\n"
            "GET  /v1/pincodes/{pincode}                            Pincode serviceability\n"
            "POST /v1/sandbox/ndr                                   {\"reason_code\",\"language\",\"customer_name\"}\n"
            "POST /v1/webhooks                                      {\"url\"}\n"
        )

    @api.post("/v1/sandbox/tenants")
    async def local_tms_create_tenant(request: Request):
        name = "dellivery-postman-tenant"
        try:
            raw = await request.body()
            if raw:
                body = json.loads(raw.decode("utf-8"))
                if isinstance(body, dict) and body.get("name"):
                    name = str(body["name"])
        except Exception:
            pass
        return local_tms.create_tenant(name)

    @api.post("/v1/sandbox/ndr")
    async def local_tms_create_ndr(request: Request):
        token, _sb = _bearer_sandbox(request)
        body: dict[str, Any] = {}
        try:
            raw = await request.body()
            if raw:
                body = json.loads(raw.decode("utf-8"))
        except Exception:
            body = {}
        created = local_tms.create_ndr(
            token,
            reason_code=str(body.get("reason_code") or "CUSTOMER_NOT_REACHABLE"),
            language=body.get("language") or "en",
            customer_name=str(body.get("customer_name") or "Ananya Nair"),
        )
        return created

    @api.post("/v1/webhooks")
    async def local_tms_register_webhook(request: Request):
        _token, _sb = _bearer_sandbox(request)
        body: dict[str, Any] = {}
        try:
            raw = await request.body()
            if raw:
                body = json.loads(raw.decode("utf-8"))
        except Exception:
            body = {}
        return {"registered": True, "url": body.get("url", ""), "events": ["ndr.created"]}

    @api.api_route("/v1/{subpath:path}", methods=["GET", "POST"])
    async def local_tms_dispatch(subpath: str, request: Request):
        _token, sb = _bearer_sandbox(request)
        raw_body = await request.body()
        query = f"?{request.url.query}" if request.url.query else ""
        hx_req = httpx.Request(
            request.method,
            f"http://local-tms.internal/v1/{subpath}{query}",
            headers=dict(request.headers),
            content=raw_body,
        )
        hx_resp = sb.handler(hx_req)
        return Response(
            content=hx_resp.content,
            status_code=hx_resp.status_code,
            media_type=hx_resp.headers.get("content-type", "application/json"),
        )

    return api


app = create_app()
