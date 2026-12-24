"""M2 & M4 tests: TMS retries/backoff, 429 Retry-After, pagination, rate limiting, and lost-response idempotency."""

from __future__ import annotations

import asyncio
from datetime import date

import httpx

from app.db import Database
from app.eval_harness import MockTMSSandbox
from app.tms_client import PerKeyRateLimiter, TMSClient


def test_tms_pagination_fetches_all_pages():
    async def _run():
        sandbox = MockTMSSandbox(today_ist=date(2026, 12, 21))
        for i in range(115):
            sandbox.seed_ndr(
                {
                    "ndr_id": f"NDRP{i:03d}",
                    "awb": f"DLVPAGE{i:03d}",
                    "brand": "boAt",
                    "reason_code": "CUSTOMER_NOT_REACHABLE",
                    "address": {"line1": "Line 1", "city": "Delhi", "pincode": "110001"},
                }
            )
        async with httpx.AsyncClient(transport=httpx.MockTransport(sandbox.handler), base_url="http://mock") as hc:
            tms = TMSClient("http://mock", "key1", rate_limiter=PerKeyRateLimiter(max_rpm=0), http_client=hc)
            items = await tms.fetch_all_ndrs(per_page=50, api_key="key1")
            assert len(items) == 115
            pages_called = [r["query"]["page"] for r in sandbox.request_log if r["path"] == "/v1/ndr"]
            assert pages_called == ["1", "2", "3"]

    asyncio.run(_run())


def test_tms_retries_500_with_same_idempotency_key_no_double_reschedule():
    async def _run():
        db = Database(":memory:")
        sandbox = MockTMSSandbox(
            today_ist=date(2026, 12, 21),
            fail_500_schedule={"POST /v1/shipments/DLV500/reattempt": 2},
        )
        sandbox.seed_ndr(
            {
                "ndr_id": "NDR500",
                "awb": "DLV500",
                "brand": "Wakefit",
                "reason_code": "CUSTOMER_NOT_REACHABLE",
                "address": {"line1": "Line 1", "city": "Bengaluru", "pincode": "560001"},
            }
        )
        async with httpx.AsyncClient(transport=httpx.MockTransport(sandbox.handler), base_url="http://mock") as hc:
            tms = TMSClient(
                "http://mock",
                "k",
                db=db,
                rate_limiter=PerKeyRateLimiter(max_rpm=0),
                max_retries=5,
                base_backoff=0.005,
                http_client=hc,
            )
            res = await tms.schedule_reattempt(
                conversation_id="conv-500",
                awb="DLV500",
                date_str="2026-12-22",
                slot="morning",
                note="Retry test",
                idempotency_key="conv-500-reattempt",
            )
            assert res["status"] == "REATTEMPT_SCHEDULED"

            # Second duplicate write call must short-circuit via outbox without hitting TMS again
            calls_before = len(sandbox.request_log)
            res2 = await tms.schedule_reattempt(
                conversation_id="conv-500",
                awb="DLV500",
                date_str="2026-12-22",
                slot="morning",
                note="Retry test",
                idempotency_key="conv-500-reattempt",
            )
            assert res2["status"] == "REATTEMPT_SCHEDULED"
            assert len(sandbox.request_log) == calls_before

            events = [e["event"] for e in sandbox.shipments["DLV500"]["timeline"]]
            assert events.count("REATTEMPT_SCHEDULED") == 1
            idem_keys = {r["idempotency_key"] for r in sandbox.request_log if "reattempt" in r["path"]}
            assert idem_keys == {"conv-500-reattempt"}

    asyncio.run(_run())


def test_tms_recovers_when_response_is_lost_after_write_succeeded():
    async def _run():
        db = Database(":memory:")
        sandbox = MockTMSSandbox(
            today_ist=date(2026, 12, 21),
            drop_response_once={"POST /v1/shipments/DLVDROP/reattempt"},
        )
        sandbox.seed_ndr(
            {
                "ndr_id": "NDRDROP",
                "awb": "DLVDROP",
                "brand": "Plum",
                "reason_code": "CUSTOMER_NOT_REACHABLE",
                "address": {"line1": "Line 1", "city": "Pune", "pincode": "411001"},
            }
        )
        async with httpx.AsyncClient(transport=httpx.MockTransport(sandbox.handler), base_url="http://mock") as hc:
            tms = TMSClient(
                "http://mock",
                "k",
                db=db,
                rate_limiter=PerKeyRateLimiter(max_rpm=0),
                max_retries=4,
                base_backoff=0.005,
                http_client=hc,
            )
            res = await tms.schedule_reattempt(
                conversation_id="conv-drop",
                awb="DLVDROP",
                date_str="2026-12-22",
                slot="evening",
                note="Drop test",
                idempotency_key="conv-drop-reattempt",
            )
            assert res["status"] == "REATTEMPT_SCHEDULED"
            # Server applied write on attempt 1, cached idempotency, retry returned cached 200 without duplicating timeline
            events = [e["event"] for e in sandbox.shipments["DLVDROP"]["timeline"]]
            assert events.count("REATTEMPT_SCHEDULED") == 1

    asyncio.run(_run())


def test_tms_reconciles_via_get_if_all_post_responses_drop():
    async def _run():
        db = Database(":memory:")
        sandbox = MockTMSSandbox(today_ist=date(2026, 12, 21))
        sandbox.seed_ndr(
            {
                "ndr_id": "NDRGETREC",
                "awb": "DLVGETREC",
                "brand": "Snitch",
                "reason_code": "CUSTOMER_NOT_REACHABLE",
                "address": {"line1": "Line 1", "city": "Delhi", "pincode": "110001"},
            }
        )

        # Wrap handler so POST reattempt ALWAYS raises ReadTimeout AFTER mutating TMS state
        def always_drop_post_resp(request: httpx.Request) -> httpx.Response:
            resp = sandbox.handler(request)
            if request.method == "POST" and request.url.path.endswith("/reattempt"):
                raise httpx.ReadTimeout("Dropped every response after write", request=request)
            return resp

        async with httpx.AsyncClient(transport=httpx.MockTransport(always_drop_post_resp), base_url="http://mock") as hc:
            tms = TMSClient(
                "http://mock",
                "k",
                db=db,
                rate_limiter=PerKeyRateLimiter(max_rpm=0),
                max_retries=2,
                base_backoff=0.005,
                http_client=hc,
            )
            res = await tms.schedule_reattempt(
                conversation_id="conv-rec",
                awb="DLVGETREC",
                date_str="2026-12-23",
                slot="afternoon",
                note="Reconcile test",
                idempotency_key="conv-rec-reattempt",
            )
            assert res["status"] == "REATTEMPT_SCHEDULED"
            assert db.get_outbox_by_key("conv-rec-reattempt")["status"] == "succeeded"
            events = [e["event"] for e in sandbox.shipments["DLVGETREC"]["timeline"]]
            assert events.count("REATTEMPT_SCHEDULED") == 1

    asyncio.run(_run())


def test_tms_429_respects_retry_after_and_rate_limiter_paces():
    async def _run():
        attempts = {"n": 0}

        def handler_429(_req: httpx.Request) -> httpx.Response:
            attempts["n"] += 1
            if attempts["n"] == 1:
                return httpx.Response(429, headers={"Retry-After": "0.05"}, json={"error": {"code": "RATE_LIMIT", "message": "Slow down"}})
            return httpx.Response(200, json={"pincode": "560038", "valid": True, "serviceable": True})

        limiter = PerKeyRateLimiter(max_rpm=2, window_seconds=0.15)
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler_429), base_url="http://mock") as hc:
            tms = TMSClient("http://mock", "k", rate_limiter=limiter, max_retries=3, base_backoff=0.01, http_client=hc)
            res = await tms.check_pincode("560038")
            assert res["serviceable"] is True
            assert attempts["n"] == 2

    asyncio.run(_run())
