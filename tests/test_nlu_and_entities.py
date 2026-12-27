"""Tests for prompt-echo confirmation NLU, D2C catalog storefront isolation, and Brand Partner scoping."""

from __future__ import annotations

import asyncio
from datetime import date

import httpx

from app.config import Settings
from app.eval_harness import MockTMSSandbox
from app.main import create_app
from app.nlu import parse_customer_turn
from app.tms_client import PerKeyRateLimiter, TMSClient


def test_confirm_prompt_echo_patterns_and_multiturn_resolution():
    # Direct NLU unit checks for trailing instruction echo words and negation guard
    for utterance, lang in [
        ("Haan sahi hai likhein", "hinglish"),
        ("haan sahi hai please", "hinglish"),
        ("हां सही है लिखें", "hi"),
        ("ஆம் சரி பதிலளிக்கவும்", "ta"),
        ("Yes confirm please", "en"),
    ]:
        parsed = parse_customer_turn(
            utterance,
            reason_code="CUSTOMER_NOT_REACHABLE",
            today_ist=date(2026, 12, 26),
            draft={"pending_confirmation": True},
            current_language=lang,
        )
        assert parsed.intent == "confirm", f"Expected confirm for {utterance!r}, got {parsed}"

    # Must NOT confirm when customer negates or switches intent
    assert (
        parse_customer_turn(
            "Nahi sahi nahi hai",
            reason_code="CUSTOMER_NOT_REACHABLE",
            today_ist=date(2026, 12, 26),
            draft={"pending_confirmation": True},
        ).intent
        != "confirm"
    )
    assert (
        parse_customer_turn(
            "Cancel kardo order",
            reason_code="CUSTOMER_NOT_REACHABLE",
            today_ist=date(2026, 12, 26),
            draft={"pending_confirmation": True},
        ).intent
        == "rto"
    )

    async def _run():
        today = date(2026, 12, 26)
        sandbox = MockTMSSandbox(today_ist=today)
        sandbox.seed_ndr(
            {
                "ndr_id": "NDRECHO1",
                "awb": "DLVREDESIGN81841",
                "brand": "Bewakoof",
                "reason_code": "CUSTOMER_NOT_REACHABLE",
                "cod_amount": 799,
                "customer": {"name": "Aarav Verma", "phone": "9810011223", "preferred_language": "hinglish"},
                "address": {"line1": "24 Indiranagar", "city": "Bengaluru", "pincode": "560038"},
                "items": [{"sku": "BWK1", "name": "Graphic Tee", "qty": 1}],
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
                start = await client.post("/api/eval/conversations", json={"awb": "DLVREDESIGN81841", "tms_api_key": "k"})
                assert start.status_code == 200
                cid = start.json()["conversation_id"]

                # Step 1: customer chooses Monday evening slot -> triggers pending_confirmation prompt
                turn1 = await client.post(
                    f"/api/eval/conversations/{cid}/messages",
                    json={"text": "2026-12-28 shaam 5pm"},
                )
                assert turn1.status_code == 200
                bot1 = " ".join(m["text"] for m in turn1.json()["messages"])
                assert "confirm" in bot1.lower() or "haan sahi hai" in bot1.lower()

                # Step 2: customer echoes literal "(Haan sahi hai likhein)" -> must resolve & not loop
                turn2 = await client.post(
                    f"/api/eval/conversations/{cid}/messages",
                    json={"text": "Haan sahi hai likhein"},
                )
                assert turn2.status_code == 200
                bot2 = " ".join(m["text"] for m in turn2.json()["messages"])
                assert "Please confirm karein" not in bot2
                conv_detail = (await client.get(f"/api/conversations/{cid}")).json()["conversation"]
                assert conv_detail["status"] == "resolved"
                assert conv_detail["outcome_action"] == "reattempt"
                assert sandbox.ndrs["NDRECHO1"]["status"] == "closed"
        finally:
            await mock_http.aclose()

    asyncio.run(_run())


def test_storefront_catalog_individual_order_ownership_and_same_name_isolation():
    async def _run():
        settings = Settings(database_path=":memory:", llm_provider="none", enable_background_poller=False)
        app = create_app(settings=settings)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
            # Sign up first shopper named Priya Sharma
            r_s1 = await client.post(
                "/api/auth/signup",
                json={
                    "full_name": "Priya Sharma",
                    "email": "priya1@example.com",
                    "hub": "Bengaluru",
                    "role": "Customer",
                    "password": "Password@123",
                },
            )
            assert r_s1.status_code in (200, 201)

            # Catalog lists D2C products across brands
            r_cat = await client.get("/api/customer/catalog")
            assert r_cat.status_code == 200
            cat = r_cat.json()
            assert len(cat["products"]) >= 8
            assert "Wakefit" in {p["brand"] for p in cat["products"]}

            # Place a Wakefit COD order as Priya #1
            r_bad_pin = await client.post(
                "/api/customer/shop/orders",
                json={
                    "product_id": "PROD-WKF-PILLOW",
                    "quantity": 1,
                    "payment_mode": "COD",
                    "address_line1": "22 HSR Sector 2",
                    "landmark": "Near BDA Complex",
                    "pincode": "12345",
                },
            )
            assert r_bad_pin.status_code in (400, 422)

            r_order_cod = await client.post(
                "/api/customer/shop/orders",
                json={
                    "product_id": "PROD-WKF-PILLOW",
                    "quantity": 1,
                    "payment_mode": "COD",
                    "address_line1": "22 HSR Sector 2, Bengaluru",
                    "landmark": "Near BDA Complex",
                    "pincode": "560038",
                    "delivery_slot": "morning",
                    "language": "en",
                },
            )
            assert r_order_cod.status_code == 201
            order_cod = r_order_cod.json()["order"]
            assert order_cod["awb"].startswith("DLVSHOP")
            assert order_cod["brand"] == "Wakefit"
            assert not order_cod["is_paid"]
            # Customer DTO must never leak internal ops jargon or raw PII ops keys
            assert "rto_confirmed" not in str(order_cod)
            assert "tms_api_key" not in order_cod

            # Place a Prepaid boAt order too
            r_order_paid = await client.post(
                "/api/customer/shop/orders",
                json={
                    "product_id": "PROD-BOAT-141",
                    "quantity": 1,
                    "payment_mode": "PREPAID",
                    "address_line1": "22 HSR Sector 2, Bengaluru",
                    "landmark": "Near BDA Complex",
                    "pincode": "560038",
                    "delivery_slot": "evening",
                    "language": "hinglish",
                },
            )
            assert r_order_paid.status_code == 201
            assert r_order_paid.json()["order"]["is_paid"] is True

            # Priya #1 sees only her 2 orders
            list1 = (await client.get("/api/customer/orders")).json()["orders"]
            assert {o["id"] for o in list1} == {order_cod["id"], r_order_paid.json()["order"]["id"]}

            # Sign out and sign up a SECOND customer with the EXACT SAME NAME ("Priya Sharma")
            await client.post("/api/auth/logout")
            r_s2 = await client.post(
                "/api/auth/signup",
                json={
                    "full_name": "Priya Sharma",
                    "email": "priya2@example.com",
                    "hub": "Bengaluru",
                    "role": "Customer",
                    "password": "Password@123",
                },
            )
            assert r_s2.status_code in (200, 201)

            # Same name MUST NOT leak Customer #1's placed orders
            list2 = (await client.get("/api/customer/orders")).json()["orders"]
            assert list2 == []

            # Trying to claim Customer #1's AWB must fail with 403
            r_claim = await client.post("/api/customer/orders/track", json={"awb": order_cod["awb"]})
            assert r_claim.status_code == 403

            # Trying to fetch Customer #1's order directly or reply to it must return 403
            assert (await client.get(f"/api/customer/orders/{order_cod['id']}")).status_code == 403
            assert (
                await client.post(
                    f"/api/customer/orders/{order_cod['id']}/messages",
                    json={"text": "Deliver to me"},
                )
            ).status_code == 403

    asyncio.run(_run())


def test_brand_partner_entity_isolation_and_pii_masking():
    async def _run():
        today = date(2026, 12, 26)
        sandbox = MockTMSSandbox(today_ist=today)
        sandbox.seed_ndr(
            {
                "ndr_id": "NDR_BOAT_1",
                "awb": "DLVBOAT991",
                "brand": "boAt",
                "reason_code": "CUSTOMER_NOT_REACHABLE",
                "cod_amount": 1299,
                "customer": {"name": "Rohan Kumar", "phone": "9811199222", "preferred_language": "en"},
                "address": {"line1": "Flat 7B Palm Meadows Whitefield", "city": "Bengaluru", "pincode": "560066"},
                "items": [{"sku": "BOAT141", "name": "boAt Airdopes 141", "qty": 1}],
            }
        )
        sandbox.seed_ndr(
            {
                "ndr_id": "NDR_WKF_1",
                "awb": "DLVWAKE992",
                "brand": "Wakefit",
                "reason_code": "ADDRESS_ISSUE",
                "cod_amount": 1499,
                "customer": {"name": "Sneha Gupta", "phone": "9922233444", "preferred_language": "hi"},
                "address": {"line1": "House 92 Golf Course Road", "city": "Gurugram", "pincode": "122002"},
                "items": [{"sku": "WKF1", "name": "Memory Foam Pillow", "qty": 1}],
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
                c_boat = (
                    await client.post("/api/eval/conversations", json={"awb": "DLVBOAT991", "tms_api_key": "k"})
                ).json()["conversation_id"]
                c_wake = (
                    await client.post("/api/eval/conversations", json={"awb": "DLVWAKE992", "tms_api_key": "k"})
                ).json()["conversation_id"]

                # Sign in as Neha Kapoor (boAt Brand Partner)
                r_brand = await client.post("/api/auth/demo", json={"email": "neha@boat.dellivery.in"})
                assert r_brand.status_code == 200
                user = r_brand.json()["user"]
                assert user["role_key"] == "brand"
                assert user["entity_brand"] == "boAt"

                # Metrics scoped strictly to boAt
                m = (await client.get("/api/metrics")).json()
                assert list((m.get("by_brand") or {}).keys()) == ["boAt"]
                assert m["contacted"] == 1

                # Brands list & update scoped strictly to boAt
                brands = (await client.get("/api/brands")).json()["brands"]
                assert [b["brand"] for b in brands] == ["boAt"]
                update_body = {
                    "tone": "youthful",
                    "allowed_actions": ["reattempt", "address_update", "prepaid"],
                    "languages": ["en", "hinglish", "hi", "ta"],
                    "voice_fallback_enabled": True,
                    "max_reattempt_days": 3,
                    "ops_escalation_note": "Updated by boAt partner",
                }
                r_ok = await client.put("/api/brands/boAt", json=update_body)
                assert r_ok.status_code == 200
                r_cross = await client.put("/api/brands/Wakefit", json=update_body)
                assert r_cross.status_code == 403

                # Conversations return ONLY boAt orders with masked PII (no raw street/phone/full name)
                convs = (await client.get("/api/conversations")).json()["conversations"]
                assert [c["id"] for c in convs] == [c_boat]
                masked = convs[0]
                assert "Palm Meadows" not in str(masked)
                assert "9811199222" not in str(masked)
                assert "customer_phone" not in masked

                # Cross-brand shipment detail is rejected
                assert (await client.get(f"/api/conversations/{c_wake}")).status_code == 403

                # Ops/infrastructure controls remain forbidden for a Brand Partner
                assert (await client.post("/api/tms/poll")).status_code == 403
                assert (await client.get("/api/eval/summary")).status_code == 403
                assert (await client.post("/api/ai/config", json={"api_key": "x"})).status_code == 403
        finally:
            await mock_http.aclose()

    asyncio.run(_run())


def test_catalog_product_images_and_brand_logo_assets():
    async def _run():
        settings = Settings(database_path=":memory:", llm_provider="none", enable_background_poller=False)
        app = create_app(settings=settings)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
            r_login = await client.post("/api/auth/demo", json={"email": "ananya@customer.dellivery.in"})
            assert r_login.status_code == 200

            r_cat = await client.get("/api/customer/catalog")
            assert r_cat.status_code == 200
            products = r_cat.json()["products"]
            assert len(products) >= 18
            seen_urls: set[str] = set()
            for prod in products:
                assert str(prod.get("image_url") or "").startswith("/static/images/prod-")
                assert isinstance(prod.get("discount_pct"), int)
                assert prod["discount_pct"] > 0
                seen_urls.add(prod["image_url"])

            assert len(seen_urls) == len(products), f"Expected unique image per product, got {seen_urls}"

            for asset_path in ["/static/images/dellivery-logo.jpg", *sorted(seen_urls)]:
                r_img = await client.get(asset_path)
                assert r_img.status_code == 200, f"Missing static asset {asset_path}"
                assert len(r_img.content) > 5000

    asyncio.run(_run())


def test_database_reset_authorization_and_clean_state():
    async def _run():
        settings = Settings(database_path=":memory:", llm_provider="none", enable_background_poller=False)
        app = create_app(settings=settings)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
            # Create a temporary customer account and place an order
            r_cust = await client.post(
                "/api/auth/signup",
                json={
                    "full_name": "Temp Shopper",
                    "email": "temp.reset@example.com",
                    "hub": "Bengaluru",
                    "role": "Customer",
                    "password": "Password@123",
                },
            )
            assert r_cust.status_code in (200, 201)
            await client.post(
                "/api/customer/shop/orders",
                json={
                    "product_id": "PROD-ME-VITC",
                    "quantity": 1,
                    "payment_mode": "COD",
                    "address_line1": "10 Church St Bengaluru",
                    "landmark": "Near Metro",
                    "pincode": "560038",
                },
            )
            assert len((await client.get("/api/customer/orders")).json()["orders"]) == 1

            # Customer, Brand Partner, and Ops Specialist must NOT reset DB
            assert (await client.post("/api/admin/reset-db", json={})).status_code == 403
            await client.post("/api/auth/demo", json={"email": "neha@boat.dellivery.in"})
            assert (await client.post("/api/admin/reset-db", json={})).status_code == 403
            await client.post("/api/auth/demo", json={"email": "karan@dellivery.in"})
            assert (await client.post("/api/admin/reset-db", json={})).status_code == 403

            # NDR Desk Lead CAN modify a brand rule, then reset DB cleanly without losing their session
            await client.post("/api/auth/demo", json={"email": "fatima@dellivery.in"})
            await client.put(
                "/api/brands/boAt",
                json={
                    "tone": "formal",
                    "allowed_actions": ["reattempt"],
                    "languages": ["en"],
                    "voice_fallback_enabled": False,
                    "max_reattempt_days": 2,
                    "ops_escalation_note": "Temp override",
                },
            )
            assert (await client.get("/api/conversations")).json()["conversations"] != []

            r_reset = await client.post(
                "/api/admin/reset-db",
                json={"seed_pilot": False, "reset_brands": True, "preserve_demo_users": True},
            )
            assert r_reset.status_code == 200
            body = r_reset.json()
            assert body["ok"] is True
            assert body["total"] == 0
            assert body["cleared"]["conversations"] >= 1
            assert body["cleared"]["users_removed"] >= 1

            # Session stays active, queue is empty, and brand config restored to default
            assert (await client.get("/api/auth/me")).json()["authenticated"] is True
            assert (await client.get("/api/conversations")).json()["conversations"] == []
            boat_cfg = next(b for b in (await client.get("/api/brands")).json()["brands"] if b["brand"] == "boAt")
            assert boat_cfg["tone"] == "youthful"

            # Temporary user email was wiped cleanly while demo users remain usable
            r_old_login = await client.post(
                "/api/auth/login", json={"email": "temp.reset@example.com", "password": "Password@123"}
            )
            assert r_old_login.status_code == 401

            # Lead can also reset + immediately seed pilot deliveries
            await client.post("/api/auth/demo", json={"email": "ritu@dellivery.in"})
            r_reseed = await client.post(
                "/api/admin/reset-db",
                json={"seed_pilot": True, "seed_limit": 6},
            )
            assert r_reseed.status_code == 200
            assert r_reseed.json()["total"] == 6

    asyncio.run(_run())


def test_delete_account_revokes_session_cleans_data_and_blocks_relogin():
    async def _run():
        settings = Settings(database_path=":memory:", llm_provider="none", enable_background_poller=False)
        app = create_app(settings=settings)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
            # Unauthenticated delete fails with 401
            r_unauth = await client.delete("/api/auth/account")
            assert r_unauth.status_code == 401

            # Customer signs up and places a personal storefront order
            r_signup = await client.post(
                "/api/auth/signup",
                json={
                    "full_name": "Meera Kapoor",
                    "email": "meera.del@example.com",
                    "hub": "Mumbai",
                    "role": "Customer",
                    "password": "Password@123",
                },
            )
            assert r_signup.status_code == 201
            r_order = await client.post(
                "/api/customer/shop/orders",
                json={
                    "product_id": "PROD-SUGAR-LIP",
                    "quantity": 1,
                    "payment_mode": "COD",
                    "address_line1": "15 Bandra West Mumbai",
                    "landmark": "Near Pali Hill",
                    "pincode": "400050",
                },
            )
            assert r_order.status_code == 201

            # Wrong optional password rejects deletion cleanly
            r_wrong_pw = await client.request(
                "DELETE",
                "/api/auth/account",
                json={"password": "WrongPassword!"},
            )
            assert r_wrong_pw.status_code == 403
            assert (await client.get("/api/auth/me")).json()["authenticated"] is True

            # Deleting with valid password revokes session, cleans personal storefront order, and blocks relogin
            r_del = await client.request(
                "DELETE",
                "/api/auth/account",
                json={"password": "Password@123"},
            )
            assert r_del.status_code == 200
            del_body = r_del.json()
            assert del_body["ok"] is True
            assert del_body["cleared"]["users_deleted"] == 1
            assert del_body["cleared"]["shop_orders_deleted"] == 1
            assert (await client.get("/api/auth/me")).json()["authenticated"] is False

            r_login_after = await client.post(
                "/api/auth/login",
                json={"email": "meera.del@example.com", "password": "Password@123"},
            )
            assert r_login_after.status_code == 401

            # Same name signing up fresh sees 0 residual storefront orders
            await client.post(
                "/api/auth/signup",
                json={
                    "full_name": "Meera Kapoor",
                    "email": "meera.new@example.com",
                    "hub": "Mumbai",
                    "role": "Customer",
                    "password": "Password@123",
                },
            )
            assert (await client.get("/api/customer/orders")).json()["orders"] == []

            # Partner/Ops account deletion also works cleanly with empty body
            await client.post(
                "/api/auth/signup",
                json={
                    "full_name": "Temp Partner",
                    "email": "partner.del@example.com",
                    "hub": "Wakefit",
                    "role": "Brand Partner",
                    "password": "Password@123",
                },
            )
            r_del_partner = await client.delete("/api/auth/account")
            assert r_del_partner.status_code == 200
            assert r_del_partner.json()["ok"] is True
            assert (await client.get("/api/auth/me")).json()["authenticated"] is False

    asyncio.run(_run())


def test_hidden_multilingual_turns_landmark_completion_and_poller_realtime():
    async def _run():
        today = date(2026, 12, 21)  # Monday
        from app.nlu import parse_customer_turn
        from app.poller import NDRPoller

        # 1. Polite / variant STOP opt-out vs Tamil inflected slots & confirmations
        assert parse_customer_turn("Please stop", reason_code="CUSTOMER_NOT_REACHABLE", today_ist=today).intent == "opt_out"
        assert parse_customer_turn("Stop contacting me", reason_code="CUSTOMER_NOT_REACHABLE", today_ist=today).intent == "opt_out"

        ta_aft = parse_customer_turn("நாளை மதியத்தில் அனுப்புங்கள்", reason_code="CUSTOMER_NOT_REACHABLE", today_ist=today)
        assert ta_aft.intent == "reattempt"
        assert ta_aft.day_offset == 1
        assert ta_aft.slot == "afternoon"

        ta_conf = parse_customer_turn("ஆமாம், நன்றி", reason_code="CUSTOMER_NOT_REACHABLE", today_ist=today, draft={"pending_confirmation": {"action": "reattempt"}})
        assert ta_conf.intent == "confirm"

        en_conf = parse_customer_turn("That works, thank you!", reason_code="CUSTOMER_NOT_REACHABLE", today_ist=today, draft={"pending_confirmation": {"action": "reattempt"}})
        assert en_conf.intent == "confirm"

        # 2. Multi-turn standalone landmark completion & deliberate second reschedule update
        sandbox = MockTMSSandbox(today_ist=today)
        sandbox.seed_ndr(
            {
                "ndr_id": "NDR_MT_1",
                "awb": "DLVMT001",
                "brand": "Wakefit",
                "reason_code": "ADDRESS_ISSUE",
                "cod_amount": 999,
                "customer": {"name": "Aarav Verma", "phone": "9810011223", "preferred_language": "en"},
                "address": {"line1": "Old Rd", "city": "Bengaluru", "pincode": "560001"},
            }
        )
        sandbox.seed_ndr(
            {
                "ndr_id": "NDR_RT_2",
                "awb": "DLVRT002",
                "brand": "boAt",
                "reason_code": "CUSTOMER_NOT_REACHABLE",
                "cod_amount": 799,
                "customer": {"name": "Divya Nair", "phone": "9820011223", "preferred_language": "hi"},
                "address": {"line1": "22 MG Road", "city": "Delhi", "pincode": "110001"},
            }
        )
        mock_http = httpx.AsyncClient(transport=httpx.MockTransport(sandbox.handler), base_url="http://mock-tms.local")
        tms = TMSClient("http://mock-tms.local", rate_limiter=PerKeyRateLimiter(max_rpm=0), max_retries=4, base_backoff=0.005, http_client=mock_http)
        settings = Settings(
            tms_base_url="http://mock-tms.local",
            database_path=":memory:",
            llm_provider="none",
            enable_eval_hooks=True,
            enable_background_poller=False,
            reminder_delay_seconds=60,
            voice_fallback_delay_seconds=60,
        )
        app = create_app(settings=settings, tms_client=tms, today_fn=lambda: today)

        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
                c1 = (await client.post("/api/eval/conversations", json={"awb": "DLVMT001", "tms_api_key": "k"})).json()["conversation_id"]
                # Turn 1: line1 + pincode without landmark
                r1 = (await client.post(f"/api/eval/conversations/{c1}/messages", json={"text": "House 42, Indiranagar 12th Main, 560038"})).json()
                assert "landmark" in r1["messages"][0]["text"].lower()
                # Turn 2: standalone "Opposite Metro Station"
                r2 = (await client.post(f"/api/eval/conversations/{c1}/messages", json={"text": "Opposite Metro Station"})).json()
                assert "Metro Station" in r2["messages"][0]["text"]
                # Turn 3: confirm
                r3 = (await client.post(f"/api/eval/conversations/{c1}/messages", json={"text": "Sounds good"})).json()
                assert "560038" in r3["messages"][0]["text"]
                assert sandbox.shipments["DLVMT001"]["address"]["landmark"] == "Metro Station"
                assert sandbox.shipments["DLVMT001"]["address"]["pincode"] == "560038"

                # Deliberate second reschedule override from Customer Portal updates TMS cleanly with distinct date/slot
                c2 = (await client.post("/api/eval/conversations", json={"awb": "DLVRT002", "tms_api_key": "k"})).json()["conversation_id"]
                await client.post("/api/auth/demo", json={"email": "fatima@dellivery.in"})
                r_first = await client.post(f"/api/conversations/{c2}/ops-action", json={"action": "reattempt", "date": "2026-12-22", "slot": "morning"})
                assert r_first.status_code == 200
                assert sandbox.shipments["DLVRT002"]["next_attempt"] == {"date": "2026-12-22", "slot": "morning"}

                r_second = await client.post(f"/api/conversations/{c2}/ops-action", json={"action": "reattempt", "date": "2026-12-23", "slot": "evening"})
                assert r_second.status_code == 200
                assert sandbox.shipments["DLVRT002"]["next_attempt"] == {"date": "2026-12-23", "slot": "evening"}

                # Poller reminder + voice fallback broadcasts realtime SSE events
                ctx = app.state.ctx
                events_seen: list[tuple[str, dict]] = []
                poller = NDRPoller(
                    db=ctx["db"],
                    settings=settings,
                    tms_client=ctx["tms_client"],
                    orchestrator=ctx["orchestrator"],
                    on_event=lambda etype, payload: events_seen.append((etype, payload)),
                )
                c3_resp = await client.post("/api/webhooks/tms", json={"event": "ndr.created", "ndr": {
                    "ndr_id": "NDR_WH_1",
                    "awb": "DLVWH001",
                    "brand": "Snitch",
                    "reason_code": "CUSTOMER_NOT_REACHABLE",
                    "customer": {"name": "Kabir", "phone": "9811122233", "preferred_language": "en"},
                    "address": {"line1": "11 Linking Rd", "city": "Mumbai", "pincode": "400050"},
                }})
                assert c3_resp.status_code == 200 and c3_resp.json()["accepted"] is True
                from datetime import datetime, timedelta, timezone
                s_rem = poller.sweep_due_reminders(now=datetime.now(timezone.utc) + timedelta(minutes=2))
                assert s_rem["reminders_sent"] == 1
                assert any(p.get("action") == "auto_reminder" for _, p in events_seen)
        finally:
            await mock_http.aclose()

    asyncio.run(_run())
