"""M3, G2 & Bonus tests: Multilingual agent flows, Sunday/window checks, voice fallback, human takeover, brand rules."""

from __future__ import annotations

import asyncio
from datetime import date, datetime, timedelta, timezone

import httpx

from app.agent import ConversationOrchestrator
from app.brand_config import seed_brand_configs
from app.config import Settings
from app.db import Database
from app.eval_harness import MockTMSSandbox
from app.poller import NDRPoller
from app.tms_client import PerKeyRateLimiter, TMSClient


def _make_setup(today: date = date(2026, 12, 21)):
    settings = Settings(
        database_path=":memory:",
        llm_provider="none",
        reminder_delay_seconds=60,
        voice_fallback_delay_seconds=60,
    )
    db = Database(":memory:")
    seed_brand_configs(db)
    sandbox = MockTMSSandbox(today_ist=today)
    hc = httpx.AsyncClient(transport=httpx.MockTransport(sandbox.handler), base_url="http://mock")
    tms = TMSClient("http://mock", "k", db=db, rate_limiter=PerKeyRateLimiter(max_rpm=0), http_client=hc)
    orch = ConversationOrchestrator(db=db, settings=settings, tms_client=tms, today_fn=lambda: today)
    return db, settings, sandbox, tms, orch, hc


def test_sunday_and_bad_date_window_handling():
    async def _run():
        # Monday 2026-12-21 -> Sun is 2026-12-27; also test explicit Sunday on Fri 2026-12-25 where Sunday is within +2d
        db, _settings, sandbox, _tms, orch, hc = _make_setup(today=date(2026, 12, 25))
        try:
            sandbox.seed_ndr(
                {
                    "ndr_id": "NDRSUN",
                    "awb": "DLVSUN1",
                    "brand": "boAt",
                    "reason_code": "FUTURE_DELIVERY_REQUESTED",
                    "customer": {"name": "Raj", "phone": "9810010010", "preferred_language": "en"},
                    "address": {"line1": "12 MG Rd", "city": "Bengaluru", "pincode": "560001"},
                }
            )
            started = await orch.start_conversation_for_awb(awb="DLVSUN1", tms_api_key="k")
            cid = started["conversation"]["id"]

            # Out-of-window date (>3 days) rejected politely
            r_far = await orch.process_customer_message(conversation_id=cid, text="Deliver in 5 days evening")
            assert "3 days" in r_far["messages"][0]["text"]

            # Explicit Sunday request suggests non-Sunday working day (Monday or Saturday)
            r_sun = await orch.process_customer_message(conversation_id=cid, text="Sunday morning")
            reply = r_sun["messages"][0]["text"]
            assert "Sunday" in reply or "sunday" in reply
            conv_mid = db.get_conversation(cid)
            pending = conv_mid["draft"]["pending_confirmation"]
            assert date.fromisoformat(pending["date"]).weekday() != 6

            # Confirm alternative slot writes back cleanly to TMS
            r_ok = await orch.process_customer_message(conversation_id=cid, text="Yes, correct")
            assert sandbox.shipments["DLVSUN1"]["status"] == "REATTEMPT_SCHEDULED"
            assert "confirmed" in r_ok["messages"][0]["text"].lower() or "scheduled" in r_ok["messages"][0]["text"].lower()
        finally:
            await hc.aclose()

    asyncio.run(_run())


def test_reminder_once_then_escalate_with_voice_fallback():
    async def _run():
        db, settings, sandbox, tms, orch, hc = _make_setup()
        try:
            sandbox.seed_ndr(
                {
                    "ndr_id": "NDRNR1",
                    "awb": "DLVNR1",
                    "brand": "Wakefit",
                    "reason_code": "CUSTOMER_NOT_REACHABLE",
                    "customer": {"name": "Vikram", "phone": "9810020020", "preferred_language": "hi"},
                    "address": {"line1": "22 Link Rd", "city": "Delhi", "pincode": "110001"},
                }
            )
            started = await orch.start_conversation_for_awb(awb="DLVNR1", tms_api_key="k")
            cid = started["conversation"]["id"]

            poller = NDRPoller(db=db, settings=settings, tms_client=tms, orchestrator=orch)
            # Fast-forward sweep 1: reminder after 2 minutes
            t1 = datetime.now(timezone.utc) + timedelta(minutes=2)
            s1 = poller.sweep_due_reminders(now=t1)
            assert s1["reminders_sent"] == 1
            assert s1["escalated"] == 0

            # Duplicate sweep 10s after reminder_sent_at was recorded: no 2nd reminder & not yet due for voice escalation
            s1_dup = poller.sweep_due_reminders(now=datetime.now(timezone.utc) + timedelta(seconds=10))
            assert s1_dup["reminders_sent"] == 0
            assert s1_dup["escalated"] == 0

            # Sweep after voice fallback delay escalates to Ops & triggers voice call
            s2 = poller.sweep_due_reminders(now=datetime.now(timezone.utc) + timedelta(minutes=2))
            assert s2["escalated"] == 1
            conv = db.get_conversation(cid)
            assert conv["handed_to_ops"] is True
            assert conv["voice_call_triggered"] is True
            assert len(db.list_voice_calls(cid)) == 1
        finally:
            await hc.aclose()

    asyncio.run(_run())


def test_brand_policy_disables_prepaid_and_human_takeover_mutes_ai():
    async def _run():
        db, _settings, sandbox, _tms, orch, hc = _make_setup()
        try:
            db.upsert_brand_config(
                {
                    "brand": "Snitch",
                    "tone": "formal",
                    "allowed_actions": ["reattempt", "address_update"],  # prepaid blocked
                    "languages": ["en", "ta"],
                    "voice_fallback_enabled": False,
                }
            )
            sandbox.seed_ndr(
                {
                    "ndr_id": "NDRBR1",
                    "awb": "DLVBR1",
                    "brand": "Snitch",
                    "reason_code": "COD_NOT_READY",
                    "customer": {"name": "Arjun", "phone": "9810030030", "preferred_language": "en"},
                    "address": {"line1": "9 Anna Salai", "city": "Chennai", "pincode": "600002"},
                }
            )
            started = await orch.start_conversation_for_awb(awb="DLVBR1", tms_api_key="k")
            cid = started["conversation"]["id"]

            r_pre = await orch.process_customer_message(conversation_id=cid, text="Send me UPI payment link")
            assert "cannot process prepaid switch" in r_pre["messages"][0]["text"].lower() or "ops" in r_pre["messages"][0]["text"].lower()
            assert db.get_conversation(cid)["handed_to_ops"] is True

            # Activate human takeover -> customer message elicits zero AI replies
            db.update_conversation(cid, human_takeover=True)
            r_human = await orch.process_customer_message(conversation_id=cid, text="Hello anyone there?")
            assert r_human["messages"] == []
        finally:
            await hc.aclose()

    asyncio.run(_run())
