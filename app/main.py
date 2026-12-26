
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
import secrets
import statistics
from typing import Any, Callable
import uuid

from fastapi import Body, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
import httpx
from pydantic import BaseModel, Field

from app.agent import ConversationOrchestrator
from app.brand_config import get_effective_brand_config, seed_brand_configs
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


class BrandConfigUpdateRequest(BaseModel):
    tone: str = Field(..., pattern="^(friendly|formal|youthful)$")
    allowed_actions: list[str]
    languages: list[str]
    voice_fallback_enabled: bool = True
    max_reattempt_days: int = Field(default=3, ge=1, le=5)
    ops_escalation_note: str = ""


class SeedPilotRequest(BaseModel):
    limit: int = Field(default=18, ge=1, le=100)


class SandboxTenantRequest(BaseModel):
    name: str = Field(default="dellivery-ops-console", min_length=2)


class SandboxNDRRequest(BaseModel):
    reason_code: str = "CUSTOMER_NOT_REACHABLE"
    language: str | None = "en"
    customer_name: str = "Aarav Verma"
    tms_api_key: str | None = None


class PollRequest(BaseModel):
    tms_api_key: str | None = None
    max_pages: int = Field(default=2, ge=1, le=10)
    status: str = "open"


class VoiceGatherRequest(BaseModel):
    digits: str | None = None
    call_id: str | None = None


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


class AIConfigRequest(BaseModel):
    api_key: str | None = None
    provider: str = Field(default="gemini", max_length=32)
    model: str = Field(default="gemini-3.5-flash-lite", max_length=80)
    tts_model: str = Field(default="gemini-3.8-flash-lite-tts", max_length=80)
    test: bool = False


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
        }
    if "brand" in r:
        return {
            "role_key": "brand",
            "default_view": "view-brands",
            "allowed_views": ["view-brands", "view-overview", "view-whatsapp"],
            "portal_label": "Brand Partner Portal",
        }
    if "head" in r or "exec" in r or "admin" in r:
        return {
            "role_key": "executive",
            "default_view": "view-overview",
            "allowed_views": ["view-overview", "view-inbox", "view-whatsapp", "view-brands", "view-eval"],
            "portal_label": "Executive Command",
        }
    if "specialist" in r or r == "agent":
        return {
            "role_key": "agent",
            "default_view": "view-inbox",
            "allowed_views": ["view-inbox", "view-whatsapp", "view-eval"],
            "portal_label": "Care Agent Desk",
        }
    return {
        "role_key": "lead",
        "default_view": "view-inbox",
        "allowed_views": ["view-inbox", "view-overview", "view-whatsapp", "view-brands", "view-eval"],
        "portal_label": "Desk Lead Console",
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


def _sanitize_user(user: dict[str, Any]) -> dict[str, Any]:
    out = dict(user)
    out.pop("password_hash", None)
    out.update(_resolve_role_profile(out.get("role")))
    return out


def _seed_default_users(db: Database) -> None:
    defaults = [
        ("USR-ANANYA", "Ananya Nair", "ananya@customer.dellivery.in", "Customer", "Bengaluru Whitefield"),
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


def _sanitize_conversation(conv: dict[str, Any]) -> dict[str, Any]:
    out = dict(conv)
    has_key = bool(out.pop("tms_api_key", None))
    out["has_tms_api_key"] = has_key
    raw_phone = out.pop("customer_phone", None)
    out["customer_phone_masked"] = _mask_phone_display(raw_phone)
    return out


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


def _compute_metrics(db: Database, settings: Settings) -> dict[str, Any]:
    convs = db.list_conversations(limit=5000)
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

    local_tms = LocalTMSRegistry(db=db, pilot_ndrs_path=PILOT_NDRS_PATH)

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
        if path == "/" or path.endswith((".css", ".js", ".html")):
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

    @api.get("/api/health")
    async def health():
        ai_stat = llm_client.status()
        return {
            "status": "ok",
            "tms_base_url": client.base_url,
            "eval_hooks_enabled": cfg.enable_eval_hooks,
            "has_tms_api_key": bool(state["active_tms_key"]),
            "llm_provider": ai_stat["provider"],
            "llm_enabled": ai_stat["enabled"],
            "llm_model": ai_stat["model"] if ai_stat["enabled"] else None,
            "tts_model": ai_stat["tts_model"] if ai_stat["enabled"] else None,
            "ai_status": ai_stat,
            "last_poll_at": db.get_poller_state("last_poll_at"),
        }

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
    async def ai_configure(payload: AIConfigRequest):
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
    async def ai_suggest_reply(conversation_id: str):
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
    async def get_metrics():
        return _compute_metrics(db, cfg)

    @api.get("/api/conversations")
    async def list_conversations(
        status: str | None = None,
        reason_code: str | None = None,
        brand: str | None = None,
        language: str | None = None,
        needs_human: bool | None = None,
        search: str | None = None,
        limit: int = Query(default=200, ge=1, le=500),
    ):
        rows = db.list_conversations(
            status=status,
            reason_code=reason_code,
            brand=brand,
            language=language,
            needs_human=needs_human,
            search=search,
            limit=limit,
        )
        items = []
        for conv in rows:
            msgs = db.get_messages(conv["id"])
            last_msg = msgs[-1] if msgs else None
            clean = _sanitize_conversation(conv)
            clean["message_count"] = len(msgs)
            clean["last_message"] = (
                {"sender": last_msg["sender"], "text": last_msg["text"], "created_at": last_msg["created_at"]}
                if last_msg
                else None
            )
            items.append(clean)
        return {"conversations": items, "total": len(items)}

    @api.get("/api/conversations/{conversation_id}")
    async def get_conversation_detail(conversation_id: str, sync_tms: bool = False):
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")

        tms_shipment: dict[str, Any] | None = None
        api_key = conv.get("tms_api_key") or state["active_tms_key"]
        if sync_tms and api_key:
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

        return {
            "conversation": _sanitize_conversation(conv),
            "messages": db.get_messages(conversation_id),
            "timeline": db.get_timeline(conv["awb"]),
            "voice_calls": db.list_voice_calls(conversation_id),
            "brand_config": get_effective_brand_config(db, conv["brand"]),
            "tms_shipment": tms_shipment,
        }

    @api.post("/api/conversations/{conversation_id}/customer-message")
    async def simulator_customer_message(conversation_id: str, payload: CustomerTextRequest):
        if db.get_conversation(conversation_id) is None:
            raise HTTPException(status_code=404, detail="Conversation not found")
        try:
            res = await orchestrator.process_customer_message(
                conversation_id=conversation_id,
                text=payload.text,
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
    async def human_takeover(conversation_id: str):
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
    async def release_takeover(conversation_id: str):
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
    async def send_ops_message(conversation_id: str, payload: CustomerTextRequest):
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

    @api.post("/api/conversations/{conversation_id}/ops-action")
    async def execute_ops_action(conversation_id: str, payload: OpsActionRequest):
        conv = db.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversation not found")

        api_key = conv.get("tms_api_key") or state["active_tms_key"]
        req_client = orchestrator._client_for(api_key, conv.get("tms_base_url"))
        awb = conv["awb"]
        action = payload.action
        now = now_utc_iso()

        if action == "reattempt":
            if payload.date:
                target_date = payload.date
                try:
                    d = date.fromisoformat(target_date)
                    if d.weekday() == 6:
                        raise HTTPException(status_code=422, detail="Sunday delivery not supported")
                except ValueError as exc:
                    raise HTTPException(status_code=422, detail="Invalid ISO date") from exc
            else:
                next_d = orchestrator._today_ist() + timedelta(days=1)
                if next_d.weekday() == 6:
                    next_d = next_d + timedelta(days=1)
                target_date = next_d.isoformat()
            slot = payload.slot or "morning"
            if api_key:
                await _run_tms_write_safely(
                    req_client.schedule_reattempt(
                        conversation_id=conversation_id,
                        awb=awb,
                        date_str=target_date,
                        slot=slot,
                        note="Manual Ops Console override",
                        idempotency_key=f"{conversation_id}-reattempt",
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
                source="tms" if api_key else "ops",
                event="REATTEMPT_SCHEDULED",
                detail=f"Ops scheduled {target_date} ({slot})",
            )
            confirm_text = f"Our ops specialist scheduled delivery for AWB {awb} on {target_date} ({slot})."
        elif action == "address_update":
            if not (payload.line1 and payload.pincode):
                raise HTTPException(status_code=422, detail="line1 and pincode are required")
            pin = payload.pincode.strip()
            if api_key:
                await _run_tms_write_safely(
                    req_client.update_address(
                        conversation_id=conversation_id,
                        awb=awb,
                        line1=payload.line1.strip(),
                        landmark=(payload.landmark or "").strip(),
                        city=(payload.city or conv.get("city") or "").strip(),
                        pincode=pin,
                        idempotency_key=f"{conversation_id}-address_update",
                        api_key=api_key,
                    ),
                    req_client=req_client,
                    conv=conv,
                    event_label="address_update",
                )
            elif not (pin.isdigit() and len(pin) == 6):
                raise HTTPException(status_code=422, detail="Pincode must be 6 digits")
            db.update_conversation(
                conversation_id,
                status="resolved",
                address_line1=payload.line1.strip(),
                pincode=pin,
                city=(payload.city or conv.get("city") or "").strip(),
                outcome_action="address_update",
                outcome_payload={
                    "action": "address_update",
                    "line1": payload.line1.strip(),
                    "landmark": (payload.landmark or "").strip(),
                    "pincode": pin,
                },
                resolved_at=now,
            )
            db.add_timeline_event(
                awb=awb,
                conversation_id=conversation_id,
                source="tms" if api_key else "ops",
                event="ADDRESS_UPDATED",
                detail=f"Ops updated address & pincode {pin}",
            )
            confirm_text = f"Ops updated delivery address for AWB {awb} (Pincode {pin})."
        elif action == "prepaid":
            pay_link = f"https://pay.dellivery.example/upi/{awb}"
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
                pay_link = res.get("payment_link") or pay_link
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
                source="tms" if api_key else "ops",
                event="PAYMENT_LINK_SENT",
                detail=f"Ops sent prepaid link: {pay_link}",
            )
            confirm_text = f"Ops sent an online payment link for AWB {awb}: {pay_link}"
        elif action == "rto":
            reason = payload.reason or "Confirmed RTO via Ops Console"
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
                source="tms" if api_key else "ops",
                event="RTO_CONFIRMED",
                detail=reason,
            )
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
            db.add_message(conversation_id, "ops", confirm_text, language=conv.get("language"))

        updated = db.get_conversation(conversation_id) or conv
        realtime.broadcast("conversation_updated", {"conversation_id": conversation_id, "awb": awb, "action": action})
        return {
            "conversation": _sanitize_conversation(updated),
            "messages": db.get_messages(conversation_id),
            "timeline": db.get_timeline(awb),
        }

    @api.post("/api/conversations/{conversation_id}/reminder")
    async def send_reminder_endpoint(conversation_id: str):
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
    async def trigger_voice_call_endpoint(conversation_id: str):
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

        api_key = conv.get("tms_api_key") or state["active_tms_key"]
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
            pay_link = f"https://pay.dellivery.example/upi/{awb}"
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
                pay_link = res.get("payment_link") or pay_link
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

    @api.post("/api/conversations/seed-pilot")
    async def seed_pilot_conversations(payload: SeedPilotRequest | None = None):
        limit = payload.limit if payload else 18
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
                tms_api_key=state["active_tms_key"] or "",
                tms_base_url=client.base_url,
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

        realtime.broadcast("metrics_updated", {"created": created})
        return {"created": created, "total": len(db.list_conversations(limit=500))}

    @api.get("/api/pincodes/{pincode}")
    async def check_pincode_endpoint(pincode: str, tms_api_key: str | None = None):
        key = (tms_api_key or state["active_tms_key"] or "").strip()
        clean = pincode.strip()
        if key:
            try:
                pin_client = _resolve_tms_client(key)
                res = await pin_client.check_pincode(clean, api_key=key)
                res["source"] = "local_tms_sandbox" if local_tms.is_local_key(key) else "tms_sandbox"
                return res
            except TMSError as exc:
                logger.warning("TMS pincode lookup failed (%s), falling back to format check", exc)

        valid = clean.isdigit() and len(clean) == 6
        serviceable = valid and not clean.startswith("000") and clean != "999999"
        return {
            "pincode": clean,
            "valid": valid,
            "serviceable": serviceable,
            "source": "local_format_validator",
        }

    @api.get("/api/brands")
    async def list_brands():
        return {"brands": db.list_brand_configs()}

    @api.put("/api/brands/{brand}")
    async def update_brand_config(brand: str, payload: BrandConfigUpdateRequest):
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

    @api.post("/api/tms/sandbox-tenant")
    async def create_live_sandbox_tenant(payload: SandboxTenantRequest | None = None):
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
        return data

    @api.post("/api/tms/sandbox-ndr")
    async def create_live_sandbox_ndr(payload: SandboxNDRRequest):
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

    @api.post("/api/tms/poll")
    async def trigger_poll(payload: PollRequest | None = None):
        p = payload or PollRequest()
        key = (p.tms_api_key or state["active_tms_key"] or "").strip()
        if not key:
            raise HTTPException(status_code=400, detail="No TMS API key configured")
        try:
            res = await poller.poll_once(status=p.status, max_pages=p.max_pages, api_key=key)
            realtime.broadcast("metrics_updated", {"action": "tms_poll"})
            return res
        except TMSError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @api.post("/api/webhooks/tms")
    async def receive_tms_webhook(request: Request):
        body = await request.json()
        ndr_payload = body.get("data") if isinstance(body, dict) and isinstance(body.get("data"), dict) else body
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
    async def eval_summary(refresh: bool = False):
        if state["eval_summary"] is None or refresh:
            state["eval_summary"] = await run_300_eval(db_path=":memory:")
        return state["eval_summary"]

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
        return _issue_session_response(db, user, status_code=200)

    @api.post("/api/auth/logout")
    async def auth_logout(request: Request):
        token = _extract_session_token(request)
        if token:
            db.delete_session(token)
        resp = JSONResponse({"ok": True})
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
