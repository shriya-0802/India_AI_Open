import { apiFetch, attachImeSafeEnter, esc, formatTime, getInitials } from "/static/js/api.js?v=15";

const state = {
  user: null,
  orders: [],
  selectedId: null,
  selectedOrder: null,
  activeTabId: "panel-act-slot",
  realtimeSource: null,
  realtimeTimer: null,
  lastLocalMutationAt: 0,
  audioBlobUrl: null,
};

function showToast(text) {
  const region = document.getElementById("cust-toast-region");
  const announcer = document.getElementById("cust-live-announcer");
  if (announcer) announcer.textContent = text;
  if (!region) return;
  const item = document.createElement("div");
  item.className = "toast-item";
  item.textContent = text;
  region.appendChild(item);
  setTimeout(() => item.remove(), 3400);
}

function showAuthAlert(msg) {
  const el = document.getElementById("cust-auth-alert");
  if (!el) return;
  if (!msg) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.textContent = msg;
  el.hidden = false;
}

// ---------- AUTH HANDLING ----------

function setAuthMode(mode) {
  const isSignup = mode === "signup";
  document.getElementById("cust-tab-signin").setAttribute("aria-selected", String(!isSignup));
  document.getElementById("cust-tab-signup").setAttribute("aria-selected", String(isSignup));
  document.getElementById("cust-login-form").hidden = isSignup;
  document.getElementById("cust-signup-form").hidden = !isSignup;
  showAuthAlert("");
}

document.querySelectorAll("#cust-auth-screen .auth-tab").forEach((btn) => {
  btn.addEventListener("click", () => setAuthMode(btn.dataset.authMode));
});

document.querySelectorAll(".pw-toggle").forEach((btn) => {
  btn.addEventListener("click", () => {
    const input = document.getElementById(btn.dataset.target);
    if (!input) return;
    const reveal = input.type === "password";
    input.type = reveal ? "text" : "password";
    btn.setAttribute("aria-pressed", String(reveal));
    btn.textContent = reveal ? "Hide" : "Show";
    btn.setAttribute("aria-label", reveal ? "Hide password" : "Show password");
  });
});

document.getElementById("cust-login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  showAuthAlert("");
  const btn = document.getElementById("cust-btn-login");
  btn.disabled = true;
  try {
    const res = await apiFetch("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        email: document.getElementById("cust-login-email").value.trim(),
        password: document.getElementById("cust-login-password").value,
      }),
    });
    await enterCustomerPortal(res.user);
  } catch (err) {
    showAuthAlert(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("cust-signup-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  showAuthAlert("");
  const btn = document.getElementById("cust-btn-signup");
  btn.disabled = true;
  try {
    const res = await apiFetch("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({
        full_name: document.getElementById("cust-signup-name").value.trim(),
        email: document.getElementById("cust-signup-email").value.trim(),
        hub: document.getElementById("cust-signup-city").value.trim() || "Bengaluru",
        role: "Customer",
        password: document.getElementById("cust-signup-password").value,
      }),
    });
    await enterCustomerPortal(res.user);
    showToast(`Welcome, ${res.user.full_name}!`);
  } catch (err) {
    showAuthAlert(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("cust-btn-demo-login").addEventListener("click", async () => {
  showAuthAlert("");
  try {
    const res = await apiFetch("/api/auth/demo", {
      method: "POST",
      body: JSON.stringify({ email: "ananya@customer.dellivery.in" }),
    });
    await enterCustomerPortal(res.user);
    showToast("Signed in as Ananya Nair");
  } catch (err) {
    showAuthAlert(err.message);
  }
});

document.getElementById("cust-btn-logout").addEventListener("click", async () => {
  await apiFetch("/api/auth/logout", { method: "POST" }).catch(() => { });
  exitCustomerPortal();
});

async function enterCustomerPortal(user) {
  state.user = user;
  document.getElementById("cust-auth-screen").hidden = true;
  document.getElementById("cust-app-shell").hidden = false;

  const first = (user.full_name || "Shopper").trim().split(/\s+/)[0];
  document.getElementById("cust-user-initials").textContent = getInitials(user.full_name);
  document.getElementById("cust-user-name").textContent = user.full_name || "Customer";
  document.getElementById("customer-main-heading").textContent = `Hi ${first}, manage your deliveries`;

  connectRealtimeStream();
  await loadCustomerOrders({ allowDemoSeed: true });
}

function exitCustomerPortal() {
  disconnectRealtimeStream();
  state.user = null;
  state.orders = [];
  state.selectedId = null;
  state.selectedOrder = null;
  document.getElementById("cust-app-shell").hidden = true;
  document.getElementById("cust-auth-screen").hidden = false;
  setAuthMode("signin");
}

// ---------- ORDERS LOADING & RENDERING ----------

async function loadCustomerOrders({ allowDemoSeed = false } = {}) {
  const data = await apiFetch("/api/customer/orders");
  let orders = data.orders || [];
  if (
    allowDemoSeed &&
    orders.length === 0 &&
    state.user?.email?.toLowerCase() === "ananya@customer.dellivery.in"
  ) {
    const seeded = await apiFetch("/api/customer/demo-seed", { method: "POST" }).catch(() => ({ orders: [] }));
    orders = seeded.orders || [];
  }
  applyOrdersList(orders);
}

function applyOrdersList(orders) {
  state.orders = orders || [];
  renderParcelList();
  renderTopStats();

  if (state.orders.length === 0) {
    state.selectedId = null;
    state.selectedOrder = null;
    document.getElementById("cust-empty-state").hidden = false;
    document.getElementById("cust-parcel-detail").hidden = true;
    return;
  }

  document.getElementById("cust-empty-state").hidden = true;
  document.getElementById("cust-parcel-detail").hidden = false;

  const targetId =
    state.selectedId && state.orders.some((o) => o.id === state.selectedId)
      ? state.selectedId
      : state.orders[0].id;
  selectParcel(targetId);
}

function upsertOrderInState(order) {
  if (!order) return;
  const idx = state.orders.findIndex((o) => o.id === order.id);
  if (idx >= 0) {
    state.orders[idx] = order;
  } else {
    state.orders.unshift(order);
  }
  state.selectedId = order.id;
  state.selectedOrder = order;
  document.getElementById("cust-empty-state").hidden = true;
  document.getElementById("cust-parcel-detail").hidden = false;
  renderParcelList();
  renderTopStats();
  renderOrderDetail(order);
}

function renderTopStats() {
  const actionCount = state.orders.filter((o) => ["action_needed", "confirming"].includes(o.status_key)).length;
  const schedCount = state.orders.filter((o) => o.status_key === "scheduled").length;
  document.getElementById("cust-count-action").textContent = String(actionCount);
  document.getElementById("cust-count-scheduled").textContent = String(schedCount);
  document.getElementById("cust-parcel-total").textContent = String(state.orders.length);
}

function renderParcelList() {
  const list = document.getElementById("cust-parcel-list");
  if (!state.orders.length) {
    list.innerHTML = '<li class="muted-sm">No parcels linked yet.</li>';
    return;
  }
  list.innerHTML = state.orders
    .map((o) => {
      const current = o.id === state.selectedId ? 'aria-current="true"' : "";
      return `
        <li>
          <button type="button" class="cust-parcel-card" data-order-id="${esc(o.id)}" ${current}>
            <span class="parcel-card-top">
              <span class="parcel-brand">${esc(o.brand)}</span>
              <span class="status-pill status-${esc(o.status_key)}">${esc(o.status_label)}</span>
            </span>
            <span class="parcel-item">${esc(o.item_title)}</span>
            <span class="parcel-meta-row">
              <span>₹${Math.round(o.amount_inr || 0)} · ${esc(o.payment_status_label)}</span>
              <span class="mono-num">${esc(o.awb)}</span>
            </span>
          </button>
        </li>
      `;
    })
    .join("");

  list.querySelectorAll(".cust-parcel-card").forEach((btn) => {
    btn.addEventListener("click", () => selectParcel(btn.dataset.orderId));
  });
}

function selectParcel(orderId) {
  state.selectedId = orderId;
  const found = state.orders.find((o) => o.id === orderId) || null;
  state.selectedOrder = found;
  renderParcelList();
  if (found) renderOrderDetail(found);
}

function renderOrderDetail(order) {
  document.getElementById("det-brand-pill").textContent = order.brand;
  const stPill = document.getElementById("det-status-pill");
  stPill.textContent = order.status_label;
  stPill.className = `status-pill status-${order.status_key}`;
  document.getElementById("det-item-title").textContent = order.item_title;
  document.getElementById("det-issue-summary").textContent = order.issue_summary;

  // 4-step progress tracker
  const stepList = document.getElementById("cust-progress-steps");
  stepList.innerHTML = (order.progress_steps || [])
    .map((label, i) => {
      const num = i + 1;
      const cls = num < order.progress_step ? "is-done" : num === order.progress_step ? "is-current" : "";
      return `
        <li class="step-node ${cls}">
          <span class="step-num" aria-hidden="true">${num < order.progress_step ? "✓" : num}</span>
          <span>${esc(label)}</span>
        </li>
      `;
    })
    .join("");

  // Strictly customer-relevant details
  const facts = [
    ["Order Amount", `₹${Math.round(order.amount_inr || 0)} · ${order.payment_status_label}`],
    ["Waybill", order.awb],
    ["Delivery Address", order.address_display],
    ["Delivery Slot", order.scheduled_summary || "Select a convenient slot below"],
  ];
  document.getElementById("cust-facts-grid").innerHTML = facts
    .map(([k, v]) => `<div class="fact-cell"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`)
    .join("");

  // UPI payment link banner if generated
  const upiBanner = document.getElementById("cust-upi-banner");
  if (order.payment_link) {
    upiBanner.hidden = false;
    document.getElementById("cust-upi-link-text").textContent = order.payment_link;
    document.getElementById("cust-upi-open").href = order.payment_link;
  } else {
    upiBanner.hidden = true;
  }

  // Simple updates list
  document.getElementById("cust-milestones-list").innerHTML = (order.milestones || [])
    .map(
      (m) => `
      <li class="milestone-item">
        <span class="milestone-dot ${m.done ? "is-done" : ""}" aria-hidden="true"></span>
        <div>
          <strong>${esc(m.title)}</strong><br>
          <span class="muted-sm">${esc(m.detail)}</span>
        </div>
      </li>
    `
    )
    .join("");

  // Populate working delivery dates (Mon-Sat, Sunday skipped cleanly by server)
  const dateSel = document.getElementById("cust-slot-date");
  if (dateSel) {
    const dates = order.working_dates || [];
    dateSel.innerHTML = dates
      .map((d) => `<option value="${esc(d.date)}">${esc(d.label)}</option>`)
      .join("");
  }

  // Pre-fill current address fields safely without wiping user edits on minor updates
  const addrInput = document.getElementById("cust-addr-line1");
  const pinInput = document.getElementById("cust-addr-pincode");
  if (addrInput && document.activeElement !== addrInput) addrInput.value = order.address_line1 || "";
  if (pinInput && document.activeElement !== pinInput) pinInput.value = order.pincode || "";

  // Payment amount in UPI panel
  document.getElementById("cust-upi-amount").textContent = `₹${Math.round(order.amount_inr || 0)}`;
  const upiBtn = document.getElementById("cust-btn-pay-upi");
  const allowed = new Set(order.allowed_actions || []);
  upiBtn.disabled = order.opted_out || !allowed.has("prepaid") || order.payment_mode === "PREPAID";
  upiBtn.textContent = order.payment_link ? "UPI Link Ready ✓" : "Get Instant UPI Link";

  document.getElementById("cust-btn-reschedule").disabled = order.opted_out || !allowed.has("reattempt");
  document.getElementById("cust-btn-save-addr").disabled = order.opted_out || !allowed.has("address_update");
  document.getElementById("cust-btn-cancel-order").disabled = order.opted_out || !allowed.has("rto");

  // Audio player source if a voice call exists
  const audioEl = document.getElementById("cust-voice-audio");
  if (audioEl) {
    if (order.voice_call?.audio_url) {
      audioEl.src = order.voice_call.audio_url;
    } else {
      audioEl.removeAttribute("src");
    }
  }

  // Customer-only chat messages
  document.getElementById("cust-chat-title").textContent = `${order.brand} Delivery Care`;
  const msgStream = document.getElementById("cust-chat-messages");
  msgStream.innerHTML = (order.messages || [])
    .map(
      (m) => `
      <div class="chat-bubble from-${esc(m.role)}" lang="${esc(m.language === "hi" || m.language === "ta" ? m.language : "en")}">
        ${esc(m.text)}
        <span class="chat-meta">${esc(m.sender_label)} · ${esc(formatTime(m.created_at))}</span>
      </div>
    `
    )
    .join("");
  msgStream.scrollTop = msgStream.scrollHeight;

  const chatDisabled = Boolean(order.opted_out);
  document.getElementById("cust-chat-input").disabled = chatDisabled;
  document.getElementById("cust-chat-send").disabled = chatDisabled;
  document.querySelectorAll(".quick-reply-pill").forEach((b) => {
    b.disabled = chatDisabled;
  });
}

// ---------- ACTION TABS & HANDLERS ----------

function activateActionTab(panelId) {
  state.activeTabId = panelId;
  document.querySelectorAll(".act-tab").forEach((tab) => {
    const selected = tab.dataset.panel === panelId;
    tab.setAttribute("aria-selected", String(selected));
  });
  document.querySelectorAll(".act-panel").forEach((panel) => {
    panel.hidden = panel.id !== panelId;
  });
}

document.querySelectorAll(".act-tab").forEach((tab) => {
  tab.addEventListener("click", () => activateActionTab(tab.dataset.panel));
});

// Track parcel by waybill (semantic search + post-interaction validation)
const trackInput = document.getElementById("cust-track-awb");
const trackErr = document.getElementById("cust-track-error");

function setFieldError(inputEl, errEl, message) {
  if (!message) {
    inputEl?.removeAttribute("aria-invalid");
    if (errEl) {
      errEl.hidden = true;
      errEl.textContent = "";
    }
    return;
  }
  inputEl?.setAttribute("aria-invalid", "true");
  if (errEl) {
    errEl.textContent = message;
    errEl.hidden = false;
  }
}

trackInput.addEventListener("input", () => setFieldError(trackInput, trackErr, ""));
document.getElementById("cust-track-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const awb = trackInput.value.trim().toUpperCase();
  if (awb.length < 3) {
    setFieldError(trackInput, trackErr, "Please enter a valid waybill number (e.g. DLV884120).");
    trackInput.focus();
    return;
  }
  const btn = document.getElementById("cust-track-submit");
  btn.disabled = true;
  try {
    const res = await apiFetch("/api/customer/orders/track", {
      method: "POST",
      body: JSON.stringify({ awb }),
    });
    trackInput.value = "";
    setFieldError(trackInput, trackErr, "");
    upsertOrderInState(res.order);
    showToast(`Added parcel ${res.order.awb} to My Parcels`);
  } catch (err) {
    setFieldError(trackInput, trackErr, err.message);
    trackInput.focus();
  } finally {
    btn.disabled = false;
  }
});

// Pick time slot
document.getElementById("cust-slot-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  const btn = document.getElementById("cust-btn-reschedule");
  btn.disabled = true;
  try {
    const dateVal = document.getElementById("cust-slot-date").value || null;
    const slotVal = document.querySelector('#cust-slot-form input[name="slot"]:checked')?.value || "morning";
    state.lastLocalMutationAt = Date.now();
    const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/reschedule`, {
      method: "POST",
      body: JSON.stringify({ date: dateVal, slot: slotVal }),
    });
    upsertOrderInState(res.order);
    showToast(`Delivery scheduled: ${res.order.scheduled_summary || "Confirmed"}`);
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

// Update address & verify pincode (validation strictly on blur-if-edited & submit)
const addrLineEl = document.getElementById("cust-addr-line1");
const addrLineErr = document.getElementById("cust-addr-line-err");
const addrPinEl = document.getElementById("cust-addr-pincode");
const addrPinErr = document.getElementById("cust-addr-pin-err");
const addrServerErr = document.getElementById("cust-addr-server-err");

addrLineEl.addEventListener("input", () => {
  setFieldError(addrLineEl, addrLineErr, "");
  if (addrServerErr) addrServerErr.hidden = true;
});
addrLineEl.addEventListener("blur", () => {
  if (addrLineEl.value.trim().length > 0 && addrLineEl.value.trim().length < 5) {
    setFieldError(addrLineEl, addrLineErr, "Please enter at least 5 characters for your address.");
  }
});

addrPinEl.addEventListener("input", () => {
  setFieldError(addrPinEl, addrPinErr, "");
  if (addrServerErr) addrServerErr.hidden = true;
});
addrPinEl.addEventListener("blur", () => {
  const v = addrPinEl.value.trim();
  if (v.length > 0 && !/^\d{6}$/.test(v)) {
    setFieldError(addrPinEl, addrPinErr, "Please enter a valid 6-digit Indian pincode.");
  }
});

document.getElementById("cust-addr-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  if (addrServerErr) addrServerErr.hidden = true;
  const line1 = addrLineEl.value.trim();
  const landmark = document.getElementById("cust-addr-landmark").value.trim();
  const pin = addrPinEl.value.trim();

  if (line1.length < 5) {
    setFieldError(addrLineEl, addrLineErr, "Please enter your complete house number and street address.");
    addrLineEl.focus();
    return;
  }
  if (!/^\d{6}$/.test(pin)) {
    setFieldError(addrPinEl, addrPinErr, "Please enter a valid 6-digit Indian pincode.");
    addrPinEl.focus();
    return;
  }

  const btn = document.getElementById("cust-btn-save-addr");
  btn.disabled = true;
  try {
    state.lastLocalMutationAt = Date.now();
    const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/address`, {
      method: "POST",
      body: JSON.stringify({ address_line1: line1, landmark, pincode: pin }),
    });
    upsertOrderInState(res.order);
    showToast(`Address updated for pincode ${pin}`);
  } catch (err) {
    if (addrServerErr) {
      addrServerErr.textContent = err.message;
      addrServerErr.hidden = false;
    }
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

// Pay Online (UPI)
document.getElementById("cust-btn-pay-upi").addEventListener("click", async (e) => {
  if (!state.selectedId) return;
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    state.lastLocalMutationAt = Date.now();
    const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/pay-upi`, { method: "POST" });
    upsertOrderInState(res.order);
    showToast("UPI payment link ready!");
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("cust-upi-copy").addEventListener("click", async () => {
  const txt = state.selectedOrder?.payment_link;
  if (!txt) return;
  try {
    await navigator.clipboard.writeText(txt);
    showToast("UPI link copied");
  } catch {
    showToast(txt);
  }
});

// Automated Voice Call & Simple Phone Options
document.getElementById("cust-btn-call-me").addEventListener("click", async (e) => {
  if (!state.selectedId) return;
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    state.lastLocalMutationAt = Date.now();
    const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/call-me`, { method: "POST" });
    upsertOrderInState(res.order);
    const audioEl = document.getElementById("cust-voice-audio");
    const audioResp = await fetch(`${res.audio_url}&t=${Date.now()}`, { credentials: "same-origin" });
    if (audioResp.ok && audioEl) {
      const blob = await audioResp.blob();
      if (state.audioBlobUrl) URL.revokeObjectURL(state.audioBlobUrl);
      state.audioBlobUrl = URL.createObjectURL(blob);
      audioEl.src = state.audioBlobUrl;
      await audioEl.play().catch(() => { });
    }
    showToast("Automated voice call ready");
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.querySelectorAll(".cust-voice-choice").forEach((btn) => {
  btn.addEventListener("click", async () => {
    if (!state.selectedId) return;
    btn.disabled = true;
    try {
      state.lastLocalMutationAt = Date.now();
      const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/call-choice`, {
        method: "POST",
        body: JSON.stringify({ digit: btn.dataset.digit }),
      });
      upsertOrderInState(res.order);
      showToast("Voice option confirmed");
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  });
});

// Cancel Order
document.getElementById("cust-cancel-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  const check = document.getElementById("cust-cancel-confirm");
  if (!check.checked) {
    showToast("Please tick the confirmation box first to cancel this delivery.");
    check.focus();
    return;
  }
  const btn = document.getElementById("cust-btn-cancel-order");
  btn.disabled = true;
  try {
    state.lastLocalMutationAt = Date.now();
    const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/cancel`, { method: "POST" });
    check.checked = false;
    upsertOrderInState(res.order);
    showToast("Delivery cancellation confirmed");
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

// Customer Chat Messaging
const chatForm = document.getElementById("cust-chat-form");
const chatInput = document.getElementById("cust-chat-input");
attachImeSafeEnter(chatInput, chatForm);

async function sendShopperChat(text) {
  if (!state.selectedId || !text.trim()) return;
  const btn = document.getElementById("cust-chat-send");
  btn.disabled = true;
  try {
    state.lastLocalMutationAt = Date.now();
    const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: text.trim() }),
    });
    upsertOrderInState(res.order);
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = Boolean(state.selectedOrder?.opted_out);
  }
}

chatForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text) return;
  chatInput.value = "";
  await sendShopperChat(text);
});

document.querySelectorAll(".quick-reply-pill").forEach((btn) => {
  btn.addEventListener("click", () => sendShopperChat(btn.dataset.msg));
});

// ---------- REAL-TIME SSE UPDATES ----------

function disconnectRealtimeStream() {
  if (state.realtimeTimer) {
    clearTimeout(state.realtimeTimer);
    state.realtimeTimer = null;
  }
  if (state.realtimeSource) {
    state.realtimeSource.close();
    state.realtimeSource = null;
  }
  document.getElementById("cust-rt-pill")?.classList.remove("is-live");
}

function connectRealtimeStream() {
  if (typeof EventSource === "undefined" || state.realtimeSource) return;
  const pill = document.getElementById("cust-rt-pill");
  const es = new EventSource("/api/events/stream");
  state.realtimeSource = es;

  const markLive = () => pill?.classList.add("is-live");
  es.addEventListener("connected", markLive);
  es.onopen = markLive;
  es.onerror = () => pill?.classList.remove("is-live");

  es.addEventListener("update", () => {
    if (Date.now() - state.lastLocalMutationAt < 350) return;
    if (state.realtimeTimer) clearTimeout(state.realtimeTimer);
    state.realtimeTimer = setTimeout(async () => {
      try {
        await loadCustomerOrders({ allowDemoSeed: false });
      } catch {
        // Ignore transient reconnect error
      }
    }, 120);
  });
}

(async function bootstrapCustomerPortal() {
  try {
    const session = await apiFetch("/api/auth/me");
    if (session.authenticated && session.user) {
      await enterCustomerPortal(session.user);
      return;
    }
  } catch (err) {
    console.warn("Customer session check failed:", err);
  }
  exitCustomerPortal();
})();
