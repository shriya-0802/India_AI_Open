"use strict";

const VIEW_META = {
  "view-inbox": {
    title: "Customer Inbox",
    subtitle: "Review customer conversations, step in manually, or test replies across 4 languages",
  },
  "view-overview": {
    title: "Impact Overview",
    subtitle: "Track how many failed deliveries were rescued before returning to the warehouse",
  },
  "view-whatsapp": {
    title: "Customer Chat Simulator",
    subtitle: "Experience the automated WhatsApp-style customer flow firsthand",
  },
  "view-brands": {
    title: "Brand Rules",
    subtitle: "Customize voice tone, allowed resolutions, and fallback behavior per brand",
  },
  "view-eval": {
    title: "Quality & Pincodes",
    subtitle: "Run the 300-conversation quality check or verify delivery pincode coverage",
  },
};

const ISSUE_LABELS = {
  CUSTOMER_NOT_REACHABLE: "Customer unreachable",
  ADDRESS_ISSUE: "Address incomplete",
  COD_NOT_READY: "Cash not ready",
  CUSTOMER_REFUSED: "Delivery declined",
  FUTURE_DELIVERY_REQUESTED: "Asked for later date",
};

const STATUS_LABELS = {
  open: "Needs reply",
  awaiting_confirmation: "Waiting confirm",
  resolved: "Delivery rescued",
  escalated: "Team follow-up",
  rto_confirmed: "Return confirmed",
  opted_out: "Unsubscribed",
};

const LANG_LABELS = {
  en: "English",
  hinglish: "Hinglish",
  hi: "Hindi (हिन्दी)",
  ta: "Tamil (தமிழ்)",
};

const AVATAR_CLASSES = ["avatar-teal", "avatar-amber", "avatar-blue", "avatar-rose", "avatar-violet"];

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

// ---------- UTILITIES & ACCESSIBLE TOASTS ----------

const announcer = document.getElementById("live-announcer");
function announce(msg) {
  if (!announcer) return;
  announcer.textContent = "";
  setTimeout(() => {
    announcer.textContent = msg;
  }, 60);
}

const toastRegion = document.getElementById("toast-region");
function showToast(message) {
  if (!toastRegion) return;
  const item = document.createElement("div");
  item.className = "toast-item";
  const textSpan = document.createElement("span");
  textSpan.textContent = message;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "toast-close";
  closeBtn.setAttribute("aria-label", "Dismiss notification");
  closeBtn.textContent = "✕";

  let dismissed = false;
  const closeToast = () => {
    if (dismissed) return;
    dismissed = true;
    item.classList.add("is-closing");
    setTimeout(() => item.remove(), 220);
  };
  closeBtn.addEventListener("click", closeToast);

  item.append(textSpan, closeBtn);
  toastRegion.appendChild(item);
  announce(message);

  let timer = setTimeout(closeToast, 4200);
  item.addEventListener("focusin", () => clearTimeout(timer));
  item.addEventListener("focusout", () => {
    timer = setTimeout(closeToast, 2500);
  });
}

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function getInitials(name) {
  return (
    (name || "Customer")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() || "")
      .join("") || "CU"
  );
}

function avatarColorClass(seed) {
  let hash = 0;
  for (const ch of String(seed || "x")) {
    hash = (hash * 31 + ch.charCodeAt(0)) % 997;
  }
  return AVATAR_CLASSES[hash % AVATAR_CLASSES.length];
}

function humanIssue(code) {
  return ISSUE_LABELS[code] || code || "Delivery issue";
}

function humanLang(code) {
  return LANG_LABELS[code] || code || "English";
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
  const label = STATUS_LABELS[s] || s;
  return `<span class="badge ${clsMap[s] || "badge-neutral"}">${esc(label)}</span>`;
}

function formatTime(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return iso;
  }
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

function attachImeSafeEnter(textarea, form) {
  textarea.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (event.isComposing || event.keyCode === 229) return;
      form.requestSubmit();
    }
  });
}

// ---------- AUTHENTICATION ----------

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
  const focusTarget = mode === "signin" ? document.getElementById("login-email") : document.getElementById("signup-name");
  focusTarget?.focus();
}

authTabs.forEach((t) => t.addEventListener("click", () => setAuthMode(t.dataset.authMode)));

document.querySelectorAll(".pw-toggle").forEach((btn) => {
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
  document.getElementById("user-initials").textContent = getInitials(user.full_name);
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
    showToast(`Signed in as ${res.user.full_name}`);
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
    showToast(`Welcome aboard, ${res.user.full_name}!`);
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
      showToast(`Signed in as ${res.user.full_name}`);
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

// ---------- HEALTH, METRICS & OVERVIEW ----------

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
    pill.textContent = "Local Pilot Mode";
  }

  document.getElementById("nav-badge-open").textContent = metrics.total_conversations;
  renderOverview(metrics);
}

function renderOverview(m) {
  document.getElementById("kpi-contacted").textContent = m.contacted;
  document.getElementById("kpi-open-sub").textContent = `${m.open_count} waiting reply · ${m.awaiting_confirmation_count} confirming`;
  document.getElementById("kpi-rescued").textContent = `${m.rescued_pct}%`;
  document.getElementById("kpi-rescued-sub").textContent = `${m.rescued_count} rescued via chat or IVR`;
  document.getElementById("kpi-ttr").textContent = `${m.median_time_to_resolve_sec}s`;
  document.getElementById("kpi-resolved-sub").textContent = `${m.resolved_pct}% closed · Avg ${m.avg_time_to_resolve_sec}s`;
  document.getElementById("kpi-savings").textContent = `₹${Math.round(m.net_savings_inr).toLocaleString("en-IN")}`;
  document.getElementById("kpi-cost-sub").textContent = `₹${m.avg_cost_per_rescued_inr} cost / rescue vs ₹${m.assumed_rto_cost_inr} RTO`;

  // Animated circular progress ring
  const pct = Math.max(0, Math.min(100, Number(m.rescued_pct || 0)));
  const circumference = 226.2;
  const arc = document.getElementById("overview-ring-arc");
  if (arc) {
    arc.style.strokeDashoffset = String(circumference - (circumference * pct) / 100);
  }
  const ringPctEl = document.getElementById("overview-ring-pct");
  if (ringPctEl) ringPctEl.textContent = `${Math.round(pct)}%`;

  const total = Math.max(1, m.total_conversations);
  const rows = [
    { label: "Rescued deliveries (Rescheduled / Address fixed / Prepaid)", count: m.rescued_count, cls: "fill-emerald" },
    { label: "Active conversations (Needs reply / Confirming)", count: m.open_count + m.awaiting_confirmation_count, cls: "fill-blue" },
    { label: "Handed over to Ops specialists", count: m.escalated_count, cls: "fill-amber" },
    { label: "Confirmed returns & unsubscribed", count: m.rto_count + m.opted_out_count, cls: "fill-rose" },
  ];
  document.getElementById("dist-bars").innerHTML = rows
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

  const renderTable = (elId, map, labelFn) => {
    const el = document.getElementById(elId);
    const entries = Object.entries(map || {});
    if (entries.length === 0) {
      el.innerHTML = '<tr><td colspan="5" class="muted-xs">Load sample deliveries from the header to view analytics.</td></tr>';
      return;
    }
    el.innerHTML = entries
      .map(
        ([k, v]) => `
          <tr>
            <td><strong>${esc(labelFn(k))}</strong></td>
            <td class="mono-num">${v.total}</td>
            <td class="mono-num">${v.rescued}</td>
            <td class="mono-num">${v.rto}</td>
            <td class="mono-num">${v.escalated}</td>
          </tr>
        `
      )
      .join("");
  };

  renderTable("table-by-lang", m.by_language, humanLang);
  renderTable("table-by-reason", m.by_reason, humanIssue);
}

// ---------- QUEUE LIST & CONVERSATION INBOX ----------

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
  } else if (state.conversations.length === 0) {
    showEmptyInboxSelection();
  }
}

function showEmptyInboxSelection() {
  document.getElementById("detail-empty").hidden = false;
  document.getElementById("detail-center").hidden = true;
  document.getElementById("context-empty").hidden = false;
  document.getElementById("context-panel").hidden = true;
}

function renderQueueList() {
  const listEl = document.getElementById("queue-list");
  document.getElementById("queue-count").textContent = `${state.conversations.length} deliveries`;

  if (state.conversations.length === 0) {
    listEl.innerHTML = '<div class="empty-list-msg">No matching deliveries. Try clearing filters or loading sample deliveries.</div>';
    return;
  }

  listEl.innerHTML = state.conversations
    .map((c) => {
      const selected = c.id === state.selectedId ? "true" : "false";
      const time = c.last_message ? formatTime(c.last_message.created_at) : formatTime(c.created_at);
      const cname = c.customer_name || "Customer";
      const itemText = c.items && c.items[0] ? `${c.items[0].name} · ` : "";
      const avClass = avatarColorClass(cname + c.brand);
      return `
        <button type="button" class="queue-row" role="option" data-conv-id="${esc(c.id)}" aria-selected="${selected}">
          <span class="avatar-circle ${avClass}" aria-hidden="true">${esc(getInitials(cname))}</span>
          <span class="queue-row-body">
            <span class="queue-row-top">
              <span class="queue-customer">${esc(cname)}</span>
              <span class="muted-xs mono-num">${esc(time)}</span>
            </span>
            <span class="queue-order-line">${esc(itemText)}${esc(c.brand)} · ₹${Math.round(c.cod_amount || 0)} COD</span>
            <span class="queue-row-foot">
              <span class="queue-issue-text">${esc(humanIssue(c.reason_code))} · ${esc(humanLang(c.language))}</span>
              ${statusBadge(c)}
            </span>
          </span>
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
    listEl.innerHTML = '<div class="empty-list-msg">Start a simulated chat above to test the WhatsApp channel.</div>';
    return;
  }
  listEl.innerHTML = state.conversations
    .map((c) => {
      const selected = c.id === state.selectedId ? "true" : "false";
      const cname = c.customer_name || "Customer";
      const avClass = avatarColorClass(cname + c.brand);
      return `
        <button type="button" class="queue-row" data-conv-id="${esc(c.id)}" aria-selected="${selected}">
          <span class="avatar-circle ${avClass}" aria-hidden="true">${esc(getInitials(cname))}</span>
          <span class="queue-row-body">
            <span class="queue-row-top">
              <span class="queue-customer">${esc(cname)}</span>
              <span class="muted-xs">${esc(humanLang(c.language))}</span>
            </span>
            <span class="queue-order-line">${esc(c.brand)} · <span class="mono-num">${esc(c.awb)}</span></span>
            <span class="queue-row-foot">
              <span class="queue-issue-text">${esc(humanIssue(c.reason_code))}</span>
              ${statusBadge(c)}
            </span>
          </span>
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
        m.sender === "customer" ? "Customer" : m.sender === "ops" ? "Support Specialist" : m.sender === "voice" ? "Automated Call" : "Dellivery Assistant";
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

  const cname = c.customer_name || "Customer";
  const av = document.getElementById("det-avatar");
  av.textContent = getInitials(cname);
  av.className = `avatar-circle avatar-lg ${avatarColorClass(cname + c.brand)}`;

  document.getElementById("det-customer-name").textContent = cname;
  document.getElementById("det-meta").textContent = `${c.brand} · ${c.city || ""} ${c.pincode || ""} · Waybill ${c.awb} · ${c.customer_phone_masked || ""}`;

  const badges = [statusBadge(c), `<span class="badge badge-neutral">${esc(humanLang(c.language))}</span>`];
  if (c.human_takeover) badges.push('<span class="badge badge-escalated">Human handling</span>');
  if (c.opted_out) badges.push('<span class="badge badge-rto">Unsubscribed (STOP)</span>');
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

  const itemSummary = c.items && c.items.length ? c.items.map((it) => `${it.name} ×${it.qty || 1}`).join(", ") : "Standard parcel";
  document.getElementById("prop-grid").innerHTML = `
    <dt>Issue</dt><dd>${esc(humanIssue(c.reason_code))}</dd>
    <dt>Brand</dt><dd>${esc(c.brand)}</dd>
    <dt>Items</dt><dd>${esc(itemSummary)}</dd>
    <dt>Amount</dt><dd>₹${Math.round(c.cod_amount || 0)} (${esc(c.payment_mode)})</dd>
    <dt>Address</dt><dd>${esc(c.address_line1 || "—")}</dd>
    <dt>Pincode</dt><dd class="mono-num">${esc(c.pincode || "—")}</dd>
    <dt>Waybill</dt><dd class="mono-num">${esc(c.awb)}</dd>
    <dt>Cost</dt><dd class="mono-num">₹${(c.cost_inr || 0).toFixed(2)}</dd>
  `;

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
  document.getElementById("wa-contact-name").textContent = `${c.brand} Support · ${c.customer_name || c.awb}`;
  document.getElementById("wa-contact-sub").textContent = `${humanIssue(c.reason_code)} · ${humanLang(c.language)} · Waybill ${c.awb}`;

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

// ---------- ACTIONS & COMPOSER HANDLERS ----------

async function seedPilotDeliveries() {
  const res = await apiFetch("/api/conversations/seed-pilot", { method: "POST", body: JSON.stringify({ limit: 18 }) });
  await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
  showToast(res.created > 0 ? `Loaded ${res.created} sample deliveries across 4 languages` : "Sample deliveries already loaded");
}

async function launchSimulatedChat(reason, lang) {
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
  return awb;
}

["filter-search", "filter-status", "filter-reason", "filter-lang", "filter-needs-human"].forEach((id) => {
  const el = document.getElementById(id);
  el.addEventListener(id === "filter-search" ? "input" : "change", () => loadQueue());
});

document.getElementById("btn-seed-pilot").addEventListener("click", seedPilotDeliveries);
document.getElementById("btn-empty-seed").addEventListener("click", seedPilotDeliveries);
document.getElementById("btn-empty-sim").addEventListener("click", async () => {
  await launchSimulatedChat("CUSTOMER_NOT_REACHABLE", "hinglish");
  showToast("Started fresh customer conversation");
});

document.getElementById("btn-refresh-all").addEventListener("click", async () => {
  await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
  if (state.selectedId) await selectConversation(state.selectedId);
  showToast("Inbox refreshed");
});

const composerInput = document.getElementById("inbox-composer-input");
const composerForm = document.getElementById("inbox-composer-form");
const quickWrap = document.getElementById("quick-phrase-wrap");
attachImeSafeEnter(composerInput, composerForm);

document.querySelectorAll("[data-compose-mode]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.composeMode = btn.dataset.composeMode;
    document.querySelectorAll("[data-compose-mode]").forEach((b) => b.classList.toggle("is-active", b === btn));
    quickWrap.hidden = state.composeMode !== "customer";
    composerInput.placeholder =
      state.composeMode === "customer"
        ? "Write as the customer (English, Hinglish, हिन्दी, தமிழ்) or click a sample reply above…"
        : "Write a helpful message to the customer (switches thread to human takeover)…";
    composerInput.focus();
  });
});

async function sendCustomerMessage(text) {
  if (!state.selectedId) return;
  const typingRow = document.getElementById("inbox-typing");
  typingRow.hidden = false;
  try {
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/customer-message`, {
      method: "POST",
      body: JSON.stringify({ text }),
    });
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
  } finally {
    typingRow.hidden = true;
  }
}

document.querySelectorAll("#quick-phrase-wrap .sample-chip").forEach((btn) => {
  btn.addEventListener("click", () => sendCustomerMessage(btn.dataset.sample));
});

composerForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  const text = composerInput.value.trim();
  if (!text) return;
  composerInput.value = "";

  if (state.composeMode === "customer") {
    await sendCustomerMessage(text);
  } else {
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/ops-message`, {
      method: "POST",
      body: JSON.stringify({ text }),
    });
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
    showToast("Specialist reply sent");
  }
});

document.getElementById("btn-takeover").addEventListener("click", async () => {
  if (!state.selectedId) return;
  await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/takeover`, { method: "POST" });
  await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
  showToast("Human takeover enabled — automated replies paused");
});

document.getElementById("btn-release").addEventListener("click", async () => {
  if (!state.selectedId) return;
  await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/release`, { method: "POST" });
  await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
  showToast("Conversation handed back to assistant");
});

document.getElementById("btn-reminder").addEventListener("click", async () => {
  if (!state.selectedId) return;
  try {
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/reminder`, { method: "POST" });
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
    showToast("Sent 1 reminder message");
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById("btn-voice-call").addEventListener("click", async () => {
  if (!state.selectedId) return;
  await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/voice-call`, { method: "POST" });
  await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
  showToast("Outbound voice IVR call queued");
});

document.getElementById("btn-sync-tms").addEventListener("click", async () => {
  if (!state.selectedId) return;
  await selectConversation(state.selectedId, true);
  showToast("Delivery history refreshed from TMS");
});

document.getElementById("btn-speak-voice").addEventListener("click", () => {
  const txt = document.getElementById("voice-script-preview").textContent;
  const eq = document.getElementById("voice-eq");
  if (!txt || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(txt);
  const lang = state.selectedDetail?.conversation?.language;
  u.lang = lang === "ta" ? "ta-IN" : lang === "hi" ? "hi-IN" : "en-IN";
  eq.classList.add("is-playing");
  u.onend = () => eq.classList.remove("is-playing");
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
    showToast(`Recorded keypad press ${btn.dataset.digit}`);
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
    showToast("Updated delivery status cleanly");
  });
});

// ---------- WHATSAPP CHANNEL SIMULATOR ----------

const waForm = document.getElementById("wa-chat-form");
const waInput = document.getElementById("wa-chat-input");
attachImeSafeEnter(waInput, waForm);

waForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  const text = waInput.value.trim();
  if (!text) return;
  waInput.value = "";
  await sendCustomerMessage(text);
});

document.querySelectorAll(".wa-chip").forEach((btn) => {
  btn.addEventListener("click", () => sendCustomerMessage(btn.dataset.sample));
});

document.getElementById("wa-quickstart-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const awb = await launchSimulatedChat(document.getElementById("qs-reason").value, document.getElementById("qs-lang").value);
  showToast(`Started WhatsApp simulation (${awb})`);
});

document.getElementById("btn-toggle-wa-state").addEventListener("click", (e) => {
  const drawer = document.getElementById("wa-state-drawer");
  drawer.hidden = !drawer.hidden;
  e.currentTarget.textContent = drawer.hidden ? "Show Technical Sync" : "Hide Technical Sync";
});

// ---------- BRAND RULES ----------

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
      const avClass = avatarColorClass(b.brand);
      return `
        <button type="button" class="brand-nav-btn" data-brand="${esc(b.brand)}" ${cur}>
          <span class="avatar-circle ${avClass}" aria-hidden="true">${esc(getInitials(b.brand))}</span>
          <span>${esc(b.brand)}</span>
        </button>
      `;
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
    wrap.innerHTML = '<p class="muted-xs">Select a brand on the left to adjust recovery rules.</p>';
    return;
  }
  const actionLabels = {
    reattempt: "Allow re-attempt scheduling",
    address_update: "Allow address updates",
    prepaid: "Allow UPI online payment",
    rto: "Allow return confirmation",
  };
  const actionsHtml = Object.entries(actionLabels)
    .map(([act, lbl]) => {
      const chk = (b.allowed_actions || []).includes(act) ? "checked" : "";
      return `<label><input type="checkbox" name="act" value="${act}" ${chk}> ${lbl}</label>`;
    })
    .join("");
  const langsHtml = ["en", "hinglish", "hi", "ta"]
    .map((l) => {
      const chk = (b.languages || []).includes(l) ? "checked" : "";
      return `<label><input type="checkbox" name="lang" value="${l}" ${chk}> ${humanLang(l)}</label>`;
    })
    .join("");

  wrap.innerHTML = `
    <form id="brand-edit-form" class="stack-form">
      <div class="card-head">
        <div>
          <h2>${esc(b.brand)}</h2>
          <p class="muted-xs">${esc(b.ops_escalation_note || "Customize tone, allowed resolutions, and languages.")}</p>
        </div>
        <span id="brand-saved-msg" class="saved-badge" hidden>Changes saved</span>
      </div>
      <div class="form-field">
        <label for="brand-tone">Assistant tone of voice</label>
        <select id="brand-tone" name="tone">
          <option value="friendly" ${b.tone === "friendly" ? "selected" : ""}>Friendly &amp; reassuring</option>
          <option value="youthful" ${b.tone === "youthful" ? "selected" : ""}>Casual &amp; youthful</option>
          <option value="formal" ${b.tone === "formal" ? "selected" : ""}>Crisp &amp; formal</option>
        </select>
      </div>
      <div class="form-field">
        <span class="label-row"><strong>Permitted customer actions</strong></span>
        <div class="check-row">${actionsHtml}</div>
      </div>
      <div class="form-field">
        <span class="label-row"><strong>Supported customer languages</strong></span>
        <div class="check-row">${langsHtml}</div>
      </div>
      <label class="inline-check">
        <input type="checkbox" name="voice" ${b.voice_fallback_enabled ? "checked" : ""}> Place an automated voice call if customer does not reply to chat
      </label>
      <div>
        <button type="submit" class="btn btn-brand">Save brand preferences</button>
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
    showToast(`Saved rules for ${b.brand}`);
    setTimeout(() => {
      badge.hidden = true;
    }, 2200);
  });
}

// ---------- QUALITY BENCHMARK & PINCODE CHECK ----------

document.getElementById("btn-run-eval").addEventListener("click", async () => {
  const box = document.getElementById("eval-metrics-box");
  box.innerHTML = '<p class="muted-xs">Testing all 300 customer conversations…</p>';
  const rep = await apiFetch("/api/eval/summary?refresh=true");

  const actionRows = Object.entries(rep.by_action || {})
    .map(([a, s]) => `<tr><td>${esc(a)}</td><td class="mono-num">${s.passed} / ${s.total}</td><td class="mono-num">${Math.round((s.passed / s.total) * 100)}%</td></tr>`)
    .join("");
  const langRows = Object.entries(rep.by_language || {})
    .map(([l, s]) => `<tr><td>${esc(humanLang(l))}</td><td class="mono-num">${s.passed} / ${s.total}</td><td class="mono-num">${Math.round((s.passed / s.total) * 100)}%</td></tr>`)
    .join("");

  box.innerHTML = `
    <div class="kpi-row">
      <div class="kpi-tile kpi-tile-emerald"><span class="kpi-name">Outcome Accuracy</span><strong class="kpi-num mono-num">${rep.passed}/${rep.total} (${rep.accuracy_pct}%)</strong></div>
      <div class="kpi-tile"><span class="kpi-name">Policy Violations</span><strong class="kpi-num mono-num">${rep.safety_violations}</strong></div>
      <div class="kpi-tile kpi-tile-warm"><span class="kpi-name">Cost / Rescued</span><strong class="kpi-num mono-num">₹${rep.avg_cost_per_rescued_inr}</strong><span class="kpi-foot">Net saved ₹${Math.round(rep.net_savings_inr).toLocaleString("en-IN")}</span></div>
    </div>
    <table class="data-table"><thead><tr><th>Outcome Type</th><th>Passed</th><th>Accuracy</th></tr></thead><tbody>${actionRows}</tbody></table>
    <table class="data-table"><thead><tr><th>Language</th><th>Passed</th><th>Accuracy</th></tr></thead><tbody>${langRows}</tbody></table>
  `;
  showToast(`300-conversation benchmark complete: ${rep.accuracy_pct}% accuracy`);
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
    ${res.serviceable ? '<span class="badge badge-resolved">Delivery available</span>' : '<span class="badge badge-rto">Not serviceable / invalid</span>'}
    <div class="muted-xs mt-sm">Valid 6-digit format: ${esc(res.valid)} · Source: ${esc(res.source)}</div>
  `;
});

// ---------- TMS SANDBOX DIALOG ----------

const tmsModal = document.getElementById("tms-modal");
document.getElementById("btn-open-tms-modal").addEventListener("click", () => tmsModal.showModal());
document.getElementById("btn-close-modal").addEventListener("click", () => tmsModal.close());

document.getElementById("btn-create-tenant").addEventListener("click", async () => {
  try {
    const data = await apiFetch("/api/tms/sandbox-tenant", { method: "POST", body: JSON.stringify({ name: "dellivery-ops-ui" }) });
    if (data.api_key) document.getElementById("modal-tms-key").value = data.api_key;
    await refreshHealthAndMetrics();
    showToast("Connected to live TMS sandbox tenant");
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById("btn-poll-tms").addEventListener("click", async () => {
  const key = document.getElementById("modal-tms-key").value.trim() || undefined;
  try {
    const res = await apiFetch("/api/tms/poll", { method: "POST", body: JSON.stringify({ tms_api_key: key, max_pages: 2 }) });
    await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
    showToast(`Pulled ${res.fetched} NDRs (${res.created} new)`);
  } catch (err) {
    showToast(err.message);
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
    showToast(`Created live test delivery ${res.conversation.awb}`);
  } catch (err) {
    showToast(err.message);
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
    console.warn("Session check failed:", err);
  }
  exitWorkspace();
})();
