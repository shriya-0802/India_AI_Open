"""Built-in local TMS sandbox server backed by MockTMSSandbox & pilot NDR dataset."""

from __future__ import annotations

from datetime import date
import json
import logging
from pathlib import Path
import secrets
from typing import Any, Callable
import uuid

import httpx

from app.config import get_ist_today, now_utc_iso
from app.db import Database
from app.eval_harness import MockTMSSandbox
from app.tms_client import PerKeyRateLimiter, TMSClient

logger = logging.getLogger(__name__)
LOCAL_KEY_PREFIX = "tms_local_"


class LocalTMSRegistry:
    """Manages local sandbox tenants (`tms_local_*`) and routes `/v1/*` requests cleanly."""

    def __init__(self, *, db: Database, pilot_ndrs_path: Path, today_fn: Callable[[], date] | None = None) -> None:
        self.db = db
        self.pilot_ndrs_path = pilot_ndrs_path
        self.today_fn = today_fn or get_ist_today
        self._tenants: dict[str, dict[str, Any]] = {}
        self._sandboxes: dict[str, MockTMSSandbox] = {}
        self._load_persisted_tenants()

    def _load_persisted_tenants(self) -> None:
        raw = self.db.get_poller_state("local_tms_tenants")
        if not raw:
            return
        try:
            items = json.loads(raw)
            if isinstance(items, list):
                for item in items:
                    key = item.get("api_key")
                    if key:
                        self._tenants[key] = item
        except json.JSONDecodeError:
            logger.warning("Failed to parse persisted local_tms_tenants state")

    def _save_tenants(self) -> None:
        self.db.set_poller_state("local_tms_tenants", json.dumps(list(self._tenants.values())))

    def is_local_key(self, api_key: str | None) -> bool:
        key = (api_key or "").strip()
        return bool(key) and (key in self._tenants or key.startswith(LOCAL_KEY_PREFIX))

    def _build_sandbox(self, api_key: str, *, seed_limit: int = 80) -> MockTMSSandbox:
        sb = MockTMSSandbox(today_ist=self.today_fn())
        if self.pilot_ndrs_path.exists():
            lines = self.pilot_ndrs_path.read_text(encoding="utf-8").splitlines()
            prefix = api_key[-4:].upper()
            for idx, line in enumerate(lines[:seed_limit]):
                if not line.strip():
                    continue
                row = json.loads(line)
                cloned = json.loads(json.dumps(row))
                cloned["ndr_id"] = f"NDR{prefix}{idx:04d}"
                cloned["awb"] = f"DLV{prefix}{idx:05d}"
                cloned["attempted_at"] = now_utc_iso()
                sb.seed_ndr(cloned)

        # Re-hydrate any dynamically created sandbox shipments persisted in SQLite across restarts
        for conv in self.db.list_conversations(limit=500):
            if (conv.get("tms_api_key") or "").strip() != api_key:
                continue
            awb = conv.get("awb")
            if not awb or awb in sb.shipments:
                continue
            sb.seed_ndr(
                {
                    "ndr_id": conv.get("ndr_id") or f"NDR-{awb}",
                    "awb": awb,
                    "brand": conv.get("brand", "Dellivery"),
                    "reason_code": conv.get("reason_code", "CUSTOMER_NOT_REACHABLE"),
                    "courier_remark": conv.get("courier_remark"),
                    "attempt_no": conv.get("attempt_no", 1),
                    "attempted_at": conv.get("attempted_at") or conv.get("created_at") or now_utc_iso(),
                    "payment_mode": conv.get("payment_mode", "COD"),
                    "cod_amount": conv.get("cod_amount", 0),
                    "customer": {
                        "name": conv.get("customer_name") or "Customer",
                        "phone": conv.get("customer_phone"),
                        "preferred_language": conv.get("language") or "en",
                    },
                    "address": {
                        "line1": conv.get("address_line1") or "",
                        "city": conv.get("city") or "",
                        "pincode": conv.get("pincode") or "",
                    },
                    "items": conv.get("items") or [],
                }
            )
            if conv.get("opted_out"):
                sb.shipments[awb]["opted_out"] = True
            elif conv.get("status") == "rto_confirmed":
                sb.shipments[awb]["status"] = "RTO_CONFIRMED"
            elif conv.get("outcome_action") == "reattempt" and conv.get("status") == "resolved":
                sb.shipments[awb]["status"] = "REATTEMPT_SCHEDULED"

        self._sandboxes[api_key] = sb
        return sb

    def ensure_sandbox(self, api_key: str) -> MockTMSSandbox | None:
        key = (api_key or "").strip()
        if not key:
            return None
        if key in self._sandboxes:
            return self._sandboxes[key]
        if key in self._tenants or key.startswith(LOCAL_KEY_PREFIX):
            if key not in self._tenants:
                self._tenants[key] = {"api_key": key, "name": "restored-local-tenant", "created_at": now_utc_iso()}
                self._save_tenants()
            return self._build_sandbox(key)
        return None

    def create_tenant(self, name: str = "dellivery-local-tms") -> dict[str, Any]:
        clean_name = (name or "dellivery-local-tms").strip()[:80]
        api_key = f"{LOCAL_KEY_PREFIX}{secrets.token_hex(12)}"
        meta = {
            "id": f"TEN-{uuid.uuid4().hex[:8].upper()}",
            "name": clean_name,
            "api_key": api_key,
            "created_at": now_utc_iso(),
            "mode": "local_sandbox",
        }
        self._tenants[api_key] = meta
        self._save_tenants()
        sb = self._build_sandbox(api_key)
        return {
            **meta,
            "seeded_ndrs": len(sb.ndrs),
            "docs_url": "/v1/",
        }

    def create_ndr(
        self,
        api_key: str,
        *,
        reason_code: str = "CUSTOMER_NOT_REACHABLE",
        language: str | None = "en",
        customer_name: str = "Ananya Nair",
    ) -> dict[str, Any] | None:
        sb = self.ensure_sandbox(api_key)
        if not sb:
            return None
        seq = uuid.uuid4().hex[:6].upper()
        awb = f"DLVLOC{seq}"
        ndr_id = f"NDRLOC{seq}"
        city_pin = {
            "ta": ("Chennai", "600017", "14 Pondy Bazaar, T Nagar"),
            "hi": ("Jaipur", "302001", "22 MI Road"),
            "hinglish": ("Pune", "411021", "Flat 302, Pashan Sus Rd"),
        }.get((language or "en").lower(), ("Bengaluru", "560038", "12 Indiranagar 100ft Rd"))

        ndr = {
            "ndr_id": ndr_id,
            "awb": awb,
            "brand": "boAt",
            "reason_code": reason_code,
            "courier_remark": f"Sandbox {reason_code}",
            "attempt_no": 1,
            "attempted_at": now_utc_iso(),
            "payment_mode": "COD",
            "cod_amount": 799,
            "customer": {
                "name": customer_name,
                "phone": "9876543210",
                "preferred_language": language or "en",
            },
            "address": {"line1": city_pin[2], "city": city_pin[0], "pincode": city_pin[1]},
            "items": [{"sku": "SKU-SANDBOX-1", "name": "Wireless Earbuds", "qty": 1}],
        }
        sb.seed_ndr(ndr)
        return {"ndr_id": ndr_id, "awb": awb, "status": "open", **ndr}

    def client_for_key(
        self,
        api_key: str,
        *,
        rate_limiter: PerKeyRateLimiter,
    ) -> TMSClient | None:
        sb = self.ensure_sandbox(api_key)
        if not sb:
            return None
        hc = httpx.AsyncClient(transport=httpx.MockTransport(sb.handler), base_url="http://local-tms.internal")
        return TMSClient(
            base_url="http://local-tms.internal",
            api_key=api_key,
            db=self.db,
            rate_limiter=rate_limiter,
            max_retries=3,
            base_backoff=0.05,
            http_client=hc,
        )
