/** Swiggy / Zomato / Blinkit style daylight charts, hub route map, status stepper, and merchant cards. */

import { esc, formatSignedInr, humanIssue, humanLang, statusBadge } from "./api.js?v=22";

const STAGE_ICONS = {
  check: '<svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none"><path d="M3.5 8.5L6.5 11.5L12.5 4.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  alert: '<svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none"><circle cx="8" cy="8" r="5.2" stroke="currentColor" stroke-width="1.6"/><path d="M8 5.2v3.3M8 10.8h.01" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  chat: '<svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none"><path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5A1.5 1.5 0 0 1 11.5 11H6.5L3.5 13.5V4.5z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>',
  verify: '<svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none"><circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.5"/><path d="M5.8 8.2L7.3 9.7L10.3 6.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  sync: '<svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none"><path d="M2.5 8a5.5 5.5 0 0 1 9.4-3.9M13.5 8a5.5 5.5 0 0 1-9.4 3.9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M12 1.8v2.5H9.5M4 14.2v-2.5h2.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

/** Render 4-step connected order recovery progress bar. */
export function renderStageTracker(container, conv, messages = []) {
  if (!container) return;
  if (!conv) {
    container.innerHTML = "";
    return;
  }

  const st = conv.status || "open";
  const customerReplied = messages.some((m) => m.sender === "customer");
  const isFinal = ["resolved", "rto_confirmed", "opted_out", "escalated"].includes(st);
  const activeStep = isFinal ? 4 : st === "awaiting_confirmation" || customerReplied ? 3 : 2;
  const fillPct = activeStep === 4 ? 100 : ((activeStep - 1) / 3) * 100;

  const steps = [
    { n: 1, label: "Hold", icon: STAGE_ICONS.alert },
    { n: 2, label: "Reached", icon: STAGE_ICONS.chat },
    { n: 3, label: "Confirmed", icon: STAGE_ICONS.verify },
    {
      n: 4,
      label: st === "rto_confirmed" ? "Returning" : st === "escalated" ? "Care Desk" : "Scheduled",
      icon: STAGE_ICONS.sync,
    },
  ];

  container.innerHTML = `
    <div class="stage-track" role="list" aria-label="Delivery recovery progress" style="--stage-fill: ${fillPct}%">
      <div class="stage-rail" aria-hidden="true"><div class="stage-rail-fill"></div></div>
      ${steps
        .map((s) => {
          const done = s.n < activeStep || (activeStep === 4 && s.n === 4);
          const cur = s.n === activeStep && activeStep < 4;
          const cls = done ? "is-done" : cur ? "is-active" : "";
          return `
            <div class="stage-step ${cls}" role="listitem">
              <span class="stage-dot">${done ? STAGE_ICONS.check : s.icon}</span>
              <span class="stage-name">${esc(s.label)}</span>
            </div>
          `;
        })
        .join("")}
    </div>
  `;
}

/** Update circular Swiggy-orange progress ring on Business Summary card. */
export function updateOverviewRing(rescuedPct) {
  const pct = Math.max(0, Math.min(100, Number(rescuedPct || 0)));
  const circumference = 251.33;
  const arc = document.getElementById("overview-ring-arc");
  if (arc) {
    arc.style.strokeDashoffset = String(circumference - (circumference * pct) / 100);
  }
  const ringPctEl = document.getElementById("overview-ring-pct");
  if (ringPctEl) {
    ringPctEl.textContent = `${Math.round(pct)}%`;
  }
}

/** Render single proportional allocation bar + hairline-divided clickable outcome rows. */
export function renderOutcomeBreakdown(container, metrics, onStatusPick = null) {
  if (!container || !metrics) return;
  const total = Math.max(1, metrics.total_conversations);
  const rows = [
    {
      status: "resolved",
      label: "Rescued deliveries (Slot / Address / UPI)",
      count: metrics.rescued_count || 0,
      tone: "is-green",
      dotColor: "#0c831f",
    },
    {
      status: "open",
      label: "Awaiting shopper reply / confirmation",
      count: (metrics.open_count || 0) + (metrics.awaiting_confirmation_count || 0),
      tone: "is-orange",
      dotColor: "#fc8019",
    },
    {
      status: "escalated",
      label: "Assigned to Partner Care Desk",
      count: metrics.escalated_count || 0,
      tone: "is-amber",
      dotColor: "#d97706",
    },
    {
      status: "rto_confirmed",
      label: "Returning to store (RTO) & unsubscribed",
      count: (metrics.rto_count || 0) + (metrics.opted_out_count || 0),
      tone: "is-red",
      dotColor: "#e23744",
    },
  ];

  const chatRescued = Math.max(0, (metrics.rescued_count || 0) - (metrics.voice_calls_count || 0));
  const voiceCalls = metrics.voice_calls_count || 0;
  const humanOps = metrics.escalated_count || 0;
  const activeTotal = Math.max(0, metrics.total_conversations || 0);

  const allocSegments = rows
    .filter((r) => r.count > 0 && activeTotal > 0)
    .map((r) => {
      const exactPct = (r.count / activeTotal) * 100;
      return `<div class="alloc-seg seg-${r.tone.replace("is-", "")}" style="inline-size:${exactPct.toFixed(2)}%" title="${esc(r.label)}: ${r.count}"></div>`;
    })
    .join("");

  container.innerHTML =
    `
      <div class="outcome-alloc-bar" role="img" aria-label="Delivery outcome split">
        ${allocSegments || '<div class="alloc-seg seg-empty" style="inline-size:100%"></div>'}
      </div>
      <div class="outcome-ledger-list">
        ${rows
          .map((r) => {
            const share = activeTotal ? Math.round((r.count / total) * 100) : 0;
            return `
              <button type="button" class="dist-btn-row" data-outcome-status="${esc(r.status)}">
                <span class="dist-row-label">
                  <span class="legend-dot" style="background:${r.dotColor}" aria-hidden="true"></span>
                  <span>${esc(r.label)}</span>
                </span>
                <span class="dist-row-nums mono-num">
                  <strong>${r.count}</strong>
                  <span class="dist-share-muted">${share}%</span>
                  <span class="row-chev" aria-hidden="true">→</span>
                </span>
              </button>
            `;
          })
          .join("")}
      </div>
      <div class="channel-mix-strip">
        <span class="channel-mix-title">Channel Mix</span>
        <div class="channel-mix-items mono-num">
          <span><i class="legend-dot" style="background:#0c831f"></i><strong>${chatRescued}</strong> WhatsApp chat</span>
          <span><i class="legend-dot" style="background:#fc8019"></i><strong>${voiceCalls}</strong> Voice IVR</span>
          <span><i class="legend-dot" style="background:#d97706"></i><strong>${humanOps}</strong> Care desk</span>
        </div>
      </div>
    `;

  if (typeof onStatusPick === "function") {
    container.querySelectorAll("[data-outcome-status]").forEach((btn) => {
      btn.addEventListener("click", () => onStatusPick(btn.dataset.outcomeStatus));
    });
  }
}

/** Render 4-column vertical step-down waterfall chart + Freight Settlement ledger. */
export function renderRecoveryTrajectory(container, metrics) {
  if (!container || !metrics) return;
  const total = metrics.total_conversations || 0;
  const denom = Math.max(1, total);
  const rescued = metrics.rescued_count || 0;
  const reached = total;
  const engaged = Math.min(total, rescued + (metrics.awaiting_confirmation_count || 0) + (metrics.escalated_count || 0));

  const stages = [
    { short: "COD Hold", label: "1. Missed", count: total, tone: "is-slate" },
    { short: "Reached", label: "2. Contacted", count: reached, tone: "is-orange" },
    { short: "Engaged", label: "3. Replied", count: engaged, tone: "is-amber" },
    { short: "Dispatched", label: "4. Rescued", count: rescued, tone: "is-green" },
  ];

  container.innerHTML = `
    <div class="waterfall-chart-wrap">
      <div class="waterfall-grid-lines" aria-hidden="true">
        <span></span><span></span><span></span>
      </div>
      <div class="waterfall-cols">
        ${stages
          .map((st) => {
            const pct = total ? Math.round((st.count / denom) * 100) : 0;
            const colH = total ? Math.max(st.count > 0 ? 6 : 0, Math.round((st.count / denom) * 100)) : 0;
            return `
              <div class="funnel-stage-row waterfall-col">
                <div class="waterfall-val mono-num">
                  <strong>${st.count}</strong>
                  <span>${pct}%</span>
                </div>
                <div class="waterfall-track">
                  <div class="waterfall-fill ${st.tone}" style="block-size:${colH}%"></div>
                </div>
                <span class="waterfall-label">${esc(st.label)}</span>
              </div>
            `;
          })
          .join("")}
      </div>
    </div>
    <div class="roi-ledger-strip">
      <div class="roi-ledger-cell">
        <span>RTO Cost Avoided</span>
        <strong class="mono-num text-green">${formatSignedInr(metrics.gross_rto_savings_inr)}</strong>
      </div>
      <div class="roi-ledger-cell">
        <span>Outreach Spend</span>
        <strong class="mono-num">${formatSignedInr(metrics.total_cost_inr)}</strong>
      </div>
      <div class="roi-ledger-cell is-net">
        <span>Net Saved</span>
        <strong class="mono-num text-green">${formatSignedInr(metrics.net_savings_inr)}</strong>
      </div>
    </div>
  `;
}

/** Render hairline-divided Desk Attention priority queue clickable into Inbox. */
export function renderDeskAttentionCard(container, conversations, avatarClassFn, initialsFn, onPickConv) {
  if (!container) return;
  const rank = { escalated: 0, awaiting_confirmation: 1, open: 2 };
  const pending = (conversations || [])
    .filter((c) => c.status === "escalated" || c.status === "awaiting_confirmation" || c.status === "open" || c.handed_to_ops)
    .sort((a, b) => (rank[a.status] ?? 3) - (rank[b.status] ?? 3))
    .slice(0, 5);

  if (!pending.length) {
    container.innerHTML = `<div class="desk-clear-note">No escalations or pending holds in queue right now.</div>`;
    return;
  }

  container.innerHTML = `
    <ul class="attention-queue-list" role="list">
      ${pending
        .map((c) => {
          const name = c.customer_name || "Customer";
          const city = c.city || c.pincode || "";
          return `
            <li>
              <button type="button" class="attention-row-btn" data-att-id="${esc(c.id)}">
                <span class="avatar-circle avatar-sm ${avatarClassFn(name + c.brand)}" aria-hidden="true">${esc(initialsFn(name))}</span>
                <span class="attention-row-main">
                  <span class="attention-row-top">
                    <strong>${esc(name)}</strong>
                    <span class="muted-xs">${esc(c.brand)}${city ? ` · ${esc(city)}` : ""}</span>
                  </span>
                  <span class="attention-row-sub">${esc(humanIssue(c.reason_code))} · ₹${Math.round(c.cod_amount || 0)} COD</span>
                </span>
                <span class="attention-row-right">
                  ${statusBadge(c)}
                  <span class="att-arrow" aria-hidden="true">→</span>
                </span>
              </button>
            </li>
          `;
        })
        .join("")}
    </ul>
  `;

  if (typeof onPickConv === "function") {
    container.querySelectorAll("[data-att-id]").forEach((btn) => {
      btn.addEventListener("click", () => onPickConv(btn.dataset.attId));
    });
  }
}

/** Render regional dispatch hub rows with crisp SVG micro-ring indicators. */
export function renderHubNetworkCard(container, metrics, conversations = [], onPickCity = null) {
  if (!container) return;
  const byCity = {};
  for (const c of conversations || []) {
    const city = String(c.city || "").trim() || "Metro Hub";
    const row = (byCity[city] ||= { city, total: 0, rescued: 0, open: 0, escalated: 0 });
    row.total += 1;
    if (c.status === "resolved") row.rescued += 1;
    else if (c.status === "escalated" || c.handed_to_ops) row.escalated += 1;
    else if (c.status === "open" || c.status === "awaiting_confirmation") row.open += 1;
  }
  const rows = Object.values(byCity)
    .sort((a, b) => b.total - a.total || b.rescued - a.rescued)
    .slice(0, 6);

  if (!rows.length) {
    container.innerHTML = `<p class="muted-xs">Load sample orders or connect your TMS key to inspect hub recovery splits.</p>`;
    return;
  }

  const ringCirc = 62.83;
  container.innerHTML = `
    <div class="hub-city-list">
      ${rows
        .map((r) => {
          const pct = r.total ? Math.round((r.rescued / r.total) * 100) : 0;
          const dashOffset = (ringCirc - (ringCirc * pct) / 100).toFixed(2);
          const strokeCol = pct >= 40 ? "#0c831f" : pct > 0 ? "#fc8019" : "#d5d7df";
          return `
            <button type="button" class="hub-city-row hub-city-btn" data-city-filter="${esc(r.city)}">
              <span class="hub-city-meta">
                <strong>${esc(r.city)}</strong>
                <span class="muted-xs mono-num">${r.rescued}/${r.total} rescued · ${r.open} open${r.escalated ? ` · ${r.escalated} desk` : ""}</span>
              </span>
              <span class="hub-city-ring-cell">
                <svg class="hub-micro-ring" viewBox="0 0 26 26" width="24" height="24" aria-hidden="true">
                  <circle cx="13" cy="13" r="10" fill="none" stroke="#eaecf0" stroke-width="3"/>
                  <circle cx="13" cy="13" r="10" fill="none" stroke="${strokeCol}" stroke-width="3"
                    stroke-linecap="round" stroke-dasharray="${ringCirc}" stroke-dashoffset="${dashOffset}" transform="rotate(-90 13 13)"/>
                </svg>
                <span class="hub-city-pct mono-num">${pct}%</span>
              </span>
            </button>
          `;
        })
        .join("")}
    </div>
  `;

  if (typeof onPickCity === "function") {
    container.querySelectorAll("[data-city-filter]").forEach((btn) => {
      btn.addEventListener("click", () => onPickCity(btn.dataset.cityFilter));
    });
  }
}

/** Render clean 2-column Partner Brand Directory rows with hairline dividers. */
export function renderBrandLeaderboard(containerEl, byBrand, avatarClassFn, initialsFn, assumedRto = 175, onPickBrand = null) {
  if (!containerEl) return;
  const entries = Object.entries(byBrand || {}).sort((a, b) => (b[1].rescued || 0) - (a[1].rescued || 0) || (b[1].total || 0) - (a[1].total || 0));
  if (entries.length === 0) {
    containerEl.innerHTML = '<p class="muted-xs">Load sample orders to compare partner brand performance.</p>';
    return;
  }

  containerEl.innerHTML = entries
    .map(([brand, v]) => {
      const pct = v.total ? Math.round((v.rescued / v.total) * 100) : 0;
      const saved = (v.rescued || 0) * assumedRto;
      const active = Math.max(0, (v.total || 0) - (v.rescued || 0) - (v.rto || 0) - (v.escalated || 0));
      const rateClass = pct >= 40 ? "is-high" : pct > 0 ? "is-mid" : "is-flat";
      return `
        <button type="button" class="brand-perf-card brand-perf-btn" data-brand-filter="${esc(brand)}" title="Inspect ${esc(brand)} orders in Inbox">
          <span class="brand-perf-brand-left">
            <span class="avatar-circle avatar-sm avatar-square ${avatarClassFn(brand)}" aria-hidden="true">${esc(initialsFn(brand))}</span>
            <span class="brand-dir-text">
              <strong class="brand-perf-name">${esc(brand)}</strong>
              <span class="brand-perf-counts muted-xs mono-num">${v.rescued}/${v.total} rescued · ${active + (v.escalated || 0)} active${v.rto ? ` · ${v.rto} RTO` : ""}</span>
            </span>
          </span>
          <span class="brand-dir-right">
            <span class="brand-dir-saved mono-num">₹${saved.toLocaleString("en-IN")}</span>
            <span class="brand-perf-pct ${rateClass} mono-num">${pct}%</span>
            <span class="brand-dir-chev" aria-hidden="true">›</span>
          </span>
        </button>
      `;
    })
    .join("");

  if (typeof onPickBrand === "function") {
    containerEl.querySelectorAll("[data-brand-filter]").forEach((btn) => {
      btn.addEventListener("click", () => onPickBrand(btn.dataset.brandFilter));
    });
  }
}

/** Render clean Blinkit/Swiggy zone location pin status card for Pincode Check. */
export function renderPincodeRadarGraphic(state = "idle", pinLabel = "") {
  const palette =
    state === "valid"
      ? { ring: "#0c831f", pin: "#0c831f", bg: "#ecfdf3", label: "Serviceable Zone" }
      : state === "invalid"
      ? { ring: "#e23744", pin: "#e23744", bg: "#fef2f2", label: "Delivery Unavailable" }
      : { ring: "#fc8019", pin: "#fc8019", bg: "#fff4eb", label: "Enter 6-digit PIN" };

  return `
    <div class="radar-graphic-box" style="background:${palette.bg}">
      <div class="pin-zone-left">
        <svg viewBox="0 0 64 56" width="52" height="46" aria-hidden="true">
          <circle cx="32" cy="44" r="14" fill="${palette.ring}" fill-opacity="0.16"/>
          <path d="M32 8c-9 0-16 7-16 16 0 11.5 16 26 16 26s16-14.5 16-26c0-9-7-16-16-16z" fill="${palette.pin}"/>
          <circle cx="32" cy="24" r="6" fill="#ffffff"/>
        </svg>
        <div>
          <strong class="zone-status-label" style="color:${palette.pin}">${palette.label}</strong>
          <span class="muted-xs">Indian 6-digit postal serviceability check</span>
        </div>
      </div>
      <span class="radar-pin-tag mono-num">${esc(pinLabel || "6-DIGIT PIN")}</span>
    </div>
  `;
}

/** Render compact Blinkit-green accuracy donut gauge for 300-sample QA. */
export function renderAccuracyGaugeSvg(passed, total) {
  const pct = total ? Math.round((passed / total) * 1000) / 10 : 0;
  const circ = 201.06;
  const offset = circ - (circ * Math.min(100, pct)) / 100;
  return `
    <div class="eval-gauge-box">
      <svg viewBox="0 0 80 80" width="84" height="84" role="img" aria-label="Benchmark accuracy ${pct}%">
        <circle cx="40" cy="40" r="32" fill="none" stroke="#ececf1" stroke-width="8"/>
        <circle cx="40" cy="40" r="32" fill="none" stroke="#0c831f" stroke-width="8"
          stroke-linecap="round" stroke-dasharray="${circ}" stroke-dashoffset="${offset}" transform="rotate(-90 40 40)"/>
      </svg>
      <div class="eval-gauge-text">
        <strong class="mono-num">${pct}%</strong>
        <span>${passed}/${total}</span>
      </div>
    </div>
  `;
}
