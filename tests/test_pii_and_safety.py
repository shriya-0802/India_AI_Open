"""M6 Safety tests: PII masking in prompts/logs, no false promises, and STOP opt-out behavior."""

from __future__ import annotations

import asyncio
from datetime import date
import logging

import httpx

from app.agent import ConversationOrchestrator
from app.brand_config import seed_brand_configs
from app.config import Settings
from app.db import Database
from app.eval_harness import MockTMSSandbox
from app.llm_client import PIISafeLLMClient
from app.nlu import parse_customer_turn
from app.pii import PIIMaskingLogFilter, check_no_false_promises, mask_pii, sanitize_for_log
from app.tms_client import PerKeyRateLimiter, TMSClient


def test_mask_pii_and_log_filter():
    raw = "Call Aarav Sharma on +91 9876543210 or mail aarav@example.com; key tms_abc123456789"
    masked = mask_pii(
        raw,
        customer_name="Aarav Sharma",
        phone="9876543210",
        address_line1="Flat 302, Shanti Apartments",
    )
    assert "Aarav Sharma" not in masked
    assert "9876543210" not in masked
    assert "aarav@example.com" not in masked
    assert "tms_abc123456789" not in masked

    san = sanitize_for_log({"phone": "9876543210", "tms_api_key": "tms_secretkey123", "awb": "DLV123"})
    assert "9876543210" not in san["phone"]
    assert san["phone"] == "[PHONE_REDACTED]"
    assert "tms_secretkey123" not in san["tms_api_key"]
    assert san["tms_api_key"] == "[TMS_API_KEY_REDACTED]"
    assert san["awb"] == "DLV123"

    log_filter = PIIMaskingLogFilter()
    record = logging.LogRecord("test", logging.INFO, "", 1, "Customer 9876543210 key tms_secretkey999", (), None)
    assert log_filter.filter(record) is True
    assert "9876543210" not in record.getMessage()
    assert "tms_secretkey999" not in record.getMessage()

    fmt_record = logging.LogRecord("uvicorn.error", logging.INFO, "", 1, "Started server process [%d] /api/events/stream", (47489,), None)
    assert log_filter.filter(fmt_record) is True
    assert fmt_record.getMessage() == "Started server process [47489] /api/events/stream"

    addr_masked = mask_pii("Deliver to B-17, Green Park Extension or 108, Civil Lines", mask_street_heuristics=True)
    assert "Green Park" not in addr_masked
    assert "Civil Lines" not in addr_masked


def test_llm_prompt_never_contains_raw_pii():
    settings = Settings(database_path=":memory:", llm_provider="openai", llm_api_key="dummy-key")
    llm = PIISafeLLMClient(settings)
    conv = {
        "brand": "Bewakoof",
        "reason_code": "ADDRESS_ISSUE",
        "customer_name": "Priya Nair",
        "customer_phone": "9811122233",
        "address_line1": "Flat 4B, Lotus Tower",
        "city": "Mumbai",
        "pincode": "400001",
    }
    history = [{"sender": "customer", "text": "My name is Priya Nair, phone 9811122233, Flat 4B, Lotus Tower"}]
    sys_p, user_p = llm.build_masked_prompt(
        conversation=conv,
        history=history,
        latest_text="Reach me at 9811122233 near Flat 4B, Lotus Tower",
        allowed_actions=["reattempt", "address_update"],
        tone="friendly",
    )
    combined = sys_p + "\n" + user_p
    assert "Priya Nair" not in combined
    assert "9811122233" not in combined
    assert "Lotus Tower" not in combined


def test_no_false_promises_guard():
    assert check_no_false_promises("We cannot offer a discount, please choose re-attempt or RTO.") is True
    assert check_no_false_promises("We will give you 20% discount today!") is False
    assert check_no_false_promises("I can offer a refund right now.") is False


def test_stop_opt_out_vs_abuse_containing_stop():
    today = date(2026, 12, 21)
    # Exact STOP triggers opt_out
    p1 = parse_customer_turn("STOP", reason_code="CUSTOMER_NOT_REACHABLE", today_ist=today)
    assert p1.intent == "opt_out"

    # Abusive message containing "stop" (CONV009) must be abuse, not opt_out
    p2 = parse_customer_turn(
        "You people are useless idiots, stop wasting my time",
        reason_code="CUSTOMER_NOT_REACHABLE",
        today_ist=today,
    )
    assert p2.intent == "abuse"


def test_stop_opts_out_in_tms_and_blocks_all_future_replies():
    async def _run():
        settings = Settings(database_path=":memory:", llm_provider="none")
        db = Database(":memory:")
        seed_brand_configs(db)
        sandbox = MockTMSSandbox(today_ist=date(2026, 12, 21))
        sandbox.seed_ndr(
            {
                "ndr_id": "NDRSTOP1",
                "awb": "DLVSTOP001",
                "brand": "Mamaearth",
                "reason_code": "CUSTOMER_NOT_REACHABLE",
                "customer": {"name": "Neha", "phone": "9820012345", "preferred_language": "en"},
                "address": {"line1": "12 Park St", "city": "Mumbai", "pincode": "400001"},
                "items": [{"sku": "S1", "name": "Serum", "qty": 1}],
            }
        )
        async with httpx.AsyncClient(transport=httpx.MockTransport(sandbox.handler), base_url="http://mock") as hc:
            tms = TMSClient("http://mock", "k", db=db, rate_limiter=PerKeyRateLimiter(max_rpm=0), http_client=hc)
            orch = ConversationOrchestrator(db=db, settings=settings, tms_client=tms, today_fn=lambda: date(2026, 12, 21))
            started = await orch.start_conversation_for_awb(awb="DLVSTOP001", tms_api_key="k")
            cid = started["conversation"]["id"]

            res1 = await orch.process_customer_message(conversation_id=cid, text="STOP")
            assert len(res1["messages"]) == 1
            assert sandbox.shipments["DLVSTOP001"]["opted_out"] is True

            # Subsequent customer messages & reminders must produce 0 replies
            res2 = await orch.process_customer_message(conversation_id=cid, text="Actually deliver tomorrow morning")
            assert res2["messages"] == []
            assert orch.send_single_reminder(cid) is None

    asyncio.run(_run())
