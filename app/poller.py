"""Background TMS NDR poller and one-time reminder / voice-fallback sweep."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import json
import logging
from typing import Any, Callable

from app.agent import ConversationOrchestrator
from app.config import Settings, now_utc_iso
from app.db import Database
from app.tms_client import TMSClient

logger = logging.getLogger(__name__)


def _parse_iso_utc(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


class NDRPoller:
    """Polls open NDRs from the TMS with pagination & kicks off due reminders/voice calls."""

    def __init__(
        self,
        *,
        db: Database,
        settings: Settings,
        tms_client: TMSClient,
        orchestrator: ConversationOrchestrator,
        on_event: Callable[[str, dict[str, Any]], None] | None = None,
    ) -> None:
        self.db = db
        self.settings = settings
        self.tms_client = tms_client
        self.orchestrator = orchestrator
        self.on_event = on_event
        self._stop_event = asyncio.Event()
        self._task: asyncio.Task[None] | None = None

    async def poll_once(
        self,
        *,
        status: str = "open",
        max_pages: int = 2,
        per_page: int = 50,
        api_key: str | None = None,
    ) -> dict[str, Any]:
        """Fetch paginated open NDRs from TMS and open conversations for unseen ones."""
        key = api_key or self.settings.tms_api_key
        if not key:
            return {
                "fetched": 0,
                "created": 0,
                "skipped_existing": 0,
                "status": "skipped_no_api_key",
            }

        poll_client = self.orchestrator._client_for(key, None)
        ndrs = await poll_client.fetch_all_ndrs(
            status=status,
            per_page=per_page,
            max_pages=max_pages,
            api_key=key,
        )

        created = 0
        skipped_existing = 0
        errors = 0

        for ndr in ndrs:
            ndr_id = ndr.get("ndr_id")
            awb = ndr.get("awb")
            if ndr_id and self.db.get_conversation_by_ndr_id(ndr_id):
                skipped_existing += 1
                continue
            if awb and self.db.get_latest_conversation_by_awb(awb):
                skipped_existing += 1
                continue
            try:
                started = await self.orchestrator.start_conversation_from_ndr(
                    ndr=ndr,
                    tms_api_key=key,
                    tms_base_url=self.tms_client.base_url,
                    dedupe_by_ndr=True,
                )
                created += 1
                if self.on_event:
                    self.on_event(
                        "conversation_updated",
                        {"conversation_id": started["conversation"]["id"], "awb": awb, "action": "polled_ndr"},
                    )
            except Exception as exc:
                errors += 1
                logger.warning("Failed to start NDR conversation for AWB=%s: %s", awb, exc)

        summary = {
            "fetched": len(ndrs),
            "created": created,
            "skipped_existing": skipped_existing,
            "errors": errors,
            "status": "ok",
            "polled_at": now_utc_iso(),
        }
        self.db.set_poller_state("last_poll_at", summary["polled_at"])
        self.db.set_poller_state("last_poll_summary", json.dumps(summary))
        return summary

    def sweep_due_reminders(self, *, now: datetime | None = None) -> dict[str, Any]:
        """Send at most one reminder or escalate unresponsive threads + trigger voice call."""
        current = now or datetime.now(timezone.utc)
        reminders_sent = 0
        escalated = 0
        checked = 0

        candidates = (
            self.db.list_conversations(status="open", limit=500)
            + self.db.list_conversations(status="awaiting_confirmation", limit=500)
        )

        for conv in candidates:
            if conv.get("opted_out") or conv.get("human_takeover") or conv.get("handed_to_ops"):
                continue
            checked += 1

            updated_dt = _parse_iso_utc(conv.get("updated_at")) or _parse_iso_utc(conv.get("created_at"))
            if not updated_dt:
                continue

            if not conv.get("reminder_sent"):
                elapsed = (current - updated_dt).total_seconds()
                if elapsed >= self.settings.reminder_delay_seconds:
                    msg = self.orchestrator.send_single_reminder(conv["id"])
                    if msg:
                        reminders_sent += 1
                        if self.on_event:
                            self.on_event(
                                "conversation_updated",
                                {"conversation_id": conv["id"], "awb": conv["awb"], "action": "auto_reminder"},
                            )
                continue

            # Reminder already sent; escalate + voice fallback if customer stayed silent
            rem_dt = _parse_iso_utc(conv.get("reminder_sent_at"))
            if not rem_dt:
                continue
            anchor = max(rem_dt, updated_dt)
            if (current - anchor).total_seconds() >= self.settings.voice_fallback_delay_seconds:
                res = self.orchestrator.escalate_no_reply(conv["id"], trigger_voice=True)
                if res:
                    escalated += 1
                    if self.on_event:
                        self.on_event(
                            "conversation_updated",
                            {"conversation_id": conv["id"], "awb": conv["awb"], "action": "auto_voice_escalation"},
                        )

        return {
            "checked": checked,
            "reminders_sent": reminders_sent,
            "escalated": escalated,
            "swept_at": now_utc_iso(),
        }

    def start(self) -> None:
        """Start background polling task if not already running."""
        if self._task and not self._task.done():
            return
        self._stop_event.clear()
        self._task = asyncio.create_task(self._run_loop(), name="dellivery-ndr-poller")

    async def stop(self) -> None:
        """Gracefully stop background polling task."""
        self._stop_event.set()
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def _run_loop(self) -> None:
        interval = max(10, int(self.settings.poll_interval_seconds))
        while not self._stop_event.is_set():
            try:
                if self.settings.auto_poll_tms and self.settings.tms_api_key:
                    await self.poll_once(max_pages=2)
                self.sweep_due_reminders()
            except Exception as exc:
                logger.warning("Background poller tick error: %s", exc)

            try:
                await asyncio.wait_for(self._stop_event.wait(), timeout=interval)
            except asyncio.TimeoutError:
                continue
