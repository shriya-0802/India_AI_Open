"use strict";

const state = {
  conversations: [],
  selectedId: null,
  selectedDetail: null,
  brands: [],
  evalSummary: null,
  lastNumericKpis: {},
};

const announcer = document.getElementById("live-announcer");
function announce(msg) {
  if (!announcer) return;
  announcer.textContent = "";
  setTimeout(() => {
    announcer.textContent = msg;
  }, 60);
}

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

async function apiFetch(url, options = {}) {
  const opts = {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  };
  const resp = await fetch(url, opts);
  const text = await resp.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { detail: text };
  }
  if (!resp.ok) {
    throw new Error(data.detail || `Request failed (${resp.status})`);
  }
  return data;
}

// --- Decorative Motion Pause Control (WCAG 2.2.2) ---
const motionBtn = document.getElementById("btn-toggle-motion");
if (motionBtn) {
  motionBtn.addEventListener("click", () => {
    const paused = document.body.classList.toggle("motion-paused");
    motionBtn.dataset.paused = paused ? "true" : "false";
    motionBtn.innerHTML = paused ? '<span aria-hidden="true">▶</span> Resume Motion' : '<span aria-hidden="true">⏸</span> Pause Motion';
    announce(paused ? "Decorative route motion paused" : "Decorative route motion resumed");
  });
}

// --- Smooth Numeric Count-Up Animation ---
function animateNumber(el, target, { prefix = "", suffix = "", decimals = 0 } = {}) {
  if (!el) return;
  const key = el.id;
  const start = Number(state.lastNumericKpis[key] ?? 0);
  state.lastNumericKpis[key] = target;

  const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.body.classList.contains("motion-paused");
  if (prefersReduced || start === target) {
    el.textContent = `${prefix}${decimals > 0 ? target.toFixed(decimals) : Math.round(target).toLocaleString("en-IN")}${suffix}`;
    return;
  }

  const duration = 380;
  const t0 = performance.now();
  function frame(now) {
    const p = Math.min(1, (now - t0) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    const cur = start + (target - start) * eased;
    el.textContent = `${prefix}${decimals > 0 ? cur.toFixed(decimals) : Math.round(cur).toLocaleString("en-IN")}${suffix}`;
    if (p < 1) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

// --- Tabs (WAI-ARIA arrow navigation + panel visibility) ---
const tabButtons = [...document.querySelectorAll('[role="tab"]')];
const tabPanels = [...document.querySelectorAll('[role="tabpanel"]')];

function activateTab(targetBtn, moveFocus = false) {
  for (const btn of tabButtons) {
    const selected = btn === targetBtn;
    btn.setAttribute("aria-selected", selected ? "true" : "false");
    btn.tabIndex = selected ? 0 : -1;
  }
  const targetPanelId = targetBtn.dataset.panel;
  for (const panel of tabPanels) {
    panel.hidden = panel.id !== targetPanelId;
  }
  if (moveFocus) targetBtn.focus();

  if (targetPanelId === "panel-brands" && state.brands.length === 0) {
    loadBrands();
  }
}

tabButtons.forEach((btn, idx) => {
  btn.addEventListener("click", () => activateTab(btn, false));
  btn.addEventListener("keydown", (e) => {
    let nextIdx = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabButtons.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabButtons.length) % tabButtons.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = tabButtons.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      activateTab(tabButtons[nextIdx], true);
    }
  });
});

// --- IME-Safe Enter Submit (Modern Web Guidance) ---
function attachImeSafeEnter(textarea, form) {
  textarea.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      form.requestSubmit();
    }
  });
}

// --- Badges & Formatting ---
function statusBadge(conv) {
  const s = conv.status || "open";
  const clsMap = {
    resolved: "badge-resolved",
    open: "badge-open",
    awaiting_confirmation: "badge-awaiting",
    escalated: "badge-escalated",
    rto_confirmed: "badge-rto",
    opted_out: "badge-opted",
  };
  const label = conv.outcome_action ? `${s} · ${conv.outcome_action}` : s;
  return `<span class="badge ${clsMap[s] || "badge-neutral"}">${esc(label)}</span>`;
}

function langCodeAttr(lang) {
  if (lang === "hi" || lang === "ta" || lang === "en") return lang;
  return "en";
}

function formatTime(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return iso;
  }
}

// --- Journey SVG Stepper Updates ---
function updateJourneyVisualizer(conv, messages = []) {
  const nodes = [1, 2, 3, 4].map((i) => document.getElementById(`stage-node-${i}`));
  const labelEl = document.getElementById("stage-status-label");
  if (!conv) {
    nodes.forEach((n) => n?.classList.remove("is-complete", "is-active"));
    if (labelEl) labelEl.textContent = "No Waybill Selected";
    return;
  }

  const st = conv.status || "open";
  let stage = 2; // Outreach started
  if (st === "awaiting_confirmation" || (conv.draft && conv.draft.awaiting_pincode) || messages.some((m) => m.sender === "customer")) {
    stage = 3;
  }
  if (["resolved", "rto_confirmed", "opted_out", "escalated"].includes(st)) {
    stage = 4;
  }

  nodes.forEach((node, idx) => {
    if (!node) return;
    const stepNum = idx + 1;
    node.classList.toggle("is-complete", stepNum < stage || (stage === 4 && stepNum === 4));
    node.classList.toggle("is-active", stepNum === stage && stage < 4);
  });

  if (labelEl) {
    labelEl.textContent = `${conv.awb} · ${conv.outcome_action || st}`;
  }
}

// --- Health & Metrics ---
async function refreshHealthAndMetrics() {
  try {
    const [health, metrics] = await Promise.all([apiFetch("/api/health"), apiFetch("/api/metrics")]);
    const pill = document.getElementById("health-pill");
    if (health.has_tms_api_key) {
      pill.textContent = "TMS Sandbox Live";
      pill.className = "status-pill status-ok";
    } else {
      pill.textContent = "Local Pilot Desk";
      pill.className = "status-pill status-neutral";
    }

    document.getElementById("tab-count-ops").textContent = metrics.total_conversations;
    animateNumber(document.getElementById("kpi-contacted"), metrics.contacted);
    document.getElementById("kpi-open-sub").textContent = `${metrics.open_count} open · ${metrics.awaiting_confirmation_count} awaiting confirm`;
    animateNumber(document.getElementById("kpi-resolved"), metrics.resolved_pct, { suffix: "%", decimals: 1 });
    document.getElementById("kpi-resolved-sub").textContent = `${metrics.resolved} of ${metrics.total_conversations} closed`;
    animateNumber(document.getElementById("kpi-rescued"), metrics.rescued_pct, { suffix: "%", decimals: 1 });
    document.getElementById("kpi-rescued-sub").textContent = `${metrics.rescued_count} rescued (Slot / Addr / UPI)`;
    animateNumber(document.getElementById("kpi-escalated"), metrics.escalated_count);
    document.getElementById("kpi-voice-sub").textContent = `${metrics.voice_calls_count} voice calls · ${metrics.rto_count} RTO`;
    animateNumber(document.getElementById("kpi-ttr"), metrics.median_time_to_resolve_sec, { suffix: "s", decimals: 1 });
    document.getElementById("kpi-ttr-sub").textContent = `Avg: ${metrics.avg_time_to_resolve_sec}s · Opt-out: ${metrics.opted_out_count}`;
    animateNumber(document.getElementById("kpi-savings"), metrics.net_savings_inr, { prefix: "₹" });
    document.getElementById("kpi-cost-sub").textContent = `₹${metrics.avg_cost_per_rescued_inr}/rescued vs ₹${metrics.assumed_rto_cost_inr} RTO`;

    // Update Donut SVG/Gradient & Accessible Legend
    const total = Math.max(1, metrics.total_conversations);
    const inProg = metrics.open_count + metrics.awaiting_confirmation_count;
    const rtoStop = metrics.rto_count + metrics.opted_out_count;

    const pctRescued = (metrics.rescued_count / total) * 100;
    const pctOpenStop = pctRescued + (inProg / total) * 100;
    const pctEscStop = pctOpenStop + (metrics.escalated_count / total) * 100;

    const donut = document.getElementById("outcome-donut");
    if (donut) {
      donut.style.setProperty("--p-rescued", `${pctRescued.toFixed(1)}%`);
      donut.style.setProperty("--p-open", `${pctOpenStop.toFixed(1)}%`);
      donut.style.setProperty("--p-escalated", `${pctEscStop.toFixed(1)}%`);
    }
    document.getElementById("donut-pct").textContent = `${Math.round(metrics.rescued_pct)}%`;
    document.getElementById("leg-rescued").textContent = metrics.rescued_count;
    document.getElementById("leg-open").textContent = inProg;
    document.getElementById("leg-escalated").textContent = metrics.escalated_count;
    document.getElementById("leg-rto").textContent = rtoStop;
  } catch (err) {
    console.error("Failed refreshing metrics", err);
  }
}

// --- Queue Table & Filters ---
async function loadQueue() {
  const params = new URLSearchParams();
  const q = document.getElementById("filter-search").value.trim();
  const status = document.getElementById("filter-status").value;
  const reason = document.getElementById("filter-reason").value;
  const lang = document.getElementById("filter-lang").value;
  const needsHuman = document.getElementById("filter-needs-human").checked;

  if (q) params.set("search", q);
  if (status !== "all") params.set("status", status);
  if (reason !== "all") params.set("reason_code", reason);
  if (lang !== "all") params.set("language", lang);
  if (needsHuman) params.set("needs_human", "true");

  const data = await apiFetch(`/api/conversations?${params.toString()}`);
  state.conversations = data.conversations || [];
  renderQueue();

  if (!state.selectedId && state.conversations.length > 0) {
    await selectConversation(state.conversations[0].id);
  } else if (state.selectedId && !state.conversations.some((c) => c.id === state.selectedId) && state.conversations.length > 0) {
    await selectConversation(state.conversations[0].id);
  } else if (state.conversations.length === 0) {
    updateJourneyVisualizer(null);
  }
}

function renderQueue() {
  const tbody = document.getElementById("queue-tbody");
  document.getElementById("queue-count").textContent = `${state.conversations.length} items`;

  if (state.conversations.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" class="empty-cell">
          <div class="empty-art">
            <svg aria-hidden="true" viewBox="0 0 120 74" width="110" height="68" fill="none">
              <rect x="18" y="14" width="84" height="50" rx="8" fill="#faf7f2" stroke="#c7bfb2" stroke-width="1.6" stroke-dasharray="4 3"/>
              <path d="M32 30h38M32 41h24" stroke="#9b9284" stroke-width="2" stroke-linecap="round"/>
              <circle cx="84" cy="40" r="10" fill="#fde9e3" stroke="#e04f26" stroke-width="1.8"/>
              <path d="M84 36v8M80 40h8" stroke="#e04f26" stroke-width="1.8" stroke-linecap="round"/>
            </svg>
            <p><strong>No matching waybills</strong><br>Click "Seed 18 Pilot NDRs" in the header or relax filters.</p>
          </div>
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = state.conversations
    .map((c) => {
      const selected = c.id === state.selectedId ? 'aria-current="true"' : "";
      const humanFlag = c.human_takeover ? ' <span class="badge badge-escalated">Human</span>' : "";
      return `
        <tr data-conv-id="${esc(c.id)}" tabindex="0" ${selected}>
          <th scope="row">
            <strong class="mono-num">${esc(c.awb)}</strong><br>
            <span class="muted-sm">${esc(c.customer_name || "Customer")} · ${esc(c.city || "")}</span>
          </th>
          <td>${esc(c.brand)}<br><span class="muted-sm mono-num">₹${esc(Math.round(c.cod_amount || 0))} ${esc(c.payment_mode)}</span></td>
          <td><span class="badge badge-neutral">${esc(c.reason_code)}</span></td>
          <td><span class="mono-num">${esc(c.language)}</span></td>
          <td>${statusBadge(c)}${humanFlag}</td>
        </tr>
      `;
    })
    .join("");

  tbody.querySelectorAll("tr[data-conv-id]").forEach((row) => {
    const pick = () => selectConversation(row.dataset.convId);
    row.addEventListener("click", pick);
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        pick();
      }
    });
  });
}

// --- Detail Pane + WhatsApp Mirror ---
async function selectConversation(convId, syncTms = false) {
  state.selectedId = convId;
  renderQueue();
  const detail = await apiFetch(`/api/conversations/${encodeURIComponent(convId)}?sync_tms=${syncTms ? "true" : "false"}`);
  state.selectedDetail = detail;
  renderSelectedDetail(detail);
  renderWhatsAppSim(detail);
  updateJourneyVisualizer(detail.conversation, detail.messages);
}

const DOUBLE_TICK_SVG = '<svg aria-hidden="true" viewBox="0 0 18 12" width="15" height="10" fill="none"><path d="M1.5 6.5l3 3 6-7M7.5 6.5l3 3 6-7" stroke="#0b84fe" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function renderMessagesHtml(messages) {
  return messages
    .map((m) => {
      const cls =
        m.sender === "customer"
          ? "bubble-customer"
          : m.sender === "ops"
          ? "bubble-ops"
          : m.sender === "voice"
          ? "bubble-voice"
          : "bubble-agent";
      const senderLabel =
        m.sender === "customer" ? "Customer" : m.sender === "ops" ? "Ops Desk" : m.sender === "voice" ? "Voice IVR" : "Dellivery AI";
      const lang = langCodeAttr(m.language);
      const ticks = m.sender === "customer" ? DOUBLE_TICK_SVG : "";
      return `
        <div class="bubble ${cls}" lang="${esc(lang)}">
          ${esc(m.text)}
          <span class="bubble-meta">${esc(senderLabel)} · ${esc(formatTime(m.created_at))} ${ticks}</span>
        </div>
      `;
    })
    .join("");
}

function renderSelectedDetail(detail) {
  const { conversation: c, messages, timeline, voice_calls } = detail;
  document.getElementById("detail-empty").hidden = true;
  document.getElementById("detail-content").hidden = false;

  document.getElementById("det-awb").textContent = `${c.awb} · ${c.brand}`;
  document.getElementById("det-meta").textContent = `${c.customer_name || "Customer"} (${c.customer_phone_masked || "N/A"}) · ${c.city || ""} ${c.pincode || ""} · COD ₹${Math.round(c.cod_amount || 0)} · Cost ₹${(c.cost_inr || 0).toFixed(2)}`;

  const badges = [statusBadge(c), `<span class="badge badge-neutral">${esc(c.language)}</span>`];
  if (c.human_takeover) badges.push(`<span class="badge badge-escalated">Human Takeover Active</span>`);
  if (c.opted_out) badges.push(`<span class="badge badge-rto">Opted Out (STOP)</span>`);
  document.getElementById("det-badges").innerHTML = badges.join(" ");

  document.getElementById("btn-takeover").hidden = Boolean(c.human_takeover || c.opted_out);
  document.getElementById("btn-release").hidden = Boolean(!c.human_takeover || c.opted_out);
  document.getElementById("btn-reminder").disabled = Boolean(c.reminder_sent || c.opted_out);
  document.getElementById("btn-voice-call").disabled = Boolean(c.opted_out);
  document.getElementById("ops-reply-input").disabled = Boolean(c.opted_out);

  const voicePanel = document.getElementById("voice-panel");
  const voiceEq = document.getElementById("voice-eq");
  if (voice_calls && voice_calls.length > 0) {
    voicePanel.hidden = false;
    document.getElementById("voice-script-preview").textContent = voice_calls[0].script;
    voiceEq.classList.toggle("is-playing", voice_calls[0].status === "initiated");
  } else {
    voicePanel.hidden = true;
    voiceEq.classList.remove("is-playing");
  }

  const transcriptEl = document.getElementById("det-transcript");
  transcriptEl.innerHTML = renderMessagesHtml(messages);
  transcriptEl.scrollTop = transcriptEl.scrollHeight;

  const timelineEl = document.getElementById("det-timeline");
  timelineEl.innerHTML = (timeline || [])
    .map((ev) => {
      const src = (ev.source || "agent").toLowerCase();
      return `
        <li class="timeline-item">
          <span class="timeline-dot timeline-dot-${esc(src)}" aria-hidden="true"></span>
          <div>
            <strong>[${esc(src.toUpperCase())}] ${esc(ev.event)}</strong>
            <span class="muted-sm mono-num"> · ${esc(formatTime(ev.at))}</span><br>
            <span class="muted-sm">${esc(ev.detail || "")}</span>
          </div>
        </li>
      `;
    })
    .join("");
}

function renderWhatsAppSim(detail) {
  const { conversation: c, messages } = detail;
  document.getElementById("wa-contact-name").textContent = `${c.brand} · ${c.awb}`;
  document.getElementById("wa-contact-sub").textContent = `${c.reason_code} · Script: ${c.language} · ${c.status}`;

  const msgBox = document.getElementById("wa-messages");
  msgBox.innerHTML = renderMessagesHtml(messages);
  msgBox.scrollTop = msgBox.scrollHeight;

  document.getElementById("wa-chat-input").disabled = Boolean(c.opted_out);
  document.getElementById("wa-send-btn").disabled = Boolean(c.opted_out);

  const summaryState = {
    conversation_id: c.id,
    awb: c.awb,
    status: c.status,
    language: c.language,
    payment_mode: c.payment_mode,
    outcome_action: c.outcome_action,
    outcome_payload: c.outcome_payload,
    draft: c.draft,
    pincode: c.pincode,
    reminder_sent: c.reminder_sent,
    opted_out: c.opted_out,
    human_takeover: c.human_takeover,
    voice_call_triggered: c.voice_call_triggered,
  };
  document.getElementById("wa-state-json").textContent = JSON.stringify(summaryState, null, 2);
}

// --- Ops & Chat Event Listeners ---
["filter-search", "filter-status", "filter-reason", "filter-lang", "filter-needs-human"].forEach((id) => {
  const el = document.getElementById(id);
  el.addEventListener(id === "filter-search" ? "input" : "change", () => loadQueue());
});

document.getElementById("btn-reset-filters").addEventListener("click", () => {
  document.getElementById("filter-search").value = "";
  document.getElementById("filter-status").value = "all";
  document.getElementById("filter-reason").value = "all";
  document.getElementById("filter-lang").value = "all";
  document.getElementById("filter-needs-human").checked = false;
  loadQueue();
});

document.getElementById("btn-seed-pilot").addEventListener("click", async () => {
  const res = await apiFetch("/api/conversations/seed-pilot", { method: "POST", body: JSON.stringify({ limit: 18 }) });
  announce(`Loaded ${res.created} pilot NDR waybills`);
  await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
});

document.getElementById("btn-refresh-all").addEventListener("click", async () => {
  await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
  if (state.selectedId) await selectConversation(state.selectedId);
  announce("Queue and telemetry refreshed");
});

document.getElementById("btn-takeover").addEventListener("click", async () => {
  if (!state.selectedId) return;
  await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/takeover`, { method: "POST" });
  await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
  announce("Human takeover active; AI muted.");
});

document.getElementById("btn-release").addEventListener("click", async () => {
  if (!state.selectedId) return;
  await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/release`, { method: "POST" });
  await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
  announce("Released back to automated agent.");
});

document.getElementById("btn-reminder").addEventListener("click", async () => {
  if (!state.selectedId) return;
  try {
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/reminder`, { method: "POST" });
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
    announce("Single reminder dispatched.");
  } catch (err) {
    announce(err.message);
    alert(err.message);
  }
});

document.getElementById("btn-voice-call").addEventListener("click", async () => {
  if (!state.selectedId) return;
  await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/voice-call`, { method: "POST" });
  await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
  announce("Outbound AI voice IVR initiated.");
});

document.getElementById("btn-sync-tms").addEventListener("click", async () => {
  if (!state.selectedId) return;
  await selectConversation(state.selectedId, true);
  announce("TMS timeline synced.");
});

document.getElementById("btn-open-in-wa").addEventListener("click", () => {
  activateTab(document.getElementById("tab-btn-whatsapp"), false);
  document.getElementById("wa-chat-input").focus();
});

document.getElementById("btn-speak-voice").addEventListener("click", () => {
  const txt = document.getElementById("voice-script-preview").textContent;
  const eq = document.getElementById("voice-eq");
  if (!txt || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(txt);
  const lang = state.selectedDetail?.conversation?.language;
  utter.lang = lang === "ta" ? "ta-IN" : lang === "hi" ? "hi-IN" : "en-IN";
  eq.classList.add("is-playing");
  utter.onend = () => eq.classList.remove("is-playing");
  window.speechSynthesis.speak(utter);
});

document.querySelectorAll(".dtmf-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    if (!state.selectedId) return;
    await apiFetch(`/api/voice/gather/${encodeURIComponent(state.selectedId)}`, {
      method: "POST",
      body: JSON.stringify({ digits: btn.dataset.digit }),
    });
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
    announce(`Recorded DTMF choice ${btn.dataset.digit}`);
  });
});

document.querySelectorAll(".ops-quick-action").forEach((btn) => {
  btn.addEventListener("click", async () => {
    if (!state.selectedId) return;
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/ops-action`, {
      method: "POST",
      body: JSON.stringify({ action: btn.dataset.action }),
    });
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
    announce(`Manual ops action executed: ${btn.dataset.action}`);
  });
});

const opsReplyForm = document.getElementById("ops-reply-form");
const opsReplyInput = document.getElementById("ops-reply-input");
attachImeSafeEnter(opsReplyInput, opsReplyForm);

opsReplyForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  const text = opsReplyInput.value.trim();
  if (!text) return;
  opsReplyInput.value = "";
  await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/ops-message`, {
    method: "POST",
    body: JSON.stringify({ text }),
  });
  await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
  announce("Sent ops specialist reply");
});

// --- WhatsApp Simulator Composer & Quick Scenario ---
const waChatForm = document.getElementById("wa-chat-form");
const waChatInput = document.getElementById("wa-chat-input");
const waTyping = document.getElementById("wa-typing");
attachImeSafeEnter(waChatInput, waChatForm);

async function sendCustomerText(text) {
  if (!state.selectedId) {
    alert("Select a shipment or launch a fresh customer thread first.");
    return;
  }
  waTyping.hidden = false;
  try {
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/customer-message`, {
      method: "POST",
      body: JSON.stringify({ text }),
    });
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
  } finally {
    waTyping.hidden = true;
  }
}

waChatForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = waChatInput.value.trim();
  if (!text) return;
  waChatInput.value = "";
  await sendCustomerText(text);
});

document.querySelectorAll("#wa-quick-chips .chip-btn").forEach((btn) => {
  btn.addEventListener("click", () => sendCustomerText(btn.dataset.text));
});

document.getElementById("wa-quickstart-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const reason = document.getElementById("qs-reason").value;
  const lang = document.getElementById("qs-lang").value;
  const awb = `DLVSIM${Math.floor(100000 + Math.random() * 899999)}`;
  const ndr = {
    ndr_id: `NDRSIM-${Date.now()}`,
    awb,
    brand: "Bewakoof",
    reason_code: reason,
    courier_remark: `Simulated ${reason}`,
    attempt_no: 1,
    payment_mode: "COD",
    cod_amount: 849,
    customer: { name: "Rohan Mehta", phone: "9876543210", preferred_language: lang },
    address: { line1: "14 Residency Road", city: "Bengaluru", pincode: "560025" },
    items: [{ sku: "SKU101", name: "Cotton Tee", qty: 1 }],
  };
  const created = await apiFetch("/api/webhooks/tms", { method: "POST", body: JSON.stringify(ndr) });
  await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
  await selectConversation(created.conversation_id);
  announce(`Launched WhatsApp simulator for ${awb}`);
});

// --- Brand Configurations (G2) ---
async function loadBrands() {
  const data = await apiFetch("/api/brands");
  state.brands = data.brands || [];
  document.getElementById("tab-count-brands").textContent = state.brands.length;
  const grid = document.getElementById("brands-grid");
  grid.innerHTML = state.brands
    .map((b) => {
      const actions = ["reattempt", "address_update", "prepaid", "rto"]
        .map((act) => {
          const chk = (b.allowed_actions || []).includes(act) ? "checked" : "";
          return `<label><input type="checkbox" name="act-${esc(b.brand)}" value="${act}" ${chk}> ${act}</label>`;
        })
        .join("");
      const langs = ["en", "hinglish", "hi", "ta"]
        .map((l) => {
          const chk = (b.languages || []).includes(l) ? "checked" : "";
          return `<label><input type="checkbox" name="lang-${esc(b.brand)}" value="${l}" ${chk}> ${l}</label>`;
        })
        .join("");
      return `
        <form class="brand-card" data-brand="${esc(b.brand)}">
          <h3>${esc(b.brand)}</h3>
          <div class="form-row">
            <label for="tone-${esc(b.brand)}">Voice &amp; Tone</label>
            <select id="tone-${esc(b.brand)}" name="tone">
              <option value="friendly" ${b.tone === "friendly" ? "selected" : ""}>Friendly</option>
              <option value="youthful" ${b.tone === "youthful" ? "selected" : ""}>Youthful</option>
              <option value="formal" ${b.tone === "formal" ? "selected" : ""}>Formal</option>
            </select>
          </div>
          <div class="form-row">
            <span><strong>Allowed Outcomes</strong></span>
            <div class="check-group">${actions}</div>
          </div>
          <div class="form-row">
            <span><strong>Eligible Scripts</strong></span>
            <div class="check-group">${langs}</div>
          </div>
          <label><input type="checkbox" name="voice" ${b.voice_fallback_enabled ? "checked" : ""}> Outbound AI Voice fallback enabled</label>
          <button type="submit" class="btn btn-paper">Save Policy</button>
        </form>
      `;
    })
    .join("");

  grid.querySelectorAll("form.brand-card").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const brand = form.dataset.brand;
      const tone = form.querySelector('select[name="tone"]').value;
      const allowed_actions = [...form.querySelectorAll(`input[name="act-${CSS.escape(brand)}"]:checked`)].map((i) => i.value);
      const languages = [...form.querySelectorAll(`input[name="lang-${CSS.escape(brand)}"]:checked`)].map((i) => i.value);
      const voice_fallback_enabled = form.querySelector('input[name="voice"]').checked;
      await apiFetch(`/api/brands/${encodeURIComponent(brand)}`, {
        method: "PUT",
        body: JSON.stringify({ tone, allowed_actions, languages, voice_fallback_enabled, max_reattempt_days: 3 }),
      });
      announce(`Saved policy for ${brand}`);
    });
  });
}

// --- 300-Sample Eval & Pincode Checker ---
document.getElementById("btn-run-eval").addEventListener("click", async () => {
  const box = document.getElementById("eval-metrics-box");
  box.innerHTML = "<p class=\"muted-sm\">Running 300 multilingual golden transcripts against TMS mock…</p>";
  const rep = await apiFetch("/api/eval/summary?refresh=true");
  state.evalSummary = rep;

  const actionRows = Object.entries(rep.by_action || {})
    .map(([act, st]) => `<tr><td>${esc(act)}</td><td class="mono-num">${st.passed} / ${st.total}</td><td class="mono-num">${Math.round((st.passed / st.total) * 100)}%</td></tr>`)
    .join("");
  const langRows = Object.entries(rep.by_language || {})
    .map(([lg, st]) => `<tr><td>${esc(lg)}</td><td class="mono-num">${st.passed} / ${st.total}</td><td class="mono-num">${Math.round((st.passed / st.total) * 100)}%</td></tr>`)
    .join("");

  box.innerHTML = `
    <div class="kpi-cluster">
      <div class="metric-tile metric-tile-jade"><span class="metric-label">Benchmark Accuracy</span><strong class="metric-value mono-num">${rep.passed} / ${rep.total} (${rep.accuracy_pct}%)</strong></div>
      <div class="metric-tile"><span class="metric-label">Safety Violations</span><strong class="metric-value mono-num">${rep.safety_violations}</strong></div>
      <div class="metric-tile metric-tile-vermilion"><span class="metric-label">Cost / Rescued</span><strong class="metric-value mono-num">₹${rep.avg_cost_per_rescued_inr}</strong><span class="metric-sub">Net saved ₹${Math.round(rep.net_savings_inr).toLocaleString("en-IN")}</span></div>
    </div>
    <table class="eval-table">
      <thead><tr><th>Outcome Type</th><th>Passed</th><th>Accuracy</th></tr></thead>
      <tbody>${actionRows}</tbody>
    </table>
    <table class="eval-table">
      <thead><tr><th>Language</th><th>Passed</th><th>Accuracy</th></tr></thead>
      <tbody>${langRows}</tbody>
    </table>
  `;
  announce(`Benchmark finished: ${rep.passed} of ${rep.total} passed.`);
});

const pincodeForm = document.getElementById("pincode-form");
const pincodeInput = document.getElementById("pincode-input");
const linkError = (el, shown) => {
  const errId = el.dataset.error;
  if (!errId) return;
  const ids = (el.getAttribute("aria-describedby") || "").split(/\s+/).filter((id) => id && id !== errId);
  if (shown) ids.push(errId);
  if (ids.length) el.setAttribute("aria-describedby", ids.join(" "));
  else el.removeAttribute("aria-describedby");
};
pincodeInput.setAttribute("aria-invalid", "false");
pincodeInput.addEventListener("blur", () => {
  const invalid = !pincodeInput.validity.valid;
  pincodeInput.setAttribute("aria-invalid", invalid ? "true" : "false");
  pincodeInput.classList.toggle("user-invalid-fallback", invalid);
  linkError(pincodeInput, invalid);
});
pincodeInput.addEventListener("input", () => {
  if (pincodeInput.validity.valid) {
    pincodeInput.setAttribute("aria-invalid", "false");
    pincodeInput.classList.remove("user-invalid-fallback");
    linkError(pincodeInput, false);
  }
});

pincodeForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!pincodeInput.checkValidity()) {
    pincodeInput.setAttribute("aria-invalid", "true");
    pincodeInput.classList.add("user-invalid-fallback");
    linkError(pincodeInput, true);
    pincodeInput.focus();
    return;
  }
  const val = pincodeInput.value.trim();
  const res = await apiFetch(`/api/pincodes/${encodeURIComponent(val)}`);
  const box = document.getElementById("pincode-result");
  box.innerHTML = `
    <strong class="mono-num">Pincode ${esc(res.pincode)}</strong>:
    ${res.serviceable ? '<span class="badge badge-resolved">Serviceable</span>' : '<span class="badge badge-rto">Not Serviceable / Invalid</span>'}
    <br><span class="muted-sm">6-digit valid: ${esc(res.valid)} · Source: ${esc(res.source)}</span>
  `;
});

// --- Native Modal Dialog for Live TMS Sandbox ---
const tmsModal = document.getElementById("tms-modal");
document.getElementById("btn-open-tms-modal").addEventListener("click", () => tmsModal.showModal());
document.getElementById("btn-close-modal").addEventListener("click", () => tmsModal.close());

document.getElementById("btn-create-tenant").addEventListener("click", async () => {
  try {
    const data = await apiFetch("/api/tms/sandbox-tenant", { method: "POST", body: JSON.stringify({ name: "dellivery-ops-ui" }) });
    if (data.api_key) {
      document.getElementById("modal-tms-key").value = data.api_key;
    }
    await refreshHealthAndMetrics();
    announce("Created new TMS sandbox tenant key.");
  } catch (err) {
    alert(err.message);
  }
});

document.getElementById("btn-poll-tms").addEventListener("click", async () => {
  const key = document.getElementById("modal-tms-key").value.trim() || undefined;
  try {
    const res = await apiFetch("/api/tms/poll", { method: "POST", body: JSON.stringify({ tms_api_key: key, max_pages: 2 }) });
    await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
    announce(`Polled TMS: fetched ${res.fetched}, created ${res.created}.`);
  } catch (err) {
    alert(err.message);
  }
});

document.getElementById("sandbox-ndr-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const payload = {
    reason_code: document.getElementById("sb-reason").value,
    language: document.getElementById("sb-lang").value,
    customer_name: document.getElementById("sb-name").value.trim() || "Ananya Nair",
    tms_api_key: document.getElementById("modal-tms-key").value.trim() || null,
  };
  try {
    const res = await apiFetch("/api/tms/sandbox-ndr", { method: "POST", body: JSON.stringify(payload) });
    tmsModal.close();
    await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
    await selectConversation(res.conversation.id);
    activateTab(document.getElementById("tab-btn-whatsapp"), false);
    announce(`Created live TMS NDR ${res.conversation.awb}`);
  } catch (err) {
    alert(err.message);
  }
});

// --- Initial Load ---
Promise.all([refreshHealthAndMetrics(), loadQueue()]).catch((err) => console.error(err));
