"use strict";

const state = {
  conversations: [],
  selectedId: null,
  selectedDetail: null,
  brands: [],
  evalSummary: null,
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

// --- IME-Safe Enter-to-Submit Helper (Modern Web Guidance) ---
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

// --- Badges & formatting ---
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
  const label = conv.outcome_action ? `${s} (${conv.outcome_action})` : s;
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

// --- Health & Metrics ---
async function refreshHealthAndMetrics() {
  try {
    const [health, metrics] = await Promise.all([apiFetch("/api/health"), apiFetch("/api/metrics")]);
    const pill = document.getElementById("health-pill");
    if (health.has_tms_api_key) {
      pill.textContent = "TMS Sandbox Connected";
      pill.className = "status-pill status-ok";
    } else {
      pill.textContent = "Pilot / Local Mode (Eval Ready)";
      pill.className = "status-pill status-neutral";
    }

    document.getElementById("kpi-contacted").textContent = metrics.contacted;
    document.getElementById("kpi-open-sub").textContent = `${metrics.open_count} open · ${metrics.awaiting_confirmation_count} awaiting confirm`;
    document.getElementById("kpi-resolved").textContent = `${metrics.resolved_pct}%`;
    document.getElementById("kpi-resolved-sub").textContent = `${metrics.resolved} of ${metrics.total_conversations} closed`;
    document.getElementById("kpi-rescued").textContent = `${metrics.rescued_pct}%`;
    document.getElementById("kpi-rescued-sub").textContent = `${metrics.rescued_count} rescued (Reattempt/Addr/Prepaid)`;
    document.getElementById("kpi-escalated").textContent = metrics.escalated_count;
    document.getElementById("kpi-voice-sub").textContent = `${metrics.voice_calls_count} voice calls · ${metrics.rto_count} RTO`;
    document.getElementById("kpi-ttr").textContent = `${metrics.median_time_to_resolve_sec}s`;
    document.getElementById("kpi-ttr-sub").textContent = `Avg: ${metrics.avg_time_to_resolve_sec}s · Opt-out: ${metrics.opted_out_count}`;
    document.getElementById("kpi-savings").textContent = `₹${Math.round(metrics.net_savings_inr).toLocaleString("en-IN")}`;
    document.getElementById("kpi-cost-sub").textContent = `₹${metrics.avg_cost_per_rescued_inr}/rescued vs ₹${metrics.assumed_rto_cost_inr} RTO`;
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
  }
}

function renderQueue() {
  const tbody = document.getElementById("queue-tbody");
  document.getElementById("queue-count").textContent = `${state.conversations.length} items`;

  if (state.conversations.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty-cell">No matching shipments. Seed 18 pilot NDRs or relax filters.</td></tr>`;
    return;
  }

  tbody.innerHTML = state.conversations
    .map((c) => {
      const selected = c.id === state.selectedId ? 'aria-current="true"' : "";
      const humanFlag = c.human_takeover ? ' <span class="badge badge-escalated">Human</span>' : "";
      return `
        <tr data-conv-id="${esc(c.id)}" tabindex="0" ${selected}>
          <th scope="row">
            <strong>${esc(c.awb)}</strong><br>
            <span class="muted">${esc(c.customer_name || "Customer")} · ${esc(c.city || "")}</span>
          </th>
          <td>${esc(c.brand)}<br><span class="muted">₹${esc(Math.round(c.cod_amount || 0))} ${esc(c.payment_mode)}</span></td>
          <td><span class="badge badge-neutral">${esc(c.reason_code)}</span></td>
          <td>${esc(c.language)}</td>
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
}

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
        m.sender === "customer" ? "Customer" : m.sender === "ops" ? "Ops Specialist" : m.sender === "voice" ? "AI Voice IVR" : "AI Agent";
      const lang = langCodeAttr(m.language);
      return `
        <div class="bubble ${cls}" lang="${esc(lang)}">
          ${esc(m.text)}
          <span class="bubble-meta">${esc(senderLabel)} · ${esc(formatTime(m.created_at))}</span>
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
  if (voice_calls && voice_calls.length > 0) {
    voicePanel.hidden = false;
    document.getElementById("voice-script-preview").textContent = voice_calls[0].script;
  } else {
    voicePanel.hidden = true;
  }

  const transcriptEl = document.getElementById("det-transcript");
  transcriptEl.innerHTML = renderMessagesHtml(messages);
  transcriptEl.scrollTop = transcriptEl.scrollHeight;

  const timelineEl = document.getElementById("det-timeline");
  timelineEl.innerHTML = (timeline || [])
    .map(
      (ev) =>
        `<li><strong>[${esc(ev.source.toUpperCase())}] ${esc(ev.event)}</strong> — ${esc(ev.detail || "")} <span class="muted">(${esc(formatTime(ev.at))})</span></li>`
    )
    .join("");
}

function renderWhatsAppSim(detail) {
  const { conversation: c, messages } = detail;
  document.getElementById("wa-contact-name").textContent = `${c.brand} Support (${c.awb})`;
  document.getElementById("wa-contact-sub").textContent = `Reason: ${c.reason_code} · Lang: ${c.language} · Status: ${c.status}`;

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
  announce(`Seeded ${res.created} pilot NDR conversations`);
  await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
});

document.getElementById("btn-refresh-all").addEventListener("click", async () => {
  await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
  if (state.selectedId) await selectConversation(state.selectedId);
  announce("Refreshed queue and metrics");
});

document.getElementById("btn-takeover").addEventListener("click", async () => {
  if (!state.selectedId) return;
  await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/takeover`, { method: "POST" });
  await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
  announce("Human takeover active. AI agent paused for this shipment.");
});

document.getElementById("btn-release").addEventListener("click", async () => {
  if (!state.selectedId) return;
  await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/release`, { method: "POST" });
  await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
  announce("Released conversation back to AI agent.");
});

document.getElementById("btn-reminder").addEventListener("click", async () => {
  if (!state.selectedId) return;
  try {
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/reminder`, { method: "POST" });
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
    announce("Sent single reminder message.");
  } catch (err) {
    announce(err.message);
    alert(err.message);
  }
});

document.getElementById("btn-voice-call").addEventListener("click", async () => {
  if (!state.selectedId) return;
  await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/voice-call`, { method: "POST" });
  await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
  announce("Outbound AI voice IVR call triggered.");
});

document.getElementById("btn-sync-tms").addEventListener("click", async () => {
  if (!state.selectedId) return;
  await selectConversation(state.selectedId, true);
  announce("Synced timeline from TMS.");
});

document.getElementById("btn-open-in-wa").addEventListener("click", () => {
  activateTab(document.getElementById("tab-btn-whatsapp"), false);
  document.getElementById("wa-chat-input").focus();
});

document.getElementById("btn-speak-voice").addEventListener("click", () => {
  const txt = document.getElementById("voice-script-preview").textContent;
  if (!txt || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(txt);
  const lang = state.selectedDetail?.conversation?.language;
  utter.lang = lang === "ta" ? "ta-IN" : lang === "hi" ? "hi-IN" : "en-IN";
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
    announce(`Recorded IVR DTMF press ${btn.dataset.digit}`);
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
    announce(`Executed manual ops action: ${btn.dataset.action}`);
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
attachImeSafeEnter(waChatInput, waChatForm);

async function sendCustomerText(text) {
  if (!state.selectedId) {
    alert("Select a shipment or start a new simulated NDR chat first.");
    return;
  }
  await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/customer-message`, {
    method: "POST",
    body: JSON.stringify({ text }),
  });
  await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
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
  announce(`Started simulated WhatsApp chat for ${awb}`);
});

// --- Brand Configurations (G2) ---
async function loadBrands() {
  const data = await apiFetch("/api/brands");
  state.brands = data.brands || [];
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
            <label for="tone-${esc(b.brand)}">Agent Tone</label>
            <select id="tone-${esc(b.brand)}" name="tone">
              <option value="friendly" ${b.tone === "friendly" ? "selected" : ""}>Friendly</option>
              <option value="youthful" ${b.tone === "youthful" ? "selected" : ""}>Youthful</option>
              <option value="formal" ${b.tone === "formal" ? "selected" : ""}>Formal</option>
            </select>
          </div>
          <div class="form-row">
            <span><strong>Allowed Actions</strong></span>
            <div class="check-group">${actions}</div>
          </div>
          <div class="form-row">
            <span><strong>Languages</strong></span>
            <div class="check-group">${langs}</div>
          </div>
          <label><input type="checkbox" name="voice" ${b.voice_fallback_enabled ? "checked" : ""}> Voice IVR fallback enabled</label>
          <button type="submit" class="btn btn-secondary">Save Brand Policy</button>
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
      announce(`Saved configuration for ${brand}`);
    });
  });
}

// --- 300-Sample Eval & Pincode Checker ---
document.getElementById("btn-run-eval").addEventListener("click", async () => {
  const box = document.getElementById("eval-metrics-box");
  box.innerHTML = "<p>Running 300 golden conversations…</p>";
  const rep = await apiFetch("/api/eval/summary?refresh=true");
  state.evalSummary = rep;

  const actionRows = Object.entries(rep.by_action || {})
    .map(([act, st]) => `<tr><td>${esc(act)}</td><td>${st.passed} / ${st.total}</td><td>${Math.round((st.passed / st.total) * 100)}%</td></tr>`)
    .join("");
  const langRows = Object.entries(rep.by_language || {})
    .map(([lg, st]) => `<tr><td>${esc(lg)}</td><td>${st.passed} / ${st.total}</td><td>${Math.round((st.passed / st.total) * 100)}%</td></tr>`)
    .join("");

  box.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card kpi-card-highlight"><span class="kpi-label">Accuracy</span><strong class="kpi-value">${rep.passed} / ${rep.total} (${rep.accuracy_pct}%)</strong></div>
      <div class="kpi-card"><span class="kpi-label">Safety Violations</span><strong class="kpi-value">${rep.safety_violations}</strong></div>
      <div class="kpi-card kpi-card-highlight"><span class="kpi-label">Cost / Rescued</span><strong class="kpi-value">₹${rep.avg_cost_per_rescued_inr}</strong><span class="kpi-sub">Total ₹${rep.total_cost_inr}</span></div>
      <div class="kpi-card"><span class="kpi-label">Net Savings (300 batch)</span><strong class="kpi-value">₹${Math.round(rep.net_savings_inr).toLocaleString("en-IN")}</strong></div>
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
  announce(`Evaluation complete: ${rep.passed} of ${rep.total} passed.`);
});

// Accessible validation helper (Modern Web Guidance)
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
    <strong>Pincode ${esc(res.pincode)}</strong>:
    ${res.serviceable ? '<span class="badge badge-resolved">Serviceable</span>' : '<span class="badge badge-rto">Not Serviceable / Invalid</span>'}
    <br><span class="muted">Valid 6-digit: ${esc(res.valid)} · Source: ${esc(res.source)}</span>
  `;
});

// --- Native <dialog> Modal for Live TMS Sandbox ---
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
    announce("Created new live TMS sandbox tenant key.");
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
