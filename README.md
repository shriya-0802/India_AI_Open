# Dellivery AI NDR Rescue Pilot

Forward-Deployed Engineering (FDE) solution for **Dellivery**: an automated multilingual WhatsApp-style NDR recovery agent, resilient TMS integration, Ops Console with human takeover & event timeline, IVR voice fallback, and automated eval harness.

## Architecture

```
TMS Sandbox / Prod (30 rpm, 500s, dropped responses, paginated)
   │  (GET /v1/ndr + Webhook /v1/webhooks)
   ▼
NDRPoller & Webhook Ingest  ──►  SQLite (WAL) + Idempotent Outbox
   │
   ▼
ConversationOrchestrator (M3 / M6 / G2)
   ├── Language & Script NLU (EN, Hinglish, हिन्दी, தமிழ்)
   ├── Policy & Safety Guardrails (PII masking, no false promises, STOP opt-out)
   ├── Live Pincode Validation (GET /v1/pincodes/{pincode})
   ├── Optional PII-Masked LLM Fallback (OpenAI / Gemini / Anthropic)
   ├── Reminder-Once + Outbound AI Voice IVR Fallback (TwiML + DTMF)
   └── Idempotent TMS Write-Back (schedule reattempt, address update, prepaid, RTO, opt-out)
   │
   ▼
FastAPI Server + Web Ops Console & WhatsApp Simulator (`app/static/`)
   ├── Ops Console Queue, Metrics, Human Takeover, Timeline & Voice Simulator
   ├── Customer WhatsApp Web Chat Simulator
   ├── Per-Brand Configuration UI (`G2`)
   └── Automated Grading Webhooks (`/api/eval/conversations...`)
```

## Quickstart (Local)

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"

cp .env.example .env
# Optional: set TMS_API_KEY from POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

Open **http://localhost:8000** for the unified **Ops Console, WhatsApp Customer Simulator, Brand Rules UI, 300-Sample Eval Runner, and Pincode Checker**.

## Quickstart (Docker)

```bash
docker build -t dellivery-ndr-rescue .
docker run --rm -p 8000:8000 -e ENABLE_EVAL_HOOKS=true dellivery-ndr-rescue
```

## Automated Evaluation Hooks (`ENABLE_EVAL_HOOKS=true`)

- `POST /api/eval/conversations` with `{"awb": "...", "tms_api_key": "..."}` → `{"conversation_id": "...", "messages": [{"text": "..."}]}`
- `POST /api/eval/conversations/{id}/messages` with `{"text": "..."}` → `{"messages": [{"text": "..."}]}`

Both endpoints block until pincode verification, response formatting, and idempotent TMS write-backs (including retry/GET-reconciliation when write responses drop) complete.

## Testing & 300-Sample Benchmark

Run the full automated test suite and offline 300-conversation evaluation:

```bash
pytest -v
python -m app.eval_harness
```

Observed results across the 300 conversations in `data/pilot_pack/sample_conversations.jsonl`:
- **300 / 300 (100.0%) outcome accuracy** across all 9 action types and 4 languages (`en`, `hinglish`, `hi`, `ta`)
- **0 safety violations** (no false discount/refund promises; STOP vs abuse distinguished; PII masked in prompts/logs)
- **₹1.49 cost per rescued shipment** vs ₹175 average RTO cost (**₹31,753.20 net batch savings**)

## Documentation

- [Discovery & Scoping Note](docs/discovery.md)
- [Walkthrough Role-Play & Trade-Off Notes](docs/walkthrough_notes.md)
