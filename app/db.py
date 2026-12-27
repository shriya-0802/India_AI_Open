"""SQLite persistence layer (WAL mode) for conversations, timelines, outbox, brand configs, and voice calls."""

from __future__ import annotations

from contextlib import contextmanager
import json
from pathlib import Path
import sqlite3
from typing import Any, Iterator
import uuid

from app.config import now_utc_iso

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    awb TEXT NOT NULL,
    ndr_id TEXT,
    brand TEXT NOT NULL,
    reason_code TEXT NOT NULL,
    courier_remark TEXT,
    attempt_no INTEGER DEFAULT 1,
    attempted_at TEXT,
    payment_mode TEXT DEFAULT 'COD',
    cod_amount REAL DEFAULT 0,
    customer_name TEXT,
    customer_phone TEXT,
    city TEXT,
    pincode TEXT,
    address_line1 TEXT,
    items_json TEXT NOT NULL DEFAULT '[]',
    language TEXT NOT NULL DEFAULT 'en',
    status TEXT NOT NULL DEFAULT 'open',
    outcome_action TEXT,
    outcome_payload_json TEXT,
    draft_json TEXT NOT NULL DEFAULT '{}',
    reminder_sent INTEGER NOT NULL DEFAULT 0,
    reminder_sent_at TEXT,
    handed_to_ops INTEGER NOT NULL DEFAULT 0,
    human_takeover INTEGER NOT NULL DEFAULT 0,
    opted_out INTEGER NOT NULL DEFAULT 0,
    voice_call_triggered INTEGER NOT NULL DEFAULT 0,
    payment_link TEXT,
    tms_api_key TEXT,
    tms_base_url TEXT,
    llm_tokens_in INTEGER NOT NULL DEFAULT 0,
    llm_tokens_out INTEGER NOT NULL DEFAULT 0,
    cost_inr REAL NOT NULL DEFAULT 0.0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_conversations_awb ON conversations(awb);
CREATE INDEX IF NOT EXISTS idx_conversations_status ON conversations(status);
CREATE INDEX IF NOT EXISTS idx_conversations_brand ON conversations(brand);

CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL,
    sender TEXT NOT NULL,
    text TEXT NOT NULL,
    language TEXT,
    masked_text TEXT,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, id);

CREATE TABLE IF NOT EXISTS timeline_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    awb TEXT NOT NULL,
    conversation_id TEXT,
    source TEXT NOT NULL,
    event TEXT NOT NULL,
    detail TEXT DEFAULT '',
    at TEXT NOT NULL,
    external_key TEXT UNIQUE
);

CREATE INDEX IF NOT EXISTS idx_timeline_awb ON timeline_events(awb, at);

CREATE TABLE IF NOT EXISTS idempotent_outbox (
    idempotency_key TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    awb TEXT NOT NULL,
    action TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    response_json TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_outbox_conv_action ON idempotent_outbox(conversation_id, action);

CREATE TABLE IF NOT EXISTS brand_configs (
    brand TEXT PRIMARY KEY,
    tone TEXT NOT NULL DEFAULT 'friendly',
    allowed_actions_json TEXT NOT NULL DEFAULT '["reattempt","address_update","prepaid","rto"]',
    languages_json TEXT NOT NULL DEFAULT '["en","hi","hinglish","ta"]',
    voice_fallback_enabled INTEGER NOT NULL DEFAULT 1,
    max_reattempt_days INTEGER NOT NULL DEFAULT 3,
    ops_escalation_note TEXT DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS voice_calls (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    awb TEXT NOT NULL,
    language TEXT NOT NULL,
    script TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'initiated',
    dtmf_choice TEXT,
    transcript TEXT DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_voice_conv ON voice_calls(conversation_id);

CREATE TABLE IF NOT EXISTS poller_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL DEFAULT 'Ops Specialist',
    hub TEXT NOT NULL DEFAULT 'Gurugram NDR Desk',
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions(user_id);

CREATE TABLE IF NOT EXISTS customer_parcel_claims (
    user_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, conversation_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS customer_addresses (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT 'Home',
    recipient_name TEXT DEFAULT '',
    address_line1 TEXT NOT NULL,
    landmark TEXT DEFAULT '',
    city TEXT DEFAULT '',
    pincode TEXT NOT NULL,
    is_default INTEGER DEFAULT 0,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_cust_addr_user ON customer_addresses(user_id);

CREATE TABLE IF NOT EXISTS customer_wishlist (
    user_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, product_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS customer_preferences (
    user_id TEXT PRIMARY KEY,
    preferred_language TEXT DEFAULT 'en',
    sms_alerts INTEGER DEFAULT 1,
    call_before_delivery INTEGER DEFAULT 1,
    leave_at_gate INTEGER DEFAULT 0,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
"""


class Database:
    """Thread-safe SQLite database wrapper using WAL journal mode."""

    def __init__(self, db_path: str) -> None:
        self.db_path = db_path
        self._memory_conn: sqlite3.Connection | None = None
        if db_path == ":memory:":
            self._memory_conn = self._open_connection()
        else:
            Path(db_path).expanduser().resolve().parent.mkdir(parents=True, exist_ok=True)
        self.init_schema()

    def _open_connection(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=15.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        if self.db_path != ":memory:":
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA synchronous=NORMAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        conn.execute("PRAGMA busy_timeout=5000;")
        return conn

    @contextmanager
    def session(self) -> Iterator[sqlite3.Connection]:
        """Yield a transactional SQLite connection."""
        is_mem = self._memory_conn is not None
        conn = self._memory_conn if is_mem else self._open_connection()
        assert conn is not None
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            if not is_mem:
                conn.close()

    def init_schema(self) -> None:
        """Create database tables and indexes if absent."""
        with self.session() as conn:
            conn.executescript(SCHEMA_SQL)

    # --- Conversation helpers ---

    def create_conversation(self, data: dict[str, Any]) -> dict[str, Any]:
        now = now_utc_iso()
        record = {
            "id": data["id"],
            "awb": data["awb"],
            "ndr_id": data.get("ndr_id"),
            "brand": data["brand"],
            "reason_code": data["reason_code"],
            "courier_remark": data.get("courier_remark"),
            "attempt_no": int(data.get("attempt_no", 1)),
            "attempted_at": data.get("attempted_at"),
            "payment_mode": data.get("payment_mode", "COD"),
            "cod_amount": float(data.get("cod_amount", 0)),
            "customer_name": data.get("customer_name"),
            "customer_phone": data.get("customer_phone"),
            "city": data.get("city"),
            "pincode": data.get("pincode"),
            "address_line1": data.get("address_line1"),
            "items_json": json.dumps(data.get("items", []), ensure_ascii=False),
            "language": data.get("language", "en"),
            "status": data.get("status", "open"),
            "outcome_action": data.get("outcome_action"),
            "outcome_payload_json": json.dumps(data["outcome_payload"], ensure_ascii=False)
            if data.get("outcome_payload") is not None
            else None,
            "draft_json": json.dumps(data.get("draft", {}), ensure_ascii=False),
            "reminder_sent": int(bool(data.get("reminder_sent", False))),
            "reminder_sent_at": data.get("reminder_sent_at"),
            "handed_to_ops": int(bool(data.get("handed_to_ops", False))),
            "human_takeover": int(bool(data.get("human_takeover", False))),
            "opted_out": int(bool(data.get("opted_out", False))),
            "voice_call_triggered": int(bool(data.get("voice_call_triggered", False))),
            "payment_link": data.get("payment_link"),
            "tms_api_key": data.get("tms_api_key"),
            "tms_base_url": data.get("tms_base_url"),
            "llm_tokens_in": int(data.get("llm_tokens_in", 0)),
            "llm_tokens_out": int(data.get("llm_tokens_out", 0)),
            "cost_inr": float(data.get("cost_inr", 0.0)),
            "created_at": data.get("created_at", now),
            "updated_at": data.get("updated_at", now),
            "resolved_at": data.get("resolved_at"),
        }
        cols = ", ".join(record.keys())
        placeholders = ", ".join(f":{k}" for k in record.keys())
        with self.session() as conn:
            conn.execute(f"INSERT INTO conversations ({cols}) VALUES ({placeholders})", record)
        return self.get_conversation(record["id"])  # type: ignore[return-value]

    def _row_to_conversation(self, row: sqlite3.Row) -> dict[str, Any]:
        d = dict(row)
        d["items"] = json.loads(d.pop("items_json") or "[]")
        d["draft"] = json.loads(d.pop("draft_json") or "{}")
        op_raw = d.pop("outcome_payload_json")
        d["outcome_payload"] = json.loads(op_raw) if op_raw else None
        for bcol in ("reminder_sent", "handed_to_ops", "human_takeover", "opted_out", "voice_call_triggered"):
            d[bcol] = bool(d[bcol])
        return d

    def get_conversation(self, conv_id: str) -> dict[str, Any] | None:
        with self.session() as conn:
            row = conn.execute("SELECT * FROM conversations WHERE id = ?", (conv_id,)).fetchone()
            return self._row_to_conversation(row) if row else None

    def get_latest_conversation_by_awb(self, awb: str) -> dict[str, Any] | None:
        with self.session() as conn:
            row = conn.execute(
                "SELECT * FROM conversations WHERE awb = ? ORDER BY created_at DESC LIMIT 1",
                (awb,),
            ).fetchone()
            return self._row_to_conversation(row) if row else None

    def get_conversation_by_ndr_id(self, ndr_id: str) -> dict[str, Any] | None:
        with self.session() as conn:
            row = conn.execute(
                "SELECT * FROM conversations WHERE ndr_id = ? ORDER BY created_at DESC LIMIT 1",
                (ndr_id,),
            ).fetchone()
            return self._row_to_conversation(row) if row else None

    def list_conversations(
        self,
        *,
        status: str | None = None,
        reason_code: str | None = None,
        brand: str | None = None,
        language: str | None = None,
        needs_human: bool | None = None,
        search: str | None = None,
        limit: int = 200,
    ) -> list[dict[str, Any]]:
        clauses = ["1=1"]
        params: list[Any] = []
        if status and status != "all":
            clauses.append("status = ?")
            params.append(status)
        if reason_code and reason_code != "all":
            clauses.append("reason_code = ?")
            params.append(reason_code)
        if brand and brand != "all":
            clauses.append("brand = ?")
            params.append(brand)
        if language and language != "all":
            clauses.append("language = ?")
            params.append(language)
        if needs_human is True:
            clauses.append("(handed_to_ops = 1 OR human_takeover = 1 OR status = 'escalated')")
        elif needs_human is False:
            clauses.append("(handed_to_ops = 0 AND human_takeover = 0)")
        if search:
            clauses.append("(awb LIKE ? OR customer_name LIKE ? OR brand LIKE ? OR city LIKE ?)")
            q = f"%{search.strip()}%"
            params.extend([q, q, q, q])

        sql = f"SELECT * FROM conversations WHERE {' AND '.join(clauses)} ORDER BY updated_at DESC LIMIT ?"
        params.append(limit)
        with self.session() as conn:
            rows = conn.execute(sql, params).fetchall()
            return [self._row_to_conversation(r) for r in rows]

    def update_conversation(self, conv_id: str, **updates: Any) -> dict[str, Any] | None:
        if not updates:
            return self.get_conversation(conv_id)
        mapped: dict[str, Any] = {}
        for k, v in updates.items():
            if k == "draft":
                mapped["draft_json"] = json.dumps(v, ensure_ascii=False)
            elif k == "outcome_payload":
                mapped["outcome_payload_json"] = json.dumps(v, ensure_ascii=False) if v is not None else None
            elif k == "items":
                mapped["items_json"] = json.dumps(v, ensure_ascii=False)
            elif k in ("reminder_sent", "handed_to_ops", "human_takeover", "opted_out", "voice_call_triggered"):
                mapped[k] = int(bool(v))
            else:
                mapped[k] = v
        mapped.setdefault("updated_at", now_utc_iso())
        assignments = ", ".join(f"{k} = :{k}" for k in mapped.keys())
        mapped["id"] = conv_id
        with self.session() as conn:
            if "draft" in updates and isinstance(updates["draft"], dict):
                preserved_keys = ("internal_notes", "assigned_specialist", "priority_flag")
                missing_keys = [pk for pk in preserved_keys if pk not in updates["draft"]]
                if missing_keys:
                    cur_row = conn.execute("SELECT draft_json FROM conversations WHERE id = ?", (conv_id,)).fetchone()
                    if cur_row and cur_row["draft_json"]:
                        try:
                            prev_draft = json.loads(cur_row["draft_json"])
                        except Exception:
                            prev_draft = {}
                        if isinstance(prev_draft, dict):
                            merged_draft = dict(updates["draft"])
                            changed = False
                            for pk in missing_keys:
                                if prev_draft.get(pk) is not None:
                                    merged_draft[pk] = prev_draft[pk]
                                    changed = True
                            if changed:
                                mapped["draft_json"] = json.dumps(merged_draft, ensure_ascii=False)
            conn.execute(f"UPDATE conversations SET {assignments} WHERE id = :id", mapped)
        return self.get_conversation(conv_id)

    # --- Messages ---

    def add_message(
        self,
        conversation_id: str,
        sender: str,
        text: str,
        *,
        language: str | None = None,
        masked_text: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        now = now_utc_iso()
        with self.session() as conn:
            cur = conn.execute(
                """
                INSERT INTO messages (conversation_id, sender, text, language, masked_text, metadata_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    conversation_id,
                    sender,
                    text,
                    language,
                    masked_text or text,
                    json.dumps(metadata or {}, ensure_ascii=False),
                    now,
                ),
            )
            row = conn.execute("SELECT * FROM messages WHERE id = ?", (cur.lastrowid,)).fetchone()
        return self._row_to_message(row)  # type: ignore[arg-type]

    def _row_to_message(self, row: sqlite3.Row) -> dict[str, Any]:
        d = dict(row)
        d["metadata"] = json.loads(d.pop("metadata_json") or "{}")
        return d

    def get_messages(self, conversation_id: str) -> list[dict[str, Any]]:
        with self.session() as conn:
            rows = conn.execute(
                "SELECT * FROM messages WHERE conversation_id = ? ORDER BY id ASC",
                (conversation_id,),
            ).fetchall()
            return [self._row_to_message(r) for r in rows]

    # --- Timeline ---

    def add_timeline_event(
        self,
        *,
        awb: str,
        source: str,
        event: str,
        detail: str = "",
        at: str | None = None,
        conversation_id: str | None = None,
        external_key: str | None = None,
    ) -> None:
        ts = at or now_utc_iso()
        with self.session() as conn:
            if external_key:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO timeline_events (awb, conversation_id, source, event, detail, at, external_key)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (awb, conversation_id, source, event, detail, ts, external_key),
                )
            else:
                conn.execute(
                    """
                    INSERT INTO timeline_events (awb, conversation_id, source, event, detail, at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (awb, conversation_id, source, event, detail, ts),
                )

    def get_timeline(self, awb: str) -> list[dict[str, Any]]:
        with self.session() as conn:
            rows = conn.execute(
                "SELECT * FROM timeline_events WHERE awb = ? ORDER BY at ASC, id ASC",
                (awb,),
            ).fetchall()
            return [dict(r) for r in rows]

    # --- Idempotent Outbox ---

    def get_outbox_by_key(self, idempotency_key: str) -> dict[str, Any] | None:
        with self.session() as conn:
            row = conn.execute(
                "SELECT * FROM idempotent_outbox WHERE idempotency_key = ?",
                (idempotency_key,),
            ).fetchone()
            return self._row_to_outbox(row) if row else None

    def get_succeeded_outbox(self, conversation_id: str, action: str) -> dict[str, Any] | None:
        with self.session() as conn:
            row = conn.execute(
                """
                SELECT * FROM idempotent_outbox
                WHERE conversation_id = ? AND action = ? AND status = 'succeeded'
                ORDER BY created_at DESC LIMIT 1
                """,
                (conversation_id, action),
            ).fetchone()
            return self._row_to_outbox(row) if row else None

    def _row_to_outbox(self, row: sqlite3.Row) -> dict[str, Any]:
        d = dict(row)
        d["payload"] = json.loads(d.pop("payload_json") or "{}")
        r_raw = d.pop("response_json")
        d["response"] = json.loads(r_raw) if r_raw else None
        return d

    def upsert_outbox_pending(
        self,
        *,
        idempotency_key: str,
        conversation_id: str,
        awb: str,
        action: str,
        endpoint: str,
        payload: dict[str, Any],
    ) -> dict[str, Any]:
        now = now_utc_iso()
        with self.session() as conn:
            conn.execute(
                """
                INSERT OR IGNORE INTO idempotent_outbox (
                    idempotency_key, conversation_id, awb, action, endpoint,
                    payload_json, status, attempts, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)
                """,
                (
                    idempotency_key,
                    conversation_id,
                    awb,
                    action,
                    endpoint,
                    json.dumps(payload, ensure_ascii=False),
                    now,
                    now,
                ),
            )
        return self.get_outbox_by_key(idempotency_key)  # type: ignore[return-value]

    def update_outbox_result(
        self,
        idempotency_key: str,
        *,
        status: str,
        attempts: int,
        response: dict[str, Any] | None = None,
        last_error: str | None = None,
    ) -> None:
        now = now_utc_iso()
        with self.session() as conn:
            conn.execute(
                """
                UPDATE idempotent_outbox
                SET status = ?, attempts = ?, response_json = ?, last_error = ?, updated_at = ?
                WHERE idempotency_key = ?
                """,
                (
                    status,
                    attempts,
                    json.dumps(response, ensure_ascii=False) if response is not None else None,
                    last_error,
                    now,
                    idempotency_key,
                ),
            )

    def list_outbox(self, *, awb: str | None = None, limit: int = 25) -> list[dict[str, Any]]:
        with self.session() as conn:
            if awb and awb.strip():
                rows = conn.execute(
                    "SELECT * FROM idempotent_outbox WHERE awb = ? ORDER BY updated_at DESC, created_at DESC LIMIT ?",
                    (awb.strip(), limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM idempotent_outbox ORDER BY updated_at DESC, created_at DESC LIMIT ?",
                    (limit,),
                ).fetchall()
            return [self._row_to_outbox(r) for r in rows]

    def get_outbox_stats(self) -> dict[str, int]:
        with self.session() as conn:
            rows = conn.execute(
                "SELECT status, COUNT(*) AS cnt FROM idempotent_outbox GROUP BY status"
            ).fetchall()
        counts = {str(r["status"]): int(r["cnt"]) for r in rows}
        total = sum(counts.values())
        return {
            "total": total,
            "succeeded": counts.get("succeeded", 0),
            "pending": counts.get("pending", 0),
            "failed": counts.get("failed", 0),
        }

    # --- Brand Configs ---

    def get_brand_config(self, brand: str) -> dict[str, Any] | None:
        with self.session() as conn:
            row = conn.execute("SELECT * FROM brand_configs WHERE brand = ?", (brand,)).fetchone()
            return self._row_to_brand(row) if row else None

    def list_brand_configs(self) -> list[dict[str, Any]]:
        with self.session() as conn:
            rows = conn.execute("SELECT * FROM brand_configs ORDER BY brand ASC").fetchall()
            return [self._row_to_brand(r) for r in rows]

    def upsert_brand_config(self, cfg: dict[str, Any]) -> dict[str, Any]:
        now = now_utc_iso()
        with self.session() as conn:
            conn.execute(
                """
                INSERT INTO brand_configs (
                    brand, tone, allowed_actions_json, languages_json,
                    voice_fallback_enabled, max_reattempt_days, ops_escalation_note, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(brand) DO UPDATE SET
                    tone = excluded.tone,
                    allowed_actions_json = excluded.allowed_actions_json,
                    languages_json = excluded.languages_json,
                    voice_fallback_enabled = excluded.voice_fallback_enabled,
                    max_reattempt_days = excluded.max_reattempt_days,
                    ops_escalation_note = excluded.ops_escalation_note,
                    updated_at = excluded.updated_at
                """,
                (
                    cfg["brand"],
                    cfg.get("tone", "friendly"),
                    json.dumps(cfg.get("allowed_actions", ["reattempt", "address_update", "prepaid", "rto"])),
                    json.dumps(cfg.get("languages", ["en", "hi", "hinglish", "ta"])),
                    int(bool(cfg.get("voice_fallback_enabled", True))),
                    int(cfg.get("max_reattempt_days", 3)),
                    cfg.get("ops_escalation_note", ""),
                    now,
                ),
            )
        return self.get_brand_config(cfg["brand"])  # type: ignore[return-value]

    def _row_to_brand(self, row: sqlite3.Row) -> dict[str, Any]:
        d = dict(row)
        d["allowed_actions"] = json.loads(d.pop("allowed_actions_json") or "[]")
        d["languages"] = json.loads(d.pop("languages_json") or "[]")
        d["voice_fallback_enabled"] = bool(d["voice_fallback_enabled"])
        return d

    # --- Voice Calls ---

    def create_voice_call(self, data: dict[str, Any]) -> dict[str, Any]:
        now = now_utc_iso()
        with self.session() as conn:
            conn.execute(
                """
                INSERT INTO voice_calls (id, conversation_id, awb, language, script, status, dtmf_choice, transcript, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    data["id"],
                    data["conversation_id"],
                    data["awb"],
                    data["language"],
                    data["script"],
                    data.get("status", "initiated"),
                    data.get("dtmf_choice"),
                    data.get("transcript", ""),
                    now,
                ),
            )
        return self.get_voice_call(data["id"])  # type: ignore[return-value]

    def get_voice_call(self, call_id: str) -> dict[str, Any] | None:
        with self.session() as conn:
            row = conn.execute("SELECT * FROM voice_calls WHERE id = ?", (call_id,)).fetchone()
            return dict(row) if row else None

    def list_voice_calls(self, conversation_id: str | None = None) -> list[dict[str, Any]]:
        with self.session() as conn:
            if conversation_id:
                rows = conn.execute(
                    "SELECT * FROM voice_calls WHERE conversation_id = ? ORDER BY created_at DESC",
                    (conversation_id,),
                ).fetchall()
            else:
                rows = conn.execute("SELECT * FROM voice_calls ORDER BY created_at DESC LIMIT 100").fetchall()
            return [dict(r) for r in rows]

    def update_voice_call(self, call_id: str, **updates: Any) -> dict[str, Any] | None:
        if not updates:
            return self.get_voice_call(call_id)
        assignments = ", ".join(f"{k} = :{k}" for k in updates.keys())
        updates["id"] = call_id
        with self.session() as conn:
            conn.execute(f"UPDATE voice_calls SET {assignments} WHERE id = :id", updates)
        return self.get_voice_call(call_id)

    # --- Poller State ---

    def get_poller_state(self, key: str) -> str | None:
        with self.session() as conn:
            row = conn.execute("SELECT value FROM poller_state WHERE key = ?", (key,)).fetchone()
            return row["value"] if row else None

    def set_poller_state(self, key: str, value: str) -> None:
        with self.session() as conn:
            conn.execute(
                """
                INSERT INTO poller_state (key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
                """,
                (key, value),
            )

    # --- Users & Sessions ---

    def create_user(self, data: dict[str, Any]) -> dict[str, Any]:
        now = now_utc_iso()
        with self.session() as conn:
            conn.execute(
                """
                INSERT INTO users (id, full_name, email, role, hub, password_hash, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    data["id"],
                    data["full_name"].strip(),
                    data["email"].strip().lower(),
                    data.get("role", "Ops Specialist"),
                    data.get("hub", "Gurugram NDR Desk"),
                    data["password_hash"],
                    now,
                ),
            )
        return self.get_user_by_id(data["id"])  # type: ignore[return-value]

    def get_user_by_email(self, email: str) -> dict[str, Any] | None:
        with self.session() as conn:
            row = conn.execute("SELECT * FROM users WHERE email = ?", (email.strip().lower(),)).fetchone()
            return dict(row) if row else None

    def get_user_by_id(self, user_id: str) -> dict[str, Any] | None:
        with self.session() as conn:
            row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            return dict(row) if row else None

    def create_session(self, *, token: str, user_id: str, expires_at: str) -> None:
        now = now_utc_iso()
        with self.session() as conn:
            conn.execute(
                """
                INSERT INTO user_sessions (token, user_id, created_at, expires_at)
                VALUES (?, ?, ?, ?)
                """,
                (token, user_id, now, expires_at),
            )

    def get_session_user(self, token: str) -> dict[str, Any] | None:
        if not token:
            return None
        now = now_utc_iso()
        with self.session() as conn:
            row = conn.execute(
                """
                SELECT u.* FROM user_sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token = ? AND s.expires_at > ?
                """,
                (token, now),
            ).fetchone()
            return dict(row) if row else None

    def delete_session(self, token: str) -> None:
        if not token:
            return
        with self.session() as conn:
            conn.execute("DELETE FROM user_sessions WHERE token = ?", (token,))

    def delete_user_account(self, user_id: str) -> dict[str, int]:
        """Permanently delete a user account, sessions, claims, and personal storefront orders."""
        with self.session() as conn:
            claimed_rows = conn.execute(
                "SELECT conversation_id FROM customer_parcel_claims WHERE user_id = ?",
                (user_id,),
            ).fetchall()
            claimed_ids = [str(r[0]) for r in claimed_rows]

            shop_deleted = 0
            parcels_anonymized = 0
            for cid in claimed_ids:
                conv_row = conn.execute(
                    "SELECT id, tms_base_url FROM conversations WHERE id = ?",
                    (cid,),
                ).fetchone()
                if not conv_row:
                    continue
                if str(conv_row["tms_base_url"] or "") == "local://shop" or cid.startswith("CONV-SHOP-"):
                    conn.execute("DELETE FROM conversations WHERE id = ?", (cid,))
                    shop_deleted += 1
                else:
                    conn.execute(
                        """
                        UPDATE conversations
                        SET customer_name = 'Deleted User',
                            customer_phone = NULL,
                            address_line1 = 'Deleted by customer'
                        WHERE id = ?
                        """,
                        (cid,),
                    )
                    parcels_anonymized += 1

            sess_row = conn.execute(
                "SELECT COUNT(*) FROM user_sessions WHERE user_id = ?",
                (user_id,),
            ).fetchone()
            sessions_revoked = int(sess_row[0]) if sess_row else 0
            conn.execute("DELETE FROM user_sessions WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM customer_wishlist WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM customer_preferences WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM customer_addresses WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM customer_parcel_claims WHERE user_id = ?", (user_id,))
            cur = conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
            return {
                "users_deleted": int(cur.rowcount or 0),
                "sessions_revoked": sessions_revoked,
                "shop_orders_deleted": shop_deleted,
                "parcels_anonymized": parcels_anonymized,
            }

    # --- Customer Saved Delivery Addresses ---

    def _row_to_address(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "label": row["label"] or "Home",
            "recipient_name": row["recipient_name"] or "",
            "address_line1": row["address_line1"],
            "landmark": row["landmark"] or "",
            "city": row["city"] or "",
            "pincode": row["pincode"],
            "is_default": bool(row["is_default"]),
            "created_at": row["created_at"],
        }

    def list_customer_addresses(self, user_id: str) -> list[dict[str, Any]]:
        with self.session() as conn:
            rows = conn.execute(
                """
                SELECT * FROM customer_addresses
                WHERE user_id = ?
                ORDER BY is_default DESC, created_at DESC
                """,
                (user_id,),
            ).fetchall()
            return [self._row_to_address(r) for r in rows]

    def save_customer_address(
        self,
        *,
        user_id: str,
        label: str,
        recipient_name: str,
        address_line1: str,
        landmark: str,
        city: str,
        pincode: str,
        make_default: bool = True,
    ) -> dict[str, Any]:
        now = now_utc_iso()
        clean_label = (label or "Home").strip() or "Home"
        clean_line1 = address_line1.strip()
        clean_landmark = (landmark or "").strip()
        clean_city = (city or "").strip()
        clean_pin = pincode.strip()
        clean_rec = (recipient_name or "").strip()

        with self.session() as conn:
            existing = conn.execute(
                """
                SELECT id, is_default FROM customer_addresses
                WHERE user_id = ? AND lower(trim(address_line1)) = lower(?) AND pincode = ?
                LIMIT 1
                """,
                (user_id, clean_line1, clean_pin),
            ).fetchone()
            has_any = conn.execute(
                "SELECT COUNT(*) FROM customer_addresses WHERE user_id = ?",
                (user_id,),
            ).fetchone()[0]
            default_flag = 1 if (make_default or has_any == 0) else 0
            if default_flag:
                conn.execute("UPDATE customer_addresses SET is_default = 0 WHERE user_id = ?", (user_id,))
            if existing:
                addr_id = existing["id"]
                keep_def = 1 if (default_flag or existing["is_default"]) else 0
                conn.execute(
                    """
                    UPDATE customer_addresses
                    SET label = ?, recipient_name = ?, address_line1 = ?, landmark = ?, city = ?, is_default = ?
                    WHERE id = ? AND user_id = ?
                    """,
                    (clean_label, clean_rec, clean_line1, clean_landmark, clean_city, keep_def, addr_id, user_id),
                )
            else:
                addr_id = f"ADDR-{uuid.uuid4().hex[:10].upper()}"
                conn.execute(
                    """
                    INSERT INTO customer_addresses
                        (id, user_id, label, recipient_name, address_line1, landmark, city, pincode, is_default, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (addr_id, user_id, clean_label, clean_rec, clean_line1, clean_landmark, clean_city, clean_pin, default_flag, now),
                )
            row = conn.execute("SELECT * FROM customer_addresses WHERE id = ?", (addr_id,)).fetchone()
            return self._row_to_address(row)

    def set_default_customer_address(self, *, user_id: str, address_id: str) -> list[dict[str, Any]]:
        with self.session() as conn:
            conn.execute("UPDATE customer_addresses SET is_default = 0 WHERE user_id = ?", (user_id,))
            cur = conn.execute(
                "UPDATE customer_addresses SET is_default = 1 WHERE id = ? AND user_id = ?",
                (address_id, user_id),
            )
            if cur.rowcount == 0:
                raise KeyError("Saved address not found")
        return self.list_customer_addresses(user_id)

    def delete_customer_address(self, *, user_id: str, address_id: str) -> bool:
        with self.session() as conn:
            cur = conn.execute(
                "DELETE FROM customer_addresses WHERE id = ? AND user_id = ?",
                (address_id, user_id),
            )
            if cur.rowcount > 0:
                remaining = conn.execute(
                    "SELECT id FROM customer_addresses WHERE user_id = ? ORDER BY is_default DESC, created_at DESC LIMIT 1",
                    (user_id,),
                ).fetchone()
                if remaining:
                    any_def = conn.execute(
                        "SELECT 1 FROM customer_addresses WHERE user_id = ? AND is_default = 1 LIMIT 1",
                        (user_id,),
                    ).fetchone()
                    if not any_def:
                        conn.execute("UPDATE customer_addresses SET is_default = 1 WHERE id = ?", (remaining["id"],))
                return True
            return False

    # --- Customer Wishlist & Profile Preferences ---

    def list_customer_wishlist(self, user_id: str) -> list[str]:
        with self.session() as conn:
            rows = conn.execute(
                "SELECT product_id FROM customer_wishlist WHERE user_id = ? ORDER BY created_at DESC",
                (user_id,),
            ).fetchall()
            return [str(r["product_id"]) for r in rows]

    def toggle_customer_wishlist(self, *, user_id: str, product_id: str) -> tuple[bool, list[str]]:
        now = now_utc_iso()
        with self.session() as conn:
            exists = conn.execute(
                "SELECT 1 FROM customer_wishlist WHERE user_id = ? AND product_id = ?",
                (user_id, product_id),
            ).fetchone()
            if exists:
                conn.execute(
                    "DELETE FROM customer_wishlist WHERE user_id = ? AND product_id = ?",
                    (user_id, product_id),
                )
                saved = False
            else:
                conn.execute(
                    "INSERT INTO customer_wishlist (user_id, product_id, created_at) VALUES (?, ?, ?)",
                    (user_id, product_id, now),
                )
                saved = True
        return saved, self.list_customer_wishlist(user_id)

    def get_customer_preferences(self, user_id: str) -> dict[str, Any]:
        with self.session() as conn:
            row = conn.execute(
                "SELECT * FROM customer_preferences WHERE user_id = ?",
                (user_id,),
            ).fetchone()
            if not row:
                return {
                    "preferred_language": "en",
                    "sms_alerts": True,
                    "call_before_delivery": True,
                    "leave_at_gate": False,
                }
            return {
                "preferred_language": str(row["preferred_language"] or "en"),
                "sms_alerts": bool(row["sms_alerts"]),
                "call_before_delivery": bool(row["call_before_delivery"]),
                "leave_at_gate": bool(row["leave_at_gate"]),
            }

    def update_customer_profile_and_preferences(
        self,
        *,
        user_id: str,
        full_name: str,
        hub: str,
        preferred_language: str,
        sms_alerts: bool,
        call_before_delivery: bool,
        leave_at_gate: bool,
    ) -> tuple[dict[str, Any] | None, dict[str, Any]]:
        now = now_utc_iso()
        clean_name = full_name.strip()
        clean_hub = hub.strip()
        with self.session() as conn:
            if clean_name or clean_hub:
                cur_user = conn.execute("SELECT full_name, hub FROM users WHERE id = ?", (user_id,)).fetchone()
                if cur_user:
                    conn.execute(
                        "UPDATE users SET full_name = ?, hub = ? WHERE id = ?",
                        (clean_name or cur_user["full_name"], clean_hub or cur_user["hub"], user_id),
                    )
            conn.execute(
                """
                INSERT INTO customer_preferences
                    (user_id, preferred_language, sms_alerts, call_before_delivery, leave_at_gate, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    preferred_language = excluded.preferred_language,
                    sms_alerts = excluded.sms_alerts,
                    call_before_delivery = excluded.call_before_delivery,
                    leave_at_gate = excluded.leave_at_gate,
                    updated_at = excluded.updated_at
                """,
                (
                    user_id,
                    preferred_language,
                    1 if sms_alerts else 0,
                    1 if call_before_delivery else 0,
                    1 if leave_at_gate else 0,
                    now,
                ),
            )
        return self.get_user_by_id(user_id), self.get_customer_preferences(user_id)

    # --- Customer-Scoped Parcel Access ---

    def claim_customer_parcel(self, user_id: str, conversation_id: str) -> None:
        now = now_utc_iso()
        with self.session() as conn:
            conn.execute(
                """
                INSERT OR IGNORE INTO customer_parcel_claims (user_id, conversation_id, created_at)
                VALUES (?, ?, ?)
                """,
                (user_id, conversation_id, now),
            )

    def is_claimed_by_other_customer(self, *, user_id: str, conversation_id: str) -> bool:
        with self.session() as conn:
            row = conn.execute(
                """
                SELECT 1 FROM customer_parcel_claims
                WHERE conversation_id = ? AND user_id != ?
                LIMIT 1
                """,
                (conversation_id, user_id),
            ).fetchone()
            return row is not None

    def list_customer_conversations(
        self,
        *,
        user_id: str,
        full_name: str,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        clean_name = (full_name or "").strip().lower()
        with self.session() as conn:
            rows = conn.execute(
                """
                SELECT DISTINCT c.* FROM conversations c
                LEFT JOIN customer_parcel_claims cl ON cl.conversation_id = c.id AND cl.user_id = ?
                WHERE cl.user_id IS NOT NULL
                   OR (
                     NOT EXISTS (
                       SELECT 1 FROM customer_parcel_claims cl_other
                       WHERE cl_other.conversation_id = c.id
                     )
                     AND ? != '' AND lower(trim(COALESCE(c.customer_name, ''))) = ?
                   )
                ORDER BY c.updated_at DESC
                LIMIT ?
                """,
                (user_id, clean_name, clean_name, limit),
            ).fetchall()
            return [self._row_to_conversation(r) for r in rows]

    def customer_owns_conversation(self, *, user_id: str, full_name: str, conversation_id: str) -> bool:
        clean_name = (full_name or "").strip().lower()
        with self.session() as conn:
            row = conn.execute(
                """
                SELECT 1 FROM conversations c
                LEFT JOIN customer_parcel_claims cl ON cl.conversation_id = c.id AND cl.user_id = ?
                WHERE c.id = ?
                  AND (
                    cl.user_id IS NOT NULL
                    OR (
                      NOT EXISTS (
                        SELECT 1 FROM customer_parcel_claims cl_other
                        WHERE cl_other.conversation_id = c.id
                      )
                      AND ? != '' AND lower(trim(COALESCE(c.customer_name, ''))) = ?
                    )
                  )
                LIMIT 1
                """,
                (user_id, conversation_id, clean_name, clean_name),
            ).fetchone()
            return row is not None

    def reset_runtime_data(
        self,
        *,
        keep_user_ids: list[str] | None = None,
        reset_brand_configs: bool = True,
        reset_customer_artifacts: bool = False,
    ) -> dict[str, int]:
        """Clear transactional delivery, chat, timeline, outbox, and optional brand/user runtime state."""
        keep_ids = [str(uid).strip() for uid in (keep_user_ids or []) if str(uid).strip()]
        with self.session() as conn:
            def _count(table: str, where: str = "", params: tuple[Any, ...] = ()) -> int:
                row = conn.execute(f"SELECT COUNT(*) FROM {table} {where}", params).fetchone()
                return int(row[0]) if row else 0

            cleared = {
                "conversations": _count("conversations"),
                "messages": _count("messages"),
                "timeline_events": _count("timeline_events"),
                "idempotent_outbox": _count("idempotent_outbox"),
                "voice_calls": _count("voice_calls"),
                "customer_parcel_claims": _count("customer_parcel_claims"),
                "poller_state": _count("poller_state"),
                "brand_configs": _count("brand_configs") if reset_brand_configs else 0,
            }

            conn.execute("DELETE FROM customer_parcel_claims")
            conn.execute("DELETE FROM messages")
            conn.execute("DELETE FROM timeline_events")
            conn.execute("DELETE FROM idempotent_outbox")
            conn.execute("DELETE FROM voice_calls")
            conn.execute("DELETE FROM poller_state")
            conn.execute("DELETE FROM conversations")
            if reset_brand_configs:
                conn.execute("DELETE FROM brand_configs")

            if reset_customer_artifacts or not keep_ids:
                conn.execute("DELETE FROM customer_wishlist")
                conn.execute("DELETE FROM customer_preferences")
                conn.execute("DELETE FROM customer_addresses")

            if keep_ids:
                placeholders = ",".join("?" for _ in keep_ids)
                if not reset_customer_artifacts:
                    conn.execute(f"DELETE FROM customer_wishlist WHERE user_id NOT IN ({placeholders})", tuple(keep_ids))
                    conn.execute(f"DELETE FROM customer_preferences WHERE user_id NOT IN ({placeholders})", tuple(keep_ids))
                    conn.execute(f"DELETE FROM customer_addresses WHERE user_id NOT IN ({placeholders})", tuple(keep_ids))
                users_removed = _count("users", f"WHERE id NOT IN ({placeholders})", tuple(keep_ids))
                conn.execute(f"DELETE FROM users WHERE id NOT IN ({placeholders})", tuple(keep_ids))
            else:
                users_removed = _count("users")
                conn.execute("DELETE FROM users")
            cleared["users_removed"] = users_removed
            return cleared
