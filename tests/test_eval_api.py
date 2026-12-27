"""Exact eval webhook contract tests (including lost TMS write responses), Ops APIs, IVR gather, and env toggle."""

from __future__ import annotations

import asyncio
from datetime import date

import httpx

from app.config import Settings
from app.eval_harness import MockTMSSandbox
from app.main import create_app
from app.tms_client import PerKeyRateLimiter, TMSClient


def test_eval_hooks_end_to_end_and_lost_write_response():
    async def _run():
        today = date(2026, 12, 21)
        sandbox = MockTMSSandbox(
            today_ist=today,
            drop_response_once={"POST /v1/shipments/DLVHOOK01/reattempt"},
        )
        sandbox.seed_ndr(
            {
                "ndr_id": "NDRHOOK01",
                "awb": "DLVHOOK01",
                "brand": "Bewakoof",
                "reason_code": "CUSTOMER_NOT_REACHABLE",
                "attempt_no": 1,
                "payment_mode": "COD",
                "cod_amount": 599,
                "customer": {"name": "Karan", "phone": "9812345678", "preferred_language": "hinglish"},
                "address": {"line1": "21 Link Rd", "city": "Mumbai", "pincode": "400050"},
                "items": [{"sku": "SK1", "name": "Hoodie", "qty": 1}],
            }
        )
        mock_http = httpx.AsyncClient(transport=httpx.MockTransport(sandbox.handler), base_url="http://mock-tms.local")
        tms_client = TMSClient(
            "http://mock-tms.local",
            rate_limiter=PerKeyRateLimiter(max_rpm=0),
            max_retries=4,
            base_backoff=0.005,
            http_client=mock_http,
        )
        settings = Settings(
            tms_base_url="http://mock-tms.local",
            database_path=":memory:",
            enable_eval_hooks=True,
            enable_background_poller=False,
            llm_provider="none",
        )
        app = create_app(settings=settings, tms_client=tms_client, today_fn=lambda: today)

        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
                # 1. Start conversation via exact eval contract
                r_start = await client.post(
                    "/api/eval/conversations",
                    json={"awb": "DLVHOOK01", "tms_api_key": "tenant-key-1"},
                )
                assert r_start.status_code == 200
                start_body = r_start.json()
                assert "conversation_id" in start_body
                assert len(start_body["messages"]) >= 1
                assert "text" in start_body["messages"][0]
                cid = start_body["conversation_id"]

                # 2. Customer gives slot in Hinglish
                r_msg1 = await client.post(
                    f"/api/eval/conversations/{cid}/messages",
                    json={"text": "Parso subah bhej do"},
                )
                assert r_msg1.status_code == 200
                m1 = r_msg1.json()["messages"]
                assert len(m1) == 1
                assert "2026-12-23" in m1[0]["text"]

                # 3. Customer confirms; TMS drops first 200 response after writing, client retries idempotently
                r_msg2 = await client.post(
                    f"/api/eval/conversations/{cid}/messages",
                    json={"text": "Haan sahi hai"},
                )
                assert r_msg2.status_code == 200
                m2 = r_msg2.json()["messages"]
                assert len(m2) == 1

                # Verify TMS side effects: scheduled once, timeline clean
                ship = sandbox.shipments["DLVHOOK01"]
                assert ship["status"] == "REATTEMPT_SCHEDULED"
                assert [e["event"] for e in ship["timeline"]].count("REATTEMPT_SCHEDULED") == 1

                # Verify Ops Console APIs reflect metrics, detail, and mask sensitive fields
                r_metrics = await client.get("/api/metrics")
                assert r_metrics.status_code == 200
                metrics = r_metrics.json()
                assert metrics["rescued_count"] == 1
                assert metrics["contacted"] == 1

                r_detail = await client.get(f"/api/conversations/{cid}")
                assert r_detail.status_code == 200
                detail = r_detail.json()
                assert "tms_api_key" not in detail["conversation"]
                assert "9812345678" not in (detail["conversation"]["customer_phone_masked"] or "")
                assert any(ev["event"] == "REATTEMPT_SCHEDULED" for ev in detail["timeline"])
        finally:
            await mock_http.aclose()

    asyncio.run(_run())


def test_eval_hooks_disabled_when_env_flag_false():
    async def _run():
        settings = Settings(database_path=":memory:", enable_eval_hooks=False, enable_background_poller=False)
        app = create_app(settings=settings)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
            r = await client.post("/api/eval/conversations", json={"awb": "DLV1", "tms_api_key": "k"})
            assert r.status_code == 404

    asyncio.run(_run())


def test_ops_takeover_and_voice_gather_workflow():
    async def _run():
        today = date(2026, 12, 21)
        sandbox = MockTMSSandbox(today_ist=today)
        sandbox.seed_ndr(
            {
                "ndr_id": "NDRIVR1",
                "awb": "DLVIVR1",
                "brand": "Plum",
                "reason_code": "COD_NOT_READY",
                "customer": {"name": "Meera", "phone": "9840098400", "preferred_language": "ta"},
                "address": {"line1": "5 T Nagar", "city": "Chennai", "pincode": "600017"},
            }
        )
        mock_http = httpx.AsyncClient(transport=httpx.MockTransport(sandbox.handler), base_url="http://mock-tms.local")
        tms_client = TMSClient("http://mock-tms.local", rate_limiter=PerKeyRateLimiter(max_rpm=0), http_client=mock_http)
        settings = Settings(
            tms_base_url="http://mock-tms.local",
            database_path=":memory:",
            enable_eval_hooks=True,
            enable_background_poller=False,
        )
        app = create_app(settings=settings, tms_client=tms_client, today_fn=lambda: today)

        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
                r = await client.post("/api/eval/conversations", json={"awb": "DLVIVR1", "tms_api_key": "key"})
                cid = r.json()["conversation_id"]

                # Trigger outbound voice call & TwiML check
                r_vc = await client.post(f"/api/conversations/{cid}/voice-call")
                assert r_vc.status_code == 200
                assert "வணக்கம்" in r_vc.json()["voice_call"]["script"]

                r_twiml = await client.post(f"/api/voice/twiml/{cid}")
                assert r_twiml.status_code == 200
                assert "<Gather" in r_twiml.text

                # Customer presses 2 for Prepaid UPI via IVR gather -> syncs to TMS
                r_g = await client.post(f"/api/voice/gather/{cid}", json={"digits": "2"})
                assert r_g.status_code == 200
                assert sandbox.shipments["DLVIVR1"]["payment_mode"] == "PREPAID_PENDING"
        finally:
            await mock_http.aclose()

    asyncio.run(_run())


def test_auth_signup_login_demo_and_logout():
    async def _run():
        settings = Settings(database_path=":memory:", enable_background_poller=False)
        app = create_app(settings=settings)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
            # Initially unauthenticated
            me0 = await client.get("/api/auth/me")
            assert me0.status_code == 200
            assert me0.json()["authenticated"] is False

            # Sign up a new operator account
            s = await client.post(
                "/api/auth/signup",
                json={
                    "full_name": "Aarav Mehta",
                    "email": "aarav@dellivery.in",
                    "password": "StrongPassword!23",
                    "hub": "Mumbai Bhiwandi Hub",
                    "role": "Ops Specialist",
                },
            )
            assert s.status_code == 201
            assert s.json()["user"]["email"] == "aarav@dellivery.in"
            assert "password_hash" not in s.json()["user"]

            # Cookie persists session
            me1 = await client.get("/api/auth/me")
            assert me1.json()["authenticated"] is True
            assert me1.json()["user"]["full_name"] == "Aarav Mehta"

            # Logout clears session
            lo = await client.post("/api/auth/logout")
            assert lo.status_code == 200
            me2 = await client.get("/api/auth/me")
            assert me2.json()["authenticated"] is False

            # Invalid password rejected
            bad = await client.post("/api/auth/login", json={"email": "aarav@dellivery.in", "password": "wrong"})
            assert bad.status_code == 401

            # Seeded demo login succeeds without leaking password_hash
            demo = await client.post("/api/auth/demo", json={"email": "fatima@dellivery.in"})
            assert demo.status_code == 200
            assert demo.json()["user"]["full_name"] == "Fatima Khan"
            assert "password_hash" not in demo.json()["user"]

    asyncio.run(_run())


def test_seed_pilot_populates_multilingual_outcomes():
    async def _run():
        settings = Settings(database_path=":memory:", enable_background_poller=False)
        app = create_app(settings=settings)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
            seeded = await client.post("/api/conversations/seed-pilot", json={"limit": 18})
            assert seeded.status_code == 200
            assert seeded.json()["created"] == 18

            metrics = (await client.get("/api/metrics")).json()
            assert metrics["total_conversations"] == 18
            assert metrics["rescued_count"] >= 8
            assert metrics["net_savings_inr"] > 0
            assert set(metrics["by_language"].keys()) >= {"en", "hinglish", "hi", "ta"}

    asyncio.run(_run())


def test_local_tms_sandbox_v1_endpoints_and_ui_fallback():
    async def _run():
        settings = Settings(
            tms_base_url="http://127.0.0.1:9",  # Unreachable upstream forces fallback
            database_path=":memory:",
            enable_eval_hooks=True,
            enable_background_poller=False,
        )
        app = create_app(settings=settings)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
            # 1. Direct Postman-style /v1/sandbox/tenants mints a tms_local_ key
            r_ten = await client.post("/v1/sandbox/tenants", json={"name": "postman-demo"})
            assert r_ten.status_code == 200
            ten_data = r_ten.json()
            key = ten_data["api_key"]
            assert key.startswith("tms_local_")
            assert ten_data["seeded_ndrs"] > 0

            # 2. Missing Bearer rejected with 401; valid Bearer accesses /v1/ndr & /v1/pincodes
            assert (await client.get("/v1/ndr")).status_code == 401
            headers = {"Authorization": f"Bearer {key}"}
            r_ndr = await client.get("/v1/ndr", headers=headers, params={"status": "open", "per_page": 5})
            assert r_ndr.status_code == 200
            assert len(r_ndr.json()["data"]) == 5

            r_pin = await client.get("/v1/pincodes/560038", headers=headers)
            assert r_pin.status_code == 200 and r_pin.json()["serviceable"] is True

            # 3. /api/tms/sandbox-tenant automatically falls back to local sandbox
            r_ui_ten = await client.post("/api/tms/sandbox-tenant", json={"name": "ui-fallback"})
            assert r_ui_ten.status_code == 200
            ui_key = r_ui_ten.json()["api_key"]
            assert ui_key.startswith("tms_local_")

            # 4. Creating an NDR + polling + eval conversation all work end-to-end with local key
            r_new = await client.post(
                "/api/tms/sandbox-ndr",
                json={"reason_code": "CUSTOMER_NOT_REACHABLE", "language": "en", "customer_name": "Kavya", "tms_api_key": ui_key},
            )
            assert r_new.status_code == 200
            awb = r_new.json()["sandbox_ndr"]["awb"]

            r_eval = await client.post("/api/eval/conversations", json={"awb": awb, "tms_api_key": ui_key})
            assert r_eval.status_code == 200
            assert "conversation_id" in r_eval.json()

            r_poll = await client.post("/api/tms/poll", json={"tms_api_key": ui_key, "max_pages": 1})
            assert r_poll.status_code == 200
            assert r_poll.json()["fetched"] >= 1

            # 5. /api/tms/config saves/verifies a custom TMS key & updates /api/health
            r_cfg = await client.post(
                "/api/tms/config",
                json={"tms_api_key": ui_key, "persist_to_env": False, "verify": True},
            )
            assert r_cfg.status_code == 200
            cfg_data = r_cfg.json()
            assert cfg_data["has_tms_api_key"] is True
            assert cfg_data["verified"] is True
            assert cfg_data["tms_mode"] == "local_sandbox"
            assert ui_key[:8] in cfg_data["tms_key_masked"]
            h = (await client.get("/api/health")).json()
            assert h["has_tms_api_key"] is True
            assert h["tms_key_masked"] == cfg_data["tms_key_masked"]

    asyncio.run(_run())


def test_tms_hub_diagnostics_ping_autopoll_lookup_webhooks_and_clear():
    async def _run():
        today = date(2026, 12, 21)
        settings = Settings(
            tms_base_url="http://127.0.0.1:9",
            database_path=":memory:",
            enable_eval_hooks=True,
            enable_background_poller=False,
        )
        app = create_app(settings=settings, today_fn=lambda: today)

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
            # Unauthorized Customer / Brand Partner accounts must be rejected
            await client.post("/api/auth/demo", json={"email": "ananya@customer.dellivery.in"})
            assert (await client.get("/api/tms/status")).status_code == 403
            await client.post("/api/auth/demo", json={"email": "neha@boat.dellivery.in"})
            assert (await client.post("/api/tms/ping")).status_code == 403

            # Sign in as Fatima Khan (NDR Desk Lead)
            r_lead = await client.post("/api/auth/demo", json={"email": "fatima@dellivery.in"})
            assert r_lead.status_code == 200

            # 1. Mint local sandbox key & ping latency
            ten = (await client.post("/api/tms/sandbox-tenant", json={"name": "hub-test"})).json()
            key = ten["api_key"]

            ping_res = (await client.post("/api/tms/ping")).json()
            assert ping_res["ok"] is True
            assert ping_res["tms_mode"] == "local_sandbox"
            assert ping_res["total_open_ndrs"] > 0
            assert ping_res["pincode_probe"]["serviceable"] is True

            # 2. Toggle auto-poll at runtime
            ap_on = (await client.post("/api/tms/auto-poll", json={"enabled": True, "interval_seconds": 30})).json()
            assert ap_on["auto_poll_tms"] is True
            assert ap_on["poll_interval_seconds"] == 30
            assert ap_on["background_poller_running"] is True
            ap_off = (await client.post("/api/tms/auto-poll", json={"enabled": False})).json()
            assert ap_off["auto_poll_tms"] is False

            # 3. Create live NDR, resolve via chat, inspect AWB in TMS + Outbox ledger
            created = (
                await client.post(
                    "/api/tms/sandbox-ndr",
                    json={"reason_code": "CUSTOMER_NOT_REACHABLE", "language": "en", "customer_name": "Kiran Rao", "tms_api_key": key},
                )
            ).json()
            awb = created["sandbox_ndr"]["awb"]
            cid = created["conversation"]["id"]
            await client.post(f"/api/eval/conversations/{cid}/messages", json={"text": "Deliver tomorrow morning"})
            await client.post(f"/api/eval/conversations/{cid}/messages", json={"text": "Yes, correct"})

            ship_res = (await client.get(f"/api/tms/shipments/{awb}")).json()
            assert ship_res["shipment"]["status"] == "REATTEMPT_SCHEDULED"
            assert ship_res["local_conversation"]["id"] == cid
            assert len(ship_res["outbox_entries"]) == 1
            assert ship_res["outbox_entries"][0]["status"] == "succeeded"

            outbox = (await client.get("/api/tms/outbox")).json()
            assert outbox["stats"]["succeeded"] >= 1

            status_diag = (await client.get("/api/tms/status")).json()
            assert status_diag["has_tms_api_key"] is True
            assert status_diag["outbox_stats"]["succeeded"] >= 1
            assert status_diag["rate_limit"]["limit"] == 29

            # 4. Register webhook + push simulated webhook NDR
            wh_reg = (await client.post("/api/tms/webhooks/register", json={"url": "https://example.org/api/webhooks/tms"})).json()
            assert wh_reg["registered"] is True
            wh_push = (await client.post("/api/tms/webhooks/test-push", json={"brand": "Wakefit", "language": "hi", "customer_name": "Suman"})).json()
            assert wh_push["accepted"] is True
            assert wh_push["conversation"]["brand"] == "Wakefit"

            # 5. Disconnect active TMS key cleanly
            clr = (await client.post("/api/tms/config/clear", json={"persist_to_env": False})).json()
            assert clr["has_tms_api_key"] is False
            assert clr["tms_mode"] == "unconfigured"
            assert (await client.get("/api/health")).json()["has_tms_api_key"] is False

    asyncio.run(_run())
