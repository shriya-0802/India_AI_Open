/** Modular interactive SVG graphics and data visualizations. */

import { esc, humanIssue, humanLang } from "./api.js?v=6";

/** Render 4-step delivery recovery stage rail for the selected conversation. */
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

  const steps = [
    { n: 1, label: "NDR Alert" },
    { n: 2, label: "Reached" },
    { n: 3, label: "Verified" },
    { n: 4, label: st === "rto_confirmed" ? "RTO Sync" : st === "escalated" ? "Ops Desk" : "TMS Sync" },
  ];

  container.innerHTML = `
    <div class="stage-track" role="list" aria-label="Delivery recovery progress">
      ${steps
        .map((s) => {
          const done = s.n < activeStep || (activeStep === 4 && s.n === 4);
          const cur = s.n === activeStep && activeStep < 4;
          const cls = done ? "is-done" : cur ? "is-active" : "";
          return `
            <div class="stage-step ${cls}" role="listitem">
              <span class="stage-dot mono-num">${done ? "✓" : s.n}</span>
              <span class="stage-name">${esc(s.label)}</span>
            </div>
          `;
        })
        .join("")}
    </div>
  `;
}

/** Update circular progress SVG ring on the Overview hero banner. */
export function updateOverviewRing(rescuedPct) {
  const pct = Math.max(0, Math.min(100, Number(rescuedPct || 0)));
  const circumference = 226.2;
  const arc = document.getElementById("overview-ring-arc");
  if (arc) {
    arc.style.strokeDashoffset = String(circumference - (circumference * pct) / 100);
  }
  const ringPctEl = document.getElementById("overview-ring-pct");
  if (ringPctEl) {
    ringPctEl.textContent = `${Math.round(pct)}%`;
  }
}

/** Render segmented stacked SVG + accessible bar list for outcome breakdown. */
export function renderOutcomeBreakdown(container, metrics) {
  if (!container || !metrics) return;
  const total = Math.max(1, metrics.total_conversations);
  const rows = [
    { label: "Rescued deliveries (Rescheduled / Address fixed / Prepaid)", count: metrics.rescued_count, cls: "fill-emerald" },
    { label: "Active conversations (Needs reply / Confirming)", count: metrics.open_count + metrics.awaiting_confirmation_count, cls: "fill-blue" },
    { label: "Handed over to Ops specialists", count: metrics.escalated_count, cls: "fill-amber" },
    { label: "Confirmed returns & unsubscribed", count: metrics.rto_count + metrics.opted_out_count, cls: "fill-rose" },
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
    svgEl.innerHTML = '<text x="12" y="28" fill="#6c726a" font-size="12">Load sample deliveries to view chart.</text>';
    return;
  }

  const rowHeight = 34;
  const height = Math.max(80, entries.length * rowHeight + 12);
  svgEl.setAttribute("viewBox", `0 0 420 ${height}`);
  const maxTotal = Math.max(1, ...entries.map(([, v]) => v.total || 0));

  svgEl.innerHTML = entries
    .map(([key, v], idx) => {
      const y = idx * rowHeight + 8;
      const label = isLang ? humanLang(key) : humanIssue(key);
      const barMax = 215;
      const wRescued = ((v.rescued || 0) / maxTotal) * barMax;
      const wEsc = ((v.escalated || 0) / maxTotal) * barMax;
      const wRto = ((v.rto || 0) / maxTotal) * barMax;
      const wTotal = ((v.total || 0) / maxTotal) * barMax;
      return `
        <g transform="translate(0,${y})">
          <text x="0" y="15" font-size="11.5" font-weight="600" fill="#181a18">${esc(label)}</text>
          <rect x="148" y="4" width="${barMax}" height="14" rx="7" fill="#eef1ec"/>
          <rect x="148" y="4" width="${Math.max(0, wTotal)}" height="14" rx="7" fill="#bfdbfe"/>
          <rect x="148" y="4" width="${Math.max(0, wRescued)}" height="14" rx="7" fill="#0d5c4d"/>
          <rect x="${148 + wRescued}" y="4" width="${Math.max(0, wEsc)}" height="14" fill="#d97706"/>
          <rect x="${148 + wRescued + wEsc}" y="4" width="${Math.max(0, wRto)}" height="14" fill="#b91c1c"/>
          <text x="372" y="15" font-size="11" font-family="ui-monospace, monospace" fill="#434742">${v.rescued}/${v.total}</text>
        </g>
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
      <svg viewBox="0 0 80 80" width="76" height="76" role="img" aria-label="Benchmark accuracy ${pct}%">
        <circle cx="40" cy="40" r="32" fill="none" stroke="#e5e7e1" stroke-width="8"/>
        <circle cx="40" cy="40" r="32" fill="none" stroke="#0d5c4d" stroke-width="8"
          stroke-linecap="round" stroke-dasharray="${circ}" stroke-dashoffset="${offset}" transform="rotate(-90 40 40)"/>
      </svg>
      <div class="eval-gauge-text">
        <strong class="mono-num">${pct}%</strong>
        <span>${passed}/${total}</span>
      </div>
    </div>
  `;
}
