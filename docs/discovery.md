# Dellivery NDR Rescue Pilot — Discovery & Scoping Note

**Author:** Forward Deployed Engineer (5-Day Placement)  
**Client Stakeholders:** Ritu Malhotra (Head of Last-Mile Ops), Fatima (NDR Desk Lead), Karan (TMS Engineering)  
**Pilot Scope:** 5–10 initial D2C brands (out of 2,000), targeting COD first-attempt NDRs (~18% failure rate)

---

## 1. Users & Stakeholders
- **End Customers (COD Shoppers):** Receive outreach on WhatsApp-style chat within minutes of a failed delivery. Reply in English, Hinglish (Roman script), Hindi (Devanagari), or Tamil (Tamil script). Need low-friction resolution without spam.
- **NDR Ops Desk (Fatima's 40-person team, Gurugram):** Currently overwhelmed dialing from spreadsheets. Need a single live console to monitor AI chats, review full shipment timelines, handle escalated/unresponsive/abusive threads, and take over or override decisions.
- **Head of Last-Mile Ops (Ritu Malhotra):** Needs measurable RTO reduction, strict courier compliance (zero double-bookings), zero unauthorized brand concessions, and clear unit economics (< ₹10 per rescued shipment vs ₹150–₹200 RTO freight loss).
- **TMS & Couriers (Karan's system + field riders):** Legacy TMS capped at 30 req/min per API key with intermittent 5xx failures and dropped webhooks. Courier run sheets depend on accurate, non-duplicated write-backs (`reattempt`, `address`, `payment-mode`, `rto`).

---

## 2. Today's Process & Pain Points
1. Courier marks COD delivery attempt as failed (`CUSTOMER_NOT_REACHABLE`, `ADDRESS_ISSUE`, `COD_NOT_READY`, `CUSTOMER_REFUSED`, `FUTURE_DELIVERY_REQUESTED`).
2. Events land in the TMS NDR feed; Fatima's 40 agents export/work spreadsheets manually.
3. **Only ~35% of customers are reached**, often hours later—after the hub/courier has already triggered RTO.
4. **31% baseline RTO rate** on pilot brands, costing **₹150–₹200 per RTO** in two-way freight and driving brand churn.
5. Manual retries on legacy TMS previously caused duplicate courier reschedules (penalized), and ad-hoc discount promises triggered brand chargebacks.

---

## 3. Pilot Success Metrics (4-Week Target)
| Metric | Baseline | 4-Week Pilot Target | Guardrail / Cost |
| :--- | :--- | :--- | :--- |
| **RTO Rate (Pilot Brands)** | 31% | **< 24%** | Zero unauthorized discount/refund promises |
| **Customer Contact Rate (< 30 min)** | ~35% (manual) | **> 80%** automated outreach within 5 min | Max 1 reminder; instant honor of `STOP` opt-out |
| **Re-attempt Delivery Success** | Manual baseline | **> 70%** | Zero double-bookings; no Sunday / >3-day slots |
| **Median Time to Resolve (NDR → TMS)** | Hours / Next day | **< 2 hours** (chat < 5 min) | 100% full per-shipment audit timeline |
| **Cost per Rescued Shipment** | High manual ops | **< ₹10 / rescued AWB** (target ~₹0.90–₹1.50) | Net ₹148+ saved per ₹150–₹200 RTO avoided |

---

## 4. Scope & Non-Scope (5-Day Placement)

### In Scope (Pilot v1)
- **Resilient TMS Ingestion & Write-back:** Webhook receiver (`ndr.created`) backed by paginated polling (`per_page=50`), per-key rate limiting (≤ 30 rpm + `Retry-After`), exponential backoff on 5xx/dropped responses, and DB-backed `Idempotency-Key` outbox.
- **Multilingual AI Chat Agent:** Tailored openings per `reason_code`; replies in English, Hindi (Devanagari), Hinglish, and Tamil; collects and confirms back slot (`today` to `+3 days` IST, no Sundays; `morning|afternoon|evening`), address (`line1`, `landmark`, live `pincode` serviceability check), prepaid UPI switch, or RTO.
- **Safety & Policy Engine:** PII masking (phone, name, addresses) before LLM prompts & logs; strict ban on refund/discount promises; 1 reminder then ops handoff; immediate `STOP` opt-out; polite de-escalation on abuse.
- **Ops Console + Brand Config + Eval:** Live filterable queue, WhatsApp-style customer chat & thread viewer, human takeover/manual reply, full shipment timeline, metrics dashboard, per-brand tone/action/language config, outbound voice fallback for non-responders, and 300-conversation eval harness.

### Out of Scope (Non-Scope for Pilot)
- **Direct WhatsApp Business API BSP billing / Meta template approval** (simulated via WhatsApp-style web chat + webhook adapter ready for BSP swap).
- **Live payment gateway settlement** (TMS generates `payment_link` via `/payment-mode`; settlement polling/reconciliation is Phase 2).
- **Automated courier dispatch routing or hub capacity forecasting** (we respect the TMS's 3-day non-Sunday slot rules).
- **Automated refunds, partial discounts, or brand-funded credit notes** (explicitly prohibited; escalated to human ops/brand desk).
- **Languages beyond EN/HI/Hinglish/TA** (e.g., Bengali, Marathi, Telugu deferred to Phase 2 expansion).

---

## 5. Key Risks & Mitigations
1. **Duplicate Reschedules / Lost Write Responses:** TMS drops responses or returns 500s after applying a write.  
   *Mitigation:* Persist a deterministic `Idempotency-Key` per logical write in SQLite outbox before HTTP dispatch; reuse across retries; reconcile via `GET /v1/shipments/{awb}` if retries exhaust.
2. **TMS Rate Limit Exhaustion (30 rpm per key):** Polling + concurrent chats can trigger 429s.  
   *Mitigation:* Per-API-key token bucket rate limiter + adaptive `Retry-After` backoff + webhook-first with low-frequency delta polling.
3. **PII Leakage to Third-Party LLMs / Logs:** Legal forbids customer phones/addresses in 3P AI logs.  
   *Mitigation:* Scrub all phones/names/addresses before LLM calls and in logging filters; run local deterministic NLU extraction for sensitive address fields so raw PII never leaves the boundary.
4. **False Promises / Brand Penalties:** AI offering 10% off or promising refunds triggers brand chargebacks.  
   *Mitigation:* Intent classifier detects concession demands (`no_promise`), plus deterministic output guardrail blocks any promise language before sending.
5. **Customer Fatigue / Regulatory Non-Compliance:** Repeated pings or ignoring `STOP`.  
   *Mitigation:* Hard cap of 1 reminder per conversation before ops handoff; `STOP` writes `/opt-out` immediately and locks outbound messaging.
