"use strict";

const VIEW_META = {
  "view-inbox": {
    title: "NDR Inbox",
    subtitle: "Monitor live customer threads, intervene manually, and verify TMS write-backs",
  },
  "view-overview": {
    title: "Overview",
    subtitle: "Live recovery metrics, failure distribution, and INR freight savings",
  },
  "view-whatsapp": {
    title: "WhatsApp Channel",
    subtitle: "Desktop customer channel preview in English, Hinglish, Hindi, and Tamil",
  },
  "view-brands": {
    title: "Brand Policies",
    subtitle: "Configure allowed actions, tone, eligible scripts, and voice fallback per D2C client",
  },
  "view-eval": {
    title: "Eval & Pincode",
    subtitle: "300-sample regression harness and TMS pincode serviceability lookup",
  },
};

const state = {
  user: null,
  activeView: "view-inbox",
  composeMode: "ops",
  conversations: [],
  selectedId: null,
  selectedDetail: null,
  metrics: null,
  brands: [],
  selectedBrand: null,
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
    credentials: "same-origin",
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

function formatTime(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return iso;
  }
}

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
  const text = conv.outcome_action ? `${s} · ${conv.outcome_action}` : s;
  return `<span class="badge ${clsMap[s] || "badge-neutral"}">${esc(text)}</span>`;
}

function attachImeSafeEnter(textarea, form) {
  textarea.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (event.isComposing || event.keyCode === 229) return;
      form.requestSubmit();
    }
  });
}

// ---------- AUTHENTICATION & PASSWORD CONTROLS ----------

const authScreen = document.getElementById("auth-screen");
const appShell = document.getElementById("app-shell");
const loginForm = document.getElementById("login-form");
const signupForm = document.getElementById("signup-form");
const authAlert = document.getElementById("auth-alert");
const authTabs = [...document.querySelectorAll(".auth-tab")];

function showAuthAlert(msg) {
  if (!msg) {
    authAlert.hidden = true;
    authAlert.textContent = "";
    return;
  }
  authAlert.textContent = msg;
  authAlert.hidden = false;
}

function setAuthMode(mode) {
  showAuthAlert("");
  authTabs.forEach((t) => t.setAttribute("aria-selected", t.dataset.authMode === mode ? "true" : "false"));
  loginForm.hidden = mode !== "signin";
  signupForm.hidden = mode !== "signup";
  const firstInput = mode === "signin" ? document.getElementById("login-email") : document.getElementById("signup-name");
  firstInput?.focus();
}

authTabs.forEach((t) => t.addEventListener("click", () => setAuthMode(t.dataset.authMode)));

document.querySelectorAll(".toggle-pw-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const input = document.getElementById(btn.dataset.target);
    if (!input) return;
    const isHidden = input.type === "password";
    input.type = isHidden ? "text" : "password";
    btn.setAttribute("aria-pressed", String(isHidden));
    btn.textContent = isHidden ? "Hide" : "Show";
    btn.setAttribute("aria-label", isHidden ? "Hide password" : "Show password");
  });
});

function enterWorkspace(user) {
  state.user = user;
  authScreen.hidden = true;
  appShell.hidden = false;
  const initials = (user.full_name || "OP")
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || "")
    .join("");
  document.getElementById("user-initials").textContent = initials || "OP";
  document.getElementById("user-display-name").textContent = user.full_name || "Operator";
  document.getElementById("user-display-sub").textContent = `${user.role || "Ops"} · ${user.hub || "Gurugram"}`;
  loadInitialWorkspace().catch((err) => console.error(err));
}

function exitWorkspace() {
  state.user = null;
  appShell.hidden = true;
  authScreen.hidden = false;
  setAuthMode("signin");
}

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  showAuthAlert("");
  const submitBtn = document.getElementById("btn-login-submit");
  submitBtn.disabled = true;
  try {
    const res = await apiFetch("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        email: document.getElementById("login-email").value.trim(),
        password: document.getElementById("login-password").value,
      }),
    });
    enterWorkspace(res.user);
  } catch (err) {
    showAuthAlert(err.message);
  } finally {
    submitBtn.disabled = false;
  }
});

signupForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  showAuthAlert("");
  const submitBtn = document.getElementById("btn-signup-submit");
  submitBtn.disabled = true;
  try {
    const res = await apiFetch("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({
        full_name: document.getElementById("signup-name").value.trim(),
        email: document.getElementById("signup-email").value.trim(),
        hub: document.getElementById("signup-hub").value,
        role: document.getElementById("signup-role").value,
        password: document.getElementById("signup-password").value,
      }),
    });
    enterWorkspace(res.user);
  } catch (err) {
    showAuthAlert(err.message);
  } finally {
    submitBtn.disabled = false;
  }
});

document.querySelectorAll(".demo-login-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    showAuthAlert("");
    try {
      const res = await apiFetch("/api/auth/demo", {
        method: "POST",
        body: JSON.stringify({ email: btn.dataset.email }),
      });
      enterWorkspace(res.user);
    } catch (err) {
      showAuthAlert(err.message);
    }
  });
});

document.getElementById("btn-logout").addEventListener("click", async () => {
  await apiFetch("/api/auth/logout", { method: "POST" }).catch(() => {});
  exitWorkspace();
});

// ---------- NAVIGATION & SIDEBAR ----------

const mobileDrawer = document.getElementById("mobile-nav-drawer");
const mobileMount = document.getElementById("mobile-nav-mount");
const desktopNav = document.querySelector(".sidebar-nav");

function switchView(viewId) {
  state.activeView = viewId;
  document.querySelectorAll(".app-view").forEach((v) => {
    v.hidden = v.id !== viewId;
  });
  document.querySelectorAll(".nav-item").forEach((btn) => {
    if (btn.dataset.view === viewId) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  });
  const meta = VIEW_META[viewId] || VIEW_META["view-inbox"];
  document.getElementById("view-title").textContent = meta.title;
  document.getElementById("view-subtitle").textContent = meta.subtitle;

  if (mobileDrawer.open) mobileDrawer.close();
  if (viewId === "view-overview" && state.metrics) renderOverview(state.metrics);
  if (viewId === "view-brands" && state.brands.length === 0) loadBrands();
  if (viewId === "view-whatsapp") renderWhatsAppChannelList();
}

function bindNavHandlers(container) {
  container.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });
}

if (desktopNav) {
  bindNavHandlers(desktopNav);
  const clone = desktopNav.cloneNode(true);
  mobileMount.appendChild(clone);
  bindNavHandlers(mobileMount);
}

document.getElementById("btn-open-mobile-nav").addEventListener("click", () => mobileDrawer.showModal());
document.getElementById("btn-close-mobile-nav").addEventListener("click", () => mobileDrawer.close());

// ---------- HEALTH, METRICS & OVERVIEW ANALYTICS ----------

async function refreshHealthAndMetrics() {
  const [health, metrics] = await Promise.all([apiFetch("/api/health"), apiFetch("/api/metrics")]);
  state.metrics = metrics;

  const dot = document.getElementById("tms-dot");
  const pill = document.getElementById("health-pill");
  if (health.has_tms_api_key) {
    dot.classList.add("is-live");
    pill.textContent = "TMS Sandbox Live";
  } else {
    dot.classList.remove("is-live");
    pill.textContent = "Pilot Local Mode";
  }

  document.getElementById("nav-badge-open").textContent = metrics.total_conversations;
  renderOverview(metrics);
}

function renderOverview(m) {
  document.getElementById("kpi-contacted").textContent = m.contacted;
  document.getElementById("kpi-open-sub").textContent = `${m.open_count} open · ${m.awaiting_confirmation_count} awaiting confirm`;
  document.getElementById("kpi-rescued").textContent = `${m.rescued_pct}%`;
  document.getElementById("kpi-rescued-sub").textContent = `${m.rescued_count} rescued (Slot / Address / UPI)`;
  document.getElementById("kpi-ttr").textContent = `${m.median_time_to_resolve_sec}s`;
  document.getElementById("kpi-resolved-sub").textContent = `${m.resolved_pct}% closed · Avg ${m.avg_time_to_resolve_sec}s`;
  document.getElementById("kpi-savings").textContent = `₹${Math.round(m.net_savings_inr).toLocaleString("en-IN")}`;
  document.getElementById("kpi-cost-sub").textContent = `₹${m.avg_cost_per_rescued_inr}/rescued vs ₹${m.assumed_rto_cost_inr} RTO`;

  const total = Math.max(1, m.total_conversations);
  const rows = [
    { label: "Rescued (Reattempt / Address / Prepaid)", count: m.rescued_count, cls: "fill-emerald" },
    { label: "In Progress (Open / Awaiting Confirm)", count: m.open_count + m.awaiting_confirmation_count, cls: "fill-blue" },
    { label: "Escalated to Gurugram Ops Desk", count: m.escalated_count, cls: "fill-amber" },
    { label: "Confirmed RTO & Opted Out (STOP)", count: m.rto_count + m.opted_out_count, cls: "fill-rose" },
  ];
  document.getElementById("dist-bars").innerHTML = rows
    .map((r) => {
      const pct = Math.round((r.count / total) * 100);
      return `
        <div>
          <div class="dist-row-head">
            <span>${esc(r.label)}</span>
            <strong class="mono-num">${r.count} (${pct}%)</strong>
          </div>
          <div class="dist-track"><div class="dist-fill ${r.cls}" style="inline-size:${pct}%"></div></div>
        </div>
      `;
    })
    .join("");

  const renderBreakdown = (elId, map) => {
    const el = document.getElementById(elId);
    const entries = Object.entries(map || {});
    if (entries.length === 0) {
      el.innerHTML = '<tr><td colspan="5" class="muted-xs">No conversation data yet.</td></tr>';
      return;
    }
    el.innerHTML = entries
      .map(
        ([k, v]) => `
          <tr>
            <td><strong>${esc(k)}</strong></td>
            <td class="mono-num">${v.total}</td>
            <td class="mono-num text-emerald">${v.rescued}</td>
            <td class="mono-num">${v.rto}</td>
            <td class="mono-num">${v.escalated}</td>
          </tr>
        `
      )
      .join("");
  };

  renderBreakdown("table-by-lang", m.by_language);
  renderBreakdown("table-by-reason", m.by_reason);
}

// ---------- QUEUE LIST & INBOX THREAD ----------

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
  renderQueueList();
  renderWhatsAppChannelList();

  if (!state.selectedId && state.conversations.length > 0) {
    await selectConversation(state.conversations[0].id);
  } else if (state.selectedId && !state.conversations.some((c) => c.id === state.selectedId) && state.conversations.length > 0) {
    await selectConversation(state.conversations[0].id);
  }
}

function renderQueueList() {
  const listEl = document.getElementById("queue-list");
  document.getElementById("queue-count").textContent = `${state.conversations.length} items`;

  if (state.conversations.length === 0) {
    listEl.innerHTML = `<div class="empty-inline">No matching shipments. Click <strong>Seed 18 Pilot NDRs</strong> or clear filters.</div>`;
    return;
  }

  listEl.innerHTML = state.conversations
    .map((c) => {
      const selected = c.id === state.selectedId ? "true" : "false";
      const time = c.last_message ? formatTime(c.last_message.created_at) : formatTime(c.created_at);
      return `
        <button type="button" class="queue-row" role="option" data-conv-id="${esc(c.id)}" aria-selected="${selected}">
          <div class="queue-row-top">
            <span class="queue-row-awb mono-num">${esc(c.awb)}</span>
            <span class="muted-xs mono-num">${esc(time)}</span>
          </div>
          <div class="queue-row-sub">${esc(c.customer_name || "Customer")} · ${esc(c.brand)} · ₹${Math.round(c.cod_amount || 0)}</div>
          <div class="queue-row-meta">
            <span>${esc(c.reason_code)} · ${esc(c.language)}</span>
            ${statusBadge(c)}
          </div>
        </button>
      `;
    })
    .join("");

  listEl.querySelectorAll(".queue-row").forEach((btn) => {
    btn.addEventListener("click", () => selectConversation(btn.dataset.convId));
  });
}

function renderWhatsAppChannelList() {
  const listEl = document.getElementById("wa-thread-list");
  if (!listEl) return;
  if (state.conversations.length === 0) {
    listEl.innerHTML = '<div class="empty-inline">Launch a new chat above or seed pilot NDRs.</div>';
    return;
  }
  listEl.innerHTML = state.conversations
    .map((c) => {
      const selected = c.id === state.selectedId ? "true" : "false";
      return `
        <button type="button" class="queue-row" data-conv-id="${esc(c.id)}" aria-selected="${selected}">
          <div class="queue-row-top">
            <strong class="queue-row-awb">${esc(c.customer_name || "Customer")}</strong>
            <span class="muted-xs mono-num">${esc(c.language)}</span>
          </div>
          <div class="queue-row-sub mono-num">${esc(c.awb)} · ${esc(c.brand)}</div>
          <div class="queue-row-meta"><span>${esc(c.reason_code)}</span>${statusBadge(c)}</div>
        </button>
      `;
    })
    .join("");
  listEl.querySelectorAll(".queue-row").forEach((btn) => {
    btn.addEventListener("click", () => selectConversation(btn.dataset.convId));
  });
}

async function selectConversation(convId, syncTms = false) {
  state.selectedId = convId;
  renderQueueList();
  renderWhatsAppChannelList();

  const detail = await apiFetch(`/api/conversations/${encodeURIComponent(convId)}?sync_tms=${syncTms ? "true" : "false"}`);
  state.selectedDetail = detail;
  renderInboxDetail(detail);
  renderWhatsAppView(detail);
}

function buildMessagesHtml(messages) {
  return (messages || [])
    .map((m) => {
      const cls =
        m.sender === "customer"
          ? "msg-customer"
          : m.sender === "ops"
          ? "msg-ops"
          : m.sender === "voice"
          ? "msg-voice"
          : "msg-agent";
      const who =
        m.sender === "customer" ? "Customer" : m.sender === "ops" ? "Ops Desk" : m.sender === "voice" ? "Voice IVR" : "Dellivery AI";
      return `
        <div class="msg-bubble ${cls}" lang="${esc(m.language === "hi" || m.language === "ta" ? m.language : "en")}">
          ${esc(m.text)}
          <span class="msg-meta">${esc(who)} · ${esc(formatTime(m.created_at))}</span>
        </div>
      `;
    })
    .join("");
}

function renderInboxDetail(detail) {
  const { conversation: c, messages, timeline, voice_calls } = detail;
  document.getElementById("detail-empty").hidden = true;
  document.getElementById("detail-center").hidden = false;
  document.getElementById("context-empty").hidden = true;
  document.getElementById("context-panel").hidden = false;

  document.getElementById("det-awb").textContent = `${c.awb} — ${c.customer_name || "Customer"}`;
  document.getElementById("det-meta").textContent = `${c.brand} · ${c.customer_phone_masked || "No phone"} · ${c.city || ""} ${c.pincode || ""}`;

  const badges = [statusBadge(c), `<span class="badge badge-neutral">${esc(c.language)}</span>`];
  if (c.human_takeover) badges.push('<span class="badge badge-escalated">Human takeover</span>');
  if (c.opted_out) badges.push('<span class="badge badge-rto">STOP opt-out</span>');
  document.getElementById("det-badges").innerHTML = badges.join(" ");

  document.getElementById("btn-takeover").hidden = Boolean(c.human_takeover || c.opted_out);
  document.getElementById("btn-release").hidden = Boolean(!c.human_takeover || c.opted_out);
  document.getElementById("btn-reminder").disabled = Boolean(c.reminder_sent || c.opted_out);
  document.getElementById("btn-voice-call").disabled = Boolean(c.opted_out);

  const feed = document.getElementById("det-transcript");
  feed.innerHTML = buildMessagesHtml(messages);
  feed.scrollTop = feed.scrollHeight;

  const composerInput = document.getElementById("inbox-composer-input");
  const sendBtn = document.getElementById("btn-inbox-send");
  composerInput.disabled = Boolean(c.opted_out);
  sendBtn.disabled = Boolean(c.opted_out);

  // Right context properties
  document.getElementById("prop-grid").innerHTML = `
    <dt>Failure</dt><dd>${esc(c.reason_code)}</dd>
    <dt>Brand</dt><dd>${esc(c.brand)}</dd>
    <dt>Payment</dt><dd>${esc(c.payment_mode)} · ₹${Math.round(c.cod_amount || 0)}</dd>
    <dt>Address</dt><dd>${esc(c.address_line1 || "—")}</dd>
    <dt>Pincode</dt><dd class="mono-num">${esc(c.pincode || "—")}</dd>
    <dt>Outcome</dt><dd>${esc(c.outcome_action || "Pending")}</dd>
    <dt>Cost (INR)</dt><dd class="mono-num">₹${(c.cost_inr || 0).toFixed(2)}</dd>
  `;

  const voicePanel = document.getElementById("voice-panel");
  if (voice_calls && voice_calls.length > 0) {
    voicePanel.hidden = false;
    document.getElementById("voice-script-preview").textContent = voice_calls[0].script;
  } else {
    voicePanel.hidden = true;
  }

  document.getElementById("det-timeline").innerHTML = (timeline || [])
    .map((ev) => {
      const src = (ev.source || "agent").toLowerCase();
      return `
        <li class="timeline-item">
          <span class="timeline-dot timeline-dot-${esc(src)}" aria-hidden="true"></span>
          <strong>${esc(ev.event)}</strong>
          <span class="muted-xs mono-num"> · ${esc(formatTime(ev.at))}</span><br>
          <span class="muted-xs">${esc(ev.detail || "")}</span>
        </li>
      `;
    })
    .join("");
}

function renderWhatsAppView(detail) {
  const { conversation: c, messages } = detail;
  document.getElementById("wa-contact-name").textContent = `${c.brand} Support · ${c.awb}`;
  document.getElementById("wa-contact-sub").textContent = `${c.reason_code} · Script: ${c.language} · ${c.status}`;

  const msgEl = document.getElementById("wa-messages");
  msgEl.innerHTML = buildMessagesHtml(messages);
  msgEl.scrollTop = msgEl.scrollHeight;

  document.getElementById("wa-chat-input").disabled = Boolean(c.opted_out);
  document.getElementById("wa-send-btn").disabled = Boolean(c.opted_out);

  document.getElementById("wa-state-json").textContent = JSON.stringify(
    {
      conversation_id: c.id,
      awb: c.awb,
      status: c.status,
      language: c.language,
      payment_mode: c.payment_mode,
      outcome_action: c.outcome_action,
      outcome_payload: c.outcome_payload,
      draft: c.draft,
      opted_out: c.opted_out,
      human_takeover: c.human_takeover,
    },
    null,
    2
  );
}

// ---------- INBOX INTERACTIONS & COMPOSER MODES ----------

["filter-search", "filter-status", "filter-reason", "filter-lang", "filter-needs-human"].forEach((id) => {
  const el = document.getElementById(id);
  el.addEventListener(id === "filter-search" ? "input" : "change", () => loadQueue());
});

document.getElementById("btn-seed-pilot").addEventListener("click", async () => {
  const res = await apiFetch("/api/conversations/seed-pilot", { method: "POST", body: JSON.stringify({ limit: 18 }) });
  announce(`Seeded ${res.created} pilot NDRs`);
  await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
});

document.getElementById("btn-refresh-all").addEventListener("click", async () => {
  await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
  if (state.selectedId) await selectConversation(state.selectedId);
});

const composerInput = document.getElementById("inbox-composer-input");
const composerForm = document.getElementById("inbox-composer-form");
const quickWrap = document.getElementById("quick-phrase-wrap");
const quickSelect = document.getElementById("quick-phrase-select");
attachImeSafeEnter(composerInput, composerForm);

document.querySelectorAll("[data-compose-mode]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.composeMode = btn.dataset.composeMode;
    document.querySelectorAll("[data-compose-mode]").forEach((b) => b.classList.toggle("is-active", b === btn));
    quickWrap.hidden = state.composeMode !== "customer";
    composerInput.placeholder =
      state.composeMode === "customer"
        ? "Simulate customer message (EN / Hinglish / हिन्दी / தமிழ்)…"
        : "Reply to customer as Ops specialist (auto-mutes AI)…";
    composerInput.focus();
  });
});

quickSelect.addEventListener("change", () => {
  if (!quickSelect.value) return;
  composerInput.value = quickSelect.value;
  quickSelect.value = "";
  composerInput.focus();
});

composerForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  const text = composerInput.value.trim();
  if (!text) return;
  composerInput.value = "";

  const typingRow = document.getElementById("inbox-typing");
  if (state.composeMode === "customer") {
    typingRow.hidden = false;
    try {
      await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/customer-message`, {
        method: "POST",
        body: JSON.stringify({ text }),
      });
    } finally {
      typingRow.hidden = true;
    }
  } else {
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/ops-message`, {
      method: "POST",
      body: JSON.stringify({ text }),
    });
  }
  await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
});

document.getElementById("btn-takeover").addEventListener("click", async () => {
  if (!state.selectedId) return;
  await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/takeover`, { method: "POST" });
  await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
});

document.getElementById("btn-release").addEventListener("click", async () => {
  if (!state.selectedId) return;
  await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/release`, { method: "POST" });
  await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
});

document.getElementById("btn-reminder").addEventListener("click", async () => {
  if (!state.selectedId) return;
  try {
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/reminder`, { method: "POST" });
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
  } catch (err) {
    alert(err.message);
  }
});

document.getElementById("btn-voice-call").addEventListener("click", async () => {
  if (!state.selectedId) return;
  await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/voice-call`, { method: "POST" });
  await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
});

document.getElementById("btn-sync-tms").addEventListener("click", async () => {
  if (!state.selectedId) return;
  await selectConversation(state.selectedId, true);
});

document.getElementById("btn-speak-voice").addEventListener("click", () => {
  const txt = document.getElementById("voice-script-preview").textContent;
  if (!txt || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(txt);
  const lang = state.selectedDetail?.conversation?.language;
  u.lang = lang === "ta" ? "ta-IN" : lang === "hi" ? "hi-IN" : "en-IN";
  window.speechSynthesis.speak(u);
});

document.querySelectorAll(".dtmf-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    if (!state.selectedId) return;
    await apiFetch(`/api/voice/gather/${encodeURIComponent(state.selectedId)}`, {
      method: "POST",
      body: JSON.stringify({ digits: btn.dataset.digit }),
    });
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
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
  });
});

// ---------- WHATSAPP VIEW ----------

const waForm = document.getElementById("wa-chat-form");
const waInput = document.getElementById("wa-chat-input");
attachImeSafeEnter(waInput, waForm);

waForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  const text = waInput.value.trim();
  if (!text) return;
  waInput.value = "";
  await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/customer-message`, {
    method: "POST",
    body: JSON.stringify({ text }),
  });
  await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
});

document.getElementById("wa-quickstart-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const reason = document.getElementById("qs-reason").value;
  const lang = document.getElementById("qs-lang").value;
  const awb = `DLVSIM${Math.floor(100000 + Math.random() * 899999)}`;
  const created = await apiFetch("/api/webhooks/tms", {
    method: "POST",
    body: JSON.stringify({
      ndr_id: `NDRSIM-${Date.now()}`,
      awb,
      brand: "Bewakoof",
      reason_code: reason,
      courier_remark: `Simulated ${reason}`,
      attempt_no: 1,
      payment_mode: "COD",
      cod_amount: 799,
      customer: { name: "Rohan Mehta", phone: "9876543210", preferred_language: lang },
      address: { line1: "14 Residency Road", city: "Bengaluru", pincode: "560025" },
      items: [{ sku: "SKU101", name: "Cotton Tee", qty: 1 }],
    }),
  });
  await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
  await selectConversation(created.conversation_id);
});

document.getElementById("btn-toggle-wa-state").addEventListener("click", (e) => {
  const drawer = document.getElementById("wa-state-drawer");
  drawer.hidden = !drawer.hidden;
  e.currentTarget.textContent = drawer.hidden ? "Show Sync State" : "Hide Sync State";
});

// ---------- BRAND POLICIES (G2) ----------

async function loadBrands() {
  const data = await apiFetch("/api/brands");
  state.brands = data.brands || [];
  if (!state.selectedBrand && state.brands.length > 0) {
    state.selectedBrand = state.brands[0].brand;
  }
  renderBrandList();
  renderBrandEditor();
}

function renderBrandList() {
  const el = document.getElementById("brand-selector-list");
  el.innerHTML = state.brands
    .map((b) => {
      const cur = b.brand === state.selectedBrand ? 'aria-current="true"' : "";
      return `<button type="button" class="brand-nav-btn" data-brand="${esc(b.brand)}" ${cur}>${esc(b.brand)}</button>`;
    })
    .join("");
  el.querySelectorAll(".brand-nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedBrand = btn.dataset.brand;
      renderBrandList();
      renderBrandEditor();
    });
  });
}

function renderBrandEditor() {
  const wrap = document.getElementById("brand-editor-wrap");
  const b = state.brands.find((x) => x.brand === state.selectedBrand);
  if (!b) {
    wrap.innerHTML = '<p class="muted-xs">Select a brand on the left to configure.</p>';
    return;
  }
  const actionsHtml = ["reattempt", "address_update", "prepaid", "rto"]
    .map((act) => {
      const chk = (b.allowed_actions || []).includes(act) ? "checked" : "";
      return `<label><input type="checkbox" name="act" value="${act}" ${chk}> ${act}</label>`;
    })
    .join("");
  const langsHtml = ["en", "hinglish", "hi", "ta"]
    .map((l) => {
      const chk = (b.languages || []).includes(l) ? "checked" : "";
      return `<label><input type="checkbox" name="lang" value="${l}" ${chk}> ${l}</label>`;
    })
    .join("");

  wrap.innerHTML = `
    <form id="brand-edit-form" class="stack-form">
      <div class="card-head-row">
        <div>
          <h2>${esc(b.brand)} Policy Settings</h2>
          <p class="muted-xs">${esc(b.ops_escalation_note || "Configure tone, allowed outcomes, and scripts.")}</p>
        </div>
        <span id="brand-saved-msg" class="inline-saved" hidden>Saved</span>
      </div>
      <div class="form-field">
        <label for="brand-tone">Response tone</label>
        <select id="brand-tone" name="tone">
          <option value="friendly" ${b.tone === "friendly" ? "selected" : ""}>Friendly</option>
          <option value="youthful" ${b.tone === "youthful" ? "selected" : ""}>Youthful</option>
          <option value="formal" ${b.tone === "formal" ? "selected" : ""}>Formal</option>
        </select>
      </div>
      <div class="form-field">
        <span class="label-row"><strong>Allowed TMS outcomes</strong></span>
        <div class="check-row">${actionsHtml}</div>
      </div>
      <div class="form-field">
        <span class="label-row"><strong>Eligible customer languages</strong></span>
        <div class="check-row">${langsHtml}</div>
      </div>
      <label class="inline-check">
        <input type="checkbox" name="voice" ${b.voice_fallback_enabled ? "checked" : ""}> Enable outbound AI voice call fallback when customer does not reply
      </label>
      <div>
        <button type="submit" class="btn btn-primary">Save policy changes</button>
      </div>
    </form>
  `;

  document.getElementById("brand-edit-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const tone = form.querySelector("#brand-tone").value;
    const allowed_actions = [...form.querySelectorAll('input[name="act"]:checked')].map((i) => i.value);
    const languages = [...form.querySelectorAll('input[name="lang"]:checked')].map((i) => i.value);
    const voice_fallback_enabled = form.querySelector('input[name="voice"]').checked;
    const updated = await apiFetch(`/api/brands/${encodeURIComponent(b.brand)}`, {
      method: "PUT",
      body: JSON.stringify({ tone, allowed_actions, languages, voice_fallback_enabled, max_reattempt_days: 3 }),
    });
    const idx = state.brands.findIndex((x) => x.brand === b.brand);
    if (idx >= 0) state.brands[idx] = updated.brand_config;
    const badge = document.getElementById("brand-saved-msg");
    badge.hidden = false;
    setTimeout(() => {
      badge.hidden = true;
    }, 2000);
  });
}

// ---------- EVAL & PINCODE ----------

document.getElementById("btn-run-eval").addEventListener("click", async () => {
  const box = document.getElementById("eval-metrics-box");
  box.innerHTML = '<p class="muted-xs">Running 300 golden conversations…</p>';
  const rep = await apiFetch("/api/eval/summary?refresh=true");

  const actionRows = Object.entries(rep.by_action || {})
    .map(([a, s]) => `<tr><td>${esc(a)}</td><td class="mono-num">${s.passed} / ${s.total}</td><td class="mono-num">${Math.round((s.passed / s.total) * 100)}%</td></tr>`)
    .join("");
  const langRows = Object.entries(rep.by_language || {})
    .map(([l, s]) => `<tr><td>${esc(l)}</td><td class="mono-num">${s.passed} / ${s.total}</td><td class="mono-num">${Math.round((s.passed / s.total) * 100)}%</td></tr>`)
    .join("");

  box.innerHTML = `
    <div class="stat-grid">
      <div class="stat-card"><span class="stat-label">Accuracy</span><strong class="stat-value mono-num text-emerald">${rep.passed}/${rep.total} (${rep.accuracy_pct}%)</strong></div>
      <div class="stat-card"><span class="stat-label">Safety Violations</span><strong class="stat-value mono-num">${rep.safety_violations}</strong></div>
      <div class="stat-card"><span class="stat-label">Cost / Rescued</span><strong class="stat-value mono-num text-blue">₹${rep.avg_cost_per_rescued_inr}</strong><span class="stat-meta">Net saved ₹${Math.round(rep.net_savings_inr).toLocaleString("en-IN")}</span></div>
    </div>
    <table class="clean-table"><thead><tr><th>Outcome</th><th>Passed</th><th>Accuracy</th></tr></thead><tbody>${actionRows}</tbody></table>
    <table class="clean-table"><thead><tr><th>Script</th><th>Passed</th><th>Accuracy</th></tr></thead><tbody>${langRows}</tbody></table>
  `;
});

const pincodeForm = document.getElementById("pincode-form");
const pincodeInput = document.getElementById("pincode-input");
pincodeForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!pincodeInput.checkValidity()) {
    pincodeInput.focus();
    return;
  }
  const res = await apiFetch(`/api/pincodes/${encodeURIComponent(pincodeInput.value.trim())}`);
  document.getElementById("pincode-result").innerHTML = `
    <strong class="mono-num">Pincode ${esc(res.pincode)}</strong> ·
    ${res.serviceable ? '<span class="badge badge-resolved">Serviceable</span>' : '<span class="badge badge-rto">Not serviceable / invalid</span>'}
    <div class="muted-xs mt-sm">Valid 6-digit format: ${esc(res.valid)} · Source: ${esc(res.source)}</div>
  `;
});

// ---------- TMS SANDBOX MODAL ----------

const tmsModal = document.getElementById("tms-modal");
document.getElementById("btn-open-tms-modal").addEventListener("click", () => tmsModal.showModal());
document.getElementById("btn-close-modal").addEventListener("click", () => tmsModal.close());

document.getElementById("btn-create-tenant").addEventListener("click", async () => {
  try {
    const data = await apiFetch("/api/tms/sandbox-tenant", { method: "POST", body: JSON.stringify({ name: "dellivery-ops-ui" }) });
    if (data.api_key) document.getElementById("modal-tms-key").value = data.api_key;
    await refreshHealthAndMetrics();
  } catch (err) {
    alert(err.message);
  }
});

document.getElementById("btn-poll-tms").addEventListener("click", async () => {
  const key = document.getElementById("modal-tms-key").value.trim() || undefined;
  try {
    await apiFetch("/api/tms/poll", { method: "POST", body: JSON.stringify({ tms_api_key: key, max_pages: 2 }) });
    await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
  } catch (err) {
    alert(err.message);
  }
});

document.getElementById("sandbox-ndr-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const res = await apiFetch("/api/tms/sandbox-ndr", {
      method: "POST",
      body: JSON.stringify({
        reason_code: document.getElementById("sb-reason").value,
        language: document.getElementById("sb-lang").value,
        customer_name: document.getElementById("sb-name").value.trim() || "Ananya Nair",
        tms_api_key: document.getElementById("modal-tms-key").value.trim() || null,
      }),
    });
    tmsModal.close();
    await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
    await selectConversation(res.conversation.id);
    switchView("view-inbox");
  } catch (err) {
    alert(err.message);
  }
});

// ---------- BOOTSTRAP ----------

async function loadInitialWorkspace() {
  await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
}

(async function bootstrap() {
  try {
    const session = await apiFetch("/api/auth/me");
    if (session.authenticated && session.user) {
      enterWorkspace(session.user);
      return;
    }
  } catch (err) {
    console.warn("Session bootstrap check failed:", err);
  }
  exitWorkspace();
})();
