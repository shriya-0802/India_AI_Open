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
