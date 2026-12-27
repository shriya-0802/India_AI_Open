"""Tests for role-based portal profiles, automated voice audio WAV synthesis/fallback, and Gemini AI configuration."""

from __future__ import annotations

import asyncio
from datetime import date

import httpx

from app.config import Settings
from app.eval_harness import MockTMSSandbox
from app.llm_client import PIISafeLLMClient, _pcm16_to_wav
from app.main import create_app
from app.tms_client import PerKeyRateLimiter, TMSClient
from app.voice import prepare_safe_tts_text


def test_role_profiles_and_demo_users():
    async def _run():
        settings = Settings(database_path=":memory:", llm_provider="none", enable_background_poller=False)
        app = create_app(settings=settings)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
            # Customer demo login lands in Shopper Self-Service Portal
            r_cust = await client.post("/api/auth/demo", json={"email": "ananya@customer.dellivery.in"})
            assert r_cust.status_code == 200
            cu = r_cust.json()["user"]
            assert cu["role_key"] == "customer"
            assert cu["default_view"] == "view-whatsapp"
            assert "view-inbox" not in cu["allowed_views"]
            assert "view-brands" not in cu["allowed_views"]

            # Care Agent lands in Customer Inbox without executive Overview/Brand config
            r_agent = await client.post("/api/auth/demo", json={"email": "karan@dellivery.in"})
            assert r_agent.status_code == 200
            ag = r_agent.json()["user"]
            assert ag["role_key"] == "agent"
            assert ag["default_view"] == "view-inbox"
            assert "view-brands" not in ag["allowed_views"]

            # Executive lands on Impact Overview with full studio permissions
            r_exec = await client.post("/api/auth/demo", json={"email": "ritu@dellivery.in"})
            assert r_exec.status_code == 200
            ex = r_exec.json()["user"]
            assert ex["role_key"] == "executive"
            assert ex["default_view"] == "view-overview"
            assert set(ex["allowed_views"]) == {"view-overview", "view-inbox", "view-whatsapp", "view-brands", "view-eval"}

    asyncio.run(_run())


def test_voice_audio_endpoint_and_pii_masking_for_tts():
    async def _run():
        today = date(2026, 12, 21)
        sandbox = MockTMSSandbox(today_ist=today)
        sandbox.seed_ndr(
            {
                "ndr_id": "NDRAUDIO1",
                "awb": "DLVAUD01",
                "brand": "boAt",
                "reason_code": "CUSTOMER_NOT_REACHABLE",
                "customer": {"name": "Ananya Nair", "phone": "9840012345", "preferred_language": "en"},
                "address": {"line1": "12 Indiranagar", "city": "Bengaluru", "pincode": "560038"},
            }
        )
        mock_http = httpx.AsyncClient(transport=httpx.MockTransport(sandbox.handler), base_url="http://mock-tms.local")
        tms = TMSClient("http://mock-tms.local", rate_limiter=PerKeyRateLimiter(max_rpm=0), http_client=mock_http)
        settings = Settings(
            tms_base_url="http://mock-tms.local",
            database_path=":memory:",
            llm_provider="none",
            enable_eval_hooks=True,
            enable_background_poller=False,
        )
        app = create_app(settings=settings, tms_client=tms, today_fn=lambda: today)

        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
                r = await client.post("/api/eval/conversations", json={"awb": "DLVAUD01", "tms_api_key": "k"})
                cid = r.json()["conversation_id"]

                r_vc = await client.post(f"/api/conversations/{cid}/voice-call")
                assert r_vc.status_code == 200
                body_vc = r_vc.json()
                assert body_vc["audio_url"].startswith(f"/api/voice/audio/{cid}")

                r_audio = await client.get(body_vc["audio_url"])
                assert r_audio.status_code == 200
                assert r_audio.headers["content-type"].startswith("audio/wav")
                assert r_audio.content[:4] == b"RIFF"
                assert r_audio.headers.get("x-voice-engine") == "web-speech-fallback"
        finally:
            await mock_http.aclose()

        # Verify PII masked before external TTS dispatch
        masked = prepare_safe_tts_text(
            "Hello Ananya Nair, calling on 9840012345 at 12 Indiranagar",
            {"customer_name": "Ananya Nair", "customer_phone": "9840012345", "address_line1": "12 Indiranagar"},
        )
        assert "Ananya Nair" not in masked
        assert "9840012345" not in masked
        assert "12 Indiranagar" not in masked

    asyncio.run(_run())


def test_gemini_config_resolution_and_runtime_api():
    s_auto = Settings(database_path=":memory:", llm_provider="auto", gemini_api_key="AQ.testkey12345")
    assert s_auto.effective_llm_provider == "gemini"
    assert s_auto.effective_llm_api_key == "AQ.testkey12345"

    s_optout = Settings(database_path=":memory:", llm_provider="none", gemini_api_key="AQ.testkey12345")
    assert s_optout.effective_llm_provider == "none"

    wav = _pcm16_to_wav(b"\x00\x00\x01\x00", sample_rate=24000, channels=1)
    assert wav[:4] == b"RIFF" and b"WAVE" in wav[:16]

    async def _run():
        app = create_app(settings=Settings(database_path=":memory:", llm_provider="none", enable_background_poller=False))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
            st0 = await client.get("/api/ai/status")
            assert st0.status_code == 200
            assert st0.json()["enabled"] is False

            cfg = await client.post(
                "/api/ai/config",
                json={
                    "api_key": "AQ.RuntimeKey999999",
                    "provider": "gemini",
                    "model": "gemini-3.5-flash-lite",
                    "tts_model": "gemini-3.8-flash-lite-tts",
                    "test": False,
                },
            )
            assert cfg.status_code == 200
            st1 = cfg.json()["ai_status"]
            assert st1["enabled"] is True
            assert st1["provider"] == "gemini"
            assert "RuntimeKey" not in st1["key_masked"]

            # Seed one delivery and verify ai-suggest endpoint works
            await client.post("/api/conversations/seed-pilot", json={"limit": 1})
            convs = (await client.get("/api/conversations")).json()["conversations"]
            cid = convs[0]["id"]
            app.state.ctx["llm_client"].configure(provider="none", api_key="")
            sug = await client.post(f"/api/conversations/{cid}/ai-suggest")
            assert sug.status_code == 200
            assert len(sug.json()["suggestion"]) > 10

    asyncio.run(_run())


def test_saturday_quick_actions_manual_reminder_and_realtime_stream():
    async def _run():
        saturday = date(2026, 12, 26)  # Tomorrow (Dec 27) is Sunday -> must skip to Monday Dec 28
        sandbox = MockTMSSandbox(today_ist=saturday)
        sandbox.seed_ndr(
            {
                "ndr_id": "NDRSAT1",
                "awb": "DLVSAT01",
                "brand": "boAt",
                "reason_code": "CUSTOMER_NOT_REACHABLE",
                "customer": {"name": "Rohan", "phone": "9811122233", "preferred_language": "hinglish"},
                "address": {"line1": "10 MG Road", "city": "Bengaluru", "pincode": "560001"},
            }
        )
        mock_http = httpx.AsyncClient(transport=httpx.MockTransport(sandbox.handler), base_url="http://mock-tms.local")
        tms = TMSClient("http://mock-tms.local", rate_limiter=PerKeyRateLimiter(max_rpm=0), http_client=mock_http)
        settings = Settings(
            tms_base_url="http://mock-tms.local",
            database_path=":memory:",
            llm_provider="none",
            enable_eval_hooks=True,
            enable_background_poller=False,
        )
        app = create_app(settings=settings, tms_client=tms, today_fn=lambda: saturday)
        realtime_q = app.state.ctx["realtime"].subscribe()

        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
                r = await client.post("/api/eval/conversations", json={"awb": "DLVSAT01", "tms_api_key": "k"})
                cid = r.json()["conversation_id"]
                assert not realtime_q.empty()
                _ = realtime_q.get_nowait()

                # Human takeover active, manual Reminder still allowed once, 2nd fails cleanly with 409
                await client.post(f"/api/conversations/{cid}/takeover")
                _ = realtime_q.get_nowait()

                r_rem1 = await client.post(f"/api/conversations/{cid}/reminder")
                assert r_rem1.status_code == 200
                assert r_rem1.json()["conversation"]["reminder_sent"] is True
                assert "reminder" in realtime_q.get_nowait()

                r_rem2 = await client.post(f"/api/conversations/{cid}/reminder")
                assert r_rem2.status_code == 409

                # Quick resolution on Saturday skips Sunday cleanly -> Monday 2026-12-28
                r_re = await client.post(f"/api/conversations/{cid}/ops-action", json={"action": "reattempt"})
                assert r_re.status_code == 200
                assert r_re.json()["conversation"]["outcome_payload"]["date"] == "2026-12-28"
                assert "reattempt" in realtime_q.get_nowait()

                # Keypad 1/2/3 & UPI / RTO quick actions all succeed and emit realtime events
                for act in ("prepaid", "rto"):
                    ra = await client.post(f"/api/conversations/{cid}/ops-action", json={"action": act})
                    assert ra.status_code == 200
                    assert not realtime_q.empty()
                    _ = realtime_q.get_nowait()

                for digit in ("1", "2", "3"):
                    rg = await client.post(f"/api/voice/gather/{cid}", json={"digits": digit})
                    assert rg.status_code == 200
                    assert not realtime_q.empty()
                    _ = realtime_q.get_nowait()
        finally:
            app.state.ctx["realtime"].unsubscribe(realtime_q)
            await mock_http.aclose()

    asyncio.run(_run())


def test_ops_internal_notes_brand_metrics_and_bulk_remind_pending():
    async def _run():
        today = date(2026, 12, 26)
        sandbox = MockTMSSandbox(today_ist=today)
        for idx, (awb, brand, name) in enumerate([
            ("DLVOPS01", "boAt", "Ananya"),
            ("DLVOPS02", "boAt", "Rohan"),
            ("DLVOPS03", "Bewakoof", "Vikram"),
        ]):
            sandbox.seed_ndr(
                {
                    "ndr_id": f"NDROPS{idx}",
                    "awb": awb,
                    "brand": brand,
                    "reason_code": "CUSTOMER_NOT_REACHABLE",
                    "customer": {"name": name, "phone": f"981112223{idx}", "preferred_language": "en"},
                    "address": {"line1": "10 MG Road", "city": "Bengaluru", "pincode": "560001"},
                }
            )
        mock_http = httpx.AsyncClient(transport=httpx.MockTransport(sandbox.handler), base_url="http://mock-tms.local")
        tms = TMSClient("http://mock-tms.local", rate_limiter=PerKeyRateLimiter(max_rpm=0), http_client=mock_http)
        settings = Settings(
            tms_base_url="http://mock-tms.local",
            database_path=":memory:",
            llm_provider="none",
            enable_eval_hooks=True,
            enable_background_poller=False,
        )
        app = create_app(settings=settings, tms_client=tms, today_fn=lambda: today)

        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
                c1 = (await client.post("/api/eval/conversations", json={"awb": "DLVOPS01", "tms_api_key": "k"})).json()["conversation_id"]
                c2 = (await client.post("/api/eval/conversations", json={"awb": "DLVOPS02", "tms_api_key": "k"})).json()["conversation_id"]
                c3 = (await client.post("/api/eval/conversations", json={"awb": "DLVOPS03", "tms_api_key": "k"})).json()["conversation_id"]

                # Sign in as Fatima Khan (NDR Desk Lead)
                r_fatima = await client.post("/api/auth/demo", json={"email": "fatima@dellivery.in"})
                assert r_fatima.status_code == 200

                # Brand-scoped metrics filter
                m_all = (await client.get("/api/metrics")).json()
                assert m_all["total_conversations"] == 3
                m_boat = (await client.get("/api/metrics?brand=boAt")).json()
                assert m_boat["total_conversations"] == 2
                assert list(m_boat["by_brand"].keys()) == ["boAt"]

                # Add internal shift handover note (private to Ops)
                r_note = await client.post(
                    f"/api/conversations/{c1}/ops-note",
                    json={"note": "Shopper requested callback after 6 PM IST."},
                )
                assert r_note.status_code == 200
                note_data = r_note.json()
                assert note_data["note"]["author"] == "Fatima Khan"
                assert len(note_data["conversation"]["draft"]["internal_notes"]) == 1
                assert any(ev["event"] == "OPS_INTERNAL_NOTE" for ev in note_data["timeline"])

                # Put c2 under human takeover so bulk reminder leaves it untouched
                await client.post(f"/api/conversations/{c2}/takeover")
                r_bulk = await client.post("/api/conversations/remind-pending", json={"brand": "boAt", "limit": 10})
                assert r_bulk.status_code == 200
                bulk_data = r_bulk.json()
                assert bulk_data["sent_count"] == 1
                assert bulk_data["sent_awbs"] == ["DLVOPS01"]
                assert (await client.get(f"/api/conversations/{c2}")).json()["conversation"]["reminder_sent"] is False

                # Re-running remind-pending skips already-reminded c1
                r_bulk2 = await client.post("/api/conversations/remind-pending", json={"brand": "boAt", "limit": 10})
                assert r_bulk2.status_code == 200
                assert r_bulk2.json()["sent_count"] == 0
                assert r_bulk2.json()["skipped_count"] >= 1

                # Bewakoof c3 untouched until reminded directly
                r_bulk_bwk = await client.post("/api/conversations/remind-pending", json={"brand": "Bewakoof", "limit": 10})
                assert r_bulk_bwk.status_code == 200
                assert r_bulk_bwk.json()["sent_awbs"] == ["DLVOPS03"]
                assert c3

                # Customer replying & confirming a slot (which clears agent draft={}) MUST preserve private internal_notes
                await client.post(f"/api/conversations/{c1}/customer-message", json={"text": "Deliver tomorrow morning please"})
                await client.post(f"/api/conversations/{c1}/customer-message", json={"text": "Yes, correct"})
                c1_after = (await client.get(f"/api/conversations/{c1}")).json()["conversation"]
                assert c1_after["status"] == "resolved"
                assert len(c1_after["draft"]["internal_notes"]) == 1
                assert c1_after["draft"]["internal_notes"][0]["note"] == "Shopper requested callback after 6 PM IST."

                # Brand partner (boAt) cannot write ops notes, trigger bulk reminders, or read private ops notes
                r_brand = await client.post("/api/auth/demo", json={"email": "neha@boat.dellivery.in"})
                assert r_brand.status_code == 200
                assert (await client.post(f"/api/conversations/{c1}/ops-note", json={"note": "Unauthorized note"})).status_code == 403
                assert (await client.post("/api/conversations/remind-pending", json={})).status_code == 403
                r_detail_brand = (await client.get(f"/api/conversations/{c1}")).json()
                assert "internal_notes" not in (r_detail_brand["conversation"].get("draft") or {})
                assert all(ev["event"] != "OPS_INTERNAL_NOTE" for ev in r_detail_brand["timeline"])
        finally:
            await mock_http.aclose()

    asyncio.run(_run())


def test_role_portal_extensions_claim_voice_sweep_policy_and_outbox_retry():
    async def _run():
        today = date(2026, 12, 26)
        sandbox = MockTMSSandbox(today_ist=today)
        sandbox.seed_ndr(
            {
                "ndr_id": "NDRROLE1",
                "awb": "DLVROLE01",
                "brand": "boAt",
                "reason_code": "CUSTOMER_NOT_REACHABLE",
                "customer": {"name": "Ananya Nair", "phone": "9840011223", "preferred_language": "en"},
                "address": {"line1": "10 Indiranagar", "city": "Bengaluru", "pincode": "560038"},
            }
        )
        sandbox.seed_ndr(
            {
                "ndr_id": "NDRROLE2",
                "awb": "DLVROLE02",
                "brand": "boAt",
                "reason_code": "COD_NOT_READY",
                "customer": {"name": "Rohan Kumar", "phone": "9811122334", "preferred_language": "hinglish"},
                "address": {"line1": "44 Andheri West", "city": "Mumbai", "pincode": "400053"},
            }
        )
        mock_http = httpx.AsyncClient(transport=httpx.MockTransport(sandbox.handler), base_url="http://mock-tms.local")
        tms = TMSClient("http://mock-tms.local", rate_limiter=PerKeyRateLimiter(max_rpm=0), http_client=mock_http)
        settings = Settings(
            tms_base_url="http://mock-tms.local",
            tms_api_key="test_role_key",
            database_path=":memory:",
            llm_provider="none",
            enable_eval_hooks=True,
            enable_background_poller=False,
        )
        app = create_app(settings=settings, tms_client=tms, today_fn=lambda: today)

        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
                c1 = (await client.post("/api/eval/conversations", json={"awb": "DLVROLE01", "tms_api_key": "test_role_key"})).json()["conversation_id"]
                c2 = (await client.post("/api/eval/conversations", json={"awb": "DLVROLE02", "tms_api_key": "test_role_key"})).json()["conversation_id"]

                # 1. Karan Malhotra (Ops Specialist / agent): can self-claim, blocked from reassign/sweep/policy/outbox-retry
                assert (await client.post("/api/auth/demo", json={"email": "karan@dellivery.in"})).status_code == 200
                r_claim = await client.post(f"/api/conversations/{c1}/claim", json={})
                assert r_claim.status_code == 200
                assert r_claim.json()["assigned_specialist"]["name"] == "Karan Malhotra"
                assert any(ev["event"] == "OPS_CLAIMED" for ev in r_claim.json()["timeline"])

                assert (await client.post(f"/api/conversations/{c1}/claim", json={"assignee_email": "fatima@dellivery.in"})).status_code == 403
                assert (await client.post("/api/conversations/voice-sweep", json={})).status_code == 403
                assert (await client.post("/api/ops/policy", json={"assumed_rto_cost_inr": 200})).status_code == 403
                assert (await client.post("/api/tms/outbox/retry")).status_code == 403

                # Customer turn resetting draft={} preserves assigned_specialist
                await client.post(f"/api/conversations/{c1}/customer-message", json={"text": "Deliver tomorrow morning please"})
                await client.post(f"/api/conversations/{c1}/customer-message", json={"text": "Yes, correct"})
                c1_resolved = (await client.get(f"/api/conversations/{c1}")).json()["conversation"]
                assert c1_resolved["status"] == "resolved"
                assert c1_resolved["draft"]["assigned_specialist"]["name"] == "Karan Malhotra"

                # 2. Fatima Khan (NDR Desk Lead): can assign c2 to Karan, trigger batch voice sweep, and retry failed outbox
                assert (await client.post("/api/auth/demo", json={"email": "fatima@dellivery.in"})).status_code == 200
                r_assign = await client.post(f"/api/conversations/{c2}/claim", json={"assignee_email": "karan@dellivery.in"})
                assert r_assign.status_code == 200
                assert r_assign.json()["assigned_specialist"]["name"] == "Karan Malhotra"

                r_sweep = await client.post("/api/conversations/voice-sweep", json={"brand": "boAt", "limit": 10})
                assert r_sweep.status_code == 200
                assert r_sweep.json()["triggered_count"] == 1
                assert r_sweep.json()["triggered_awbs"] == ["DLVROLE02"]

                # Record a synthetic failed outbox row and verify retry succeeds cleanly
                retry_key = f"{c2}-prepaid-retry-test"
                app.state.ctx["db"].upsert_outbox_pending(
                    idempotency_key=retry_key,
                    conversation_id=c2,
                    awb="DLVROLE02",
                    action="prepaid",
                    endpoint="/v1/shipments/DLVROLE02/payment-mode",
                    payload={"payment_mode": "PREPAID_LINK"},
                )
                app.state.ctx["db"].update_outbox_result(
                    retry_key,
                    status="failed",
                    attempts=1,
                    last_error="Simulated transient failure",
                )
                r_retry = await client.post("/api/tms/outbox/retry")
                assert r_retry.status_code == 200
                assert r_retry.json()["retried"] == 1
                assert r_retry.json()["succeeded"] == 1
                assert r_retry.json()["stats"]["succeeded"] >= 1
                assert r_retry.json()["stats"]["failed"] == 0

                # Fatima cannot calibrate national RTO benchmark (executive only)
                assert (await client.post("/api/ops/policy", json={"assumed_rto_cost_inr": 200})).status_code == 403

                # 3. Ritu Malhotra (Executive): calibrates RTO cost benchmark to ₹200 and inspects command summary
                assert (await client.post("/api/auth/demo", json={"email": "ritu@dellivery.in"})).status_code == 200
                r_pol = await client.post("/api/ops/policy", json={"assumed_rto_cost_inr": 200})
                assert r_pol.status_code == 200
                assert r_pol.json()["assumed_rto_cost_inr"] == 200

                m = (await client.get("/api/metrics")).json()
                assert m["assumed_rto_cost_inr"] == 200
                assert m["gross_rto_savings_inr"] == 200.0

                cmd = (await client.get("/api/ops/command-summary")).json()
                assert cmd["assumed_rto_cost_inr"] == 200
                assert any(row["name"] == "Karan Malhotra" and row["rescued"] == 1 for row in cmd["team_workload"])

                # 4. Neha Kapoor (Brand Partner): internal ops ownership hidden & privileged routes forbidden
                assert (await client.post("/api/auth/demo", json={"email": "neha@boat.dellivery.in"})).status_code == 200
                assert (await client.post(f"/api/conversations/{c1}/claim", json={})).status_code == 403
                assert (await client.get("/api/ops/command-summary")).status_code == 403
                assert (await client.post("/api/ops/policy", json={"assumed_rto_cost_inr": 175})).status_code == 403
                r_brand_c1 = (await client.get(f"/api/conversations/{c1}")).json()["conversation"]
                assert "assigned_specialist" not in (r_brand_c1.get("draft") or {})
        finally:
            await mock_http.aclose()

    asyncio.run(_run())


def test_role_specific_claim_next_auto_distribute_priority_language_and_brand_sim():
    async def _run():
        today = date(2026, 12, 26)
        sandbox = MockTMSSandbox(today_ist=today)
        sandbox.seed_ndr(
            {
                "ndr_id": "NDRFEAT1",
                "awb": "DLVFEAT01",
                "brand": "boAt",
                "reason_code": "CUSTOMER_NOT_REACHABLE",
                "customer": {"name": "Ananya Nair", "phone": "9840011223", "preferred_language": "en"},
                "address": {"line1": "10 Indiranagar", "city": "Bengaluru", "pincode": "560038"},
            }
        )
        sandbox.seed_ndr(
            {
                "ndr_id": "NDRFEAT2",
                "awb": "DLVFEAT02",
                "brand": "Bewakoof",
                "reason_code": "COD_NOT_READY",
                "customer": {"name": "Rohan Kumar", "phone": "9811122334", "preferred_language": "hinglish"},
                "address": {"line1": "44 Andheri West", "city": "Mumbai", "pincode": "400053"},
            }
        )
        sandbox.seed_ndr(
            {
                "ndr_id": "NDRFEAT3",
                "awb": "DLVFEAT03",
                "brand": "boAt",
                "reason_code": "ADDRESS_ISSUE",
                "customer": {"name": "Karthik S", "phone": "9790011223", "preferred_language": "ta"},
                "address": {"line1": "14 Adyar Main Rd", "city": "Chennai", "pincode": "600020"},
            }
        )
        mock_http = httpx.AsyncClient(transport=httpx.MockTransport(sandbox.handler), base_url="http://mock-tms.local")
        tms = TMSClient("http://mock-tms.local", rate_limiter=PerKeyRateLimiter(max_rpm=0), http_client=mock_http)
        settings = Settings(
            tms_base_url="http://mock-tms.local",
            tms_api_key="test_role_feat_key",
            database_path=":memory:",
            llm_provider="none",
            enable_eval_hooks=True,
            enable_background_poller=False,
        )
        app = create_app(settings=settings, tms_client=tms, today_fn=lambda: today)

        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
                c1 = (await client.post("/api/eval/conversations", json={"awb": "DLVFEAT01", "tms_api_key": "test_role_feat_key"})).json()["conversation_id"]
                _c2 = (await client.post("/api/eval/conversations", json={"awb": "DLVFEAT02", "tms_api_key": "test_role_feat_key"})).json()["conversation_id"]
                _c3 = (await client.post("/api/eval/conversations", json={"awb": "DLVFEAT03", "tms_api_key": "test_role_feat_key"})).json()["conversation_id"]

                # 1. Karan (agent): Claim Next + Flag Urgent Priority + Switch Language + blocked from Auto-Distribute
                assert (await client.post("/api/auth/demo", json={"email": "karan@dellivery.in"})).status_code == 200
                r_next = await client.post("/api/ops/claim-next", json={"brand": "boAt"})
                assert r_next.status_code == 200
                next_data = r_next.json()
                assert next_data["claimed"] is True
                assert next_data["assigned_specialist"]["name"] == "Karan Malhotra"
                claimed_id = next_data["conversation"]["id"]

                r_prio = await client.post(
                    f"/api/conversations/{claimed_id}/priority",
                    json={"priority_level": "urgent", "reason": "VIP repeat delivery"},
                )
                assert r_prio.status_code == 200
                assert r_prio.json()["conversation"]["draft"]["priority_flag"]["level"] == "urgent"
                assert r_prio.json()["conversation"]["status"] == "escalated"

                r_lang = await client.post(
                    f"/api/conversations/{claimed_id}/language",
                    json={"language": "hi"},
                )
                assert r_lang.status_code == 200
                assert r_lang.json()["conversation"]["language"] == "hi"
                assert any(ev["event"] == "OPS_LANGUAGE_SWITCHED" for ev in r_lang.json()["timeline"])

                assert (await client.post("/api/ops/auto-distribute", json={})).status_code == 403

                # Verify my_summary, urgent_orders, and pincode_hotspots in command-summary
                cmd_agent = (await client.get("/api/ops/command-summary")).json()
                assert cmd_agent["my_summary"]["claimed_total"] >= 1
                assert cmd_agent["my_summary"]["urgent_count"] >= 1
                assert any(u["id"] == claimed_id for u in cmd_agent["urgent_orders"])
                assert len(cmd_agent["pincode_hotspots"]) >= 1

                # 2. Fatima (lead): Auto-distribute remaining unclaimed queue evenly across specialists
                assert (await client.post("/api/auth/demo", json={"email": "fatima@dellivery.in"})).status_code == 200
                r_dist = await client.post("/api/ops/auto-distribute", json={"limit": 10})
                assert r_dist.status_code == 200
                assert r_dist.json()["assigned_count"] == 2
                assert len(r_dist.json()["assigned_awbs"]) == 2

                # Clear priority on c1 if it was claimed
                await client.post(f"/api/conversations/{c1}/priority", json={"priority_level": "normal"})

                # 3. Neha (brand - boAt): Can simulate live brand policy copy for boAt, forbidden for Bewakoof
                assert (await client.post("/api/auth/demo", json={"email": "neha@boat.dellivery.in"})).status_code == 200
                r_sim = await client.post(
                    "/api/brands/boAt/preview-message",
                    json={"reason_code": "COD_NOT_READY", "language": "hinglish", "tone": "youthful", "max_reattempt_days": 2},
                )
                assert r_sim.status_code == 200
                sim_data = r_sim.json()
                assert sim_data["brand"] == "boAt"
                assert "boAt" in sim_data["message"]
                assert sim_data["max_reattempt_days"] == 2

                assert (
                    await client.post(
                        "/api/brands/Bewakoof/preview-message",
                        json={"reason_code": "COD_NOT_READY", "language": "en"},
                    )
                ).status_code == 403
        finally:
            await mock_http.aclose()

    asyncio.run(_run())


def test_prototype_reset_available_on_all_portals_and_restores_baseline():
    async def _run():
        settings = Settings(database_path=":memory:", llm_provider="none", enable_background_poller=False)
        app = create_app(settings=settings)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
            # Anonymous caller gets 401
            assert (await client.post("/api/prototype/reset")).status_code == 401

            # 1. Customer Portal (Ananya) places custom storefront order + saves address + wishlist, then resets prototype
            assert (await client.post("/api/auth/demo", json={"email": "ananya@customer.dellivery.in"})).status_code == 200
            r_ord = await client.post(
                "/api/customer/shop/orders",
                json={
                    "product_id": "PROD-BOAT-141",
                    "quantity": 1,
                    "payment_mode": "COD",
                    "address_line1": "99 Custom Prototype Way",
                    "landmark": "Near Metro",
                    "pincode": "560038",
                },
            )
            assert r_ord.status_code == 201
            shop_awb = r_ord.json()["order"]["awb"]
            await client.post(
                "/api/customer/addresses",
                json={"label": "ProtoAddr", "address_line1": "99 Custom Way", "pincode": "560038"},
            )
            await client.post("/api/customer/wishlist/PROD-BOAT-141")

            r_cust_reset = await client.post("/api/prototype/reset")
            assert r_cust_reset.status_code == 200
            cust_body = r_cust_reset.json()
            assert cust_body["ok"] is True
            assert cust_body["prototype_reset"] is True
            assert cust_body["total"] == 18
            assert (await client.get("/api/auth/me")).json()["authenticated"] is True
            cust_orders_after = (await client.get("/api/customer/orders")).json()["orders"]
            assert all(o["awb"] != shop_awb for o in cust_orders_after)
            assert (await client.get("/api/customer/addresses")).json()["addresses"] == []
            assert (await client.get("/api/customer/wishlist")).json()["products"] == []

            # 2. Ops Specialist (Karan) claims next + flags urgent, then resets prototype
            assert (await client.post("/api/auth/demo", json={"email": "karan@dellivery.in"})).status_code == 200
            r_claim = await client.post("/api/ops/claim-next", json={})
            assert r_claim.status_code == 200
            cid = r_claim.json()["conversation"]["id"]
            await client.post(f"/api/conversations/{cid}/priority", json={"priority_level": "urgent"})
            r_agent_reset = await client.post("/api/prototype/reset")
            assert r_agent_reset.status_code == 200
            assert r_agent_reset.json()["total"] == 18
            cmd_after = (await client.get("/api/ops/command-summary")).json()
            assert cmd_after["urgent_orders"] == []

            # 3. Brand Partner (Neha - boAt) modifies boAt rule, then resets prototype
            assert (await client.post("/api/auth/demo", json={"email": "neha@boat.dellivery.in"})).status_code == 200
            await client.put(
                "/api/brands/boAt",
                json={
                    "tone": "formal",
                    "allowed_actions": ["reattempt"],
                    "languages": ["en"],
                    "voice_fallback_enabled": False,
                    "max_reattempt_days": 1,
                    "ops_escalation_note": "Temporary edit",
                },
            )
            r_brand_reset = await client.post("/api/prototype/reset")
            assert r_brand_reset.status_code == 200
            boat_cfg = next(b for b in (await client.get("/api/brands")).json()["brands"] if b["brand"] == "boAt")
            assert boat_cfg["tone"] == "youthful"

            # 4. Executive (Ritu) calibrates RTO cost benchmark to ₹200, then resets prototype back to ₹175
            assert (await client.post("/api/auth/demo", json={"email": "ritu@dellivery.in"})).status_code == 200
            assert (await client.post("/api/ops/policy", json={"assumed_rto_cost_inr": 200})).status_code == 200
            r_exec_reset = await client.post("/api/prototype/reset")
            assert r_exec_reset.status_code == 200
            assert r_exec_reset.json()["assumed_rto_cost_inr"] == 175.0
            assert (await client.get("/api/metrics")).json()["assumed_rto_cost_inr"] == 175.0

    asyncio.run(_run())
