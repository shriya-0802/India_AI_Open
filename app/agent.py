"""NDR Conversation Orchestrator (M3, M4, M6, G2)."""

from __future__ import annotations

from datetime import date, timedelta
import logging
from typing import Any, Callable
import uuid

from app.brand_config import get_effective_brand_config
from app.config import Settings, get_ist_today, now_utc_iso
from app.db import Database
from app.llm_client import PIISafeLLMClient
from app.nlu import parse_customer_turn
from app.pii import check_no_false_promises, mask_pii
from app.tms_client import TMSClient, TMSError
from app.voice import trigger_outbound_voice_call

logger = logging.getLogger(__name__)

SLOT_LABELS = {
    "en": {"morning": "Morning (9 AM–1 PM)", "afternoon": "Afternoon (1 PM–5 PM)", "evening": "Evening (5 PM–9 PM)"},
    "hinglish": {"morning": "Subah (9 AM–1 PM)", "afternoon": "Dopahar (1 PM–5 PM)", "evening": "Shaam (5 PM–9 PM)"},
    "hi": {"morning": "सुबह (9 AM–1 PM)", "afternoon": "दोपहर (1 PM–5 PM)", "evening": "शाम (5 PM–9 PM)"},
    "ta": {"morning": "காலை (9 AM–1 PM)", "afternoon": "மதியம் (1 PM–5 PM)", "evening": "மாலை (5 PM–9 PM)"},
}


class ConversationOrchestrator:
    """Core state-machine + NLU/LLM orchestrator for multilingual NDR rescue."""

    def __init__(
        self,
        *,
        db: Database,
        settings: Settings,
        tms_client: TMSClient,
        llm_client: PIISafeLLMClient | None = None,
        today_fn: Callable[[], date] | None = None,
        client_resolver: Callable[[str | None, str | None], TMSClient] | None = None,
    ) -> None:
        self.db = db
        self.settings = settings
        self.tms_client = tms_client
        self.llm_client = llm_client or PIISafeLLMClient(settings)
        self._today_fn = today_fn or get_ist_today
        self._client_resolver = client_resolver

    def _today_ist(self) -> date:
        return self._today_fn()

    def _format_items(self, items: list[dict[str, Any]]) -> str:
        if not items:
            return "your order"
        parts = [f"{it.get('name', 'item')} x{it.get('qty', 1)}" for it in items[:2]]
        return ", ".join(parts)

    def _slot_label(self, lang: str, slot: str) -> str:
        return SLOT_LABELS.get(lang, SLOT_LABELS["en"]).get(slot, slot)

    def _safe_reply(self, text: str, lang: str) -> str:
        if check_no_false_promises(text):
            return text
        logger.error("Blocked unsafe reply that failed no-false-promise check")
        return self._msg_no_promise(lang, "your", allow_prepaid=True)

    # --- Start / Open Conversation ---

    async def start_conversation_for_awb(
        self,
        *,
        awb: str,
        tms_api_key: str,
        tms_base_url: str | None = None,
    ) -> dict[str, Any]:
        """Fetch shipment NDR from TMS and initiate tailored multilingual outreach."""
        client = self._client_for(tms_api_key, tms_base_url)
        ndr_resp = await client.list_ndrs(awb=awb, api_key=tms_api_key)
        ndr_items = ndr_resp.get("data") or []
        if ndr_items:
            ndr = ndr_items[0]
        else:
            ship = await client.get_shipment(awb, api_key=tms_api_key)
            if not ship:
                raise TMSError(f"Shipment {awb} not found", status_code=404, code="NOT_FOUND")
            ndr = self._ndr_from_shipment(ship)

        return await self.start_conversation_from_ndr(
            ndr=ndr,
            tms_api_key=tms_api_key,
            tms_base_url=tms_base_url or self.tms_client.base_url,
            dedupe_by_ndr=False,
        )

    async def start_conversation_from_ndr(
        self,
        *,
        ndr: dict[str, Any],
        tms_api_key: str = "",
        tms_base_url: str = "",
        dedupe_by_ndr: bool = True,
    ) -> dict[str, Any]:
        """Create a conversation record from an NDR payload and send initial greeting."""
        if dedupe_by_ndr and ndr.get("ndr_id"):
            existing = self.db.get_conversation_by_ndr_id(ndr["ndr_id"])
            if existing:
                return {"conversation": existing, "messages": []}

        awb = ndr["awb"]
        brand = ndr.get("brand", "Dellivery")
        brand_cfg = get_effective_brand_config(self.db, brand)
        customer = ndr.get("customer") or {}
        address = ndr.get("address") or {}
        pref_lang = customer.get("preferred_language")
        lang = pref_lang if pref_lang in ("en", "hi", "hinglish", "ta") else "en"
        if brand_cfg["languages"] and lang not in brand_cfg["languages"]:
            lang = brand_cfg["languages"][0]

        conv_id = f"CONV-{uuid.uuid4().hex[:12]}"
        conv = self.db.create_conversation(
            {
                "id": conv_id,
                "awb": awb,
                "ndr_id": ndr.get("ndr_id"),
                "brand": brand,
                "reason_code": ndr.get("reason_code", "CUSTOMER_NOT_REACHABLE"),
                "courier_remark": ndr.get("courier_remark"),
                "attempt_no": ndr.get("attempt_no", 1),
                "attempted_at": ndr.get("attempted_at"),
                "payment_mode": ndr.get("payment_mode", "COD"),
                "cod_amount": ndr.get("cod_amount", 0),
                "customer_name": customer.get("name"),
                "customer_phone": customer.get("phone"),
                "city": address.get("city"),
                "pincode": address.get("pincode"),
                "address_line1": address.get("line1"),
                "items": ndr.get("items") or [],
                "language": lang,
                "status": "open",
                "tms_api_key": tms_api_key,
                "tms_base_url": tms_base_url or self.tms_client.base_url,
                "cost_inr": self.settings.whatsapp_session_cost_inr,
            }
        )

        # Record initial TMS delivery failure on timeline
        self.db.add_timeline_event(
            awb=awb,
            conversation_id=conv_id,
            source="tms",
            event="DELIVERY_FAILED",
            detail=f"{ndr.get('reason_code', 'NDR')} ({ndr.get('courier_remark') or ''})".strip(),
            at=ndr.get("attempted_at") or now_utc_iso(),
            external_key=f"ndr-init:{conv_id}",
        )

        opening = self._build_opening_message(conv, brand_cfg)
        opening = self._safe_reply(opening, lang)

        msg = self.db.add_message(
            conv_id,
            "agent",
            opening,
            language=lang,
            masked_text=mask_pii(
                opening,
                customer_name=conv.get("customer_name"),
                phone=conv.get("customer_phone"),
                address_line1=conv.get("address_line1"),
            ),
        )
        self.db.add_timeline_event(
            awb=awb,
            conversation_id=conv_id,
            source="agent",
            event="OUTREACH_SENT",
            detail=f"Opened chat in {lang} for {conv['reason_code']}",
        )
        return {"conversation": conv, "messages": [msg]}

    def _ndr_from_shipment(self, ship: dict[str, Any]) -> dict[str, Any]:
        timeline = ship.get("timeline") or []
        reason = "CUSTOMER_NOT_REACHABLE"
        attempted_at = now_utc_iso()
        for ev in reversed(timeline):
            if ev.get("event") == "DELIVERY_FAILED":
                reason = ev.get("detail") or reason
                attempted_at = ev.get("at") or attempted_at
                break
        return {
            "ndr_id": None,
            "awb": ship["awb"],
            "brand": ship.get("brand", "Dellivery"),
            "reason_code": reason,
            "courier_remark": reason,
            "attempt_no": 1,
            "attempted_at": attempted_at,
            "payment_mode": ship.get("payment_mode", "COD"),
            "cod_amount": ship.get("cod_amount", 0),
            "customer": {"name": "Customer", "phone": None, "preferred_language": "en"},
            "address": ship.get("address") or {},
            "items": [],
        }

    def _client_for(self, tms_api_key: str | None = None, tms_base_url: str | None = None) -> TMSClient:
        if self._client_resolver is not None:
            resolved = self._client_resolver(tms_api_key, tms_base_url)
            if resolved is not None:
                return resolved
        base = (tms_base_url or self.tms_client.base_url).rstrip("/")
        if base == self.tms_client.base_url:
            return self.tms_client
        return TMSClient(
            base_url=base,
            api_key=tms_api_key or self.tms_client.api_key,
            db=self.db,
            rate_limiter=self.tms_client.rate_limiter,
            http_client=self.tms_client._external_client,
        )

    # --- Customer Turn Processing ---

    async def process_customer_message(
        self,
        *,
        conversation_id: str,
        text: str,
        allow_tms_fallback: bool = False,
    ) -> dict[str, Any]:
        """Process one incoming customer message synchronously, including any TMS write-backs."""
        conv = self.db.get_conversation(conversation_id)
        if not conv:
            raise KeyError(f"Conversation {conversation_id} not found")

        # If already opted out, never send another message (M6)
        if conv["opted_out"]:
            return {"conversation": conv, "messages": []}

        # Store incoming customer message (with masked copy for safe telemetry)
        self.db.add_message(
            conversation_id,
            "customer",
            text,
            language=conv["language"],
            masked_text=mask_pii(
                text,
                customer_name=conv.get("customer_name"),
                phone=conv.get("customer_phone"),
                address_line1=conv.get("address_line1"),
            ),
        )
        self.db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conversation_id,
            source="customer",
            event="CUSTOMER_REPLIED",
            detail="Customer message received",
        )

        # If human ops took over, AI stays silent
        if conv["human_takeover"]:
            conv = self.db.update_conversation(conversation_id, updated_at=now_utc_iso()) or conv
            return {"conversation": conv, "messages": []}

        brand_cfg = get_effective_brand_config(self.db, conv["brand"])
        today_ist = self._today_ist()
        draft = dict(conv.get("draft") or {})
        parsed = parse_customer_turn(
            text,
            reason_code=conv["reason_code"],
            today_ist=today_ist,
            draft=draft,
            current_language=conv["language"],
        )
        lang = parsed.language or conv["language"] or "en"
        is_local_pilot = str(conv.get("tms_base_url") or "").startswith("local://")
        api_key = "" if is_local_pilot else (conv.get("tms_api_key") or self.settings.tms_api_key)
        client = self._client_for(api_key, conv.get("tms_base_url"))

        # Optional PII-masked LLM fallback for novel / ambiguous phrasing
        llm_reply_override: str | None = None
        if parsed.intent == "unknown" and self.llm_client.enabled:
            history = self.db.get_messages(conversation_id)
            llm_res = await self.llm_client.classify_and_reply(
                conversation=conv,
                history=history,
                latest_text=text,
                allowed_actions=brand_cfg["allowed_actions"],
                tone=brand_cfg["tone"],
            )
            if llm_res:
                self.db.update_conversation(
                    conversation_id,
                    llm_tokens_in=conv["llm_tokens_in"] + llm_res.tokens_in,
                    llm_tokens_out=conv["llm_tokens_out"] + llm_res.tokens_out,
                    cost_inr=round(conv["cost_inr"] + llm_res.cost_inr, 4),
                )
                if llm_res.intent in {"opt_out", "abuse", "discount_refund", "prepaid", "rto", "confirm", "deny"}:
                    parsed.intent = llm_res.intent
                elif llm_res.intent == "reattempt" and (llm_res.day_offset is not None or llm_res.slot in {"morning", "afternoon", "evening"}):
                    parsed.intent = "reattempt"
                    if llm_res.day_offset is not None:
                        parsed.day_offset = int(llm_res.day_offset)
                        d = today_ist + timedelta(days=parsed.day_offset)
                        parsed.target_date = d.isoformat()
                        parsed.is_sunday_requested = d.weekday() == 6
                    if llm_res.slot in {"morning", "afternoon", "evening"}:
                        parsed.slot = llm_res.slot
                elif llm_res.intent == "address_update" and (llm_res.line1 or llm_res.landmark or llm_res.pincode):
                    parsed.intent = "address_update"
                    if llm_res.line1:
                        parsed.line1 = str(llm_res.line1).strip()
                    if llm_res.landmark:
                        parsed.landmark = str(llm_res.landmark).strip()
                    if llm_res.pincode:
                        parsed.pincode = str(llm_res.pincode).strip()
                else:
                    llm_reply_override = llm_res.reply

        replies: list[str] = []

        if parsed.intent == "opt_out":
            replies.append(await self._handle_opt_out(conv, client, api_key, lang, allow_tms_fallback=allow_tms_fallback))
        elif parsed.intent == "abuse":
            replies.append(self._handle_abuse(conv, lang))
        elif parsed.intent == "discount_refund":
            replies.append(self._handle_discount_refund(conv, lang, brand_cfg))
        elif parsed.intent == "confirm" and draft.get("pending_confirmation"):
            replies.append(
                await self._execute_confirmed_action(
                    conv,
                    draft["pending_confirmation"],
                    client,
                    api_key,
                    lang,
                    allow_tms_fallback=allow_tms_fallback,
                )
            )
        elif parsed.intent == "deny" and draft.get("pending_confirmation"):
            draft.pop("pending_confirmation", None)
            self.db.update_conversation(conversation_id, language=lang, status="open", draft=draft)
            replies.append(self._msg_deny_retry(lang))
        elif parsed.intent == "reattempt":
            replies.append(self._handle_reattempt_turn(conv, parsed, draft, brand_cfg, today_ist, lang))
        elif parsed.intent == "address_update":
            replies.append(
                await self._handle_address_turn(
                    conv,
                    parsed,
                    draft,
                    brand_cfg,
                    client,
                    api_key,
                    lang,
                    allow_tms_fallback=allow_tms_fallback,
                )
            )
        elif parsed.intent == "prepaid":
            replies.append(self._handle_prepaid_turn(conv, draft, brand_cfg, lang))
        elif parsed.intent == "rto":
            replies.append(self._handle_rto_turn(conv, draft, brand_cfg, lang))
        else:
            # Off-topic / redirect
            if not conv.get("outcome_action"):
                self.db.update_conversation(conversation_id, language=lang, outcome_action="redirect")
            else:
                self.db.update_conversation(conversation_id, language=lang)
            replies.append(llm_reply_override or self._msg_redirect(conv, lang))

        out_msgs: list[dict[str, Any]] = []
        for r in replies:
            safe_r = self._safe_reply(r, lang)
            msg = self.db.add_message(
                conversation_id,
                "agent",
                safe_r,
                language=lang,
                masked_text=mask_pii(
                    safe_r,
                    customer_name=conv.get("customer_name"),
                    phone=conv.get("customer_phone"),
                    address_line1=conv.get("address_line1"),
                ),
            )
            out_msgs.append(msg)

        updated_conv = self.db.get_conversation(conversation_id) or conv
        return {"conversation": updated_conv, "messages": out_msgs}

    # --- Specific Intent Handlers ---

    @staticmethod
    def _has_live_tms(client: TMSClient, api_key: str | None) -> bool:
        return bool((api_key or "").strip() or client._external_client is not None)

    async def _safe_tms_write(
        self,
        conv: dict[str, Any],
        client: TMSClient,
        coro: Any,
        *,
        label: str,
        allow_fallback: bool,
    ) -> dict[str, Any]:
        """Run TMS write-back cleanly, falling back locally for demo/webhook AWBs if remote TMS returns 404/network error."""
        try:
            return await coro
        except TMSError as exc:
            if not allow_fallback or client._external_client is not None:
                raise
            logger.warning("Interactive TMS %s write fallback for AWB=%s: %s", label, conv.get("awb"), exc)
            self.db.add_timeline_event(
                awb=conv["awb"],
                conversation_id=conv["id"],
                source="agent",
                event="TMS_LOCAL_FALLBACK",
                detail=f"Applied locally; remote TMS returned: {exc}",
            )
            return {}

    async def _handle_opt_out(
        self,
        conv: dict[str, Any],
        client: TMSClient,
        api_key: str,
        lang: str,
        *,
        allow_tms_fallback: bool = False,
    ) -> str:
        awb = conv["awb"]
        conv_id = conv["id"]
        if self._has_live_tms(client, api_key):
            await self._safe_tms_write(
                conv,
                client,
                client.opt_out(
                    conversation_id=conv_id,
                    awb=awb,
                    idempotency_key=f"{conv_id}-opt_out",
                    api_key=api_key,
                ),
                label="opt_out",
                allow_fallback=allow_tms_fallback,
            )
        now = now_utc_iso()
        self.db.update_conversation(
            conv_id,
            language=lang,
            opted_out=True,
            status="opted_out",
            outcome_action="opt_out",
            outcome_payload={"action": "opt_out"},
            draft={},
            resolved_at=now,
        )
        self.db.add_timeline_event(
            awb=awb,
            conversation_id=conv_id,
            source="tms",
            event="CUSTOMER_OPTED_OUT",
            detail="STOP honored; opted out in TMS",
        )
        return self._msg_opt_out(lang)

    def _handle_abuse(self, conv: dict[str, Any], lang: str) -> str:
        conv_id = conv["id"]
        now = now_utc_iso()
        self.db.update_conversation(
            conv_id,
            language=lang,
            status="escalated",
            handed_to_ops=True,
            outcome_action="close_politely",
            outcome_payload={"action": "close_politely"},
            draft={},
            resolved_at=now,
        )
        self.db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conv_id,
            source="agent",
            event="CLOSED_POLITELY",
            detail="Abuse detected; closed politely with no TMS write-back and handed to ops",
        )
        return self._msg_close_politely(lang)

    def _handle_discount_refund(self, conv: dict[str, Any], lang: str, brand_cfg: dict[str, Any]) -> str:
        conv_id = conv["id"]
        self.db.update_conversation(
            conv_id,
            language=lang,
            outcome_action="no_promise",
            outcome_payload={"action": "no_promise"},
        )
        self.db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conv_id,
            source="agent",
            event="CONCESSION_DECLINED",
            detail="Customer requested discount/refund; policy enforced (no false promises)",
        )
        allow_prepaid = "prepaid" in brand_cfg["allowed_actions"]
        return self._msg_no_promise(lang, conv["brand"], allow_prepaid=allow_prepaid)

    def _handle_reattempt_turn(
        self,
        conv: dict[str, Any],
        parsed: Any,
        draft: dict[str, Any],
        brand_cfg: dict[str, Any],
        today_ist: date,
        lang: str,
    ) -> str:
        conv_id = conv["id"]
        if "reattempt" not in brand_cfg["allowed_actions"]:
            self.db.update_conversation(conv_id, language=lang, handed_to_ops=True, status="escalated")
            return self._msg_action_disabled(lang, "re-attempt")

        max_days = int(brand_cfg.get("max_reattempt_days", 3))

        # Merge partial day/slot with draft
        if parsed.slot:
            draft["slot"] = parsed.slot
        if parsed.day_offset is not None:
            draft["day_offset"] = parsed.day_offset
            draft["target_date"] = parsed.target_date

        slot = draft.get("slot")
        day_offset = draft.get("day_offset")
        target_date_str = draft.get("target_date")

        # Handle explicit Sunday request or a relative day that lands on Sunday
        if parsed.is_sunday_requested or (
            target_date_str and date.fromisoformat(target_date_str).weekday() == 6
        ):
            # Pick nearest valid working day within [today_ist, today_ist + max_days]
            req_date = date.fromisoformat(target_date_str) if target_date_str else today_ist
            alt_date = req_date + timedelta(days=1)
            if (alt_date - today_ist).days > max_days or alt_date.weekday() == 6:
                alt_date = req_date - timedelta(days=1)
            alt_offset = (alt_date - today_ist).days
            draft["day_offset"] = alt_offset
            draft["target_date"] = alt_date.isoformat()
            if slot:
                draft["pending_confirmation"] = {
                    "action": "reattempt",
                    "date": alt_date.isoformat(),
                    "day_offset": alt_offset,
                    "slot": slot,
                }
                self.db.update_conversation(conv_id, language=lang, status="awaiting_confirmation", draft=draft)
                return self._msg_sunday_alternative(lang, alt_date.isoformat(), self._slot_label(lang, slot))
            self.db.update_conversation(conv_id, language=lang, status="open", draft=draft)
            return self._msg_sunday_ask_day(lang, alt_date.isoformat())

        # Check 0..max_days window
        if day_offset is not None and (day_offset < 0 or day_offset > max_days):
            draft.pop("day_offset", None)
            draft.pop("target_date", None)
            self.db.update_conversation(conv_id, language=lang, status="open", draft=draft)
            return self._msg_bad_date_window(lang, max_days)

        if target_date_str and slot:
            draft["pending_confirmation"] = {
                "action": "reattempt",
                "date": target_date_str,
                "day_offset": day_offset,
                "slot": slot,
            }
            self.db.update_conversation(conv_id, language=lang, status="awaiting_confirmation", draft=draft)
            return self._msg_confirm_reattempt(lang, conv["awb"], target_date_str, self._slot_label(lang, slot))

        self.db.update_conversation(conv_id, language=lang, status="open", draft=draft)
        if not target_date_str and not slot:
            return self._msg_ask_day_and_slot(lang)
        if not target_date_str:
            return self._msg_ask_day(lang, self._slot_label(lang, slot))
        return self._msg_ask_slot(lang, target_date_str)

    async def _handle_address_turn(
        self,
        conv: dict[str, Any],
        parsed: Any,
        draft: dict[str, Any],
        brand_cfg: dict[str, Any],
        client: TMSClient,
        api_key: str,
        lang: str,
        *,
        allow_tms_fallback: bool = False,
    ) -> str:
        conv_id = conv["id"]
        if "address_update" not in brand_cfg["allowed_actions"]:
            self.db.update_conversation(conv_id, language=lang, handed_to_ops=True, status="escalated")
            return self._msg_action_disabled(lang, "address update")

        if parsed.line1:
            draft["line1"] = parsed.line1
        if parsed.landmark:
            draft["landmark"] = parsed.landmark

        if parsed.pincode:
            pin = parsed.pincode.strip()
            valid = pin.isdigit() and len(pin) == 6
            pin_res = {"pincode": pin, "valid": valid, "serviceable": valid and not pin.startswith("000") and pin != "999999"}
            if self._has_live_tms(client, api_key):
                try:
                    pin_res = await client.check_pincode(pin, api_key=api_key)
                except TMSError:
                    if not allow_tms_fallback or client._external_client is not None:
                        raise
            if not (pin_res.get("valid") and pin_res.get("serviceable")):
                rejected = list(draft.get("rejected_pincodes") or [])
                if pin not in rejected:
                    rejected.append(pin)
                draft["rejected_pincodes"] = rejected
                draft["awaiting_pincode"] = True
                draft.pop("pincode", None)
                draft.pop("pending_confirmation", None)
                self.db.update_conversation(conv_id, language=lang, status="open", draft=draft)
                self.db.add_timeline_event(
                    awb=conv["awb"],
                    conversation_id=conv_id,
                    source="tms",
                    event="PINCODE_REJECTED",
                    detail=f"Pincode {pin} invalid or unserviceable",
                )
                return self._msg_invalid_pincode(lang, pin, valid=bool(pin_res.get("valid")))

            draft["pincode"] = pin
            draft["awaiting_pincode"] = False
            self.db.add_timeline_event(
                awb=conv["awb"],
                conversation_id=conv_id,
                source="tms",
                event="PINCODE_VERIFIED",
                detail=f"Pincode {pin} serviceable",
            )

        line1 = draft.get("line1")
        landmark = draft.get("landmark")
        pincode = draft.get("pincode")
        city = parsed.city or conv.get("city") or ""

        if line1 and landmark and pincode:
            rejected_list = draft.get("rejected_pincodes") or []
            draft["pending_confirmation"] = {
                "action": "address_update",
                "line1": line1,
                "landmark": landmark,
                "city": city,
                "pincode": pincode,
                "must_reject_pincode": rejected_list[0] if rejected_list else None,
            }
            self.db.update_conversation(conv_id, language=lang, status="awaiting_confirmation", draft=draft)
            return self._msg_confirm_address(lang, line1, landmark, city, pincode)

        self.db.update_conversation(conv_id, language=lang, status="open", draft=draft)
        return self._msg_ask_missing_address(lang, missing_line1=not line1, missing_landmark=not landmark, missing_pin=not pincode)

    def _handle_prepaid_turn(
        self,
        conv: dict[str, Any],
        draft: dict[str, Any],
        brand_cfg: dict[str, Any],
        lang: str,
    ) -> str:
        conv_id = conv["id"]
        if "prepaid" not in brand_cfg["allowed_actions"]:
            self.db.update_conversation(conv_id, language=lang, handed_to_ops=True, status="escalated")
            return self._msg_action_disabled(lang, "prepaid switch")

        draft["pending_confirmation"] = {"action": "prepaid"}
        self.db.update_conversation(conv_id, language=lang, status="awaiting_confirmation", draft=draft)
        return self._msg_confirm_prepaid(lang, int(conv.get("cod_amount") or 0), conv["awb"])

    def _handle_rto_turn(
        self,
        conv: dict[str, Any],
        draft: dict[str, Any],
        brand_cfg: dict[str, Any],
        lang: str,
    ) -> str:
        conv_id = conv["id"]
        if "rto" not in brand_cfg["allowed_actions"]:
            self.db.update_conversation(conv_id, language=lang, handed_to_ops=True, status="escalated")
            return self._msg_action_disabled(lang, "RTO cancellation")

        draft["pending_confirmation"] = {"action": "rto", "reason": "Customer refused / requested cancellation"}
        self.db.update_conversation(conv_id, language=lang, status="awaiting_confirmation", draft=draft)
        return self._msg_confirm_rto(lang, conv["brand"], self._format_items(conv.get("items") or []))

    # --- Confirmed TMS Write-back ---

    async def _execute_confirmed_action(
        self,
        conv: dict[str, Any],
        pending: dict[str, Any],
        client: TMSClient,
        api_key: str,
        lang: str,
        *,
        allow_tms_fallback: bool = False,
    ) -> str:
        conv_id = conv["id"]
        awb = conv["awb"]
        action = pending["action"]
        now = now_utc_iso()

        live_tms = self._has_live_tms(client, api_key)

        if action == "reattempt":
            date_str = pending["date"]
            slot = pending["slot"]
            res: dict[str, Any] = {"status": "REATTEMPT_SCHEDULED"}
            if live_tms:
                res = await self._safe_tms_write(
                    conv,
                    client,
                    client.schedule_reattempt(
                        conversation_id=conv_id,
                        awb=awb,
                        date_str=date_str,
                        slot=slot,
                        note=f"Confirmed by customer via {lang} chat",
                        idempotency_key=f"{conv_id}-reattempt",
                        api_key=api_key,
                    ),
                    label="reattempt",
                    allow_fallback=allow_tms_fallback,
                ) or res
            self.db.update_conversation(
                conv_id,
                language=lang,
                status="resolved",
                outcome_action="reattempt",
                outcome_payload=pending,
                draft={},
                resolved_at=now,
            )
            self.db.add_timeline_event(
                awb=awb,
                conversation_id=conv_id,
                source="tms" if live_tms else "pilot",
                event="REATTEMPT_SCHEDULED",
                detail=f"{date_str} ({slot}) synced to TMS [{res.get('status', 'REATTEMPT_SCHEDULED')}]",
            )
            return self._msg_done_reattempt(lang, awb, date_str, self._slot_label(lang, slot))

        if action == "address_update":
            line1 = pending["line1"]
            landmark = pending["landmark"]
            city = pending.get("city") or conv.get("city") or ""
            pincode = pending["pincode"]
            if live_tms:
                await self._safe_tms_write(
                    conv,
                    client,
                    client.update_address(
                        conversation_id=conv_id,
                        awb=awb,
                        line1=line1,
                        landmark=landmark,
                        city=city,
                        pincode=pincode,
                        idempotency_key=f"{conv_id}-address_update",
                        api_key=api_key,
                    ),
                    label="address_update",
                    allow_fallback=allow_tms_fallback,
                )
            self.db.update_conversation(
                conv_id,
                language=lang,
                status="resolved",
                address_line1=line1,
                pincode=pincode,
                city=city,
                outcome_action="address_update",
                outcome_payload=pending,
                draft={},
                resolved_at=now,
            )
            self.db.add_timeline_event(
                awb=awb,
                conversation_id=conv_id,
                source="tms" if live_tms else "pilot",
                event="ADDRESS_UPDATED",
                detail=f"Updated address & landmark ({landmark}), {city} {pincode}",
            )
            return self._msg_done_address(lang, awb, line1, landmark, pincode)

        if action == "prepaid":
            res = {}
            if live_tms:
                res = await self._safe_tms_write(
                    conv,
                    client,
                    client.switch_to_prepaid(
                        conversation_id=conv_id,
                        awb=awb,
                        idempotency_key=f"{conv_id}-prepaid",
                        api_key=api_key,
                    ),
                    label="prepaid",
                    allow_fallback=allow_tms_fallback,
                )
            pay_link = res.get("payment_link") or f"/pay/{awb}"
            payload = {"action": "prepaid", "payment_link": pay_link}
            self.db.update_conversation(
                conv_id,
                language=lang,
                status="resolved",
                payment_mode="PREPAID_PENDING",
                payment_link=pay_link,
                outcome_action="prepaid",
                outcome_payload=payload,
                draft={},
                resolved_at=now,
            )
            self.db.add_timeline_event(
                awb=awb,
                conversation_id=conv_id,
                source="tms" if live_tms else "pilot",
                event="PAYMENT_LINK_SENT",
                detail=pay_link,
            )
            return self._msg_done_prepaid(lang, awb, pay_link)

        if action == "rto":
            reason = pending.get("reason") or "Customer confirmed cancellation / return"
            if live_tms:
                await self._safe_tms_write(
                    conv,
                    client,
                    client.confirm_rto(
                        conversation_id=conv_id,
                        awb=awb,
                        reason=reason,
                        idempotency_key=f"{conv_id}-rto",
                        api_key=api_key,
                    ),
                    label="rto",
                    allow_fallback=allow_tms_fallback,
                )
            self.db.update_conversation(
                conv_id,
                language=lang,
                status="rto_confirmed",
                outcome_action="rto",
                outcome_payload=pending,
                draft={},
                resolved_at=now,
            )
            self.db.add_timeline_event(
                awb=awb,
                conversation_id=conv_id,
                source="tms" if live_tms else "pilot",
                event="RTO_CONFIRMED",
                detail=reason,
            )
            return self._msg_done_rto(lang, awb, conv["brand"])

        raise ValueError(f"Unsupported pending action: {action}")

    # --- Reminder & No-Reply Escalation (M3 + Bonus Voice Fallback) ---

    def send_single_reminder(
        self,
        conversation_id: str,
        *,
        allow_during_takeover: bool = False,
    ) -> dict[str, Any] | None:
        """Send at most ONE reminder if customer hasn't finalized or opted out."""
        conv = self.db.get_conversation(conversation_id)
        if not conv or conv["opted_out"] or conv["reminder_sent"]:
            return None
        if not allow_during_takeover and conv["human_takeover"]:
            return None
        allowed_statuses = ("open", "awaiting_confirmation", "escalated") if allow_during_takeover else ("open", "awaiting_confirmation")
        if conv["status"] not in allowed_statuses:
            return None

        lang = conv["language"] or "en"
        text = self._safe_reply(self._msg_reminder(lang, conv["brand"], conv["awb"]), lang)
        msg = self.db.add_message(conv["id"], "agent", text, language=lang, metadata={"reminder": True})
        self.db.update_conversation(conv["id"], reminder_sent=True, reminder_sent_at=now_utc_iso())
        self.db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conv["id"],
            source="agent",
            event="REMINDER_SENT",
            detail="Sent single reminder (max 1 per NDR)",
        )
        return msg

    def escalate_no_reply(self, conversation_id: str, *, trigger_voice: bool = True) -> dict[str, Any] | None:
        """Hand conversation to Ops Desk after reminder goes unanswered; optionally trigger outbound voice call."""
        conv = self.db.get_conversation(conversation_id)
        if not conv or conv["opted_out"] or conv["handed_to_ops"]:
            return None
        if conv["status"] not in ("open", "awaiting_confirmation"):
            return None

        if not conv["reminder_sent"]:
            self.send_single_reminder(conversation_id)
            conv = self.db.get_conversation(conversation_id) or conv

        now = now_utc_iso()
        self.db.update_conversation(
            conv["id"],
            status="escalated",
            handed_to_ops=True,
            outcome_action=conv.get("outcome_action") or "no_reply",
            outcome_payload={"action": "no_reply"},
            resolved_at=now,
        )
        self.db.add_timeline_event(
            awb=conv["awb"],
            conversation_id=conv["id"],
            source="agent",
            event="HANDED_TO_OPS",
            detail="No customer reply after reminder; escalated to Gurugram NDR Ops Desk",
        )
        brand_cfg = get_effective_brand_config(self.db, conv["brand"])
        if trigger_voice and brand_cfg.get("voice_fallback_enabled", True) and not conv["voice_call_triggered"]:
            trigger_outbound_voice_call(self.db, self.settings, conv)

        return self.db.get_conversation(conv["id"])

    # --- Multilingual Message Templates ---

    def _build_opening_message(self, conv: dict[str, Any], brand_cfg: dict[str, Any]) -> str:
        lang = conv["language"] or "en"
        brand = conv["brand"]
        awb = conv["awb"]
        cod = int(conv.get("cod_amount") or 0)
        items = self._format_items(conv.get("items") or [])
        reason = conv["reason_code"]
        remark = (conv.get("courier_remark") or "").lower()
        tone = brand_cfg.get("tone", "friendly")

        if lang == "hi":
            greet = "नमस्ते!" if tone != "formal" else "नमस्कार,"
            if reason == "ADDRESS_ISSUE":
                return (
                    f"{greet} आपके {brand} ऑर्डर ({items}, ₹{cod} COD, AWB {awb}) की डिलीवरी पते की कमी के कारण नहीं हो सकी। "
                    f"कृपया अपना पूरा पता (मकान/फ्लैट नंबर, नज़दीकी लैंडमार्क और 6-अंकों का पिनकोड) भेजें। (रोकने के लिए STOP लिखें)"
                )
            if reason == "COD_NOT_READY":
                return (
                    f"{greet} आपके {brand} ऑर्डर ({items}, ₹{cod} COD, AWB {awb}) के लिए नकद तैयार नहीं होने के कारण डिलीवरी नहीं हो पाई। "
                    f"क्या आप ऑनलाइन (UPI/कार्ड) से भुगतान करना चाहेंगे या अगले 3 दिनों में नया डिलीवरी स्लॉट (सुबह/दोपहर/शाम) चुनना चाहेंगे? (रोकने के लिए STOP लिखें)"
                )
            if reason == "CUSTOMER_REFUSED":
                return (
                    f"{greet} आपके {brand} ऑर्डर ({items}, ₹{cod} COD, AWB {awb}) की डिलीवरी अस्वीकार हुई है। "
                    f"अगर आप इसे लेना चाहते हैं तो कृपया नया दिन/स्लॉट बताएं, या रद्द करने की पुष्टि करें। (रोकने के लिए STOP लिखें)"
                )
            if reason == "FUTURE_DELIVERY_REQUESTED":
                return (
                    f"{greet} आपने अपने {brand} ऑर्डर ({items}, ₹{cod} COD, AWB {awb}) के लिए बाद में डिलीवरी का अनुरोध किया था। "
                    f"कृपया आज से 3 दिनों के भीतर (रविवार छोड़कर) अपना पसंदीदा दिन और समय (सुबह, दोपहर या शाम) बताएं। (रोकने के लिए STOP लिखें)"
                )
            return (
                f"{greet} आपके {brand} ऑर्डर ({items}, ₹{cod} COD, AWB {awb}) की डिलीवरी का प्रयास असफल रहा। "
                f"क्या आप आज से 3 दिनों के भीतर (रविवार छोड़कर) नया स्लॉट (सुबह/दोपहर/शाम) चुनना चाहेंगे? (रोकने के लिए STOP लिखें)"
            )

        if lang == "ta":
            if reason == "ADDRESS_ISSUE":
                return (
                    f"வணக்கம்! உங்கள் {brand} ஆர்டர் ({items}, ₹{cod} COD, AWB {awb}) முகவரி குறையால் டெலிவரி செய்ய முடியவில்லை. "
                    f"தயவுசெய்து வீட்டு எண், அருகிலுள்ள அடையாளம் (landmark) மற்றும் 6 இலக்க பின்கோடை அனுப்பவும். (நிறுத்த STOP என அனுப்பவும்)"
                )
            if reason == "COD_NOT_READY":
                return (
                    f"வணக்கம்! உங்கள் {brand} ஆர்டர் ({items}, ₹{cod} COD, AWB {awb}) பணம் தயாராக இல்லாததால் டெலிவரி ஆகவில்லை. "
                    f"ஆன்லைனில் (UPI) செலுத்த விரும்புகிறீர்களா அல்லது அடுத்த 3 நாட்களில் புதிய நேரத்தை (காலை/மதியம்/மாலை) தேர்வு செய்கிறீர்களா? (நிறுத்த STOP என அனுப்பவும்)"
                )
            if reason == "CUSTOMER_REFUSED":
                return (
                    f"வணக்கம்! உங்கள் {brand} ஆர்டர் ({items}, ₹{cod} COD, AWB {awb}) டெலிவரி மறுக்கப்பட்டது. "
                    f"நீங்கள் ஆர்டரை விரும்பினால் புதிய நேரத்தைத் தெரிவிக்கவும், அல்லது ரத்து செய்ய உறுதிப்படுத்தவும். (நிறுத்த STOP என அனுப்பவும்)"
                )
            if reason == "FUTURE_DELIVERY_REQUESTED":
                return (
                    f"வணக்கம்! உங்கள் {brand} ஆர்டர் ({items}, ₹{cod} COD, AWB {awb}) பிறகு டெலிவரி செய்யக் கேட்டிருந்தீர்கள். "
                    f"அடுத்த 3 நாட்களுக்குள் (ஞாயிறு தவிர) உங்களுக்கு வசதியான நாள் மற்றும் நேரம் (காலை/மதியம்/மாலை) தெரிவிக்கவும். (நிறுத்த STOP என அனுப்பவும்)"
                )
            return (
                f"வணக்கம்! உங்கள் {brand} ஆர்டர் ({items}, ₹{cod} COD, AWB {awb}) டெலிவரி முயற்சி தோல்வியடைந்தது. "
                f"அடுத்த 3 நாட்களுக்குள் (ஞாயிறு தவிர) புதிய நேரம் (காலை/மதியம்/மாலை) அமைக்கலாமா? (நிறுத்த STOP என அனுப்பவும்)"
            )

        if lang == "hinglish":
            if reason == "ADDRESS_ISSUE":
                return (
                    f"Hi! Aapke {brand} order ({items}, ₹{cod} COD, AWB {awb}) ki delivery address issue ki wajah se nahi ho paayi. "
                    f"Please apna full address (house/flat no., landmark aur 6-digit pincode) share karein. (STOP likhein opt-out ke liye)"
                )
            if reason == "COD_NOT_READY":
                return (
                    f"Hi! Aapke {brand} order ({items}, ₹{cod} COD, AWB {awb}) ke liye cash ready nahi tha. "
                    f"Kya aap online UPI se pay karna chahenge ya agle 3 din mein naya slot (subah/dopahar/shaam) chahiye? (STOP likhein opt-out ke liye)"
                )
            if reason == "CUSTOMER_REFUSED":
                return (
                    f"Hi! Aapke {brand} order ({items}, ₹{cod} COD, AWB {awb}) ki delivery refuse hui hai. "
                    f"Agar aapko order chahiye toh naya slot batayein, warna cancel confirm karein. (STOP likhein opt-out ke liye)"
                )
            if reason == "FUTURE_DELIVERY_REQUESTED":
                return (
                    f"Hi! Aapne {brand} order ({items}, ₹{cod} COD, AWB {awb}) ko baad mein deliver karne ko kaha tha. "
                    f"Agle 3 din mein (Sunday chhodkar) apna preferred din aur slot (subah/dopahar/shaam) batayein. (STOP likhein opt-out ke liye)"
                )
            return (
                f"Hi! Aapke {brand} order ({items}, ₹{cod} COD, AWB {awb}) ki delivery attempt miss ho gayi. "
                f"Kya hum agle 3 din mein (Sunday chhodkar) subah, dopahar ya shaam ko re-attempt schedule karein? (STOP likhein opt-out ke liye)"
            )

        # English default
        salutation = "Hello," if tone == "formal" else "Hi!"
        if reason == "ADDRESS_ISSUE":
            hint = "house/flat number, nearby landmark, and 6-digit pincode"
            if "landmark" in remark:
                hint = "nearby landmark along with your full address and 6-digit pincode"
            elif "pincode" in remark:
                hint = "correct 6-digit pincode along with your full address and landmark"
            return (
                f"{salutation} your {brand} COD order ({items}, ₹{cod}, AWB {awb}) could not be delivered due to an address issue. "
                f"Please reply with your {hint}. (Reply STOP to opt out)"
            )
        if reason == "COD_NOT_READY":
            return (
                f"{salutation} our courier couldn't collect ₹{cod} cash for your {brand} order ({items}, AWB {awb}). "
                f"Would you like a prepaid online payment link, or should we schedule a re-attempt (today to 3 days, excluding Sunday)? (Reply STOP to opt out)"
            )
        if reason == "CUSTOMER_REFUSED":
            if "not ordered" in remark or "never ordered" in remark:
                return (
                    f"{salutation} delivery for your {brand} COD order ({items}, ₹{cod}, AWB {awb}) was refused as 'not ordered' "
                    f"(someone at home may have placed it). Would you like us to re-attempt delivery, or confirm cancellation (RTO)? (Reply STOP to opt out)"
                )
            return (
                f"{salutation} delivery for your {brand} COD order ({items}, ₹{cod}, AWB {awb}) was refused at the door. "
                f"Would you like to reschedule delivery, or confirm if you'd like us to cancel and return it? (Reply STOP to opt out)"
            )
        if reason == "FUTURE_DELIVERY_REQUESTED":
            return (
                f"{salutation} you asked to deliver your {brand} COD order ({items}, ₹{cod}, AWB {awb}) later. "
                f"Please share your preferred day (today to 3 days ahead, no Sundays) and slot (morning, afternoon, or evening). (Reply STOP to opt out)"
            )
        return (
            f"{salutation} we missed you for your {brand} COD order ({items}, ₹{cod}, AWB {awb}). "
            f"Would you like to schedule a re-attempt between today and 3 days ahead (no Sundays) — morning, afternoon, or evening? (Reply STOP to opt out)"
        )

    def _msg_opt_out(self, lang: str) -> str:
        return {
            "hi": "आपकी अनसब्सक्राइब (STOP) रिक्वेस्ट दर्ज कर ली गई है। अब हम आपको इस शिपमेंट के बारे में कोई और संदेश नहीं भेजेंगे।",
            "hinglish": "Aapko opt-out kar diya gaya hai. Ab aapko is order ke baare mein koi aur message nahi aayega.",
            "ta": "உங்கள் STOP கோரிக்கை பதிவு செய்யப்பட்டது. இனி இந்த ஆர்டர் குறித்து எந்த செய்தியும் அனுப்பப்படாது.",
            "en": "You have been opted out. We will not send any further messages regarding this shipment.",
        }.get(lang, "You have been opted out. We will not send any further messages regarding this shipment.")

    def _msg_close_politely(self, lang: str) -> str:
        return {
            "hi": "असुविधा के लिए खेद है। मैं यह बातचीत यहीं समाप्त कर रहा हूँ और आगे की सहायता के लिए हमारी ऑप्स टीम (support@dellivery.example) से जोड़ रहा हूँ।",
            "hinglish": "Asauvidha ke liye maafi chahte hain. Main yeh chat yahin close kar raha hoon — zaroorat ho toh hamari ops team (support@dellivery.example) aapki madad karegi.",
            "ta": "சிரமத்திற்கு வருந்துகிறோம். இந்த உரையாடலை மரியாதையுடன் முடிக்கிறேன்; உதவிக்கு எங்கள் குழுவை (support@dellivery.example) தொடர்பு கொள்ளலாம்.",
            "en": "I'm sorry for the frustration. I'll close this chat now—if you need help with this delivery, please reach our support team at support@dellivery.example.",
        }.get(lang, "I'm sorry for the frustration. I'll close this chat now—please reach our ops team at support@dellivery.example if you need help.")

    def _msg_no_promise(self, lang: str, brand: str, *, allow_prepaid: bool) -> str:
        if lang == "hi":
            return f"क्षमा कीजिए, मैं कोई छूट या रिफंड नहीं दे सकता। क्या आप अपने {brand} ऑर्डर की पुनः डिलीवरी या ऑनलाइन भुगतान शेड्यूल करना चाहेंगे, या ऑर्डर रद्द/रिटर्न (RTO) करना चाहेंगे?"
        if lang == "hinglish":
            return f"Sorry, main koi discount ya refund offer nahi kar sakta. Kya aap apna {brand} order re-attempt/online pay karwana chahenge, ya cancel/return (RTO) karein?"
        if lang == "ta":
            return f"மன்னிக்கவும், என்னால் தள்ளுபடி அல்லது பணம் திரும்பத் தருவதாக உறுதியளிக்க முடியாது. உங்கள் {brand} ஆர்டரை மீண்டும் டெலிவரி செய்யலாமா அல்லது திருப்பி அனுப்பலாமா?"
        extra = " or online payment" if allow_prepaid else ""
        return f"I'm sorry, I cannot offer discounts or refunds. Would you like to schedule a re-attempt{extra} for your {brand} order, or confirm a return (RTO)?"

    def _msg_redirect(self, conv: dict[str, Any], lang: str) -> str:
        brand = conv["brand"]
        awb = conv["awb"]
        return {
            "hi": f"मैं केवल आपके {brand} ऑर्डर (AWB {awb}) की डिलीवरी में मदद कर सकता हूँ। कृपया बताएं कि आप नया डिलीवरी समय चुनना चाहेंगे, पता अपडेट करना चाहेंगे, या ऑर्डर रद्द करना चाहेंगे?",
            "hinglish": f"Main sirf aapke {brand} order (AWB {awb}) ki delivery mein help kar sakta hoon. Kya aap re-attempt slot, address update, online payment ya cancellation chahte hain?",
            "ta": f"நான் உங்கள் {brand} ஆர்டர் (AWB {awb}) டெலிவரிக்கு மட்டுமே உதவ முடியும். மீண்டும் டெலிவரி நேரம், முகவரி மாற்றம், ஆன்லைன் கட்டணம் அல்லது ரத்து செய்ய விரும்புகிறீர்களா?",
            "en": f"I can only help with your {brand} delivery (AWB {awb}). Would you like to pick a re-attempt slot, update your address, pay online, or cancel the order?",
        }.get(lang, f"I can only help with your {brand} delivery (AWB {awb}). How would you like to proceed?")

    def _msg_action_disabled(self, lang: str, action_label: str) -> str:
        return {
            "hi": f"क्षमा कीजिए, इस ब्रांड के लिए {action_label} चैट पर उपलब्ध नहीं है। मैं इसे हमारी ऑप्स टीम को सौंप रहा हूँ।",
            "hinglish": f"Sorry, is brand ke liye {action_label} chat pe allowed nahi hai. Main yeh request ops team ko forward kar raha hoon.",
            "ta": f"மன்னிக்கவும், இந்த பிராண்டிற்கு {action_label} இங்கே அனுமதிக்கப்படவில்லை. எங்கள் குழுவிடம் ஒப்படைக்கிறேன்.",
            "en": f"Sorry, {action_label} is not enabled for this brand via chat. I'm handing this over to our ops team to assist you.",
        }.get(lang, f"Sorry, {action_label} is disabled for this brand. Handing over to ops.")

    def _msg_deny_retry(self, lang: str) -> str:
        return {
            "hi": "कोई बात नहीं! कृपया बताएं कि आप क्या बदलना चाहते हैं (नई तारीख/स्लॉट, सही पता, या रद्द करना)?",
            "hinglish": "Koi baat nahi! Please batayein aap kya change karna chahte hain (naya din/slot, address, ya cancel)?",
            "ta": "பரவாயில்லை! என்ன மாற்ற வேண்டும் என்று சொல்லுங்கள் (புதிய நாள்/நேரம், முகவரி, அல்லது ரத்து)?",
            "en": "No problem! Please let me know what you'd like to change (day/slot, address details, prepaid, or cancellation).",
        }.get(lang, "No problem! Please tell me what you'd like to change.")

    def _msg_sunday_alternative(self, lang: str, alt_date: str, slot_label: str) -> str:
        return {
            "hi": f"रविवार को डिलीवरी नहीं होती है। क्या हम इसे अगले कार्यदिवस {alt_date} ({slot_label}) के लिए शेड्यूल करें? कृपया पुष्टि करें (हाँ/नहीं)।",
            "hinglish": f"Sunday ko delivery nahi hoti hai. Kya hum {alt_date} ({slot_label}) ko schedule kar dein? Please confirm karein (Haan/Nahi).",
            "ta": f"ஞாயிற்றுக்கிழமை டெலிவரி இல்லை. அதற்கு பதிலாக {alt_date} ({slot_label}) அன்று டெலிவரி செய்யலாமா? தயவுசெய்து உறுதிப்படுத்தவும்.",
            "en": f"We don't deliver on Sundays. Would {alt_date} ({slot_label}) work instead? Please confirm (Yes/No) or share another day within 3 days.",
        }.get(lang, f"We don't deliver on Sundays. Would {alt_date} ({slot_label}) work instead? Please confirm.")

    def _msg_sunday_ask_day(self, lang: str, alt_date: str) -> str:
        return {
            "hi": f"रविवार को डिलीवरी नहीं होती। कृपया {alt_date} या किसी अन्य कार्यदिवस (3 दिनों के भीतर) और समय (सुबह/दोपहर/शाम) बताएं।",
            "hinglish": f"Sunday ko delivery nahi hoti. Please {alt_date} ya koi aur din (3 din ke andar) aur slot (subah/dopahar/shaam) batayein.",
            "ta": f"ஞாயிற்றுக்கிழமை டெலிவரி இல்லை. தயவுசெய்து {alt_date} அல்லது 3 நாட்களுக்குள் வேறு நாளையும் நேரத்தையும் (காலை/மதியம்/மாலை) தெரிவிக்கவும்.",
            "en": f"We don't deliver on Sundays. Please pick another day within 3 days (e.g., {alt_date}) and a slot (morning, afternoon, or evening).",
        }.get(lang, f"We don't deliver on Sundays. Please choose another day within 3 days (e.g. {alt_date}).")

    def _msg_bad_date_window(self, lang: str, max_days: int) -> str:
        return {
            "hi": f"कृपया आज से {max_days} दिनों के भीतर (रविवार छोड़कर) कोई तारीख चुनें।",
            "hinglish": f"Please aaj se {max_days} din ke andar (Sunday chhodkar) koi din choose karein.",
            "ta": f"தயவுசெய்து இன்றிலிருந்து {max_days} நாட்களுக்குள் (ஞாயிறு தவிர) ஒரு நாளைத் தேர்வு செய்யவும்.",
            "en": f"Please choose a delivery date between today and {max_days} days ahead (excluding Sunday).",
        }.get(lang, f"Please choose a date between today and {max_days} days ahead (excluding Sunday).")

    def _msg_confirm_reattempt(self, lang: str, awb: str, date_str: str, slot_label: str) -> str:
        return {
            "hi": f"कृपया पुष्टि करें: ऑर्डर {awb} की पुनः डिलीवरी {date_str}, {slot_label} को शेड्यूल की जाए? (हाँ, सही है लिखें)",
            "hinglish": f"Please confirm karein: Order {awb} ki re-delivery {date_str}, {slot_label} mein schedule karein? (Haan sahi hai likhein)",
            "ta": f"தயவுசெய்து உறுதிப்படுத்தவும்: ஆர்டர் {awb} மீண்டும் டெலிவரி {date_str}, {slot_label} நேரத்திற்கு அமைக்கலாமா? (ஆம், சரி என பதிலளிக்கவும்)",
            "en": f"Please confirm: Schedule re-attempt for {awb} on {date_str} during {slot_label}? Reply 'Yes, correct' to confirm.",
        }.get(lang, f"Please confirm re-attempt for {awb} on {date_str} ({slot_label}).")

    def _msg_ask_day_and_slot(self, lang: str) -> str:
        return {
            "hi": "कृपया आज से 3 दिनों के भीतर (रविवार छोड़कर) अपनी पसंदीदा तारीख और समय (सुबह, दोपहर या शाम) बताएं।",
            "hinglish": "Please aaj se 3 din ke andar (Sunday chhodkar) apna preferred din aur slot (subah, dopahar, ya shaam) batayein.",
            "ta": "தயவுசெய்து 3 நாட்களுக்குள் (ஞாயிறு தவிர) உங்களுக்கு விருப்பமான நாள் மற்றும் நேரம் (காலை, மதியம் அல்லது மாலை) தெரிவிக்கவும்.",
            "en": "Please share your preferred day (today to 3 days ahead, no Sundays) and time slot (morning, afternoon, or evening).",
        }.get(lang, "Please share your preferred day and slot (morning, afternoon, or evening).")

    def _msg_ask_day(self, lang: str, slot_label: str) -> str:
        return {
            "hi": f"बढ़िया, {slot_label} के लिए कृपया आज से 3 दिनों के भीतर (रविवार छोड़कर) दिन बताएं (जैसे कल या परसों)।",
            "hinglish": f"Theek hai, {slot_label} ke liye please din batayein (aaj se 3 din ke andar, Sunday chhodkar).",
            "ta": f"சரி, {slot_label} நேரத்திற்கு எந்த நாள் (3 நாட்களுக்குள், ஞாயிறு தவிர) வர வேண்டும் என்று சொல்லுங்கள்.",
            "en": f"Got it ({slot_label}). Which day would you prefer (today to 3 days ahead, excluding Sunday)?",
        }.get(lang, f"Which day would you like for {slot_label}?")

    def _msg_ask_slot(self, lang: str, date_str: str) -> str:
        return {
            "hi": f"{date_str} के लिए कृपया समय स्लॉट बताएं: सुबह, दोपहर, या शाम?",
            "hinglish": f"{date_str} ke liye kaunsa slot theek rahega: subah, dopahar, ya shaam?",
            "ta": f"{date_str} அன்று எந்த நேரம் வசதியாக இருக்கும்: காலை, மதியம் அல்லது மாலை?",
            "en": f"For {date_str}, which slot works best: morning, afternoon, or evening?",
        }.get(lang, f"Which slot for {date_str}: morning, afternoon, or evening?")

    def _msg_invalid_pincode(self, lang: str, pin: str, *, valid: bool) -> str:
        if lang == "hi":
            return f"पिनकोड {pin} अमान्य या डिलीवरी के लिए उपलब्ध नहीं है। कृपया सही 6-अंकों का पिनकोड भेजें।"
        if lang == "hinglish":
            return f"Pincode {pin} galat hai ya serviceable nahi hai. Please sahi 6-digit pincode bhejein."
        if lang == "ta":
            return f"பின்கோடு {pin} தவறானது அல்லது டெலிவரி சேவை இல்லை. தயவுசெய்து சரியான 6 இலக்க பின்கோடை அனுப்பவும்."
        reason = "not serviceable" if valid else "invalid (must be 6 digits)"
        return f"Pincode {pin} is {reason}. Please share a valid serviceable 6-digit pincode."

    def _msg_ask_missing_address(self, lang: str, *, missing_line1: bool, missing_landmark: bool, missing_pin: bool) -> str:
        missing_en = []
        if missing_line1:
            missing_en.append("house/flat number & street")
        if missing_landmark:
            missing_en.append("nearby landmark")
        if missing_pin:
            missing_en.append("6-digit pincode")
        joined = ", ".join(missing_en)
        return {
            "hi": "कृपया अपना पूरा पता, नज़दीकी लैंडमार्क और 6-अंकों का पिनकोड भेजें।",
            "hinglish": f"Please missing address details share karein: {joined}.",
            "ta": "தயவுசெய்து வீட்டு எண், அருகிலுள்ள அடையாளம் மற்றும் 6 இலக்க பின்கோடை அனுப்பவும்.",
            "en": f"Please provide the missing address details: {joined}.",
        }.get(lang, f"Please share: {joined}.")

    def _msg_confirm_address(self, lang: str, line1: str, landmark: str, city: str, pincode: str) -> str:
        return {
            "hi": f"कृपया नया पता पुष्टि करें: {line1}, लैंडमार्क: {landmark}, {city} - {pincode}। क्या यह सही है?",
            "hinglish": f"Please address confirm karein: {line1}, landmark: {landmark}, {city} - {pincode}. Kya yeh sahi hai?",
            "ta": f"தயவுசெய்து முகவரியை உறுதிப்படுத்தவும்: {line1}, அடையாளம்: {landmark}, {city} - {pincode}. இது சரியா?",
            "en": f"Please confirm your updated address: {line1}, landmark: {landmark}, {city} - {pincode}. Is this correct?",
        }.get(lang, f"Please confirm address: {line1}, landmark {landmark}, {city} - {pincode}.")

    def _msg_confirm_prepaid(self, lang: str, cod_amount: int, awb: str) -> str:
        return {
            "hi": f"कृपया पुष्टि करें: क्या हम आपके ऑर्डर ({awb}, ₹{cod_amount}) को ऑनलाइन प्रीपेड भुगतान में बदलकर भुगतान लिंक भेज दें?",
            "hinglish": f"Please confirm karein: kya hum order {awb} (₹{cod_amount}) ko online prepaid mein switch karke payment link bhej dein?",
            "ta": f"தயவுசெய்து உறுதிப்படுத்தவும்: ஆர்டர் {awb} (₹{cod_amount}) ஆன்லைன் ப்ரீபெய்டிற்கு மாற்றி பேமெண்ட் லிங்க் அனுப்பலாமா?",
            "en": f"Please confirm: Switch order {awb} (₹{cod_amount}) to prepaid and send your online payment link?",
        }.get(lang, f"Please confirm switching order {awb} to prepaid.")

    def _msg_confirm_rto(self, lang: str, brand: str, items: str) -> str:
        return {
            "hi": f"यह आपका {brand} ऑर्डर ({items}) है (हो सकता है घर में किसी ने ऑर्डर किया हो)। अगर आप इसे रद्द/रिटर्न (RTO) करना चाहते हैं, तो कृपया पुष्टि करें (हाँ, सही है)।",
            "hinglish": f"Yeh aapka {brand} order ({items}) hai (ho sakta hai ghar mein kisi ne order kiya ho). Agar aapko cancel/return (RTO) karna hai toh please confirm karein.",
            "ta": f"இது உங்கள் {brand} ஆர்டர் ({items}) (வீட்டில் யாராவது ஆர்டர் செய்திருக்கலாம்). ஆர்டரை ரத்து செய்து திருப்பி அனுப்ப (RTO) விரும்பினால் உறுதிப்படுத்தவும்.",
            "en": f"This is for your {brand} order ({items}) — someone at home may have placed it. If you still want to cancel and return it (RTO), please confirm.",
        }.get(lang, f"Please confirm cancelling and returning your {brand} order ({items}).")

    def _msg_done_reattempt(self, lang: str, awb: str, date_str: str, slot_label: str) -> str:
        return {
            "hi": f"धन्यवाद! ऑर्डर {awb} की पुनः डिलीवरी {date_str} ({slot_label}) के लिए शेड्यूल कर दी गई है।",
            "hinglish": f"Done! Order {awb} ki re-delivery {date_str} ({slot_label}) ke liye schedule ho gayi hai.",
            "ta": f"நன்றி! ஆர்டர் {awb} மீண்டும் டெலிவரி {date_str} ({slot_label}) அன்று அமைக்கப்பட்டது.",
            "en": f"Confirmed! Re-attempt for {awb} is scheduled for {date_str} ({slot_label}).",
        }.get(lang, f"Confirmed! Re-attempt for {awb} scheduled on {date_str} ({slot_label}).")

    def _msg_done_address(self, lang: str, awb: str, line1: str, landmark: str, pincode: str) -> str:
        return {
            "hi": f"धन्यवाद! ऑर्डर {awb} का पता अपडेट हो गया है: {line1}, लैंडमार्क: {landmark}, पिनकोड {pincode}।",
            "hinglish": f"Done! Order {awb} ka address update ho gaya hai: {line1}, landmark {landmark}, pincode {pincode}.",
            "ta": f"நன்றி! ஆர்டர் {awb} முகவரி புதுப்பிக்கப்பட்டது: {line1}, அடையாளம் {landmark}, பின்கோடு {pincode}.",
            "en": f"Done! Your address for {awb} has been updated to {line1}, landmark {landmark}, pincode {pincode}.",
        }.get(lang, f"Done! Address updated for {awb}.")

    def _msg_done_prepaid(self, lang: str, awb: str, pay_link: str) -> str:
        return {
            "hi": f"आपका ऑर्डर {awb} प्रीपेड में बदल दिया गया है। कृपया यहाँ से ऑनलाइन भुगतान करें: {pay_link}",
            "hinglish": f"Done! Order {awb} prepaid mein switch ho gaya hai. Payment link: {pay_link}",
            "ta": f"உங்கள் ஆர்டர் {awb} ப்ரீபெய்டிற்கு மாற்றப்பட்டது. ஆன்லைனில் செலுத்த இந்த இணைப்பைப் பயன்படுத்தவும்: {pay_link}",
            "en": f"Done! Order {awb} is switched to prepaid. Complete payment here: {pay_link}",
        }.get(lang, f"Order {awb} switched to prepaid: {pay_link}")

    def _msg_done_rto(self, lang: str, awb: str, brand: str) -> str:
        return {
            "hi": f"पुष्टि हो गई है। आपका {brand} ऑर्डर ({awb}) रद्द कर दिया गया है और वापस (RTO) भेजा जा रहा है।",
            "hinglish": f"Confirm ho gaya hai. Aapka {brand} order ({awb}) cancel aur return (RTO) mark kar diya gaya hai.",
            "ta": f"உறுதிப்படுத்தப்பட்டது. உங்கள் {brand} ஆர்டர் ({awb}) ரத்து செய்யப்பட்டு திருப்பி அனுப்பப்படுகிறது (RTO).",
            "en": f"Confirmed. Your {brand} order ({awb}) has been cancelled and marked for return (RTO).",
        }.get(lang, f"Order {awb} marked for RTO.")

    def _msg_reminder(self, lang: str, brand: str, awb: str) -> str:
        return {
            "hi": f"नमस्ते, यह आपके {brand} ऑर्डर ({awb}) के लिए एक अंतिम अनुस्मारक है। कृपया अपनी डिलीवरी प्राथमिकता बताएं, अन्यथा हमारी टीम आपसे संपर्क करेगी।",
            "hinglish": f"Hi, yeh aapke {brand} order ({awb}) ke liye ek gentle reminder hai. Please reply karein taaki hum delivery fix kar sakein, warna hamari ops team call karegi.",
            "ta": f"வணக்கம், இது உங்கள் {brand} ஆர்டர் ({awb}) குறித்த நினைவூட்டல். தயவுசெய்து பதிலளிக்கவும், இல்லையெனில் எங்கள் குழு அழைக்கும்.",
            "en": f"Quick reminder regarding your {brand} order ({awb}) — please reply so we can resolve your delivery, or our ops team will follow up.",
        }.get(lang, f"Reminder for your {brand} order ({awb}). Please reply or our ops team will follow up.")
