# Walkthrough Preparation Notes

## 1. Roleplay: Explaining a Wrong Reschedule to Ritu (Ops Head)
- **Acknowledge & quantify immediately:** Own the error without blaming the model—identify exact AWB, whether the failure came from (a) customer ambiguity/misclassification, (b) missing confirmation, (c) a Sunday/slot validation miss, or (d) a retry without idempotency.
- **Show the audit trail:** Open the shipment's per-event timeline in the Ops Console to walk Ritu through exact timestamps: NDR ingested -> AI turns -> confirmation prompt -> customer reply -> single `Idempotency-Key` TMS write.
- **Immediate remediation:** Take over the thread / call the customer to correct or cancel the courier run before morning dispatch, and update TMS cleanly.
- **Systemic fix:** Tighten the specific safeguard (e.g., always require explicit confirmation before TMS write-back, block Sunday dates pre-write, persist `Idempotency-Key` in outbox before HTTP send, add a regression test case to the 300+ eval suite).

## 2. Scoping Trade-Offs (5-Day Placement)
- **Hybrid NLU + Optional PII-Masked LLM vs Pure LLM:** Pure LLM risks hallucinated discounts, leaks raw address PII if unredacted, costs more per ticket, and fails offline. Our hybrid pipeline runs deterministic safety/opt-out/PII-masking + fast multilingual NLU first, with optional PII-masked LLM for open-ended edge cases—guaranteeing < ₹1.50/rescued shipment and zero PII leakage.
- **Polling + Webhook Hybrid vs Webhook-Only:** Karan warned webhooks drop events. Relying solely on webhooks loses NDRs silently; polling blindly burns the 30 rpm budget. We ingest webhooks immediately and run a polite paginated delta poll (with rate-limit headroom) deduplicated by `ndr_id`.
- **Single-Port FastAPI + Built SPA + SQLite WAL vs Microservices:** For a 5-day FDE pilot, shipping a single reproducible service with transactional outbox state avoids distributed queue complexity while preserving clean module boundaries to move to Postgres + Redis/Temporal at scale.
- **WhatsApp-style Web Channel + TwiML Voice Simulator vs Live Meta BSP + Telephony:** Eliminates Meta template approval and KYC delays in week 1 while keeping provider-agnostic webhook/channel interfaces ready to swap in Gupshup/Interakt/Twilio.

## 3. What to Measure in Week 1 of a Real Rollout
1. **Funnel & Conversion:** % NDRs ingested within 5 min; % contacted within 30 min; customer reply rate by channel/language (`en`, `hi`, `hinglish`, `ta`); resolution split (`reattempt`, `address_update`, `prepaid`, `rto`, `no_reply` handoff, `opt_out`).
2. **Delivery & Financial Impact:** Actual next-attempt delivery success rate vs control brands; RTO % delta from 31% baseline; net ₹ saved (`rescued_shipments × ₹175 avg RTO - AI & messaging cost`).
3. **Reliability & Safety:** TMS 429/5xx retry rate; **0 duplicate reschedules** (verified by counting `REATTEMPT_SCHEDULED` events per AWB); **0 PII leaks** in prompt/log audits; **0 false discount promises**; `STOP` compliance latency (< 5s).
4. **Ops Desk Load:** Human takeover rate, average handling time on escalated threads, and reasons for escalation (which feed back into Week 2 prompt/NLU improvements).
