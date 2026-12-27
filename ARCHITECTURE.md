# Architecture

Single FastAPI service + SQLite (WAL) + vanilla-JS front-ends. One process, one deployable container.

## 1. System diagram

```mermaid
flowchart LR
    subgraph TMS["Dellivery TMS (30 rpm, random 500s, paginated, drops responses)"]
        FEED["GET /v1/ndr"]
        WH["Webhook ndr.created"]
        WRITES["POST reattempt / address / payment-mode / rto / opt-out"]
        PIN["GET /v1/pincodes/{pin}"]
        SHIP["GET /v1/shipments/{awb}"]
    end

    subgraph APP["FastAPI service (app/)"]
        POLLER["NDRPoller\n(paged delta poll, de-dup by ndr_id)"]
        HOOK["/api/webhooks/tms"]
        ORCH["ConversationOrchestrator\n(agent.py)"]
        NLU["Deterministic NLU\n(nlu.py: EN / Hinglish / Hindi / Tamil)"]
        SAFE["Safety layer (pii.py)\nmask PII, no-promise guard, STOP"]
        LLM["PIISafeLLMClient\noptional Gemini fallback + TTS"]
        TMSC["TMSClient\nrate limit, retry/backoff, pagination,\nidempotent outbox, reconcile"]
        VOICE["Voice IVR (voice.py)\nTwiML + DTMF"]
        SSE["RealtimeHub (SSE)"]
        DB[("SQLite WAL\nconversations, messages,\ntimeline_events, idempotent_outbox ...")]
    end

    subgraph UI["Browser clients"]
        CUST["Customer chat / portal  /customer"]
        OPS["Ops console  /  (4 role portals)"]
        EVAL["Grader hooks\n/api/eval/conversations..."]
    end

    FEED --> POLLER --> ORCH
    WH --> HOOK --> ORCH
    CUST --> ORCH
    EVAL --> ORCH
    OPS <--> ORCH
    ORCH --> NLU
    ORCH --> SAFE
    ORCH -. "masked text only" .-> LLM
    ORCH --> VOICE
    ORCH --> PIN
    ORCH --> TMSC --> WRITES
    TMSC -. "after retries exhausted" .-> SHIP
    ORCH <--> DB
    TMSC <--> DB
    ORCH --> SSE --> CUST
    SSE --> OPS
```

Brief's expected flow: *NDR events (webhook or polling) → orchestrator → customer channel → TMS write-back → ops console*. Both ingestion paths are implemented because the TMS webhook is documented as unreliable.

## 2. Request flow for one customer reply

1. A message arrives from the customer chat, or from `POST /api/eval/conversations/{id}/messages`.
2. `safety` runs first: `STOP` → opt-out write-back and a permanent mute; abuse → polite close; refund/discount demands → deterministic "can't promise" redirect.
3. `nlu` extracts slot / address / landmark / pincode / prepaid / refusal in the customer's language. Only if the rules cannot classify the message *and* an API key is set does the masked-prompt LLM fallback run.
4. If an address was given, the pincode is checked against the TMS (`/v1/pincodes`), with a format-check fallback.
5. The agent **confirms back** and waits for an explicit yes. Only then does it call `TMSClient.execute_idempotent_write`.
6. The write, timeline event, message, cost, and status update are stored; an SSE event refreshes every open portal.
7. The HTTP call returns only after step 6, so the grader sees the final TMS state.

## 3. TMS write-back: why no double reschedules

`TMSClient.execute_idempotent_write` (`app/tms_client.py`):

1. Look up the `Idempotency-Key` (and, as a second guard, the same conversation + action with an identical payload) in `idempotent_outbox`. If already `succeeded`, return the stored response and **do not call the TMS**.
2. Persist a `pending` outbox row **before** the HTTP call.
3. Send with that `Idempotency-Key`. Up to 6 attempts; exponential backoff with jitter on 5xx, timeouts, transport errors and truncated bodies; `429` honours `Retry-After`; other 4xx fail fast.
4. A per-API-key token bucket keeps traffic at ≤ 29 requests/min.
5. If every attempt fails with a retryable error, **reconcile**: `GET /v1/shipments/{awb}` and check whether the change is already applied (e.g. `REATTEMPT_SCHEDULED` with the same date/slot). If yes, mark `succeeded` and return it. This covers "the TMS applied the write but lost every response".
6. Otherwise mark `failed`; *Retry Outbox* in the console re-drives failed rows with the same key.

Pagination: `fetch_all_ndrs` follows `next_page` at `per_page=50`.

## 4. Data model

SQLite file, created by `app/db.py`. `conversations` is the aggregate root: one row per NDR / shipment (`awb`).

```mermaid
erDiagram
    conversations ||--o{ messages : "has"
    conversations ||--o{ timeline_events : "audit trail (by awb)"
    conversations ||--o{ idempotent_outbox : "TMS writes"
    conversations ||--o{ voice_calls : "IVR attempts"
    conversations ||--o{ customer_parcel_claims : "owned by"
    users ||--o{ customer_parcel_claims : "claims"
    users ||--o{ user_sessions : "signs in"
    users ||--o{ customer_addresses : "saves"
    users ||--o{ customer_wishlist : "saves"
    users ||--|| customer_preferences : "has"
    brand_configs ||--o{ conversations : "rules by brand name"

    conversations {
        text id PK
        text awb
        text ndr_id
        text brand
        text reason_code
        text language
        text status "open, awaiting_confirmation, resolved, escalated, rto_confirmed, opted_out"
        text outcome_action
        text draft_json "in-progress slot/address, notes, priority"
        int reminder_sent
        int human_takeover
        int opted_out
        real cost_inr
    }
    messages {
        int id PK
        text conversation_id FK
        text sender "customer, agent, ops, voice"
        text text
        text masked_text
    }
    timeline_events {
        int id PK
        text awb
        text source "agent, tms, voice, ops, customer"
        text event
        text external_key UK
    }
    idempotent_outbox {
        text idempotency_key PK
        text conversation_id
        text action "reattempt, address_update, prepaid, rto, opt_out"
        text status "pending, succeeded, failed"
        int attempts
    }
    brand_configs {
        text brand PK
        text tone
        text allowed_actions_json
        text languages_json
        int voice_fallback_enabled
        int max_reattempt_days
    }
    voice_calls {
        text id PK
        text conversation_id
        text status
        text dtmf_choice
    }
    users {
        text id PK
        text email UK
        text role
        text password_hash
    }
```

Also: `poller_state` (key/value cursor), `user_sessions`, `customer_parcel_claims`, `customer_addresses`, `customer_wishlist`, `customer_preferences`.

**Roles → scope.** Roles are resolved in `main.py`: *customer* sees only parcels they own (`customer_parcel_claims`) through a minimised DTO with no ops fields; *brand* sees only its own brand with name/phone/street masked; *agent / lead / executive* see the ops console with progressively more admin actions (reassign, voice sweep, reset, RTO policy). The role checks are enforced server-side (403 on cross-role calls, covered by `tests/test_roles_voice_gemini.py`, `tests/test_customer_portal.py` and `tests/test_nlu_and_entities.py`); hiding buttons in the UI is not the control.

## 5. Safety design (M6)

- **PII masking in one place** (`app/pii.py`): phones, names, street/address heuristics. Used for the LLM prompt, the TTS script, stored `masked_text`, and a logging filter.
- **No false promises**: concession intents are redirected deterministically; any generated text passes `check_no_false_promises` before it can be sent.
- **STOP** writes the TMS opt-out, sets `opted_out`, and later sends are blocked (`tests/test_pii_and_safety.py::test_stop_opts_out_in_tms_and_blocks_all_future_replies`).
- **One reminder** maximum, then escalate (`handed_to_ops`) and optional voice IVR.
- **Human takeover** mutes the AI for that thread.

## 6. Trade-offs

| Decision | Chosen | Alternative | Why / cost |
|---|---|---|---|
| Understanding | Rules-first NLU, LLM as optional masked fallback | LLM-only | Deterministic, free, offline, auditable, no PII risk on the scored path. Cost: rules need upkeep for new phrasings; hidden-conversation accuracy is unproven beyond the 300 samples. |
| Ingestion | Webhook **and** polling | Webhook only | Kickoff call said the webhook drops events. Cost: polling spends rate-limit budget (kept low and de-duplicated). |
| Idempotency | DB outbox with key reuse + GET reconciliation | Trust HTTP retries | Survives lost responses (explicit test condition). Cost: extra table and a read after failures. |
| Storage | SQLite WAL, one node | Postgres + Redis | Zero-ops, reproducible in 5 days. Cost: single instance, needs a persistent disk; migration path below. |
| Real-time | SSE | WebSockets / polling | One-way fan-out is all that is needed and it passes proxies easily. Cost: long-lived connections on the host. |
| Channel | WhatsApp-style web chat | Meta BSP / Twilio | Avoids template approval and KYC in week 1. The orchestrator is channel-agnostic so a BSP is an adapter. |
| Voice | Simulated IVR (script + TTS + TwiML/DTMF handlers) | Real outbound dialling | No telephony account was available. Marked **Partial** in the README. |
| Front-end | Vanilla JS/CSS served by FastAPI | React SPA + build | No build step, one container. Cost: large hand-written `app.js`, no component reuse. |
| Auth | Cookie/bearer sessions, seeded demo users | SSO / OIDC | Enough to prove role isolation. Cost: shared demo password (documented as demo-only). |

## 7. Known gaps and the path to production

- `POST /api/webhooks/tms` is unauthenticated → verify an HMAC signature.
- TMS keys are stored per conversation in plain text → move to a secrets store, encrypt at rest.
- SQLite → Postgres; move the outbox drain and reminder/voice sweeps to a durable queue (e.g. a worker with Redis) so they survive restarts and scale horizontally.
- Voice → connect a telephony provider using the existing TwiML endpoints.
- Add structured metrics (RTO delta by brand, reply rate by language, duplicate-write count = 0) for the week-1 rollout described in [docs/walkthrough_notes.md](docs/walkthrough_notes.md).
