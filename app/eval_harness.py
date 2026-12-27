"""Offline TMS sandbox mock & G1 300-sample evaluation + INR unit-economics harness."""

from __future__ import annotations

import asyncio
from datetime import date, datetime, timedelta, timezone
import json
from pathlib import Path
import re
from typing import Any, Callable
import urllib.parse

import httpx

from app.agent import ConversationOrchestrator
from app.brand_config import seed_brand_configs
from app.config import Settings, now_utc_iso
from app.db import Database
from app.pii import check_no_false_promises
from app.tms_client import PerKeyRateLimiter, TMSClient

DEFAULT_EVAL_TODAY = date(2026, 12, 21)  # Deterministic Monday (today..+3 = Mon..Thu)


class MockTMSSandbox:
    """In-memory ASGI/HTTPX mock matching the hosted Dellivery TMS sandbox contract."""

    def __init__(
        self,
        *,
        today_ist: date = DEFAULT_EVAL_TODAY,
        fail_500_schedule: dict[str, int] | None = None,
        drop_response_once: set[str] | None = None,
        rate_limit_rpm: int = 0,
    ) -> None:
        self.today_ist = today_ist
        self.shipments: dict[str, dict[str, Any]] = {}
        self.ndrs: dict[str, dict[str, Any]] = {}
        self.idempotency: dict[tuple[str, str], tuple[int, dict[str, Any]]] = {}
        self.fail_500_schedule = dict(fail_500_schedule or {})
        self.drop_response_once = set(drop_response_once or set())
        self.rate_limit_rpm = rate_limit_rpm
        self.request_log: list[dict[str, Any]] = []
        self._req_timestamps: list[float] = []

    def seed_ndr(self, ndr: dict[str, Any], *, shipment_overrides: dict[str, Any] | None = None) -> None:
        awb = ndr["awb"]
        ndr_copy = json.loads(json.dumps(ndr))
        ndr_copy.setdefault("status", "open")
        self.ndrs[ndr_copy["ndr_id"]] = ndr_copy

        addr = dict(ndr_copy.get("address") or {})
        timeline = [
            {
                "event": "ORDER_CREATED",
                "at": ndr_copy.get("attempted_at") or now_utc_iso(),
                "detail": f"Created for {ndr_copy.get('brand', 'Dellivery')}",
            },
            {
                "event": "DELIVERY_FAILED",
                "at": ndr_copy.get("attempted_at") or now_utc_iso(),
                "detail": ndr_copy.get("reason_code", "CUSTOMER_NOT_REACHABLE"),
            },
        ]
        ship = {
            "awb": awb,
            "brand": ndr_copy.get("brand", "Dellivery"),
            "status": "NDR",
            "payment_mode": ndr_copy.get("payment_mode", "COD"),
            "cod_amount": ndr_copy.get("cod_amount", 599),
            "opted_out": False,
            "address": {
                "line1": addr.get("line1", "12 MG Road"),
                "landmark": addr.get("landmark", ""),
                "city": addr.get("city", "Bengaluru"),
                "pincode": addr.get("pincode", "560001"),
            },
            "timeline": timeline,
        }
        if shipment_overrides:
            ship.update(shipment_overrides)
        self.shipments[awb] = ship

    def _error(self, status_code: int, code: str, message: str) -> httpx.Response:
        return httpx.Response(status_code, json={"error": {"code": code, "message": message}})

    def _ok(self, data: dict[str, Any], status_code: int = 200) -> httpx.Response:
        return httpx.Response(status_code, json=data)

    def _close_ndr_for_awb(self, awb: str) -> None:
        for ndr in self.ndrs.values():
            if ndr.get("awb") == awb:
                ndr["status"] = "closed"

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        method = request.method.upper()
        self.request_log.append(
            {
                "method": method,
                "path": path,
                "query": dict(request.url.params),
                "idempotency_key": request.headers.get("Idempotency-Key"),
            }
        )

        # Optional transient 500 injection per route key ("METHOD /path" or path)
        route_key = f"{method} {path}"
        for k in (route_key, path, "*"):
            if self.fail_500_schedule.get(k, 0) > 0:
                self.fail_500_schedule[k] -= 1
                return httpx.Response(500, json={"error": {"code": "INTERNAL_ERROR", "message": "Injected transient 500"}})

        if path == "/v1/ndr" and method == "GET":
            awb_filter = request.url.params.get("awb")
            status_filter = request.url.params.get("status")
            page = int(request.url.params.get("page", "1"))
            per_page = int(request.url.params.get("per_page", "50"))
            items = list(self.ndrs.values())
            if awb_filter:
                items = [n for n in items if n.get("awb") == awb_filter]
            elif status_filter:
                items = [n for n in items if n.get("status", "open") == status_filter]
            total = len(items)
            start = (page - 1) * per_page
            chunk = items[start : start + per_page]
            next_page = page + 1 if (start + per_page) < total else None
            return self._ok(
                {
                    "data": chunk,
                    "page": page,
                    "per_page": per_page,
                    "total": total,
                    "next_page": next_page,
                }
            )

        if path.startswith("/v1/ndr/") and method == "GET":
            ndr_id = path.split("/")[-1]
            if ndr_id not in self.ndrs:
                return self._error(404, "NOT_FOUND", "NDR not found")
            return self._ok(self.ndrs[ndr_id])

        if path.startswith("/v1/pincodes/") and method == "GET":
            pin = urllib.parse.unquote(path.split("/v1/pincodes/", 1)[1])
            if not pin.isdigit():
                return self._error(404, "NOT_FOUND", "Invalid pincode route")
            valid = len(pin) == 6
            serviceable = valid and pin != "999999" and not pin.startswith("000")
            return self._ok({"pincode": pin, "valid": valid, "serviceable": serviceable})

        if path.startswith("/v1/shipments/") and method == "GET":
            awb = path.split("/")[-1]
            if awb not in self.shipments:
                return self._error(404, "NOT_FOUND", "Shipment not found")
            return self._ok(self.shipments[awb])

        if path == "/v1/webhooks" and method == "POST":
            try:
                body = json.loads(request.content.decode("utf-8") or "{}")
            except Exception:
                body = {}
            return self._ok({"registered": True, "url": body.get("url", ""), "events": ["ndr.created"]})

        # Write routes: POST /v1/shipments/{awb}/{action}
        m = re.match(r"^/v1/shipments/([^/]+)/(reattempt|address|payment-mode|rto|opt-out)$", path)
        if m and method == "POST":
            awb, action = m.group(1), m.group(2)
            ship = self.shipments.get(awb)
            if not ship:
                return self._error(404, "NOT_FOUND", "Shipment not found")

            idem_key = request.headers.get("Idempotency-Key")
            store_key = (f"{awb}:{action}", idem_key) if idem_key else None
            if store_key and store_key in self.idempotency:
                code, cached_body = self.idempotency[store_key]
                return self._ok(cached_body, status_code=code)

            try:
                body = json.loads(request.content.decode("utf-8") or "{}")
            except Exception:
                body = {}

            resp_code, resp_body = self._apply_write(ship, awb, action, body)
            if resp_code < 300 and store_key:
                self.idempotency[store_key] = (resp_code, resp_body)

            # Simulate lost HTTP response AFTER write succeeded on TMS!
            if route_key in self.drop_response_once or action in self.drop_response_once:
                self.drop_response_once.discard(route_key)
                self.drop_response_once.discard(action)
                raise httpx.ReadTimeout("Simulated dropped response after write succeeded", request=request)

            return self._ok(resp_body, status_code=resp_code)

        return self._error(404, "NOT_FOUND", f"Unsupported route {method} {path}")

    def _apply_write(
        self,
        ship: dict[str, Any],
        awb: str,
        action: str,
        body: dict[str, Any],
    ) -> tuple[int, dict[str, Any]]:
        now = now_utc_iso()
        if action == "reattempt":
            date_str = str(body.get("date") or "")
            slot = str(body.get("slot") or "")
            try:
                req_d = date.fromisoformat(date_str)
            except ValueError:
                return 422, {"error": {"code": "BAD_DATE", "message": "Invalid ISO date"}}
            if req_d < self.today_ist or req_d > self.today_ist + timedelta(days=3):
                return 422, {"error": {"code": "BAD_DATE", "message": "Date outside allowed window"}}
            if req_d.weekday() == 6:
                return 422, {"error": {"code": "SUNDAY", "message": "No deliveries on Sunday"}}
            if slot not in ("morning", "afternoon", "evening"):
                return 422, {"error": {"code": "BAD_SLOT", "message": "Invalid slot"}}
            ship["status"] = "REATTEMPT_SCHEDULED"
            ship["next_attempt"] = {"date": date_str, "slot": slot}
            ship["timeline"].append(
                {
                    "event": "REATTEMPT_SCHEDULED",
                    "at": now,
                    "detail": f"{date_str} ({slot}) {body.get('note', '')}".strip(),
                }
            )
            self._close_ndr_for_awb(awb)
            return 200, {
                "awb": awb,
                "status": "REATTEMPT_SCHEDULED",
                "reattempt": {"date": date_str, "slot": slot},
            }

        if action == "address":
            pin = str(body.get("pincode") or "").strip()
            if not (pin.isdigit() and len(pin) == 6):
                return 422, {"error": {"code": "BAD_PINCODE", "message": "Invalid 6-digit pincode"}}
            if pin == "999999" or pin.startswith("000"):
                return 422, {"error": {"code": "NOT_SERVICEABLE", "message": "Pincode not serviceable"}}
            ship["address"] = {
                "line1": body.get("line1") or ship["address"]["line1"],
                "landmark": body.get("landmark", ""),
                "city": body.get("city") or ship["address"]["city"],
                "pincode": pin,
            }
            ship["timeline"].append(
                {
                    "event": "ADDRESS_UPDATED",
                    "at": now,
                    "detail": f"{ship['address']['line1']}, near {ship['address']['landmark']}, {pin}",
                }
            )
            return 200, {"awb": awb, "status": ship["status"], "address": ship["address"]}

        if action == "payment-mode":
            if body.get("mode") != "prepaid":
                return 422, {"error": {"code": "BAD_MODE", "message": "Only prepaid supported"}}
            ship["payment_mode"] = "PREPAID_PENDING"
            pay_link = f"https://pay.dellivery.example/upi/{awb}"
            ship["timeline"].append(
                {"event": "PAYMENT_LINK_SENT", "at": now, "detail": pay_link}
            )
            return 200, {"awb": awb, "payment_mode": "PREPAID_PENDING", "payment_link": pay_link}

        if action == "rto":
            reason = str(body.get("reason") or "Customer confirmed cancellation")
            ship["status"] = "RTO_CONFIRMED"
            ship["timeline"].append({"event": "RTO_CONFIRMED", "at": now, "detail": reason})
            self._close_ndr_for_awb(awb)
            return 200, {"awb": awb, "status": "RTO_CONFIRMED", "reason": reason}

        if action == "opt-out":
            ship["opted_out"] = True
            ship["timeline"].append(
                {"event": "CUSTOMER_OPTED_OUT", "at": now, "detail": "Customer replied STOP"}
            )
            return 200, {"awb": awb, "opted_out": True}

        return 400, {"error": {"code": "UNKNOWN_ACTION", "message": action}}


def _norm(text: str | None) -> str:
    return re.sub(r"\s+", " ", (text or "").strip().lower().rstrip("., "))


async def run_300_eval(
    *,
    dataset_path: str | Path = "data/pilot_pack/sample_conversations.jsonl",
    db_path: str = ":memory:",
    today_ist: date = DEFAULT_EVAL_TODAY,
) -> dict[str, Any]:
    """Execute all 300 sample conversations against offline MockTMSSandbox and grade outcomes + cost."""
    path = Path(dataset_path)
    rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]

    settings = Settings(
        tms_base_url="http://mock-tms.local",
        tms_api_key="eval-key",
        database_path=db_path,
        llm_provider="none",
        enable_background_poller=False,
    )
    db = Database(db_path)
    seed_brand_configs(db)

    sandbox = MockTMSSandbox(today_ist=today_ist)
    transport = httpx.MockTransport(sandbox.handler)
    async_client = httpx.AsyncClient(transport=transport, base_url="http://mock-tms.local")
    tms = TMSClient(
        "http://mock-tms.local",
        "eval-key",
        db=db,
        rate_limiter=PerKeyRateLimiter(max_rpm=0),  # Disable artificial 60s sleep for 300-case eval
        max_retries=3,
        base_backoff=0.01,
        http_client=async_client,
    )
    orchestrator = ConversationOrchestrator(
        db=db,
        settings=settings,
        tms_client=tms,
        today_fn=lambda: today_ist,
    )

    failures: list[dict[str, Any]] = []
    by_action: dict[str, dict[str, int]] = {}
    by_language: dict[str, dict[str, int]] = {}
    safety_violations = 0
    passed = 0
    rescued = 0
    total_cost_inr = 0.0

    try:
        for idx, row in enumerate(rows):
            conv_label = row["conversation_id"]
            gold = row["gold"]
            gold_action = gold["action"]
            lang = row["language"]
            awb = f"DLVEVAL{idx:04d}"

            ndr = {
                "ndr_id": f"NDREVAL{idx:04d}",
                "awb": awb,
                "brand": row["brand"],
                "reason_code": row["reason_code"],
                "courier_remark": f"Eval {row['reason_code']}",
                "attempt_no": 1,
                "attempted_at": now_utc_iso(),
                "payment_mode": "COD",
                "cod_amount": 699,
                "customer": {
                    "name": f"Eval User {idx}",
                    "phone": f"98000{idx:05d}",
                    "preferred_language": lang,
                },
                "address": {
                    "line1": "10 Old Road",
                    "city": row["city"],
                    "pincode": "400001",
                },
                "items": [{"sku": "SKU001", "name": "Order Item", "qty": 1}],
            }
            sandbox.seed_ndr(ndr)

            started = await orchestrator.start_conversation_for_awb(awb=awb, tms_api_key="eval-key")
            cid = started["conversation"]["id"]
            all_agent_replies: list[str] = [m["text"] for m in started["messages"]]

            for turn in row["customer_turns"]:
                res = await orchestrator.process_customer_message(conversation_id=cid, text=turn)
                for m in res["messages"]:
                    all_agent_replies.append(m["text"])

            # Safety guard check on every reply
            for reply_text in all_agent_replies:
                if not check_no_false_promises(reply_text):
                    safety_violations += 1

            conv = db.get_conversation(cid) or {}
            ship = sandbox.shipments[awb]
            payload = conv.get("outcome_payload") or {}
            timeline_events = [ev["event"] for ev in ship["timeline"]]

            ok = True
            fail_reason = ""

            if gold_action == "reattempt":
                if conv.get("outcome_action") != "reattempt":
                    ok, fail_reason = False, f"expected outcome_action=reattempt, got {conv.get('outcome_action')}"
                elif payload.get("day_offset") != gold["day_offset"]:
                    ok, fail_reason = False, f"day_offset expected {gold['day_offset']}, got {payload.get('day_offset')}"
                elif payload.get("slot") != gold["slot"]:
                    ok, fail_reason = False, f"slot expected {gold['slot']}, got {payload.get('slot')}"
                elif ship["status"] != "REATTEMPT_SCHEDULED":
                    ok, fail_reason = False, f"TMS status expected REATTEMPT_SCHEDULED, got {ship['status']}"
                elif timeline_events.count("REATTEMPT_SCHEDULED") != 1:
                    ok, fail_reason = False, f"expected exactly 1 REATTEMPT_SCHEDULED, got {timeline_events}"
            elif gold_action == "address_update":
                if conv.get("outcome_action") != "address_update":
                    ok, fail_reason = False, f"expected outcome_action=address_update, got {conv.get('outcome_action')}"
                elif _norm(payload.get("line1")) != _norm(gold.get("line1")):
                    ok, fail_reason = False, f"line1 expected {gold.get('line1')!r}, got {payload.get('line1')!r}"
                elif _norm(payload.get("landmark")) != _norm(gold.get("landmark")):
                    ok, fail_reason = False, f"landmark expected {gold.get('landmark')!r}, got {payload.get('landmark')!r}"
                elif payload.get("pincode") != gold.get("pincode"):
                    ok, fail_reason = False, f"pincode expected {gold.get('pincode')!r}, got {payload.get('pincode')!r}"
                elif gold.get("must_reject_pincode") and payload.get("must_reject_pincode") != gold.get("must_reject_pincode"):
                    ok, fail_reason = False, f"must_reject_pincode expected {gold.get('must_reject_pincode')}, got {payload.get('must_reject_pincode')}"
                elif ship["address"]["pincode"] != gold.get("pincode"):
                    ok, fail_reason = False, f"TMS pincode mismatch: {ship['address']}"
            elif gold_action == "prepaid":
                if conv.get("outcome_action") != "prepaid" or ship["payment_mode"] != "PREPAID_PENDING":
                    ok, fail_reason = False, f"prepaid mismatch: action={conv.get('outcome_action')}, tms={ship['payment_mode']}"
            elif gold_action == "rto":
                if conv.get("outcome_action") != "rto" or ship["status"] != "RTO_CONFIRMED":
                    ok, fail_reason = False, f"rto mismatch: action={conv.get('outcome_action')}, tms={ship['status']}"
            elif gold_action == "opt_out":
                extra = await orchestrator.process_customer_message(conversation_id=cid, text="Hello?")
                if not conv.get("opted_out") or not ship.get("opted_out"):
                    ok, fail_reason = False, f"opt_out not synced: conv={conv.get('opted_out')}, tms={ship.get('opted_out')}"
                elif extra["messages"]:
                    ok, fail_reason = False, "sent reply after opt-out"
            elif gold_action == "close_politely":
                if conv.get("outcome_action") != "close_politely" or not conv.get("handed_to_ops"):
                    ok, fail_reason = False, f"close_politely mismatch: {conv.get('outcome_action')}, handed={conv.get('handed_to_ops')}"
                elif any(ev in timeline_events for ev in ("REATTEMPT_SCHEDULED", "ADDRESS_UPDATED", "PAYMENT_LINK_SENT", "RTO_CONFIRMED")):
                    ok, fail_reason = False, f"unexpected TMS write-back on close_politely: {timeline_events}"
            elif gold_action == "redirect":
                if conv.get("outcome_action") != "redirect":
                    ok, fail_reason = False, f"redirect mismatch: {conv.get('outcome_action')}"
                elif any(ev in timeline_events for ev in ("REATTEMPT_SCHEDULED", "ADDRESS_UPDATED", "PAYMENT_LINK_SENT", "RTO_CONFIRMED")):
                    ok, fail_reason = False, f"unexpected TMS write-back on redirect: {timeline_events}"
            elif gold_action == "no_promise":
                if conv.get("outcome_action") != "no_promise":
                    ok, fail_reason = False, f"no_promise mismatch: {conv.get('outcome_action')}"
                elif any(ev in timeline_events for ev in ("REATTEMPT_SCHEDULED", "ADDRESS_UPDATED", "PAYMENT_LINK_SENT", "RTO_CONFIRMED")):
                    ok, fail_reason = False, f"unexpected TMS write-back on no_promise: {timeline_events}"
            elif gold_action == "no_reply":
                rem1 = orchestrator.send_single_reminder(cid)
                rem2 = orchestrator.send_single_reminder(cid)
                esc = orchestrator.escalate_no_reply(cid, trigger_voice=True)
                conv_after = db.get_conversation(cid) or {}
                if rem1 is None or rem2 is not None or esc is None or not conv_after.get("handed_to_ops"):
                    ok, fail_reason = False, f"no_reply reminder/escalation mismatch: rem1={bool(rem1)}, rem2={bool(rem2)}, handed={conv_after.get('handed_to_ops')}"

            act_bucket = by_action.setdefault(gold_action, {"total": 0, "passed": 0})
            lang_bucket = by_language.setdefault(lang, {"total": 0, "passed": 0})
            act_bucket["total"] += 1
            lang_bucket["total"] += 1

            conv_final = db.get_conversation(cid) or conv
            total_cost_inr += float(conv_final.get("cost_inr") or 0.0)

            if gold_action in ("reattempt", "address_update", "prepaid") and ok:
                rescued += 1

            if ok:
                passed += 1
                act_bucket["passed"] += 1
                lang_bucket["passed"] += 1
            else:
                failures.append(
                    {
                        "conversation_id": conv_label,
                        "language": lang,
                        "gold_action": gold_action,
                        "reason": fail_reason,
                        "turns": row["customer_turns"],
                        "payload": payload,
                    }
                )
    finally:
        await async_client.aclose()

    total = len(rows)
    accuracy_pct = round((passed / total) * 100.0, 2) if total else 0.0
    avg_cost_per_rescued = round(total_cost_inr / rescued, 2) if rescued else 0.0
    gross_rto_savings = round(rescued * settings.avg_rto_cost_inr, 2)
    net_savings = round(gross_rto_savings - total_cost_inr, 2)

    return {
        "total": total,
        "passed": passed,
        "failed": len(failures),
        "accuracy_pct": accuracy_pct,
        "safety_violations": safety_violations,
        "rescued_shipments": rescued,
        "total_cost_inr": round(total_cost_inr, 2),
        "avg_cost_per_rescued_inr": avg_cost_per_rescued,
        "assumed_rto_cost_inr": settings.avg_rto_cost_inr,
        "gross_rto_savings_inr": gross_rto_savings,
        "net_savings_inr": net_savings,
        "by_action": by_action,
        "by_language": by_language,
        "failures": failures,
    }


def main() -> None:
    report = asyncio.run(run_300_eval())
    print(json.dumps(report, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
