"""Tests for the standalone customer-only portal: strict isolation, DTO minimization, and customer actions."""

from __future__ import annotations

import asyncio
from datetime import date

import httpx

from app.config import Settings
from app.eval_harness import MockTMSSandbox
from app.main import create_app
from app.tms_client import PerKeyRateLimiter, TMSClient

FORBIDDEN_OPS_FIELDS = {
    "cost_inr",
    "llm_tokens_in",
    "llm_tokens_out",
    "tms_api_key",
    "has_tms_api_key",
    "tms_base_url",
    "courier_remark",
    "handed_to_ops",
    "human_takeover",
    "draft",
    "reason_code",
    "outcome_payload",
    "customer_phone",
    "customer_phone_masked",
}


def test_customer_portal_isolation_and_data_minimization():
    async def _run():
        today = date(2026, 12, 26)  # Saturday
        sandbox = MockTMSSandbox(today_ist=today)
        sandbox.seed_ndr(
            {
                "ndr_id": "NDRCUST1",
                "awb": "DLVANANYA1",
                "brand": "boAt",
                "reason_code": "CUSTOMER_NOT_REACHABLE",
                "cod_amount": 799,
                "customer": {"name": "Ananya Nair", "phone": "9840011223", "preferred_language": "en"},
                "address": {"line1": "12 Indiranagar", "city": "Bengaluru", "pincode": "560038"},
                "items": [{"sku": "SKU1", "name": "Wireless Earbuds", "qty": 1}],
            }
        )
        sandbox.seed_ndr(
            {
                "ndr_id": "NDROTHER1",
                "awb": "DLVROHAN1",
                "brand": "Bewakoof",
                "reason_code": "ADDRESS_ISSUE",
                "cod_amount": 599,
                "customer": {"name": "Rohan Mehta", "phone": "9811122334", "preferred_language": "hinglish"},
                "address": {"line1": "88 MG Road", "city": "Pune", "pincode": "411001"},
                "items": [{"sku": "SKU2", "name": "Cotton Tee", "qty": 1}],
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
                # Portal HTML routes serve cleanly
                r_page = await client.get("/customer")
                assert r_page.status_code == 200
                assert "My Deliveries" in r_page.text

                # Unauthenticated customer order listing is rejected
                assert (await client.get("/api/customer/orders")).status_code == 401

                # Seed two different shoppers' conversations
                c_ananya = (
                    await client.post("/api/eval/conversations", json={"awb": "DLVANANYA1", "tms_api_key": "k"})
                ).json()["conversation_id"]
                c_rohan = (
                    await client.post("/api/eval/conversations", json={"awb": "DLVROHAN1", "tms_api_key": "k"})
                ).json()["conversation_id"]

                # Sign in as Ananya Nair (customer)
                r_demo = await client.post("/api/auth/demo", json={"email": "ananya@customer.dellivery.in"})
                assert r_demo.status_code == 200
                assert r_demo.json()["user"]["portal_path"] == "/customer"

                # Ops workspace endpoints must return 403 for a logged-in customer session
                assert (await client.get("/api/metrics")).status_code == 403
                assert (await client.get("/api/conversations")).status_code == 403
                assert (await client.get(f"/api/conversations/{c_rohan}")).status_code == 403

                # Ananya ONLY sees Ananya's parcel (zero Rohan orders)
                r_list = await client.get("/api/customer/orders")
                assert r_list.status_code == 200
                orders = r_list.json()["orders"]
                assert [o["awb"] for o in orders] == ["DLVANANYA1"]
                dto = orders[0]
                assert FORBIDDEN_OPS_FIELDS.isdisjoint(dto.keys())
                assert all("NDR" not in step and "RTO" not in step for step in dto["progress_steps"])

                # Cross-customer order detail access is forbidden
                assert (await client.get(f"/api/customer/orders/{c_rohan}")).status_code == 403

                # Newly signed-up customer with no matching orders sees empty list (never stranger fallback)
                priya_client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver")
                try:
                    r_su = await priya_client.post(
                        "/api/auth/signup",
                        json={
                            "full_name": "Priya Sharma",
                            "email": "priya@customer.example",
                            "password": "Password@123",
                            "role": "Customer",
                            "hub": "Mumbai",
                        },
                    )
                    assert r_su.status_code == 201
                    assert r_su.json()["user"]["portal_path"] == "/customer"
                    r_empty = await priya_client.get("/api/customer/orders")
                    assert r_empty.status_code == 200
                    assert r_empty.json()["orders"] == []

                    # Claiming a parcel by exact Waybill links it cleanly
                    r_track = await priya_client.post("/api/customer/orders/track", json={"awb": "DLVROHAN1"})
                    assert r_track.status_code == 200
                    assert r_track.json()["order"]["awb"] == "DLVROHAN1"
                finally:
                    await priya_client.aclose()

                assert c_ananya == dto["id"]
        finally:
            await mock_http.aclose()

    asyncio.run(_run())


def test_customer_portal_actions_working_dates_pincode_upi_and_cancel():
    async def _run():
        saturday = date(2026, 12, 26)
        sandbox = MockTMSSandbox(today_ist=saturday)
        sandbox.seed_ndr(
            {
                "ndr_id": "NDRACT1",
                "awb": "DLVACT01",
                "brand": "boAt",
                "reason_code": "COD_NOT_READY",
                "cod_amount": 999,
                "customer": {"name": "Ananya Nair", "phone": "9840011223", "preferred_language": "en"},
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
        app = create_app(settings=settings, tms_client=tms, today_fn=lambda: saturday)
        realtime_q = app.state.ctx["realtime"].subscribe()

        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
                cid = (
                    await client.post("/api/eval/conversations", json={"awb": "DLVACT01", "tms_api_key": "k"})
                ).json()["conversation_id"]
                _ = realtime_q.get_nowait()

                await client.post("/api/auth/demo", json={"email": "ananya@customer.dellivery.in"})

                # Working dates list excludes Sunday (2026-12-27)
                r_detail = await client.get(f"/api/customer/orders/{cid}")
                assert r_detail.status_code == 200
                dates = [d["date"] for d in r_detail.json()["order"]["working_dates"]]
                assert "2026-12-27" not in dates
                assert dates[0] == "2026-12-28"

                # Reschedule to Monday afternoon
                r_resched = await client.post(
                    f"/api/customer/orders/{cid}/reschedule",
                    json={"date": "2026-12-28", "slot": "afternoon"},
                )
                assert r_resched.status_code == 200
                assert r_resched.json()["order"]["status_key"] == "scheduled"
                assert "Mon, 28 Dec" in (r_resched.json()["order"]["scheduled_summary"] or "")
                assert not realtime_q.empty()
                _ = realtime_q.get_nowait()

                # Address update blocks unserviceable pincode 999999 cleanly
                r_bad_pin = await client.post(
                    f"/api/customer/orders/{cid}/address",
                    json={"address_line1": "Flat 4B, Koramangala", "landmark": "Sony Signal", "pincode": "999999"},
                )
                assert r_bad_pin.status_code == 422

                r_good_pin = await client.post(
                    f"/api/customer/orders/{cid}/address",
                    json={"address_line1": "Flat 4B, Koramangala", "landmark": "Sony Signal", "pincode": "560034"},
                )
                assert r_good_pin.status_code == 200
                assert r_good_pin.json()["order"]["pincode"] == "560034"
                _ = realtime_q.get_nowait()

                # UPI link + real interactive complete-payment + /pay/{awb} hosted page
                r_upi = await client.post(f"/api/customer/orders/{cid}/pay-upi")
                assert r_upi.status_code == 200
                assert r_upi.json()["order"]["checkout_url"] == "/pay/DLVACT01"
                _ = realtime_q.get_nowait()

                r_pay_page = await client.get("/pay/DLVACT01")
                assert r_pay_page.status_code == 200
                assert "Complete Payment" in r_pay_page.text

                r_bad_vpa = await client.post(
                    f"/api/customer/orders/{cid}/complete-payment",
                    json={"app": "gpay", "vpa": "not-a-vpa"},
                )
                assert r_bad_vpa.status_code == 422

                r_paid = await client.post(
                    f"/api/customer/orders/{cid}/complete-payment",
                    json={"app": "gpay", "vpa": "ananya@okhdfcbank"},
                )
                assert r_paid.status_code == 200
                assert r_paid.json()["order"]["is_paid"] is True
                assert r_paid.json()["order"]["amount_due_inr"] == 0.0
                assert r_paid.json()["txn_id"].startswith("TXN")
                assert r_paid.json()["order"]["payment_receipt"]["txn_id"] == r_paid.json()["txn_id"]
                _ = realtime_q.get_nowait()

                # Delivery instructions + hub pickup + language preference persistence
                r_prefs = await client.post(
                    f"/api/customer/orders/{cid}/preferences",
                    json={
                        "leave_at_gate": True,
                        "call_before_arrival": True,
                        "no_doorbell": True,
                        "safe_drop_otp": True,
                        "drop_mode": "hub_pickup",
                        "pickup_point": "Bengaluru Metro Smart Locker",
                        "alternate_contact": "Priya (Sister)",
                        "delivery_note": "Hand over to security guard at Gate 2",
                    },
                )
                assert r_prefs.status_code == 200
                dto_prefs = r_prefs.json()["order"]
                assert len(dto_prefs["safe_drop_pin"]) == 4
                assert dto_prefs["courier_partner"]["name"]
                assert len(dto_prefs["pickup_hubs"]) >= 2
                assert dto_prefs["preferences"]["leave_at_gate"] is True
                assert dto_prefs["preferences"]["safe_drop_otp"] is True
                assert dto_prefs["preferences"]["drop_mode"] == "hub_pickup"
                assert "Locker" in dto_prefs["preferences"]["pickup_point"]
                assert "Priya" in dto_prefs["preferences"]["alternate_contact"]
                assert "Gate 2" in dto_prefs["preferences"]["delivery_note"]
                _ = realtime_q.get_nowait()

                # Rating feedback & callback request persist cleanly
                r_fb = await client.post(
                    f"/api/customer/orders/{cid}/feedback",
                    json={"rating": 5, "tag": "Quick Reschedule", "comment": "Super fast!"},
                )
                assert r_fb.status_code == 200
                assert r_fb.json()["order"]["customer_feedback"]["rating"] == 5
                _ = realtime_q.get_nowait()

                r_cb = await client.post(
                    f"/api/customer/orders/{cid}/callback",
                    json={"reason": "Gate code confirmation"},
                )
                assert r_cb.status_code == 200
                assert r_cb.json()["order"]["callback_requested"] is True
                _ = realtime_q.get_nowait()

                r_lang = await client.post(
                    f"/api/customer/orders/{cid}/language",
                    json={"language": "hinglish"},
                )
                assert r_lang.status_code == 200
                assert r_lang.json()["order"]["language"] == "hinglish"
                _ = realtime_q.get_nowait()

                # Paid UPI TXN receipt persists even after a follow-up slot reschedule
                r_rebook = await client.post(
                    f"/api/customer/orders/{cid}/reschedule",
                    json={"date": "2026-12-29", "slot": "evening"},
                )
                assert r_rebook.status_code == 200
                assert r_rebook.json()["order"]["payment_receipt"]["txn_id"] == r_paid.json()["txn_id"]
                _ = realtime_q.get_nowait()

                r_call = await client.post(f"/api/customer/orders/{cid}/call-me")
                assert r_call.status_code == 200
                assert r_call.json()["audio_url"].startswith(f"/api/voice/audio/{cid}")
                _ = realtime_q.get_nowait()

                r_msg = await client.post(
                    f"/api/customer/orders/{cid}/messages",
                    json={"text": "Deliver tomorrow morning please"},
                )
                assert r_msg.status_code == 200
                assert len(r_msg.json()["order"]["messages"]) >= 2
                _ = realtime_q.get_nowait()

                r_cancel = await client.post(f"/api/customer/orders/{cid}/cancel")
                assert r_cancel.status_code == 200
                assert r_cancel.json()["order"]["status_key"] == "returned"
                _ = realtime_q.get_nowait()

                r_resume = await client.post(f"/api/customer/orders/{cid}/resume")
                assert r_resume.status_code == 200
                assert r_resume.json()["order"]["status_key"] == "action_needed"
                assert r_resume.json()["order"]["opted_out"] is False
                _ = realtime_q.get_nowait()
        finally:
            app.state.ctx["realtime"].unsubscribe(realtime_q)
            await mock_http.aclose()

    asyncio.run(_run())


def test_customer_saved_addresses_cart_order_issue_report_and_alerts():
    async def _run():
        sandbox = MockTMSSandbox()
        mock_http = httpx.AsyncClient(transport=httpx.MockTransport(sandbox.handler), base_url="http://mock-tms.local")
        tms = TMSClient("http://mock-tms.local", rate_limiter=PerKeyRateLimiter(max_rpm=0), http_client=mock_http)
        settings = Settings(
            tms_base_url="http://mock-tms.local",
            database_path=":memory:",
            llm_provider="none",
            enable_background_poller=False,
        )
        app = create_app(settings=settings, tms_client=tms)
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
                r_su = await client.post(
                    "/api/auth/signup",
                    json={
                        "full_name": "Kavya Menon",
                        "email": "kavya.bag@example.com",
                        "hub": "Bengaluru",
                        "role": "Customer",
                        "password": "Password@123",
                    },
                )
                assert r_su.status_code == 201
                assert (await client.get("/api/customer/addresses")).json()["addresses"] == []

                # Invalid PIN rejects cleanly
                r_bad_pin = await client.post(
                    "/api/customer/addresses",
                    json={"label": "Home", "address_line1": "100 Feet Road Indiranagar", "pincode": "999999"},
                )
                assert r_bad_pin.status_code == 422

                # Save two addresses and manage default / delete
                r_a1 = await client.post(
                    "/api/customer/addresses",
                    json={
                        "label": "Home",
                        "address_line1": "44 Church Street Bengaluru",
                        "landmark": "Near Metro",
                        "pincode": "560001",
                        "make_default": True,
                    },
                )
                assert r_a1.status_code == 201
                a1_id = r_a1.json()["address"]["id"]
                r_a2 = await client.post(
                    "/api/customer/addresses",
                    json={
                        "label": "Work",
                        "address_line1": "21 Residency Rd Bengaluru",
                        "landmark": "Opposite Mall",
                        "pincode": "560025",
                        "make_default": False,
                    },
                )
                assert r_a2.status_code == 201
                a2_id = r_a2.json()["address"]["id"]

                r_def = await client.post(f"/api/customer/addresses/{a2_id}/default")
                assert r_def.status_code == 200
                assert next(a for a in r_def.json()["addresses"] if a["id"] == a2_id)["is_default"] is True

                # Place a multi-item Shopping Bag combined order across multiple brands
                r_bag = await client.post(
                    "/api/customer/shop/cart-order",
                    json={
                        "items": [
                            {"product_id": "PROD-BOAT-141", "quantity": 1},
                            {"product_id": "PROD-LENS-BLU", "quantity": 2},
                        ],
                        "payment_mode": "PREPAID",
                        "address_line1": "21 Residency Rd Bengaluru",
                        "landmark": "Opposite Mall",
                        "pincode": "560025",
                        "delivery_slot": "evening",
                        "language": "hinglish",
                        "save_address": False,
                    },
                )
                assert r_bag.status_code == 201
                bag_order = r_bag.json()["order"]
                assert FORBIDDEN_OPS_FIELDS.isdisjoint(bag_order.keys())
                assert len(bag_order["items"]) == 2
                assert bag_order["amount_inr"] == 1299 + (999 * 2)
                assert bag_order["is_paid"] is True
                assert bag_order["alerts_enabled"] is True
                assert bag_order["items"][0]["image_url"].startswith("/static/images/prod-")

                # Report a damaged box problem + verify M6 safe support reply & timeline
                r_issue = await client.post(
                    f"/api/customer/orders/{bag_order['id']}/report-issue",
                    json={"issue_type": "damaged_box", "note": "Corner seal torn on arrival"},
                )
                assert r_issue.status_code == 200
                issue_data = r_issue.json()
                assert issue_data["ticket_id"].startswith("HELP-")
                assert len(issue_data["order"]["issue_reports"]) == 1
                assert "refund" not in issue_data["order"]["messages"][-1]["text"].lower()

                # Pause alerts then turn alerts back on cleanly
                r_mute = await client.post(
                    f"/api/customer/orders/{bag_order['id']}/notifications",
                    json={"alerts_enabled": False},
                )
                assert r_mute.status_code == 200
                assert r_mute.json()["order"]["opted_out"] is True
                assert r_mute.json()["order"]["alerts_enabled"] is False

                r_unmute = await client.post(
                    f"/api/customer/orders/{bag_order['id']}/notifications",
                    json={"alerts_enabled": True},
                )
                assert r_unmute.status_code == 200
                assert r_unmute.json()["order"]["opted_out"] is False
                assert r_unmute.json()["order"]["alerts_enabled"] is True

                # Delete saved address
                r_del_a1 = await client.delete(f"/api/customer/addresses/{a1_id}")
                assert r_del_a1.status_code == 200
                assert all(a["id"] != a1_id for a in r_del_a1.json()["addresses"])
        finally:
            await mock_http.aclose()

    asyncio.run(_run())


def test_customer_wishlist_profile_and_scheduled_checkout():
    async def _run():
        today = date(2026, 12, 26)
        sandbox = MockTMSSandbox(today_ist=today)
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
                r_su = await client.post(
                    "/api/auth/signup",
                    json={
                        "full_name": "Kavya Menon",
                        "email": "kavya@customer.example",
                        "password": "Password@123",
                        "hub": "Bengaluru",
                        "role": "Customer",
                    },
                )
                assert r_su.status_code == 201

                # Wishlist toggle on & off + verify persistence
                r_cat = await client.get("/api/customer/catalog")
                assert r_cat.status_code == 200
                cat_data = r_cat.json()
                assert len(cat_data["working_dates"]) >= 3
                picked_date = cat_data["working_dates"][1]["date"]
                target_pid = next(p["id"] for p in cat_data["products"] if "kajal" in p["name"].lower())

                r_w1 = await client.post(f"/api/customer/wishlist/{target_pid}")
                assert r_w1.status_code == 200
                assert r_w1.json()["saved"] is True
                assert target_pid in r_w1.json()["product_ids"]

                r_w_list = await client.get("/api/customer/wishlist")
                assert r_w_list.status_code == 200
                assert [p["id"] for p in r_w_list.json()["products"]] == [target_pid]

                # Profile & alert switches update
                r_prof = await client.patch(
                    "/api/customer/profile",
                    json={
                        "full_name": "Kavya M.",
                        "hub": "Hyderabad",
                        "preferred_language": "hi",
                        "sms_alerts": True,
                        "call_before_delivery": False,
                        "leave_at_gate": True,
                    },
                )
                assert r_prof.status_code == 200
                prof_data = r_prof.json()
                assert prof_data["user"]["full_name"] == "Kavya M."
                assert prof_data["preferences"]["preferred_language"] == "hi"
                assert prof_data["preferences"]["leave_at_gate"] is True
                assert prof_data["preferences"]["call_before_delivery"] is False

                # Place order using chosen working date + note; default gate pref inherits cleanly
                r_ord = await client.post(
                    "/api/customer/shop/orders",
                    json={
                        "product_id": target_pid,
                        "quantity": 1,
                        "payment_mode": "COD",
                        "address_line1": "Flat 401, Banjara Greens",
                        "landmark": "Near Jubilee Checkpost",
                        "pincode": "500034",
                        "delivery_slot": "evening",
                        "delivery_date": picked_date,
                        "delivery_note": "Call security intercom 401",
                        "language": "hi",
                    },
                )
                assert r_ord.status_code == 201
                order_dto = r_ord.json()["order"]
                assert FORBIDDEN_OPS_FIELDS.isdisjoint(order_dto.keys())
                assert order_dto["preferences"]["leave_at_gate"] is True
                assert order_dto["preferences"]["call_before_arrival"] is False
                assert order_dto["preferences"]["delivery_note"] == "Call security intercom 401"
                assert "Evening" in (order_dto["scheduled_summary"] or "")

                # Remove wishlist item cleanly
                r_w2 = await client.post(f"/api/customer/wishlist/{target_pid}")
                assert r_w2.status_code == 200
                assert r_w2.json()["saved"] is False
                assert r_w2.json()["product_ids"] == []
        finally:
            await mock_http.aclose()

    asyncio.run(_run())


def test_customer_deliverable_location_and_pin_isolation():
    async def _run():
        today = date(2026, 12, 26)
        sandbox = MockTMSSandbox(today_ist=today)
        sandbox.seed_ndr(
            {
                "ndr_id": "NDRLOC1",
                "awb": "DLVLOC01",
                "brand": "boAt",
                "reason_code": "ADDRESS_ISSUE",
                "cod_amount": 899,
                "customer": {"name": "Ananya Nair", "phone": "9840011223", "preferred_language": "en"},
                "address": {"line1": "12 Indiranagar 100ft Rd", "city": "Bengaluru", "pincode": "560038"},
                "items": [{"sku": "SKU1", "name": "boAt Airdopes 141", "qty": 1}],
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
                cid = (await client.post("/api/eval/conversations", json={"awb": "DLVLOC01", "tms_api_key": "k"})).json()["conversation_id"]

                # Sign in as Ananya (owner of DLVLOC01)
                assert (await client.post("/api/auth/demo", json={"email": "ananya@customer.dellivery.in"})).status_code == 200
                orders_res = await client.get("/api/customer/orders")
                assert orders_res.status_code == 200
                order = next(o for o in orders_res.json()["orders"] if o["id"] == cid)
                assert FORBIDDEN_OPS_FIELDS.isdisjoint(order.keys())

                loc = order["location_info"]
                assert loc["serviceable"] is True
                assert "560038" in loc["zone_label"]
                assert loc["distance_km"] > 0
                assert loc["eta_minutes"] > 0
                assert loc["maps_url"].startswith("https://www.google.com/maps")
                assert loc["drop_spot"] == "Customer Doorstep"

                # Pin custom drop spot + landmark + GPS coordinates
                r_pin = await client.post(
                    f"/api/customer/orders/{cid}/location-pin",
                    json={
                        "drop_spot": "Main Security Gate",
                        "landmark": "Opposite Indiranagar Metro Pillar 42",
                        "latitude": 12.9784,
                        "longitude": 77.6408,
                    },
                )
                assert r_pin.status_code == 200
                pinned_order = r_pin.json()["order"]
                assert FORBIDDEN_OPS_FIELDS.isdisjoint(pinned_order.keys())
                pinned_loc = pinned_order["location_info"]
                assert pinned_loc["drop_spot"] == "Main Security Gate"
                assert pinned_loc["landmark"] == "Opposite Indiranagar Metro Pillar 42"
                assert pinned_loc["dest_coords"] == {"lat": 12.9784, "lng": 77.6408}
                assert "12.9784,77.6408" in pinned_loc["maps_url"]

                # Another shopper cannot pin Ananya's order
                r_other = await client.post(
                    "/api/auth/signup",
                    json={
                        "full_name": "Rohan Kapoor",
                        "email": "rohan.pin@example.com",
                        "hub": "Mumbai",
                        "role": "Customer",
                        "password": "Password@123",
                    },
                )
                assert r_other.status_code == 201
                r_forbid = await client.post(
                    f"/api/customer/orders/{cid}/location-pin",
                    json={"drop_spot": "Neighbour / Porch", "landmark": "Hack attempt"},
                )
                assert r_forbid.status_code == 403
        finally:
            await mock_http.aclose()

    asyncio.run(_run())
