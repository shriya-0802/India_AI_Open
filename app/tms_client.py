"""Resilient, rate-limited, paginated, idempotent Dellivery TMS client (M2 & M4)."""

from __future__ import annotations

import asyncio
from collections import deque
import json
import logging
import random
import time
from typing import Any

import httpx

from app.db import Database

logger = logging.getLogger(__name__)


class TMSError(Exception):
    """Error raised when the TMS rejects a request or exhausts transient retries."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        code: str | None = None,
        retryable: bool = False,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.retryable = retryable


class PerKeyRateLimiter:
    """Async sliding-window rate limiter enforcing <= max_rpm requests per window per API key."""

    def __init__(self, max_rpm: int = 29, window_seconds: float = 60.0) -> None:
        self.max_rpm = max_rpm
        self.window_seconds = window_seconds
        self._buckets: dict[str, deque[float]] = {}
        self._locks: dict[str, asyncio.Lock] = {}

    def _get_lock(self, key: str) -> asyncio.Lock:
        if key not in self._locks:
            self._locks[key] = asyncio.Lock()
        return self._locks[key]

    async def acquire(self, api_key: str) -> None:
        if self.max_rpm <= 0:
            return
        bucket_key = api_key or "_anon"
        lock = self._get_lock(bucket_key)
        async with lock:
            bucket = self._buckets.setdefault(bucket_key, deque())
            while True:
                now = time.monotonic()
                while bucket and (now - bucket[0]) >= self.window_seconds:
                    bucket.popleft()
                if len(bucket) < self.max_rpm:
                    bucket.append(now)
                    return
                wait_for = self.window_seconds - (now - bucket[0]) + 0.05
                if wait_for > 0:
                    await asyncio.sleep(wait_for)

    def stats(self, api_key: str) -> dict[str, Any]:
        """Return current sliding-window request usage without blocking."""
        bucket_key = api_key or "_anon"
        bucket = self._buckets.get(bucket_key)
        now = time.monotonic()
        used = 0
        if bucket:
            while bucket and (now - bucket[0]) >= self.window_seconds:
                bucket.popleft()
            used = len(bucket)
        limit = max(0, int(self.max_rpm))
        return {
            "used": used,
            "limit": limit,
            "remaining": max(0, limit - used) if limit > 0 else None,
            "window_seconds": int(self.window_seconds),
        }


class TMSClient:
    """Async TMS API client with rate limiting, retries/backoff, pagination, and outbox idempotency."""

    def __init__(
        self,
        base_url: str,
        api_key: str = "",
        *,
        db: Database | None = None,
        rate_limiter: PerKeyRateLimiter | None = None,
        max_retries: int = 6,
        base_backoff: float = 0.25,
        max_backoff: float = 3.5,
        timeout_seconds: float = 6.0,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.db = db
        self.rate_limiter = rate_limiter or PerKeyRateLimiter()
        self.max_retries = max_retries
        self.base_backoff = base_backoff
        self.max_backoff = max_backoff
        self.timeout_seconds = timeout_seconds
        self._external_client = http_client

    async def _request(
        self,
        method: str,
        path: str,
        *,
        api_key: str | None = None,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        idempotency_key: str | None = None,
        require_auth: bool = True,
    ) -> tuple[dict[str, Any], int]:
        """Execute an HTTP request against the TMS with rate-limiting and retry/backoff.

        Returns (parsed_json_dict, attempts_used).
        """
        key = api_key if api_key is not None else self.api_key
        headers: dict[str, str] = {"Content-Type": "application/json"}
        if require_auth and key:
            headers["Authorization"] = f"Bearer {key}"
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key

        url = f"{self.base_url}{path}"
        last_exc: Exception | None = None

        async def _send(client: httpx.AsyncClient) -> httpx.Response:
            return await client.request(
                method,
                url,
                params=params,
                json=json_body,
                headers=headers,
                timeout=self.timeout_seconds,
            )

        for attempt in range(1, self.max_retries + 1):
            await self.rate_limiter.acquire(key)
            try:
                if self._external_client is not None:
                    resp = await _send(self._external_client)
                else:
                    async with httpx.AsyncClient() as client:
                        resp = await _send(client)

                if resp.status_code == 429:
                    retry_after = self._parse_retry_after(resp.headers.get("Retry-After"))
                    logger.warning("TMS 429 rate-limited on %s %s; sleeping %.2fs (attempt %d)", method, path, retry_after, attempt)
                    if attempt == self.max_retries:
                        raise TMSError(
                            "TMS rate limit exceeded after retries",
                            status_code=429,
                            code="RATE_LIMITED",
                            retryable=True,
                        )
                    await asyncio.sleep(retry_after)
                    continue

                if resp.status_code >= 500:
                    body_preview = resp.text[:200]
                    logger.warning("TMS %d on %s %s (attempt %d/%d): %s", resp.status_code, method, path, attempt, self.max_retries, body_preview)
                    if attempt == self.max_retries:
                        raise TMSError(
                            f"TMS server error {resp.status_code}: {body_preview}",
                            status_code=resp.status_code,
                            code="SERVER_ERROR",
                            retryable=True,
                        )
                    await asyncio.sleep(self._backoff_seconds(attempt))
                    continue

                if resp.status_code >= 400:
                    err_code, err_msg = self._extract_error(resp)
                    raise TMSError(err_msg, status_code=resp.status_code, code=err_code, retryable=False)

                try:
                    data = resp.json()
                    if not isinstance(data, dict):
                        raise ValueError("Unexpected non-object JSON response")
                    return data, attempt
                except (json.JSONDecodeError, ValueError) as exc:
                    # Handle lost/truncated response bodies as transient failures so idempotent retries recover
                    last_exc = exc
                    logger.warning("TMS malformed/empty response on %s %s (attempt %d/%d)", method, path, attempt, self.max_retries)
                    if attempt == self.max_retries:
                        raise TMSError(
                            "TMS returned incomplete response body",
                            status_code=resp.status_code,
                            code="INCOMPLETE_RESPONSE",
                            retryable=True,
                        ) from exc
                    await asyncio.sleep(self._backoff_seconds(attempt))

            except (httpx.TimeoutException, httpx.TransportError) as exc:
                last_exc = exc
                logger.warning("TMS transport/timeout on %s %s (attempt %d/%d): %s", method, path, attempt, self.max_retries, exc)
                if attempt == self.max_retries:
                    raise TMSError(
                        f"TMS transport error after {self.max_retries} attempts: {exc}",
                        code="TRANSPORT_ERROR",
                        retryable=True,
                    ) from exc
                await asyncio.sleep(self._backoff_seconds(attempt))

        raise TMSError(f"TMS request failed: {last_exc}", retryable=True)

    def _backoff_seconds(self, attempt: int) -> float:
        exp = min(self.max_backoff, self.base_backoff * (2 ** (attempt - 1)))
        jitter = random.uniform(0.0, min(0.25, exp * 0.3))
        return exp + jitter

    @staticmethod
    def _parse_retry_after(header_val: str | None) -> float:
        if not header_val:
            return 2.0
        try:
            return max(0.2, min(30.0, float(header_val)))
        except ValueError:
            return 2.0

    @staticmethod
    def _extract_error(resp: httpx.Response) -> tuple[str | None, str]:
        try:
            payload = resp.json()
            if isinstance(payload, dict) and "error" in payload and isinstance(payload["error"], dict):
                err = payload["error"]
                return err.get("code"), err.get("message", resp.text)
            if isinstance(payload, dict) and "message" in payload:
                return payload.get("code"), str(payload["message"])
        except Exception:
            pass
        return None, resp.text or f"HTTP {resp.status_code}"

    # --- Read Endpoints ---

    async def create_sandbox_tenant(self, name: str) -> dict[str, Any]:
        data, _ = await self._request(
            "POST",
            "/v1/sandbox/tenants",
            json_body={"name": name},
            require_auth=False,
        )
        return data

    async def list_ndrs(
        self,
        *,
        status: str = "open",
        page: int = 1,
        per_page: int = 50,
        awb: str | None = None,
        api_key: str | None = None,
    ) -> dict[str, Any]:
        params: dict[str, Any] = {"page": page, "per_page": per_page}
        if awb:
            params["awb"] = awb
        else:
            params["status"] = status
        data, _ = await self._request("GET", "/v1/ndr", api_key=api_key, params=params)
        return data

    async def fetch_all_ndrs(
        self,
        *,
        status: str = "open",
        per_page: int = 50,
        max_pages: int | None = None,
        api_key: str | None = None,
    ) -> list[dict[str, Any]]:
        """Paginate through GET /v1/ndr until next_page is null (or max_pages reached)."""
        all_items: list[dict[str, Any]] = []
        page: int | None = 1
        pages_fetched = 0
        while page is not None:
            resp = await self.list_ndrs(status=status, page=page, per_page=per_page, api_key=api_key)
            items = resp.get("data") or []
            all_items.extend(items)
            pages_fetched += 1
            if max_pages is not None and pages_fetched >= max_pages:
                break
            next_page = resp.get("next_page")
            if next_page is None or next_page == page:
                break
            page = int(next_page)
        return all_items

    async def get_shipment(self, awb: str, *, api_key: str | None = None) -> dict[str, Any]:
        data, _ = await self._request("GET", f"/v1/shipments/{awb}", api_key=api_key)
        return data

    async def check_pincode(self, pincode: str, *, api_key: str | None = None) -> dict[str, Any]:
        clean = pincode.strip()
        if not clean.isdigit():
            return {"pincode": clean, "valid": False, "serviceable": False}
        try:
            data, _ = await self._request("GET", f"/v1/pincodes/{clean}", api_key=api_key)
            return data
        except TMSError as exc:
            if exc.status_code == 404:
                return {"pincode": clean, "valid": False, "serviceable": False}
            raise

    async def register_webhook(self, url: str, *, api_key: str | None = None) -> dict[str, Any]:
        data, _ = await self._request("POST", "/v1/webhooks", api_key=api_key, json_body={"url": url})
        return data

    async def create_sandbox_ndr(
        self,
        *,
        reason_code: str,
        language: str | None = "en",
        customer_name: str = "Test Customer",
        api_key: str | None = None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"reason_code": reason_code, "customer_name": customer_name}
        if language:
            body["language"] = language
        data, _ = await self._request("POST", "/v1/sandbox/ndr", api_key=api_key, json_body=body)
        return data

    # --- Idempotent Write Endpoints ---

    async def execute_idempotent_write(
        self,
        *,
        conversation_id: str,
        awb: str,
        action: str,
        endpoint: str,
        payload: dict[str, Any],
        idempotency_key: str,
        api_key: str | None = None,
    ) -> dict[str, Any]:
        """Persist outbox intent before calling TMS; deduplicate identical writes and reconcile lost responses."""
        if self.db is not None:
            by_key = self.db.get_outbox_by_key(idempotency_key)
            if by_key and by_key.get("status") == "succeeded" and by_key.get("response"):
                logger.info("Skipping duplicate TMS %s write for AWB %s (key=%s)", action, awb, idempotency_key)
                return by_key["response"]
            existing = self.db.get_succeeded_outbox(conversation_id, action)
            if existing and existing.get("response") and existing.get("payload") == payload:
                logger.info("Skipping duplicate TMS %s write for AWB %s (identical payload)", action, awb)
                return existing["response"]
            self.db.upsert_outbox_pending(
                idempotency_key=idempotency_key,
                conversation_id=conversation_id,
                awb=awb,
                action=action,
                endpoint=endpoint,
                payload=payload,
            )

        try:
            data, attempts = await self._request(
                "POST",
                endpoint,
                api_key=api_key,
                json_body=payload,
                idempotency_key=idempotency_key,
            )
            if self.db is not None:
                self.db.update_outbox_result(
                    idempotency_key,
                    status="succeeded",
                    attempts=attempts,
                    response=data,
                )
            return data
        except TMSError as exc:
            # If transient failure occurred after all retries, verify via GET /shipments/{awb}
            # in case the write actually succeeded on the server while every response was dropped.
            if exc.retryable:
                reconciled = await self._reconcile_write(
                    awb=awb,
                    action=action,
                    payload=payload,
                    api_key=api_key,
                )
                if reconciled is not None:
                    logger.info("Reconciled lost-response TMS %s write for AWB %s via GET", action, awb)
                    if self.db is not None:
                        self.db.update_outbox_result(
                            idempotency_key,
                            status="succeeded",
                            attempts=self.max_retries,
                            response=reconciled,
                        )
                    return reconciled

            if self.db is not None:
                self.db.update_outbox_result(
                    idempotency_key,
                    status="failed",
                    attempts=self.max_retries,
                    last_error=str(exc),
                )
            raise

    async def _reconcile_write(
        self,
        *,
        awb: str,
        action: str,
        payload: dict[str, Any],
        api_key: str | None = None,
    ) -> dict[str, Any] | None:
        """Check current TMS shipment state to determine whether a dropped-response write succeeded."""
        try:
            ship = await self.get_shipment(awb, api_key=api_key)
        except Exception:
            return None

        if action == "reattempt":
            nxt = ship.get("next_attempt") or ship.get("reattempt") or {}
            if ship.get("status") == "REATTEMPT_SCHEDULED":
                if not nxt or (
                    nxt.get("date") == payload.get("date")
                    and nxt.get("slot") == payload.get("slot")
                ):
                    return ship
        elif action == "address_update":
            addr = ship.get("address") or {}
            req_pin = str(payload.get("pincode") or "").strip()
            req_line1 = str(payload.get("line1") or "").strip().lower()
            ship_line1 = str(addr.get("line1") or "").strip().lower()
            if str(addr.get("pincode") or "").strip() == req_pin and (
                ship_line1 == req_line1 or (req_line1 and req_line1 in ship_line1)
            ):
                return ship
        elif action == "prepaid":
            if ship.get("payment_mode") == "PREPAID_PENDING":
                return ship
        elif action == "rto":
            if ship.get("status") == "RTO_CONFIRMED":
                return ship
        elif action == "opt_out":
            if ship.get("opted_out") is True:
                return ship
        return None

    async def schedule_reattempt(
        self,
        *,
        conversation_id: str,
        awb: str,
        date_str: str,
        slot: str,
        note: str,
        idempotency_key: str,
        api_key: str | None = None,
    ) -> dict[str, Any]:
        return await self.execute_idempotent_write(
            conversation_id=conversation_id,
            awb=awb,
            action="reattempt",
            endpoint=f"/v1/shipments/{awb}/reattempt",
            payload={"date": date_str, "slot": slot, "note": note},
            idempotency_key=idempotency_key,
            api_key=api_key,
        )

    async def update_address(
        self,
        *,
        conversation_id: str,
        awb: str,
        line1: str,
        landmark: str,
        city: str,
        pincode: str,
        idempotency_key: str,
        api_key: str | None = None,
    ) -> dict[str, Any]:
        return await self.execute_idempotent_write(
            conversation_id=conversation_id,
            awb=awb,
            action="address_update",
            endpoint=f"/v1/shipments/{awb}/address",
            payload={"line1": line1, "landmark": landmark, "city": city, "pincode": pincode},
            idempotency_key=idempotency_key,
            api_key=api_key,
        )

    async def switch_to_prepaid(
        self,
        *,
        conversation_id: str,
        awb: str,
        idempotency_key: str,
        api_key: str | None = None,
    ) -> dict[str, Any]:
        return await self.execute_idempotent_write(
            conversation_id=conversation_id,
            awb=awb,
            action="prepaid",
            endpoint=f"/v1/shipments/{awb}/payment-mode",
            payload={"mode": "prepaid"},
            idempotency_key=idempotency_key,
            api_key=api_key,
        )

    async def confirm_rto(
        self,
        *,
        conversation_id: str,
        awb: str,
        reason: str,
        idempotency_key: str,
        api_key: str | None = None,
    ) -> dict[str, Any]:
        return await self.execute_idempotent_write(
            conversation_id=conversation_id,
            awb=awb,
            action="rto",
            endpoint=f"/v1/shipments/{awb}/rto",
            payload={"reason": reason},
            idempotency_key=idempotency_key,
            api_key=api_key,
        )

    async def opt_out(
        self,
        *,
        conversation_id: str,
        awb: str,
        idempotency_key: str,
        api_key: str | None = None,
    ) -> dict[str, Any]:
        return await self.execute_idempotent_write(
            conversation_id=conversation_id,
            awb=awb,
            action="opt_out",
            endpoint=f"/v1/shipments/{awb}/opt-out",
            payload={},
            idempotency_key=idempotency_key,
            api_key=api_key,
        )
