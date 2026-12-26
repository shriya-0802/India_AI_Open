/** Modular interactive SVG graphics, connected stepper rails, and crisp non-distorting data visualizations. */

import { esc, formatSignedInr, humanIssue, humanLang } from "./api.js?v=10";

const STAGE_ICONS = {
  check: '<svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none"><path d="M3.5 8.5L6.5 11.5L12.5 4.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  alert: '<svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none"><path d="M8 3.2L13.5 12.8H2.5L8 3.2Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M8 7v2.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  chat: '<svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none"><path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5A1.5 1.5 0 0 1 11.5 11H6.5L3.5 13.5V4.5z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>',
  verify: '<svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none"><circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.5"/><path d="M5.8 8.2L7.3 9.7L10.3 6.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  sync: '<svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="none"><path d="M2.5 8a5.5 5.5 0 0 1 9.4-3.9M13.5 8a5.5 5.5 0 0 1-9.4 3.9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M12 1.8v2.5H9.5M4 14.2v-2.5h2.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

/** Render 4-step connected SVG recovery stage rail for the selected conversation. */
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
    { n: 1, label: "NDR Alert", icon: STAGE_ICONS.alert },
    { n: 2, label: "Reached", icon: STAGE_ICONS.chat },
    { n: 3, label: "Verified", icon: STAGE_ICONS.verify },
    {
      n: 4,
      label: st === "rto_confirmed" ? "RTO Sync" : st === "escalated" ? "Ops Desk" : "TMS Sync",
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

/** Update circular progress SVG ring on the Overview hero card. */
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

/** Render segmented outcome bars + channel resolution bar inside Overview. */
export function renderOutcomeBreakdown(container, metrics) {
  if (!container || !metrics) return;
  const total = Math.max(1, metrics.total_conversations);
  const rows = [
    {
      label: "Rescued deliveries (Re-attempt / Address / UPI)",
      count: metrics.rescued_count,
      cls: "fill-emerald",
    },
    {
      label: "Active threads (Open / Awaiting confirmation)",
      count: metrics.open_count + metrics.awaiting_confirmation_count,
      cls: "fill-blue",
    },
    {
      label: "Escalated to Ops specialists",
      count: metrics.escalated_count,
      cls: "fill-amber",
    },
    {
      label: "Confirmed returns & STOP unsubscribes",
      count: metrics.rto_count + metrics.opted_out_count,
      cls: "fill-rose",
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
          <span>Outreach Channel Mix</span>
          <span class="muted-xs mono-num">${chatRescued} chat · ${voiceCalls} voice IVR · ${humanOps} specialist</span>
        </div>
        <div class="stacked-track stacked-track-sm">
          <div class="seg-fill seg-emerald" style="inline-size:${(chatRescued / chTotal) * 100}%"></div>
          <div class="seg-fill seg-blue" style="inline-size:${(voiceCalls / chTotal) * 100}%"></div>
          <div class="seg-fill seg-amber" style="inline-size:${(humanOps / chTotal) * 100}%"></div>
        </div>
      </div>
    `;
}

/** Render smooth non-distorted vector trajectory spline (no SVG text scaling) + Freight ROI strip. */
export function renderRecoveryTrajectory(container, metrics) {
  if (!container || !metrics) return;
  const total = Math.max(1, metrics.total_conversations || 0);
  const rescued = metrics.rescued_count || 0;
  const pct = Math.round((rescued / total) * 100);

  // Build progressive funnel heights from Alert -> First Reply -> Confirmed -> Synced (0..100 scale -> y=104..18)
  const pts = [
    { x: 10, y: 98 },
    { x: 112, y: 104 - Math.round(Math.min(100, (total - (metrics.open_count || 0)) / total * 78)) },
    { x: 214, y: 104 - Math.round(Math.min(100, ((rescued + (metrics.awaiting_confirmation_count || 0)) / total) * 78)) },
    { x: 316, y: 104 - Math.round(Math.min(100, (rescued / total) * 82)) },
    { x: 410, y: 104 - Math.round(Math.min(100, (rescued / total) * 86)) },
  ];

  const pathD = `M ${pts[0].x} ${pts[0].y} C 60 ${pts[0].y}, 68 ${pts[1].y}, ${pts[1].x} ${pts[1].y} S 164 ${pts[2].y}, ${pts[2].x} ${pts[2].y} S 266 ${pts[3].y}, ${pts[3].x} ${pts[3].y} L ${pts[4].x} ${pts[4].y}`;
  const areaD = `${pathD} L ${pts[4].x} 112 L ${pts[0].x} 112 Z`;

  container.innerHTML = `
    <div class="trajectory-frame">
      <svg viewBox="0 0 420 116" preserveAspectRatio="none" class="trajectory-svg" aria-hidden="true">
        <defs>
          <linearGradient id="trajArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#0d7a69" stop-opacity="0.26"/>
            <stop offset="100%" stop-color="#0d7a69" stop-opacity="0.01"/>
          </linearGradient>
        </defs>
        <line x1="0" y1="28" x2="420" y2="28" stroke="#e2e8f0" stroke-dasharray="4 4" stroke-width="1"/>
        <line x1="0" y1="68" x2="420" y2="68" stroke="#e2e8f0" stroke-dasharray="4 4" stroke-width="1"/>
        <path d="${areaD}" fill="url(#trajArea)"/>
        <path d="${pathD}" fill="none" stroke="#0d7a69" stroke-width="3" stroke-linecap="round" class="traj-line-anim"/>
        ${pts.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="4.5" fill="#ffffff" stroke="#0d7a69" stroke-width="2.5"/>`).join("")}
      </svg>
      <div class="trajectory-axis-labels">
        <span>NDR Alert</span>
        <span>Reached</span>
        <span>Confirmed</span>
        <span>TMS Sync (${pct}%)</span>
      </div>
    </div>
    <div class="roi-mini-grid">
      <div class="roi-mini-tile">
        <span class="muted-xs">Gross RTO Avoided</span>
        <strong class="mono-num text-emerald">${formatSignedInr(metrics.gross_rto_savings_inr)}</strong>
      </div>
      <div class="roi-mini-tile">
        <span class="muted-xs">Chat &amp; Voice Cost</span>
        <strong class="mono-num">${formatSignedInr(metrics.total_cost_inr)}</strong>
      </div>
      <div class="roi-mini-tile roi-mini-accent">
        <span class="muted-xs">Net Savings</span>
        <strong class="mono-num text-emerald">${formatSignedInr(metrics.net_savings_inr)}</strong>
      </div>
    </div>
  `;
}

/** Render crisp HTML/CSS stacked bar chart (never distorts typography across screen sizes). */
export function renderStackedComparisonList(containerEl, dataMap, isLang = true) {
  if (!containerEl) return;
  const entries = Object.entries(dataMap || {});
  if (entries.length === 0) {
    containerEl.innerHTML = '<p class="muted-xs">Load sample deliveries from the header to view visual analytics.</p>';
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
            <span class="track-tick" style="inset-inline-start:25%" aria-hidden="true"></span>
            <span class="track-tick" style="inset-inline-start:50%" aria-hidden="true"></span>
            <span class="track-tick" style="inset-inline-start:75%" aria-hidden="true"></span>
            ${rescued ? `<div class="seg-fill seg-emerald" style="inline-size:${scale(rescued)}%"></div>` : ""}
            ${active ? `<div class="seg-fill seg-blue" style="inline-size:${scale(active)}%"></div>` : ""}
            ${escalated ? `<div class="seg-fill seg-amber" style="inline-size:${scale(escalated)}%"></div>` : ""}
            ${rto ? `<div class="seg-fill seg-rose" style="inline-size:${scale(rto)}%"></div>` : ""}
          </div>
          <div class="stacked-viz-val mono-num">${rescued}/${total} <span class="muted-xs">(${rescuePct}%)</span></div>
        </div>
      `;
    })
    .join("");
}

/** Render partner brand recovery cards grid. */
export function renderBrandLeaderboard(containerEl, byBrand, avatarClassFn, initialsFn, assumedRto = 175) {
  if (!containerEl) return;
  const entries = Object.entries(byBrand || {}).sort((a, b) => (b[1].rescued || 0) - (a[1].rescued || 0) || (b[1].total || 0) - (a[1].total || 0));
  if (entries.length === 0) {
    containerEl.innerHTML = '<p class="muted-xs">Load sample deliveries to compare partner brand performance.</p>';
    return;
  }

  containerEl.innerHTML = entries
    .map(([brand, v]) => {
      const pct = v.total ? Math.round((v.rescued / v.total) * 100) : 0;
      const saved = (v.rescued || 0) * assumedRto;
      return `
        <article class="brand-perf-card">
          <div class="brand-perf-top">
            <span class="avatar-circle ${avatarClassFn(brand)}" aria-hidden="true">${esc(initialsFn(brand))}</span>
            <div class="brand-perf-meta">
              <strong>${esc(brand)}</strong>
              <span class="muted-xs">${v.rescued}/${v.total} deliveries rescued</span>
            </div>
            <span class="mono-num brand-perf-pct">${pct}%</span>
          </div>
          <div class="dist-track"><div class="dist-fill fill-emerald" style="inline-size:${pct}%"></div></div>
          <div class="brand-perf-foot muted-xs">
            <span>Saved: <strong class="text-emerald mono-num">₹${saved.toLocaleString("en-IN")}</strong></span>
            <span>RTO: <strong class="mono-num">${v.rto || 0}</strong></span>
          </div>
        </article>
      `;
    })
    .join("");
}

/** Render compact SVG donut chart for 300-conversation benchmark accuracy. */
export function renderAccuracyGaugeSvg(passed, total) {
  const pct = total ? Math.round((passed / total) * 1000) / 10 : 0;
  const circ = 201.06;
  const offset = circ - (circ * Math.min(100, pct)) / 100;
  return `
    <div class="eval-gauge-box">
      <svg viewBox="0 0 80 80" width="84" height="84" role="img" aria-label="Benchmark accuracy ${pct}%">
        <circle cx="40" cy="40" r="32" fill="none" stroke="#e2e8f0" stroke-width="8"/>
        <circle cx="40" cy="40" r="32" fill="none" stroke="#0d7a69" stroke-width="8"
          stroke-linecap="round" stroke-dasharray="${circ}" stroke-dashoffset="${offset}" transform="rotate(-90 40 40)"/>
      </svg>
      <div class="eval-gauge-text">
        <strong class="mono-num">${pct}%</strong>
        <span>${passed}/${total}</span>
      </div>
    </div>
  `;
}
