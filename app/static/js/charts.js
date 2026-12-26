/** Modular interactive SVG graphics, connected stepper rails, and data visualizations. */

import { esc, humanIssue, humanLang } from "./api.js?v=8";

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

/** Render segmented distribution bars with accessible proportions. */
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
      label: "Active threads (Awaiting customer confirmation)",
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

  container.innerHTML = rows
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
    .join("");
}

/** Render horizontal SVG stacked bar chart comparing languages or failure reasons. */
export function renderMiniComparisonBars(svgEl, dataMap, isLang = true) {
  if (!svgEl) return;
  const entries = Object.entries(dataMap || {});
  if (entries.length === 0) {
    svgEl.setAttribute("viewBox", "0 0 460 56");
    svgEl.innerHTML = '<text x="12" y="32" fill="#64748b" font-size="12">Load sample deliveries to visualize volume & rescue rates.</text>';
    return;
  }

  const rowHeight = 36;
  const height = Math.max(92, entries.length * rowHeight + 16);
  svgEl.setAttribute("viewBox", `0 0 460 ${height}`);
  const maxTotal = Math.max(1, ...entries.map(([, v]) => v.total || 0));
  const xStart = 152;
  const barMax = 196;

  const gridLines = [0.25, 0.5, 0.75, 1]
    .map((frac) => {
      const x = xStart + frac * barMax;
      return `<line x1="${x}" y1="6" x2="${x}" y2="${height - 8}" stroke="#e2e8f0" stroke-dasharray="3 3" stroke-width="1"/>`;
    })
    .join("");

  const rowsHtml = entries
    .map(([key, v], idx) => {
      const y = idx * rowHeight + 10;
      const label = isLang ? humanLang(key) : humanIssue(key);
      const wRescued = ((v.rescued || 0) / maxTotal) * barMax;
      const wEsc = ((v.escalated || 0) / maxTotal) * barMax;
      const wRto = ((v.rto || 0) / maxTotal) * barMax;
      const wTotal = ((v.total || 0) / maxTotal) * barMax;
      return `
        <g transform="translate(0,${y})">
          <text x="0" y="15" font-size="11.5" font-weight="600" fill="#0f172a">${esc(label)}</text>
          <rect x="${xStart}" y="4" width="${barMax}" height="14" rx="7" fill="#f1f5f9"/>
          <rect x="${xStart}" y="4" width="${Math.max(0, wTotal)}" height="14" rx="7" fill="#93c5fd"/>
          <rect x="${xStart}" y="4" width="${Math.max(0, wRescued)}" height="14" rx="7" fill="#0d7a69"/>
          <rect x="${xStart + wRescued}" y="4" width="${Math.max(0, wEsc)}" height="14" fill="#d97706"/>
          <rect x="${xStart + wRescued + wEsc}" y="4" width="${Math.max(0, wRto)}" height="14" fill="#dc2626"/>
          <text x="454" y="15" text-anchor="end" font-size="11" font-family="ui-monospace, monospace" fill="#475569">${v.rescued}/${v.total} rescued</text>
        </g>
      `;
    })
    .join("");

  svgEl.innerHTML = gridLines + rowsHtml;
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
