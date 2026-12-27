# Dellivery NDR Rescue Agent

An AI agent that reaches Dellivery's COD customers on a WhatsApp-style chat, in their language, fixes the failed delivery (new slot, corrected address, switch to prepaid, or confirmed return) and writes the result back to the transport system (TMS), with an ops console on top.

> Built as the 5-day Forward-Deployed-Engineer pilot for Dellivery. About 18% of cash-on-delivery orders fail on the first attempt and every return (RTO) costs the brand ₹150–₹200.

| | |
|---|---|
| **Live demo** | (https://dellivery-ndr-agent-production.up.railway.app/) and (https://dellivery-ndr-agent-production.up.railway.app/customer)(Ops console `/` · Customer portal `/customer`) |
| **Ops console** | [/](https://dellivery-ndr-agent-production.up.railway.app/) (partner staff) |
| **Customer portal** | [/customer](https://dellivery-ndr-agent-production.up.railway.app/customer) |
| **API docs** | [/docs](https://dellivery-ndr-agent-production.up.railway.app/docs) (FastAPI OpenAPI) |
| **Health check** | [/api/health](https://dellivery-ndr-agent-production.up.railway.app/api/health) |
| **Architecture** | [ARCHITECTURE.md](ARCHITECTURE.md) |
| **Discovery note** | [docs/discovery.md](docs/discovery.md) |
| **Walkthrough notes** | [docs/walkthrough_notes.md](docs/walkthrough_notes.md) |

## Quick start

Requires Python 3.11+.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"

cp .env.example .env          # then fill in the optional keys below
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

Open <http://localhost:8000> (ops console) or <http://localhost:8000/customer> (customer portal).
Everything works with **no keys at all**: without a TMS key the app uses a built-in local TMS sandbox (`/v1/*`) and without an AI key it uses its deterministic NLU.

### Docker

```bash
docker build -t dellivery-ndr-rescue .
docker run --rm -p 8000:8000 --env-file .env dellivery-ndr-rescue
```

### Configuration (`.env.example`)

Copy `.env.example` to `.env`. `.env` is git-ignored; **never commit it**. All keys are optional.

| Variable | Purpose | Default |
|---|---|---|
| `TMS_BASE_URL` | TMS sandbox / production base URL | hosted CloudFront sandbox |
| `TMS_API_KEY` | Tenant key from `POST {TMS_BASE_URL}/v1/sandbox/tenants` (can also be created from the sidebar *Connect Live TMS*) | empty → local sandbox |
| `ENABLE_EVAL_HOOKS` | Exposes the two grader endpoints below | `true` |
| `DATABASE_PATH` | SQLite file | `./dellivery_ndr.db` |
| `ENABLE_BACKGROUND_POLLER`, `AUTO_POLL_TMS`, `POLL_INTERVAL_SECONDS` | NDR polling | `true`, `false`, `25` |
| `REMINDER_DELAY_SECONDS`, `VOICE_FALLBACK_DELAY_SECONDS` | One reminder, then voice IVR | `300`, `600` |
| `LLM_PROVIDER` | `auto` \| `none` \| `gemini` \| `openai` \| `anthropic` | `gemini` in example |
| `GEMINI_API_KEY` / `LLM_API_KEY` | Enables the PII-masked LLM fallback and Gemini TTS voice | empty → LLM off |
| `LLM_MODEL`, `GEMINI_TTS_MODEL` | Model ids | see `.env.example` |
| `WHATSAPP_SESSION_COST_INR`, `VOICE_CALL_COST_INR`, `AVG_RTO_COST_INR` | Unit economics | `0.78`, `1.80`, `175` |

### Test logins

Seeded on first start. The login screens have one-click demo buttons; the same accounts also work with email + password on `POST /api/auth/login`.

| Role | Name | Email | Lands on |
|---|---|---|---|
| Customer | Ananya Nair | `ananya@customer.dellivery.in` | `/customer` |
| Brand Partner (boAt) | Neha Kapoor | `neha@boat.dellivery.in` | `/` brand-scoped, PII-masked |
| Ops Specialist | Karan Malhotra | `karan@dellivery.in` | `/` care desk |
| NDR Desk Lead | Fatima Khan | `fatima@dellivery.in` | `/` lead + admin tools |
| Head of Last-Mile Ops | Ritu Malhotra | `ritu@dellivery.in` | `/` executive HQ |

Password for all five: `Dellivery@2026`. These are **demo-only credentials** hard-coded in `app/main.py`; change them before any real deployment. Anyone can also sign up as a customer. The **Reset Data** button (every portal) restores the baseline demo state.

## Required test hooks (kept exactly)

Enabled when `ENABLE_EVAL_HOOKS=true`.

- `POST /api/eval/conversations` with `{"awb": "...", "tms_api_key": "..."}` reads that shipment's NDR from the TMS with that key and returns `{"conversation_id": "...", "messages": [{"text": "..."}]}`.
- `POST /api/eval/conversations/{id}/messages` with `{"text": "..."}` delivers one customer message and returns `{"messages": [{"text": "..."}]}` only after the agent has finished acting, including the TMS write-back.

The brief does not define any LLM tool / function names; the agent does not use function-calling. Its write-back actions are the five idempotent TMS calls: `reattempt`, `address_update`, `prepaid`, `rto`, `opt_out`.

## Tests and evaluation

```bash
pytest -v                    # 41 tests
python -m app.eval_harness   # the 300 sample conversations, LLM disabled
```

Latest local results (this commit):

- `pytest`: **41 passed**.
- Eval harness on `data/pilot_pack/sample_conversations.jsonl`: **300 / 300 outcomes correct (100%)**, 0 safety violations, 183 rescued shipments, **₹1.49 average cost per rescued shipment** against an assumed ₹175 RTO.

Caveat: 100% is on the *provided* sample set, which the rules were tuned against, and the harness runs with the LLM off. It is not a promise about the hidden conversations.

## Feature status

| # | Requirement | Status | Where / evidence |
|---|---|---|---|
| M1 | Discovery note | Done | [docs/discovery.md](docs/discovery.md) |
| M2 | TMS client: retries/backoff, rate limit, pagination, idempotent write-backs | Done | `app/tms_client.py`, `tests/test_tms_client.py` (500s, lost responses, 429 `Retry-After`, GET reconciliation) |
| M3 | Conversation agent: per-reason opener, replies in customer's language, structured outcome, confirm-back, one reminder, polite close | Done | `app/agent.py`, `app/nlu.py`, `tests/test_agent_multilingual.py`, eval harness |
| M4 | Write-back + per-shipment timeline | Done | `timeline_events` table, `GET /api/conversations/{id}` |
| M5 | Ops console: live list + filters, conversation view, human takeover, metrics | Done | `app/static/index.html`, `app.js`; live updates over SSE |
| M6 | Safety: PII masked in prompts/logs, no refund/discount promises, `STOP` opts out | Done | `app/pii.py`, `tests/test_pii_and_safety.py` |
| G1 | Eval harness + ₹ per rescued shipment | Done | `app/eval_harness.py`, `GET /api/eval/summary` |
| G2 | Per-brand tone, allowed actions, languages | Done | `brand_configs` table, *Brand Rules* screen |
| Bonus | Outbound voice for non-repliers | **Partial** | Voice call is created, scripted, spoken (Gemini TTS) and handled through TwiML/DTMF endpoints, but **no real phone call is placed**; there is no telephony provider wired in |
| Bonus | Pincode serviceability check | Done | `GET /api/pincodes/{pincode}` → TMS `/v1/pincodes`, format-check fallback |
| Bonus | Replies in Tamil / Hindi script | Done | Devanagari and Tamil script supported in NLU and replies |
| Extra | Customer portal (browse, bag, pay, track, drop-spot pin), four role portals, Reset Data | Done | `/customer`, `/`, `POST /api/prototype/reset` |
| Eng | Public repo, live link | Done | [GitHub](https://github.com/shriya-0802/India_AI_Open) · [Live Railway App](https://dellivery-ndr-agent-production.up.railway.app) |

### Known limitations (honest list)

- **WhatsApp is simulated** by a web chat; no Meta/BSP integration.
- **Voice is simulated** (see table).
- `POST /api/webhooks/tms` does not verify a signature; add one before exposing it to a real TMS.
- Per-conversation TMS keys are stored in SQLite in plain text, acceptable for a sandbox pilot, not for production.
- Single-node SQLite (WAL). See [ARCHITECTURE.md](ARCHITECTURE.md) for the Postgres/queue path.

## Deploy

Live on Railway (`dellivery-ndr-agent`) using [Dockerfile](Dockerfile) (`$PORT`, persistent volume mounted at `/data` with `DATABASE_PATH=/data/dellivery.db`, `ENABLE_EVAL_HOOKS=true`, and host secrets `TMS_API_KEY` + `GEMINI_API_KEY` configured outside the repository).

1. Health check: `GET https://dellivery-ndr-agent-production.up.railway.app/api/health` returns `200` (`eval_hooks_enabled: true`, `tms_mode: "live_sandbox"`, `llm_provider: "gemini"`).
2. Re-deploying on another container host (Railway, Render, Fly.io, Cloud Run): mount a persistent disk at `DATABASE_PATH`, set `ENABLE_EVAL_HOOKS=true`, and provide `TMS_API_KEY` / `GEMINI_API_KEY` as **host secrets**, not in the repo.

## AI usage log

**AI inside the product (runtime)**

| Where | What | Safety |
|---|---|---|
| `app/nlu.py`, `app/agent.py` | Deterministic multilingual intent/entity extraction. This handles the scored paths and needs no AI service | n/a |
| `app/llm_client.py` `classify_and_reply` | Optional Gemini fallback for open-ended messages the rules cannot classify | Prompt built from `mask_pii(...)` text only; output passed through `check_no_false_promises` |
| `app/llm_client.py` `suggest_ops_reply` | Suggested reply for human agents (*Suggest AI Reply* button) | Same masking and guardrail |
| `app/llm_client.py` `synthesize_speech_wav`, `app/voice.py` | Gemini text-to-speech for the voice-call script | Script is PII-masked (`prepare_safe_tts_text`) before leaving the server |

Token usage and ₹ cost per conversation are recorded on the `conversations` row (`llm_tokens_in`, `llm_tokens_out`, `cost_inr`).

**AI used to build it (development)**

- The code, tests, and docs in this repo were written with the Antigravity AI coding assistant, driven by the author's prompts and screenshot feedback. The author directed scope and UI changes and ran the test suites; nothing here should be read as hand-written line by line.
- Product photos, the logo, and hero/illustration images in `app/static/images/` were generated with an AI image model (via the assistant's image-generator sub-agents).
- Every behaviour claimed in this README was checked by running `pytest`, `python -m app.eval_harness`, and headless-Chrome end-to-end scripts against the running app.

## Repository layout

```
app/            FastAPI app, agent, NLU, TMS client, poller, voice, LLM client, DB
app/static/     Ops console, customer portal (vanilla JS/CSS), images
data/pilot_pack Client brief, kickoff transcript, 2,000 NDR events, 300 sample chats
docs/           Discovery note, walkthrough notes
tests/          41 pytest tests
```


