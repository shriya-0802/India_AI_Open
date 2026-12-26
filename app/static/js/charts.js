/** Swiggy / Zomato / Blinkit style daylight charts, hub route map, status stepper, and merchant cards. */

import { esc, formatSignedInr, humanIssue, humanLang } from "./api.js?v=17";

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

/** Render segmented outcome bars + channel split in Swiggy/Blinkit/Zomato colors. */
export function renderOutcomeBreakdown(container, metrics) {
  if (!container || !metrics) return;
  const total = Math.max(1, metrics.total_conversations);
  const rows = [
    {
      label: "Rescued deliveries (Slot / Address / UPI)",
      count: metrics.rescued_count,
      cls: "fill-green",
    },
    {
      label: "Active threads (Awaiting confirmation)",
      count: metrics.open_count + metrics.awaiting_confirmation_count,
      cls: "fill-orange",
    },
    {
      label: "Assigned to Partner Care Desk",
      count: metrics.escalated_count,
      cls: "fill-amber",
    },
    {
      label: "Confirmed returns (RTO) & unsubscribed",
      count: metrics.rto_count + metrics.opted_out_count,
      cls: "fill-red",
    },
  ];

  const chatRescued = Math.max(0, (metrics.rescued_count || 0) - (metrics.voice_calls_count || 0));
  const voiceCalls = metrics.voice_calls_count || 0;
  const humanOps = metrics.escalated_count || 0;
  const chTotal = Math.max(1, chatRescued + voiceCalls + humanOps);

  container.innerHTML =
    rows
      .map((r) => {
        const share = Math.round((r.count / total) * 100);
        return `
          <div>
            <div class="dist-row-head">
              <span>${esc(r.label)}</span>
              <strong class="mono-num">${r.count} (${share}%)</strong>
            </div>
            <div class="dist-track"><div class="dist-fill ${r.cls}" style="inline-size:${share}%"></div></div>
          </div>
        `;
      })
      .join("") +
    `
      <div class="channel-mix-box">
        <div class="dist-row-head">
          <span>Outreach Channel Split</span>
          <span class="muted-xs mono-num">${chatRescued} chat · ${voiceCalls} voice call · ${humanOps} desk</span>
        </div>
        <div class="stacked-track stacked-track-sm">
          <div class="seg-fill seg-green" style="inline-size:${(chatRescued / chTotal) * 100}%"></div>
          <div class="seg-fill seg-orange" style="inline-size:${(voiceCalls / chTotal) * 100}%"></div>
          <div class="seg-fill seg-amber" style="inline-size:${(humanOps / chTotal) * 100}%"></div>
        </div>
      </div>
    `;
}

/** Render warm daylight Swiggy-orange funnel spline + Freight Settlement receipt. */
export function renderRecoveryTrajectory(container, metrics) {
  if (!container || !metrics) return;
  const total = Math.max(1, metrics.total_conversations || 0);
  const rescued = metrics.rescued_count || 0;
  const pct = Math.round((rescued / total) * 100);

  const lift = rescued > 0 ? 1 : 0;
  const pts = [
    { x: 12, y: 94 },
    { x: 112, y: lift ? 74 : 94 },
    { x: 214, y: lift ? 54 : 94 },
    { x: 316, y: lift ? 36 : 94 },
    { x: 408, y: lift ? 20 : 94 },
  ];

  const pathD = `M ${pts[0].x} ${pts[0].y} C 60 ${pts[0].y}, 68 ${pts[1].y}, ${pts[1].x} ${pts[1].y} S 164 ${pts[2].y}, ${pts[2].x} ${pts[2].y} S 266 ${pts[3].y}, ${pts[3].x} ${pts[3].y} L ${pts[4].x} ${pts[4].y}`;
  const areaD = `${pathD} L ${pts[4].x} 112 L ${pts[0].x} 112 Z`;

  container.innerHTML = `
    <div class="trajectory-frame">
      <svg viewBox="0 0 420 116" preserveAspectRatio="none" class="trajectory-svg" aria-hidden="true">
        <defs>
          <linearGradient id="trajArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#fc8019" stop-opacity="0.22"/>
            <stop offset="100%" stop-color="#fc8019" stop-opacity="0.01"/>
          </linearGradient>
        </defs>
        <line x1="0" y1="28" x2="420" y2="28" stroke="#ececf1" stroke-dasharray="4 4" stroke-width="1"/>
        <line x1="0" y1="68" x2="420" y2="68" stroke="#ececf1" stroke-dasharray="4 4" stroke-width="1"/>
        <path d="${areaD}" fill="url(#trajArea)"/>
        <path d="${pathD}" fill="none" stroke="#fc8019" stroke-width="2.8" stroke-linecap="round" class="traj-line-anim"/>
        ${pts.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="4.5" fill="#ffffff" stroke="#fc8019" stroke-width="2.5"/>`).join("")}
      </svg>
      <div class="trajectory-axis-labels">
        <span>Delivery Hold</span>
        <span>Contacted</span>
        <span>Verified</span>
        <span>Dispatched (${pct}%)</span>
      </div>
    </div>
    <div class="roi-mini-grid">
      <div class="roi-mini-tile">
        <span class="muted-xs">RTO Cost Avoided</span>
        <strong class="mono-num text-green">${formatSignedInr(metrics.gross_rto_savings_inr)}</strong>
      </div>
      <div class="roi-mini-tile">
        <span class="muted-xs">Chat &amp; Call Cost</span>
        <strong class="mono-num">${formatSignedInr(metrics.total_cost_inr)}</strong>
      </div>
      <div class="roi-mini-tile roi-mini-accent">
        <span class="muted-xs">Net Saved</span>
        <strong class="mono-num text-green">${formatSignedInr(metrics.net_savings_inr)}</strong>
      </div>
    </div>
  `;
}

/** Render warm Swiggy-style daylight Indian Hub Dispatch Corridor map card. */
export function renderHubNetworkCard(container, metrics) {
  if (!container) return;
  const rescued = metrics?.rescued_count ?? 0;
  container.innerHTML = `
    <div class="hub-map-shell">
      <svg viewBox="0 0 420 198" class="hub-network-svg" role="img" aria-label="Indian city delivery hub dispatch corridors">
        <rect width="420" height="198" rx="14" fill="#f6f3ea"/>
        <rect x="20" y="18" width="96" height="54" rx="12" fill="#e1f2e6"/>
        <rect x="296" y="114" width="106" height="62" rx="12" fill="#e1f2e6"/>
        <rect x="134" y="20" width="82" height="36" rx="8" fill="#ece7d9"/>
        <rect x="34" y="128" width="110" height="44" rx="8" fill="#ece7d9"/>
        <!-- Highway Corridor Lines -->
        <path d="M0 98 H420 M196 0 V198 M312 0 V198" stroke="#ffffff" stroke-width="11" stroke-linecap="round"/>
        <path d="M0 54 H260" stroke="#ffffff" stroke-width="7" stroke-linecap="round"/>
        <!-- Active Regional Hub Corridors -->
        <path class="hub-arc" d="M196 50 Q 134 78, 118 112" fill="none" stroke="#fc8019" stroke-width="2.4" stroke-dasharray="6 5"/>
        <path class="hub-arc" d="M196 50 Q 250 88, 226 146" fill="none" stroke="#0c831f" stroke-width="2.4" stroke-dasharray="6 5"/>
        <path class="hub-arc" d="M196 50 Q 272 108, 308 156" fill="none" stroke="#fc8019" stroke-width="2.2" stroke-dasharray="6 5"/>
        <path class="hub-arc" d="M196 50 Q 262 46, 336 68" fill="none" stroke="#1c1c1c" stroke-width="2" stroke-dasharray="6 5"/>
        <!-- City Pins -->
        <g transform="translate(196,50)">
          <circle r="13" fill="#fc8019" fill-opacity="0.22" class="hub-pulse"/>
          <circle r="6" fill="#fc8019"/>
        </g>
        <g transform="translate(118,112)"><circle r="5.5" fill="#1c1c1c"/></g>
        <g transform="translate(226,146)"><circle r="6" fill="#0c831f"/></g>
        <g transform="translate(308,156)"><circle r="5.5" fill="#fc8019"/></g>
        <g transform="translate(336,68)"><circle r="5" fill="#1c1c1c"/></g>
        <!-- Crisp Pill Labels -->
        <rect x="206" y="39" width="84" height="20" rx="10" fill="#ffffff" stroke="#e5e7eb"/>
        <text x="248" y="52" text-anchor="middle" fill="#1c1c1c" font-size="9.5" font-weight="700">Gurugram HQ</text>
        <rect x="52" y="102" width="58" height="20" rx="10" fill="#ffffff" stroke="#e5e7eb"/>
        <text x="81" y="115" text-anchor="middle" fill="#1c1c1c" font-size="9.5" font-weight="700">Mumbai</text>
        <rect x="236" y="136" width="66" height="20" rx="10" fill="#ffffff" stroke="#e5e7eb"/>
        <text x="269" y="149" text-anchor="middle" fill="#0c831f" font-size="9.5" font-weight="700">Bengaluru</text>
      </svg>
      <div class="hub-pills-row">
        <span class="hub-chip"><i class="hub-dot" style="background:#fc8019"></i>Gurugram · Delhi NCR</span>
        <span class="hub-chip"><i class="hub-dot" style="background:#1c1c1c"></i>Mumbai · Pune</span>
        <span class="hub-chip"><i class="hub-dot" style="background:#0c831f"></i>Bengaluru · Chennai</span>
        <span class="hub-chip mono-num">${rescued} rescued live</span>
      </div>
    </div>
  `;
}

/** Render crisp Swiggy/Zomato stacked bar breakdown by language or failure reason. */
export function renderStackedComparisonList(containerEl, dataMap, isLang = true) {
  if (!containerEl) return;
  const entries = Object.entries(dataMap || {});
  if (entries.length === 0) {
    containerEl.innerHTML = '<p class="muted-xs">Load sample orders from the top bar to view conversion stats.</p>';
    return;
  }

  const maxTotal = Math.max(1, ...entries.map(([, v]) => v.total || 0));

  containerEl.innerHTML = entries
    .map(([key, v]) => {
      const label = isLang ? humanLang(key) : humanIssue(key);
      const total = v.total || 0;
      const rescued = v.rescued || 0;
      const escalated = v.escalated || 0;
      const rto = v.rto || 0;
      const active = Math.max(0, total - rescued - escalated - rto);

      const scale = (n) => ((n / maxTotal) * 100).toFixed(1);
      const rescuePct = total ? Math.round((rescued / total) * 100) : 0;

      return `
        <div class="stacked-viz-row" title="${esc(label)}: ${rescued} rescued, ${active} active, ${escalated} escalated, ${rto} RTO">
          <div class="stacked-viz-label">${esc(label)}</div>
          <div class="stacked-track">
            ${rescued ? `<div class="seg-fill seg-green" style="inline-size:${scale(rescued)}%"></div>` : ""}
            ${active ? `<div class="seg-fill seg-orange" style="inline-size:${scale(active)}%"></div>` : ""}
            ${escalated ? `<div class="seg-fill seg-amber" style="inline-size:${scale(escalated)}%"></div>` : ""}
            ${rto ? `<div class="seg-fill seg-red" style="inline-size:${scale(rto)}%"></div>` : ""}
          </div>
          <div class="stacked-viz-val mono-num">${rescued}/${total} <span class="muted-xs">(${rescuePct}%)</span></div>
        </div>
      `;
    })
    .join("");
}

/** Render clean merchant partner leaderboard cards. */
export function renderBrandLeaderboard(containerEl, byBrand, avatarClassFn, initialsFn, assumedRto = 175) {
  if (!containerEl) return;
  const entries = Object.entries(byBrand || {}).sort((a, b) => (b[1].rescued || 0) - (a[1].rescued || 0) || (b[1].total || 0) - (a[1].total || 0));
  if (entries.length === 0) {
    containerEl.innerHTML = '<p class="muted-xs">Load sample orders to compare merchant partner performance.</p>';
    return;
  }

  containerEl.innerHTML = entries
    .map(([brand, v]) => {
      const pct = v.total ? Math.round((v.rescued / v.total) * 100) : 0;
      const saved = (v.rescued || 0) * assumedRto;
      return `
        <article class="brand-perf-card">
          <div class="brand-perf-top">
            <span class="avatar-circle avatar-square ${avatarClassFn(brand)}" aria-hidden="true">${esc(initialsFn(brand))}</span>
            <div class="brand-perf-meta">
              <strong>${esc(brand)}</strong>
              <span class="muted-xs">${v.rescued}/${v.total} orders rescued</span>
            </div>
            <span class="mono-num brand-perf-pct">${pct}%</span>
          </div>
          <div class="dist-track"><div class="dist-fill fill-green" style="inline-size:${pct}%"></div></div>
          <div class="brand-perf-foot muted-xs">
            <span>Saved: <strong class="text-green mono-num">₹${saved.toLocaleString("en-IN")}</strong></span>
            <span>RTO: <strong class="mono-num">${v.rto || 0}</strong></span>
          </div>
        </article>
      `;
    })
    .join("");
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
