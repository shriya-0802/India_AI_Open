import {
  apiFetch,
  attachImeSafeEnter,
  createSharedRealtimeClient,
  esc,
  formatTime,
  getInitials,
} from "/static/js/api.js?v=18";

const state = {
  user: null,
  orders: [],
  listFilter: "all",
  searchQuery: "",
  selectedId: null,
  selectedOrder: null,
  realtimeSource: null,
  realtimeTimer: null,
  lastLocalMutationAt: 0,
  audioBlobUrl: null,
  portalMode: "orders",
  catalog: [],
  categories: [],
  shopCategory: "all",
  shopQuery: "",
  checkoutProduct: null,
};

function showToast(text) {
  const region = document.getElementById("cust-toast-region");
  const announcer = document.getElementById("cust-live-announcer");
  if (announcer) announcer.textContent = text;
  if (!region) return;
  while (region.children.length >= 2) {
    region.firstElementChild?.remove();
  }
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

// Fallback light-dismiss for browsers without <dialog closedby>
if (!("closedBy" in HTMLDialogElement.prototype)) {
  const isOutside = (ev, dlg) => {
    const r = dlg.getBoundingClientRect();
    return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
  };
  document.querySelectorAll('dialog[closedby="any"]').forEach((dlg) => {
    let downOut = false;
    dlg.addEventListener("pointerdown", (ev) => {
      downOut = isOutside(ev, dlg);
    });
    dlg.addEventListener("pointerup", (ev) => {
      if (downOut && isOutside(ev, dlg)) dlg.close();
    });
  });
}

document.querySelectorAll("[data-close-dialog]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.getElementById(btn.dataset.closeDialog)?.close();
  });
});

// ---------- AUTH HANDLING ----------

function setAuthMode(mode) {
  const isSignup = mode === "signup";
  document.getElementById("cust-tab-signin").setAttribute("aria-selected", String(!isSignup));
  document.getElementById("cust-tab-signup").setAttribute("aria-selected", String(isSignup));
  document.getElementById("cust-login-form").hidden = isSignup;
  document.getElementById("cust-signup-form").hidden = !isSignup;
  showAuthAlert("");
}

document.querySelectorAll("#cust-auth-screen .seg-tab").forEach((btn) => {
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
    switchCustomerSection("orders");
    loadCatalog().catch(() => {});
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
    switchCustomerSection("orders");
    loadCatalog().catch(() => {});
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
  document.getElementById("cust-user-name").textContent = first;

  connectRealtimeStream();
  await loadCustomerOrders({ allowDemoSeed: true });
}

function exitCustomerPortal() {
  disconnectRealtimeStream();
  state.user = null;
  state.orders = [];
  state.catalog = [];
  state.selectedId = null;
  state.selectedOrder = null;
  delete document.body.dataset.custMode;
  const shopPanel = document.getElementById("cust-shop-panel");
  if (shopPanel) shopPanel.hidden = true;
  const mobBar = document.getElementById("cust-mobile-bar");
  if (mobBar) mobBar.hidden = true;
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
  document.getElementById("cust-parcel-total").textContent = String(state.orders.length);
  renderParcelList();

  if (state.orders.length === 0) {
    state.selectedId = null;
    state.selectedOrder = null;
    const mobBar = document.getElementById("cust-mobile-bar");
    if (mobBar) mobBar.hidden = true;
    document.getElementById("cust-empty-state").hidden = false;
    document.getElementById("cust-parcel-detail").hidden = true;
    document.getElementById("hdr-addr-text").textContent = "Enter waybill to track";
    return;
  }

  document.getElementById("cust-empty-state").hidden = true;
  document.getElementById("cust-parcel-detail").hidden = false;

  const urlAwb = new URLSearchParams(window.location.search).get("awb")?.trim().toUpperCase();
  const awbMatch = urlAwb && !state.selectedId
    ? state.orders.find((o) => String(o.awb || "").toUpperCase() === urlAwb)
    : null;
  const targetId = awbMatch
    ? awbMatch.id
    : state.selectedId && state.orders.some((o) => o.id === state.selectedId)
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
  document.getElementById("cust-parcel-total").textContent = String(state.orders.length);
  renderParcelList();
  renderOrderDetail(order);
}

function getFilteredCustomerOrders() {
  const q = (state.searchQuery || "").trim().toLowerCase();
  return (state.orders || []).filter((o) => {
    if (state.listFilter === "action" && !["action_needed", "confirming"].includes(o.status_key)) return false;
    if (state.listFilter === "scheduled" && o.status_key !== "scheduled") return false;
    if (state.listFilter === "paid" && !o.is_paid) return false;
    if (!q) return true;
    return [o.item_title, o.brand, o.awb, o.pincode, o.city]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(q));
  });
}

function renderParcelList() {
  const list = document.getElementById("cust-parcel-list");
  if (!state.orders.length) {
    list.innerHTML = '<li class="muted-sm">No parcels linked yet.</li>';
    return;
  }
  const filtered = getFilteredCustomerOrders();
  if (!filtered.length) {
    list.innerHTML = '<li class="muted-sm">No matching orders for this filter.</li>';
    return;
  }
  list.innerHTML = filtered
    .map((o) => {
      const current = o.id === state.selectedId ? 'aria-current="true"' : "";
      const brandBg = esc(o.brand_color || "#1c1c1c");
      const statusText = o.is_paid ? `${o.status_label} · Paid` : o.status_label;
      return `
        <li>
          <button type="button" class="order-row-btn" data-order-id="${esc(o.id)}" ${current}>
            <span class="brand-chip-sq" style="background:${brandBg}" aria-hidden="true">${esc(getInitials(o.brand))}</span>
            <span class="order-row-copy">
              <span class="order-row-top">
                <strong>${esc(o.item_title)}</strong>
                <span class="mono-num">₹${Math.round(o.amount_inr || 0)}</span>
              </span>
              <span class="order-row-brand">${esc(o.brand)} · <span class="mono-num">${esc(o.awb)}</span></span>
              <span class="order-row-status is-${esc(o.status_key)}">${esc(statusText)}</span>
            </span>
          </button>
        </li>
      `;
    })
    .join("");

  list.querySelectorAll(".order-row-btn").forEach((btn) => {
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
  // Location header
  document.getElementById("hdr-addr-text").textContent = order.address_display || "Update delivery address";

  // Hero Status Banner & 4-Step Animated Stepper
  const statusBar = document.getElementById("cust-status-bar");
  statusBar.className = `map-status-banner is-${order.status_key}`;
  document.getElementById("cust-banner-kicker").textContent =
    order.status_key === "scheduled"
      ? `CONFIRMED · ATTEMPT #${order.attempt_no || 1}`
      : order.status_key === "returned"
        ? `CANCELLED · ATTEMPT #${order.attempt_no || 1}`
        : `ATTEMPT #${order.attempt_no || 1} · ACTION NEEDED`;
  const awbCodeEl = document.getElementById("det-awb-code");
  if (awbCodeEl) awbCodeEl.textContent = order.awb;

  const headingEl = document.getElementById("cust-order-heading");
  const copyEl = document.getElementById("cust-issue-copy");
  if (order.status_key === "scheduled") {
    headingEl.textContent = order.scheduled_summary || "Delivery confirmed!";
    copyEl.textContent = order.is_paid
      ? "Paid online via UPI — ₹0 cash required at your doorstep."
      : `Delivery scheduled cleanly for ${order.awb}.`;
  } else if (order.status_key === "returned") {
    headingEl.textContent = "Order cancelled & returning";
    copyEl.textContent = "No further delivery attempts will be scheduled for this parcel.";
  } else {
    headingEl.textContent = "Pick a delivery slot or pay via UPI";
    copyEl.textContent = order.issue_summary;
  }
  document.getElementById("det-status-pill").textContent = order.status_label;

  const stepVal = Math.max(1, Math.min(4, Number(order.progress_step || 2)));
  const fillEl = document.getElementById("cust-stepper-fill");
  if (fillEl) {
    fillEl.style.width = stepVal >= 4 ? "100%" : stepVal === 3 ? "68%" : stepVal === 2 ? "36%" : "12%";
  }
  const step4Lbl = document.getElementById("step-4-lbl");
  if (step4Lbl) step4Lbl.textContent = order.status_key === "returned" ? "Cancelled" : "Scheduled";
  document.querySelectorAll("#cust-stepper .step-node").forEach((node) => {
    const idx = Number(node.dataset.stepIdx || 0);
    const done = idx < stepVal || (stepVal >= 4 && idx === 4);
    const cur = idx === stepVal && stepVal < 4;
    node.classList.toggle("is-done", done);
    node.classList.toggle("is-current", cur);
    const dotEl = node.querySelector(".step-dot");
    if (dotEl) dotEl.textContent = done ? "✓" : String(idx);
  });

  // Courier Partner, Brand & Safe-Drop Happy Code PIN
  const chip = document.getElementById("det-brand-chip");
  if (chip) {
    chip.textContent = getInitials(order.brand);
    chip.style.background = order.brand_color || "#1c1c1c";
  }
  document.getElementById("det-item-title").textContent = `${order.item_title} · ${order.brand}`;
  document.getElementById("det-partner-meta").textContent = `${order.hub_label || "Local Hub"} · ${order.payment_status_label}`;

  const rider = order.courier_partner || {};
  const riderNameEl = document.getElementById("det-rider-name");
  const riderRatingEl = document.getElementById("det-rider-rating");
  const riderPhoneEl = document.getElementById("det-rider-phone");
  if (riderNameEl) riderNameEl.textContent = rider.name || "Vikram S.";
  if (riderRatingEl) riderRatingEl.textContent = `${rider.rating || "4.9"} ★`;
  if (riderPhoneEl) riderPhoneEl.textContent = rider.masked_phone || "+91 98XXXXXX42";

  const pinNumEl = document.getElementById("det-safe-pin");
  if (pinNumEl) pinNumEl.textContent = order.safe_drop_pin || "4829";

  // Pay Online Card (Swiggy/Blinkit UPI strip)
  const payCard = document.getElementById("cust-pay-card");
  const unpaidBox = document.getElementById("cust-pay-unpaid");
  const paidBox = document.getElementById("cust-pay-paid");
  const allowed = new Set(order.allowed_actions || []);
  const amt = Math.round(order.amount_inr || 0);
  const isPausedOrReturned = Boolean(order.opted_out || order.status_key === "returned");

  const resumeBanner = document.getElementById("cust-resume-banner");
  const resumeTitle = document.getElementById("cust-resume-title");
  const resumeCopy = document.getElementById("cust-resume-copy");
  if (resumeBanner) {
    resumeBanner.hidden = !isPausedOrReturned;
    if (isPausedOrReturned) {
      if (order.opted_out) {
        resumeTitle.textContent = "WhatsApp & SMS alerts paused (STOP active)";
        resumeCopy.textContent = "You opted out of updates. Tap Resume to restore slot selection and notifications.";
      } else {
        resumeTitle.textContent = "Order scheduled for Return to Seller";
        resumeCopy.textContent = "Changed your mind? Re-activate this delivery with one tap to pick a slot again.";
      }
    }
  }

  if (isPausedOrReturned || (!order.is_paid && !allowed.has("prepaid"))) {
    payCard.hidden = true;
  } else if (order.is_paid) {
    payCard.hidden = false;
    unpaidBox.hidden = true;
    paidBox.hidden = false;
    document.getElementById("cust-paid-heading").textContent = `Paid ₹${amt} Online via UPI`;
  } else {
    payCard.hidden = false;
    unpaidBox.hidden = false;
    paidBox.hidden = true;
    document.getElementById("pay-card-amt").textContent = `₹${amt}`;
    document.getElementById("cust-btn-open-upi").textContent = `Pay ₹${amt} Now`;
  }

  // Slot Day Pills
  const dayMount = document.getElementById("cust-day-pills");
  const curSelectedDate = document.querySelector('#cust-day-pills input[name="slot_date"]:checked')?.value;
  const dates = order.working_dates || [];
  dayMount.innerHTML = dates
    .map((d, i) => {
      const checked = curSelectedDate ? d.date === curSelectedDate : i === 0;
      return `
        <label class="day-pill-card">
          <input type="radio" name="slot_date" value="${esc(d.date)}" ${checked ? "checked" : ""}>
          <strong>${esc(d.day_short || d.label)}</strong>
          <span>${esc(d.date_short || "")}</span>
        </label>
      `;
    })
    .join("");

  document.getElementById("cust-current-slot-chip").textContent = order.scheduled_summary || "Select a slot";
  document.getElementById("cust-btn-reschedule").disabled = isPausedOrReturned || !allowed.has("reattempt");
  document.getElementById("cust-btn-edit-addr").disabled = isPausedOrReturned || !allowed.has("address_update");
  document.getElementById("cust-btn-open-cancel").hidden = isPausedOrReturned || !allowed.has("rto");

  const mobBar = document.getElementById("cust-mobile-bar");
  const mobSlotBtn = document.getElementById("mob-btn-slot");
  const mobPayBtn = document.getElementById("mob-btn-pay");
  if (mobBar && mobPayBtn) {
    mobBar.hidden = false;
    if (isPausedOrReturned) {
      if (mobSlotBtn) mobSlotBtn.hidden = true;
      mobPayBtn.textContent = "Resume Delivery";
      mobPayBtn.className = "btn btn-primary btn-sm";
      mobPayBtn.dataset.mode = "resume";
    } else {
      if (mobSlotBtn) mobSlotBtn.hidden = false;
      if (order.is_paid) {
        mobPayBtn.textContent = `Paid ₹${amt} ✓`;
        mobPayBtn.className = "btn btn-outline btn-sm";
        mobPayBtn.dataset.mode = "receipt";
      } else {
        mobPayBtn.textContent = `Pay ₹${amt} Now`;
        mobPayBtn.className = "btn btn-green btn-sm";
        mobPayBtn.dataset.mode = "pay";
      }
    }
  }

  // Delivery Address, Items, Rider Preferences, Bill Summary & Receipt
  document.getElementById("det-addr-line").textContent = order.address_display;
  const cbBtn = document.getElementById("cust-btn-callback");
  if (cbBtn) {
    cbBtn.textContent = order.callback_requested ? "Callback Requested ✓" : "Request Callback";
    cbBtn.disabled = isPausedOrReturned;
  }

  const itemsListEl = document.getElementById("cust-items-list");
  if (itemsListEl) {
    const items = order.items || [{ name: order.item_title, qty: 1 }];
    itemsListEl.innerHTML = items
      .map(
        (it) => `
        <li class="item-row">
          <div>
            <strong>${esc(it.name || order.item_title)}</strong>
            <span class="muted-xs">${esc(order.brand)} · Waybill ${esc(order.awb)}</span>
          </div>
          <span class="item-qty-chip mono-num">Qty ${Number(it.qty || 1)}</span>
        </li>
      `
      )
      .join("");
  }

  document.getElementById("bill-item-name").textContent = order.item_title;
  document.getElementById("bill-item-amt").textContent = `₹${amt}`;
  document.getElementById("bill-due-amt").textContent = order.is_paid ? "₹0 (Paid ✓)" : `₹${amt}`;

  const receiptPanel = document.getElementById("cust-receipt-panel");
  const receiptMeta = document.getElementById("cust-receipt-meta");
  if (receiptPanel && receiptMeta) {
    if (order.is_paid && order.payment_receipt) {
      receiptPanel.hidden = false;
      receiptMeta.textContent = `${order.payment_receipt.txn_id} · ${order.payment_receipt.app_label} · ₹${Math.round(order.payment_receipt.amount_inr || amt)} Paid`;
    } else {
      receiptPanel.hidden = true;
    }
  }

  const prefs = order.preferences || {};
  const dropMode = prefs.drop_mode || "doorstep";
  document.querySelectorAll('#cust-prefs-form input[name="drop_mode"]').forEach((r) => {
    r.checked = r.value === dropMode;
  });
  renderPickupHubChoices(order.pickup_hubs || [], prefs.pickup_point || "", dropMode === "hub_pickup");

  const gateEl = document.getElementById("pref-leave-gate");
  const callEl = document.getElementById("pref-call-first");
  const bellEl = document.getElementById("pref-no-bell");
  const otpEl = document.getElementById("pref-safe-otp");
  const altEl = document.getElementById("cust-pref-alt");
  const noteEl = document.getElementById("cust-pref-note");
  const prefsBtn = document.getElementById("cust-btn-save-prefs");
  const prefsSavedBadge = document.getElementById("cust-prefs-saved-badge");
  if (gateEl) gateEl.checked = Boolean(prefs.leave_at_gate);
  if (callEl) callEl.checked = prefs.call_before_arrival !== false;
  if (bellEl) bellEl.checked = Boolean(prefs.no_doorbell);
  if (otpEl) otpEl.checked = Boolean(prefs.safe_drop_otp);
  if (altEl) altEl.value = prefs.alternate_contact || "";
  if (noteEl) noteEl.value = prefs.delivery_note || "";
  if (prefsBtn) prefsBtn.disabled = isPausedOrReturned;
  if (prefsSavedBadge) {
    const hasCustom = Boolean(
      prefs.leave_at_gate ||
      prefs.no_doorbell ||
      prefs.safe_drop_otp ||
      dropMode !== "doorstep" ||
      prefs.alternate_contact ||
      prefs.delivery_note
    );
    prefsSavedBadge.hidden = !hasCustom;
  }

  // Sync Delivery Rating Feedback Form
  const fb = order.customer_feedback || null;
  const fbSaved = document.getElementById("cust-fb-saved-badge");
  if (fbSaved) fbSaved.hidden = !fb;
  const activeStars = Number(fb?.rating || 5);
  document.querySelectorAll("#cust-star-row .star-btn").forEach((btn) => {
    const on = Number(btn.dataset.stars) === activeStars;
    btn.classList.toggle("is-selected", on);
    btn.setAttribute("aria-pressed", String(on));
  });
  const activeTag = fb?.tag || "Quick Reschedule";
  document.querySelectorAll(".fb-tag-pill").forEach((btn) => {
    const on = btn.dataset.fbTag === activeTag;
    btn.classList.toggle("is-selected", on);
    btn.setAttribute("aria-pressed", String(on));
  });
  const fbComment = document.getElementById("cust-fb-comment");
  if (fbComment) fbComment.value = fb?.comment || "";

  document.querySelectorAll("#cust-lang-bar [data-cust-lang]").forEach((btn) => {
    const active = btn.dataset.custLang === (order.language || "en");
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });

  // Milestones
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

  // Voice IVR Box
  const voiceBox = document.getElementById("cust-voice-box");
  const audioEl = document.getElementById("cust-voice-audio");
  if (order.voice_call?.audio_url) {
    voiceBox.hidden = false;
    audioEl.src = order.voice_call.audio_url;
    document.getElementById("cust-voice-status").textContent = order.voice_call.status_label || "Audio Ready";
  } else {
    voiceBox.hidden = true;
    audioEl.removeAttribute("src");
  }

  const confirmQr = document.getElementById("cust-qr-confirm");
  if (confirmQr) {
    confirmQr.hidden = order.status_key !== "confirming";
    confirmQr.dataset.msg =
      order.language === "ta"
        ? "ஆம் சரி"
        : order.language === "hi"
          ? "हाँ सही है"
          : order.language === "en"
            ? "Yes confirm please"
            : "Haan sahi hai";
  }

  // Live Chat Messages
  document.getElementById("cust-chat-title").textContent = `${order.brand} Delivery Care`;
  const feed = document.getElementById("cust-chat-messages");
  feed.innerHTML = (order.messages || [])
    .map(
      (m) => `
      <div class="chat-bubble from-${esc(m.role)}" lang="${esc(m.language === "hi" || m.language === "ta" ? m.language : "en")}">
        ${esc(m.text)}
        <span class="chat-meta">${esc(m.sender_label)} · ${esc(formatTime(m.created_at))}</span>
      </div>
    `
    )
    .join("");
  feed.scrollTop = feed.scrollHeight;

  const chatDisabled = Boolean(order.opted_out);
  document.getElementById("cust-chat-input").disabled = chatDisabled;
  document.getElementById("cust-chat-send").disabled = chatDisabled;
  document.querySelectorAll(".quick-reply-pill").forEach((b) => {
    b.disabled = chatDisabled;
  });
}

// ---------- TRACK PARCEL ----------

const trackInput = document.getElementById("cust-track-awb");
const trackErr = document.getElementById("cust-track-error");

function showTrackErr(msg) {
  if (!msg) {
    trackInput.removeAttribute("aria-invalid");
    trackErr.hidden = true;
    trackErr.textContent = "";
    return;
  }
  trackInput.setAttribute("aria-invalid", "true");
  trackErr.textContent = msg;
  trackErr.hidden = false;
}

trackInput.addEventListener("input", () => showTrackErr(""));
document.getElementById("cust-track-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const awb = trackInput.value.trim().toUpperCase();
  if (awb.length < 3) {
    showTrackErr("Enter a valid waybill number (e.g. DLV884120).");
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
    showTrackErr("");
    upsertOrderInState(res.order);
    showToast(`Added ${res.order.awb} to My Orders`);
  } catch (err) {
    showTrackErr(err.message);
    trackInput.focus();
  } finally {
    btn.disabled = false;
  }
});

// ---------- REAL INTERACTIVE UPI CHECKOUT ----------

const upiDialog = document.getElementById("upi-checkout-dialog");
const upiVpaInput = document.getElementById("upi-vpa-input");
const upiVpaErr = document.getElementById("upi-vpa-err");

function openUpiCheckout() {
  const o = state.selectedOrder;
  if (!o) return;
  const amt = Math.round(o.amount_inr || 0);
  document.getElementById("upi-dialog-title").textContent = `Pay ₹${amt} to ${o.brand}`;
  document.getElementById("upi-dialog-sub").textContent = `Waybill ${o.awb} · Instant UPI confirmation with ₹0 cash due at doorstep.`;
  document.getElementById("upi-confirm-pay-btn").textContent = `Complete Payment · ₹${amt}`;
  document.getElementById("upi-checkout-body").hidden = false;
  document.getElementById("upi-success-state").hidden = true;
  upiVpaErr.hidden = true;
  upiVpaErr.textContent = "";
  upiVpaInput.removeAttribute("aria-invalid");
  upiDialog.showModal();
}

document.getElementById("cust-btn-open-upi").addEventListener("click", openUpiCheckout);

document.getElementById("cust-btn-copy-paylink").addEventListener("click", async () => {
  const o = state.selectedOrder;
  if (!o) return;
  const url = `${window.location.origin}${o.checkout_url || `/pay/${o.awb}`}`;
  try {
    await navigator.clipboard.writeText(url);
    showToast("Payment link copied");
  } catch {
    showToast(url);
  }
});

document.getElementById("cust-btn-send-paylink-chat")?.addEventListener("click", async () => {
  if (!state.selectedId) return;
  await sendShopperChat("Please send me my UPI payment link");
  document.getElementById("cust-chat-card")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  showToast("Payment link requested in live chat");
});

// Modern Web Guidance Copy Button (Invoker Commands + CommandEvent fallback, accessible role="status")
const copyTimers = new WeakMap();
let lastCopyAnnouncement = "";

function reportCopyStatus(button, ok) {
  const tip = button.nextElementSibling;
  clearTimeout(copyTimers.get(button));
  button.removeAttribute("data-copied");
  button.removeAttribute("data-failed");
  let msg = ok ? "Copied" : "Copy failed";
  if (msg === lastCopyAnnouncement) msg += "\u00A0";
  lastCopyAnnouncement = msg;
  if (tip) tip.textContent = "";
  void button.offsetWidth;
  button.setAttribute(ok ? "data-copied" : "data-failed", "");
  if (tip) tip.textContent = msg;
  showToast(ok ? "Copied to clipboard" : "Could not access clipboard");
  copyTimers.set(
    button,
    setTimeout(() => {
      button.removeAttribute("data-copied");
      button.removeAttribute("data-failed");
      if (tip) tip.textContent = "";
    }, 2000)
  );
}

function legacyCopyText(text) {
  const prevFocus = document.activeElement;
  const field = Object.assign(document.createElement("textarea"), { value: text });
  field.setAttribute("readonly", "");
  field.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } finally {
    field.remove();
    prevFocus?.focus({ preventScroll: true });
  }
}

async function performDeclaredCopy(button, target) {
  if (!button || !target) return;
  const text = target.matches("input, textarea") ? target.value : target.innerText.trim();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    reportCopyStatus(button, true);
  } catch {
    reportCopyStatus(button, Boolean(legacyCopyText(text)));
  }
}

const handledCommandButtons = new WeakSet();
if ("CommandEvent" in window) {
  document.addEventListener(
    "command",
    (ev) => {
      if (ev.command?.startsWith("--copy") && ev.source) {
        handledCommandButtons.add(ev.source);
        performDeclaredCopy(ev.source, ev.target);
      }
    },
    true
  );
}
document.addEventListener("click", (ev) => {
  if (ev.defaultPrevented) return;
  const btn = ev.target.closest('button[command^="--copy"]');
  if (!btn) return;
  setTimeout(() => {
    if (handledCommandButtons.has(btn)) {
      handledCommandButtons.delete(btn);
      return;
    }
    const target = document.getElementById(btn.getAttribute("commandfor"));
    if (target) performDeclaredCopy(btn, target);
  }, 0);
});

document.getElementById("cust-btn-share-order")?.addEventListener("click", async () => {
  const o = state.selectedOrder;
  if (!o) return;
  const shareUrl = `${window.location.origin}/customer?awb=${encodeURIComponent(o.awb)}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: `Track ${o.item_title}`, text: `Delivery status for ${o.awb}`, url: shareUrl });
      return;
    } catch {
      // Fallback to copy
    }
  }
  try {
    await navigator.clipboard.writeText(shareUrl);
    showToast("Tracking link copied for sharing");
  } catch {
    showToast(shareUrl);
  }
});

upiVpaInput.addEventListener("input", () => {
  upiVpaErr.hidden = true;
  upiVpaInput.removeAttribute("aria-invalid");
});

document.getElementById("upi-checkout-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  const app = document.querySelector('#upi-checkout-form input[name="upi_app"]:checked')?.value || "gpay";
  const vpa = upiVpaInput.value.trim();
  if (vpa && !/^[a-zA-Z0-9._-]{2,}@[a-zA-Z]{2,}$/.test(vpa)) {
    upiVpaErr.textContent = "Enter a valid UPI ID (for example ananya@okhdfcbank) or leave empty.";
    upiVpaErr.hidden = false;
    upiVpaInput.setAttribute("aria-invalid", "true");
    upiVpaInput.focus();
    return;
  }

  const btn = document.getElementById("upi-confirm-pay-btn");
  btn.disabled = true;
  const prevTxt = btn.textContent;
  btn.textContent = "Processing UPI Payment…";
  try {
    state.lastLocalMutationAt = Date.now();
    const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/complete-payment`, {
      method: "POST",
      body: JSON.stringify({ app, vpa: vpa || null }),
    });
    upsertOrderInState(res.order);
    const amt = Math.round(res.order.amount_inr || 0);
    const appNames = { gpay: "Google Pay", phonepe: "PhonePe", paytm: "Paytm", bhim: "BHIM UPI" };
    document.getElementById("upi-checkout-body").hidden = true;
    document.getElementById("upi-success-copy").textContent =
      `₹${amt} paid via ${appNames[app] || "UPI"}. Cash due at doorstep: ₹0.`;
    document.getElementById("upi-success-txn").textContent = `Ref ${res.txn_id}`;
    document.getElementById("upi-success-state").hidden = false;
    showToast(`₹${amt} UPI payment successful!`);
  } catch (err) {
    upiVpaErr.textContent = err.message;
    upiVpaErr.hidden = false;
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = prevTxt;
  }
});

// ---------- SLOT RESCHEDULE ----------

document.getElementById("cust-slot-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  const btn = document.getElementById("cust-btn-reschedule");
  const prevTxt = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Confirming Slot…";
  try {
    const dateVal = document.querySelector('#cust-day-pills input[name="slot_date"]:checked')?.value || null;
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
    btn.textContent = prevTxt;
    const o = state.selectedOrder;
    btn.disabled = Boolean(o?.opted_out || o?.status_key === "returned");
  }
});

// ---------- ADDRESS EDITOR MODAL ----------

const addrDialog = document.getElementById("addr-dialog");
const addrLineEl = document.getElementById("cust-addr-line1");
const addrLineErr = document.getElementById("cust-addr-line-err");
const addrPinEl = document.getElementById("cust-addr-pincode");
const addrPinErr = document.getElementById("cust-addr-pin-err");
const addrPinLiveEl = document.getElementById("cust-addr-pin-live");
const addrServerErr = document.getElementById("cust-addr-server-err");

async function checkPincodeCoverage(pin) {
  if (!addrPinLiveEl) return;
  const clean = (pin || addrPinEl.value || "").trim();
  if (!/^\d{6}$/.test(clean)) {
    addrPinEl.setAttribute("aria-invalid", "true");
    addrPinErr.hidden = false;
    addrPinLiveEl.hidden = true;
    return;
  }
  addrPinLiveEl.hidden = false;
  addrPinLiveEl.className = "pin-live-badge";
  addrPinLiveEl.textContent = "Checking delivery hub coverage…";
  try {
    const info = await apiFetch(`/api/pincodes/${encodeURIComponent(clean)}`);
    if (info.serviceable) {
      addrPinLiveEl.className = "pin-live-badge is-ok";
      addrPinLiveEl.textContent = `✓ Serviceable · ${info.city || "Metro Hub"} (${info.hub || "Local Express"})`;
    } else {
      addrPinLiveEl.className = "pin-live-badge is-bad";
      addrPinLiveEl.textContent = `✕ Not serviceable (${info.reason || "Outside delivery zone"})`;
    }
  } catch (err) {
    addrPinLiveEl.className = "pin-live-badge is-bad";
    addrPinLiveEl.textContent = `✕ ${err.message || "Could not verify pincode"}`;
  }
}

document.getElementById("cust-btn-check-pin")?.addEventListener("click", () => {
  checkPincodeCoverage(addrPinEl.value);
});

function openAddressModal() {
  const o = state.selectedOrder;
  if (!o) return;
  addrLineEl.value = o.address_line1 || "";
  addrPinEl.value = o.pincode || "";
  addrLineEl.removeAttribute("aria-invalid");
  addrPinEl.removeAttribute("aria-invalid");
  addrLineErr.hidden = true;
  addrPinErr.hidden = true;
  addrServerErr.hidden = true;
  if (addrPinLiveEl) {
    addrPinLiveEl.hidden = true;
    addrPinLiveEl.textContent = "";
    addrPinLiveEl.className = "pin-live-badge";
  }
  addrDialog.showModal();
}

document.getElementById("hdr-addr-trigger").addEventListener("click", openAddressModal);
document.getElementById("cust-btn-edit-addr").addEventListener("click", openAddressModal);

addrLineEl.addEventListener("input", () => {
  addrLineEl.removeAttribute("aria-invalid");
  addrLineErr.hidden = true;
  addrServerErr.hidden = true;
});
addrLineEl.addEventListener("blur", () => {
  if (addrLineEl.value.trim().length > 0 && addrLineEl.value.trim().length < 5) {
    addrLineEl.setAttribute("aria-invalid", "true");
    addrLineErr.hidden = false;
  }
});

addrPinEl.addEventListener("input", () => {
  addrPinEl.removeAttribute("aria-invalid");
  addrPinErr.hidden = true;
  addrServerErr.hidden = true;
  const v = addrPinEl.value.trim();
  if (/^\d{6}$/.test(v)) {
    checkPincodeCoverage(v);
  } else if (addrPinLiveEl) {
    addrPinLiveEl.hidden = true;
  }
});
addrPinEl.addEventListener("blur", () => {
  const v = addrPinEl.value.trim();
  if (v.length > 0 && !/^\d{6}$/.test(v)) {
    addrPinEl.setAttribute("aria-invalid", "true");
    addrPinErr.hidden = false;
  }
});

document.getElementById("cust-addr-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  addrServerErr.hidden = true;
  const line1 = addrLineEl.value.trim();
  const landmark = document.getElementById("cust-addr-landmark").value.trim();
  const pin = addrPinEl.value.trim();

  if (line1.length < 5) {
    addrLineEl.setAttribute("aria-invalid", "true");
    addrLineErr.hidden = false;
    addrLineEl.focus();
    return;
  }
  if (!/^\d{6}$/.test(pin)) {
    addrPinEl.setAttribute("aria-invalid", "true");
    addrPinErr.hidden = false;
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
    addrDialog.close();
    upsertOrderInState(res.order);
    showToast(`Address updated for pincode ${pin}`);
  } catch (err) {
    addrServerErr.textContent = err.message;
    addrServerErr.hidden = false;
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

// ---------- VOICE ASSISTANCE & CANCELLATION ----------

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
    showToast("Automated voice assistant ready");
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
      showToast("Preference saved");
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  });
});

const cancelDialog = document.getElementById("cancel-dialog");
document.getElementById("cust-btn-open-cancel").addEventListener("click", () => {
  if (state.selectedOrder) cancelDialog.showModal();
});

document.getElementById("cust-btn-cancel-confirm").addEventListener("click", async (e) => {
  if (!state.selectedId) return;
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    state.lastLocalMutationAt = Date.now();
    const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/cancel`, { method: "POST" });
    cancelDialog.close();
    upsertOrderInState(res.order);
    showToast("Parcel cancellation confirmed");
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

// ---------- D2C PRODUCT STOREFRONT & PERSONAL ORDER CHECKOUT ----------

function brandEmblemMark(brand, color) {
  const b = String(brand || "").toLowerCase();
  const bg = esc(color || "#1c1c1c");
  let inner = "";
  if (b.includes("boat")) {
    inner = `<svg viewBox="0 0 20 20" width="13" height="13" fill="none" aria-hidden="true"><path d="M10 3l5.5 11H4.5L10 3Z" fill="#e11d48"/><path d="M6 15.5h8" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/></svg>`;
  } else if (b.includes("mamaearth")) {
    inner = `<svg viewBox="0 0 20 20" width="13" height="13" fill="none" aria-hidden="true"><path d="M4.5 14.5C4.5 8.5 9 4.5 15.5 4.5c0 6.5-4 11-10 10h-1Z" fill="#86efac"/><path d="M5 15l7-7" stroke="#166534" stroke-width="1.5" stroke-linecap="round"/></svg>`;
  } else if (b.includes("bewakoof")) {
    inner = `<svg viewBox="0 0 20 20" width="13" height="13" fill="none" aria-hidden="true"><rect x="3" y="6.5" width="5.8" height="4.8" rx="1.6" stroke="#fde047" stroke-width="1.6"/><rect x="11.2" y="6.5" width="5.8" height="4.8" rx="1.6" stroke="#fde047" stroke-width="1.6"/><path d="M8.8 8.8h2.4" stroke="#fde047" stroke-width="1.6"/></svg>`;
  } else if (b.includes("wakefit")) {
    inner = `<svg viewBox="0 0 20 20" width="13" height="13" fill="none" aria-hidden="true"><path d="M13.5 13.8A5.5 5.5 0 0 1 8.2 4.3a5.5 5.5 0 1 0 5.3 9.5Z" fill="#e9d5ff"/></svg>`;
  } else if (b.includes("plum")) {
    inner = `<svg viewBox="0 0 20 20" width="13" height="13" fill="none" aria-hidden="true"><circle cx="10" cy="11" r="5" fill="#bbf7d0"/><path d="M10 4c2 0 3.5 1 4 2.5-2 .5-3.5-.5-4-2.5Z" fill="#fff"/></svg>`;
  } else if (b.includes("bombay")) {
    inner = `<svg viewBox="0 0 20 20" width="13" height="13" fill="none" aria-hidden="true"><path d="M6 5h8v3.5l-3 2V15H9v-4.5l-3-2V5Z" fill="#fde68a"/></svg>`;
  } else if (b.includes("souled")) {
    inner = `<svg viewBox="0 0 20 20" width="13" height="13" fill="none" aria-hidden="true"><path d="M11 2.8L5.5 11H10l-1 6.2L14.5 9H10l1-6.2Z" fill="#fef08a"/></svg>`;
  } else if (b.includes("snitch")) {
    inner = `<svg viewBox="0 0 20 20" width="13" height="13" fill="none" aria-hidden="true"><path d="M5 7h10l-3 6H5l3-6Z" stroke="#99f6e4" stroke-width="1.6"/></svg>`;
  } else if (b.includes("lenskart")) {
    inner = `<svg viewBox="0 0 20 20" width="13" height="13" fill="none" aria-hidden="true"><circle cx="6.2" cy="10" r="3" stroke="#bae6fd" stroke-width="1.7"/><circle cx="13.8" cy="10" r="3" stroke="#bae6fd" stroke-width="1.7"/><path d="M9.2 10h1.6" stroke="#bae6fd" stroke-width="1.6"/></svg>`;
  } else {
    inner = `<svg viewBox="0 0 20 20" width="13" height="13" fill="none" aria-hidden="true"><path d="M10 3.2L15.8 9 10 16.8 4.2 9 10 3.2Z" stroke="#fbcfe8" stroke-width="1.6" fill="#f472b6" fill-opacity="0.35"/></svg>`;
  }
  return `<span class="prod-brand-emblem" style="background:${bg}" aria-hidden="true">${inner}</span>`;
}

function renderCatalogCategories() {
  const bar = document.getElementById("shop-category-bar");
  if (!bar) return;
  const cats = ["all", ...(state.categories || [])];
  bar.innerHTML = cats
    .map((cat) => {
      const active = state.shopCategory === cat;
      const label = cat === "all" ? "All Categories" : cat;
      return `<button type="button" class="shop-cat-pill${active ? " active" : ""}" data-shop-cat="${esc(cat)}" aria-pressed="${active}">${esc(label)}</button>`;
    })
    .join("");
  bar.querySelectorAll("[data-shop-cat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.shopCategory = btn.dataset.shopCat || "all";
      renderCatalogCategories();
      renderCatalogGrid();
    });
  });
}

function renderCatalogGrid() {
  const grid = document.getElementById("shop-products-grid");
  const emptyNote = document.getElementById("shop-empty-note");
  if (!grid) return;
  const q = (state.shopQuery || "").trim().toLowerCase();
  const filtered = (state.catalog || []).filter((p) => {
    if (state.shopCategory !== "all" && p.category !== state.shopCategory) return false;
    if (q) {
      const hay = `${p.name} ${p.brand} ${p.category} ${p.description}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (emptyNote) emptyNote.hidden = filtered.length > 0;
  grid.innerHTML = filtered
    .map((p) => {
      const mrp = Number(p.mrp_inr || 0);
      const price = Number(p.price_inr || 0);
      const savePct = Number.isFinite(Number(p.discount_pct))
        ? Math.round(Number(p.discount_pct))
        : mrp > price && mrp > 0
          ? Math.round(((mrp - price) / mrp) * 100)
          : 0;
      const tags = (p.highlights || [])
        .slice(0, 2)
        .map((h) => `<span class="prod-tag">${esc(h)}</span>`)
        .join("");
      const imgSrc = esc(p.image_url || "/static/images/prod-boat-airdopes.jpg");
      const imgBg = esc(p.image_bg || "#f7f8fb");
      return `
        <li class="product-card">
          <div class="prod-art-box" style="background:${imgBg}">
            <img src="${imgSrc}" alt="${esc(p.name)}" class="prod-studio-img" width="280" height="220" loading="lazy" decoding="async">
            ${p.badge ? `<span class="prod-badge">${esc(p.badge)}</span>` : ""}
          </div>
          <div class="prod-body">
            <div class="prod-brand-line">
              ${brandEmblemMark(p.brand, p.brand_color)}
              <span>${esc(p.brand)}</span>
              <span class="prod-rating mono-num">${esc(p.rating)} ★</span>
            </div>
            <h3 class="prod-title">${esc(p.name)}</h3>
            <p class="prod-desc">${esc(p.description || p.tagline || "")}</p>
            <div class="prod-tags">${tags}</div>
            <div class="prod-price-row">
              <div>
                <strong class="prod-price mono-num">₹${Math.round(price)}</strong>
                ${mrp > price ? `<span class="prod-mrp mono-num">₹${Math.round(mrp)}</span>` : ""}
                ${savePct > 0 ? `<span class="prod-save">${savePct}% OFF</span>` : ""}
              </div>
              <button type="button" class="btn btn-primary btn-sm prod-order-btn" data-prod-id="${esc(p.id)}">Order Now</button>
            </div>
          </div>
        </li>
      `;
    })
    .join("");

  grid.querySelectorAll(".prod-order-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const prod = (state.catalog || []).find((x) => x.id === btn.dataset.prodId);
      if (prod) openShopCheckout(prod);
    });
  });
}

async function loadCatalog() {
  const data = await apiFetch("/api/customer/catalog");
  state.catalog = data.products || [];
  state.categories = data.categories || [];
  const brandCount = new Set(state.catalog.map((p) => p.brand)).size;
  const brandCountEl = document.getElementById("shop-brand-count");
  if (brandCountEl && brandCount > 0) brandCountEl.textContent = String(brandCount);
  renderCatalogCategories();
  renderCatalogGrid();
}

function switchCustomerSection(mode) {
  state.portalMode = mode === "shop" ? "shop" : "orders";
  document.body.dataset.custMode = state.portalMode;

  const isShop = state.portalMode === "shop";
  const shopTab = document.getElementById("nav-cust-shop");
  const ordersTab = document.getElementById("nav-cust-orders");
  if (shopTab) {
    shopTab.classList.toggle("active", isShop);
    shopTab.setAttribute("aria-selected", String(isShop));
  }
  if (ordersTab) {
    ordersTab.classList.toggle("active", !isShop);
    ordersTab.setAttribute("aria-selected", String(!isShop));
  }

  const ordersControls = document.getElementById("cust-rail-orders-controls");
  const shopHint = document.getElementById("cust-rail-shop-hint");
  const shopPanel = document.getElementById("cust-shop-panel");
  const emptyCard = document.getElementById("cust-empty-state");
  const detailWrap = document.getElementById("cust-parcel-detail");
  const mobBar = document.getElementById("cust-mobile-bar");

  if (ordersControls) ordersControls.hidden = isShop;
  if (shopHint) shopHint.hidden = !isShop;
  if (shopPanel) shopPanel.hidden = !isShop;

  if (isShop) {
    if (emptyCard) emptyCard.hidden = true;
    if (detailWrap) detailWrap.hidden = true;
    if (mobBar) mobBar.hidden = true;
    if (!state.catalog.length) {
      loadCatalog().catch((err) => showToast(err.message));
    }
  } else {
    const hasOrders = (state.orders || []).length > 0;
    if (emptyCard) emptyCard.hidden = hasOrders;
    if (detailWrap) detailWrap.hidden = !hasOrders;
    if (mobBar) mobBar.hidden = !hasOrders;
    if (hasOrders) {
      const target = state.selectedOrder || state.orders.find((o) => o.id === state.selectedId) || state.orders[0];
      if (target) {
        state.selectedId = target.id;
        renderOrderDetail(target);
      }
    }
  }
}

function updateShopCheckoutTotal() {
  const prod = state.checkoutProduct;
  if (!prod) return;
  const qty = Number(document.getElementById("shop-qty-select")?.value || 1);
  const total = Math.round(prod.price_inr * qty);
  const totalEl = document.getElementById("shop-checkout-total");
  if (totalEl) totalEl.textContent = `₹${total}`;
}

function openShopCheckout(prod) {
  state.checkoutProduct = prod;
  document.getElementById("shop-checkout-brand").textContent = `${prod.brand} · ${prod.eta_label || "Express Dispatch"}`;
  document.getElementById("shop-checkout-item").textContent = prod.name;
  document.getElementById("shop-checkout-unit").textContent = `₹${Math.round(prod.price_inr)} per unit`;
  document.getElementById("shop-qty-select").value = "1";
  const cityHint = state.user?.hub || "Bengaluru";
  const addrInput = document.getElementById("shop-addr-line1");
  if (addrInput && !addrInput.value) addrInput.value = `14th Main, Indiranagar, ${cityHint}`;
  const lmInput = document.getElementById("shop-addr-landmark");
  if (lmInput && !lmInput.value) lmInput.value = "Near Metro Station";
  const pinInput = document.getElementById("shop-addr-pincode");
  if (pinInput && !pinInput.value) pinInput.value = "560038";
  const errEl = document.getElementById("shop-checkout-err");
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = "";
  }
  updateShopCheckoutTotal();
  checkShopPincodeLive(pinInput?.value || "");
  document.getElementById("shop-checkout-dialog")?.showModal();
}

async function checkShopPincodeLive(pin) {
  const hintEl = document.getElementById("shop-pin-live");
  if (!hintEl) return;
  const clean = (pin || "").trim();
  if (!/^\d{6}$/.test(clean)) {
    hintEl.textContent = "Enter a valid 6-digit Indian pincode";
    hintEl.className = "field-hint";
    return;
  }
  try {
    const res = await apiFetch(`/api/pincodes/${encodeURIComponent(clean)}`);
    if (res.serviceable) {
      hintEl.textContent = `✓ Pincode ${res.pincode} serviceable for dispatch`;
      hintEl.className = "field-hint is-ok";
    } else {
      hintEl.textContent = `✕ Pincode ${res.pincode} is currently unserviceable`;
      hintEl.className = "field-hint is-bad";
    }
  } catch {
    hintEl.textContent = "Enter a 6-digit serviceable pincode";
    hintEl.className = "field-hint";
  }
}

document.getElementById("nav-cust-orders")?.addEventListener("click", () => switchCustomerSection("orders"));
document.getElementById("nav-cust-shop")?.addEventListener("click", () => switchCustomerSection("shop"));
document.getElementById("cust-empty-browse-btn")?.addEventListener("click", () => switchCustomerSection("shop"));

document.getElementById("shop-search-input")?.addEventListener("input", (e) => {
  state.shopQuery = e.target.value || "";
  renderCatalogGrid();
});

document.getElementById("shop-qty-select")?.addEventListener("change", updateShopCheckoutTotal);
document.getElementById("shop-addr-pincode")?.addEventListener("input", (e) => {
  const clean = (e.target.value || "").replace(/\D/g, "").slice(0, 6);
  if (e.target.value !== clean) e.target.value = clean;
  checkShopPincodeLive(clean);
});

document.getElementById("shop-checkout-close")?.addEventListener("click", () => {
  document.getElementById("shop-checkout-dialog")?.close();
});
document.getElementById("shop-checkout-cancel")?.addEventListener("click", () => {
  document.getElementById("shop-checkout-dialog")?.close();
});

document.getElementById("shop-checkout-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.checkoutProduct) return;
  const btn = document.getElementById("shop-confirm-order-btn");
  const errEl = document.getElementById("shop-checkout-err");
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = "";
  }
  btn.disabled = true;
  btn.textContent = "Placing order…";
  try {
    state.lastLocalMutationAt = Date.now();
    const paymentMode =
      document.querySelector('#shop-checkout-form input[name="shop_payment_mode"]:checked')?.value || "COD";
    const res = await apiFetch("/api/customer/shop/orders", {
      method: "POST",
      body: JSON.stringify({
        product_id: state.checkoutProduct.id,
        quantity: Number(document.getElementById("shop-qty-select")?.value || 1),
        payment_mode: paymentMode,
        address_line1: document.getElementById("shop-addr-line1")?.value.trim() || "",
        landmark: document.getElementById("shop-addr-landmark")?.value.trim() || "",
        pincode: document.getElementById("shop-addr-pincode")?.value.trim() || "",
        delivery_slot: document.getElementById("shop-slot-select")?.value || "morning",
        language: document.getElementById("shop-lang-select")?.value || "en",
      }),
    });
    document.getElementById("shop-checkout-dialog")?.close();
    const created = res.order;
    if (created) {
      if (!state.orders.some((o) => o.id === created.id)) {
        state.orders.unshift(created);
      }
      state.selectedId = created.id;
      state.selectedOrder = created;
      const totalEl = document.getElementById("cust-parcel-total");
      if (totalEl) totalEl.textContent = String(state.orders.length);
      renderParcelList();
      switchCustomerSection("orders");
      upsertOrderInState(created);
      showToast(`Order placed! Waybill ${created.awb} added to your portal.`);
    }
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    } else {
      showToast(err.message);
    }
  } finally {
    btn.disabled = false;
    btn.textContent = "Place Order";
  }
});

// ---------- LIVE SUPPORT CHAT ----------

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

// ---------- LEFT SIDEBAR FILTERS, LANGUAGE, PREFERENCES & RECEIPT PRINT ----------

document.getElementById("cust-filter-q")?.addEventListener("input", (e) => {
  state.searchQuery = e.target.value || "";
  renderParcelList();
});

document.querySelectorAll("[data-cust-filter]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.listFilter = btn.dataset.custFilter || "all";
    document.querySelectorAll("[data-cust-filter]").forEach((b) => {
      const active = b === btn;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", String(active));
    });
    renderParcelList();
  });
});

document.querySelectorAll("#cust-lang-bar [data-cust-lang]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    if (!state.selectedId) return;
    btn.disabled = true;
    try {
      state.lastLocalMutationAt = Date.now();
      const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/language`, {
        method: "POST",
        body: JSON.stringify({ language: btn.dataset.custLang }),
      });
      upsertOrderInState(res.order);
      showToast(`Language updated to ${btn.textContent.trim()}`);
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  });
});

async function resumeSelectedParcel() {
  if (!state.selectedId) return;
  const btn = document.getElementById("cust-btn-resume");
  const prevTxt = btn?.textContent || "Resume Delivery & Updates";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Resuming…";
  }
  try {
    state.lastLocalMutationAt = Date.now();
    const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/resume`, {
      method: "POST",
    });
    upsertOrderInState(res.order);
    showToast("Delivery updates & slot booking resumed");
  } catch (err) {
    showToast(err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevTxt;
    }
  }
}

document.getElementById("cust-btn-resume")?.addEventListener("click", resumeSelectedParcel);

document.getElementById("mob-btn-slot")?.addEventListener("click", () => {
  activateConsumerTab("tab-btn-slots");
});

document.getElementById("mob-btn-pay")?.addEventListener("click", () => {
  const mode = document.getElementById("mob-btn-pay")?.dataset.mode || "pay";
  if (mode === "resume") {
    resumeSelectedParcel();
  } else if (mode === "receipt") {
    activateConsumerTab("tab-btn-bill");
    document.getElementById("cust-bill-card")?.scrollIntoView({ behavior: "smooth", block: "start" });
  } else {
    openUpiCheckout();
  }
});

// Accessible Consumer Tabbed Deck (WAI-ARIA + hidden="until-found" + beforematch)
function activateConsumerTab(tabId, { focusTab = false } = {}) {
  const list = document.getElementById("cust-tablist");
  if (!list) return;
  const tabs = [...list.querySelectorAll('[role="tab"]')];
  const selected = document.getElementById(tabId);
  if (!selected) return;

  for (const tab of tabs) {
    const isSel = tab === selected;
    tab.setAttribute("aria-selected", String(isSel));
    tab.toggleAttribute("focusgroupstart", isSel);
    const panel = document.getElementById(tab.dataset.tabPanel);
    if (panel) {
      if (isSel) {
        panel.removeAttribute("hidden");
      } else {
        panel.setAttribute("hidden", "until-found");
      }
    }
  }
  selected.scrollIntoView({ block: "nearest", inline: "nearest" });
  if (focusTab) selected.focus();
}

(() => {
  const list = document.getElementById("cust-tablist");
  if (!list) return;
  const tabs = [...list.querySelectorAll('[role="tab"]')];
  tabs.forEach((tab, idx) => {
    tab.addEventListener("click", () => activateConsumerTab(tab.id));
    tab.addEventListener("keydown", (ev) => {
      let nextIdx = idx;
      if (ev.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
      else if (ev.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
      else if (ev.key === "Home") nextIdx = 0;
      else if (ev.key === "End") nextIdx = tabs.length - 1;
      else return;
      ev.preventDefault();
      activateConsumerTab(tabs[nextIdx].id, { focusTab: true });
    });
    const panel = document.getElementById(tab.dataset.tabPanel);
    panel?.addEventListener("beforematch", () => activateConsumerTab(tab.id));
  });
})();

function renderPickupHubChoices(hubs, selectedPoint, showBox) {
  const box = document.getElementById("cust-pickup-hub-box");
  const mount = document.getElementById("cust-pickup-hubs-list");
  if (!box || !mount) return;
  box.hidden = !showBox;
  if (!hubs.length) {
    mount.innerHTML = "";
    return;
  }
  mount.innerHTML = hubs
    .map((h, i) => {
      const checked = selectedPoint ? selectedPoint === h.name : i === 0;
      return `
        <label class="hub-choice-item">
          <input type="radio" name="pickup_point" value="${esc(h.name)}" ${checked ? "checked" : ""}>
          <div>
            <strong>${esc(h.name)}</strong>
            <span class="muted-xs">${esc(h.distance)}</span>
          </div>
        </label>
      `;
    })
    .join("");
}

document.querySelectorAll('#cust-prefs-form input[name="drop_mode"]').forEach((radio) => {
  radio.addEventListener("change", () => {
    const show = radio.value === "hub_pickup" && radio.checked;
    const box = document.getElementById("cust-pickup-hub-box");
    if (box) box.hidden = !show;
    if (radio.value === "security_gate" && radio.checked) {
      const gate = document.getElementById("pref-leave-gate");
      if (gate) gate.checked = true;
    }
  });
});

document.getElementById("cust-btn-callback")?.addEventListener("click", async (e) => {
  if (!state.selectedId) return;
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    state.lastLocalMutationAt = Date.now();
    const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/callback`, {
      method: "POST",
      body: JSON.stringify({ reason: "Shopper requested callback from portal" }),
    });
    upsertOrderInState(res.order);
    showToast("Priority callback requested — hub specialist notified");
  } catch (err) {
    showToast(err.message);
  } finally {
    const o = state.selectedOrder;
    btn.disabled = Boolean(o?.opted_out || o?.status_key === "returned");
  }
});

document.querySelectorAll("#cust-star-row .star-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#cust-star-row .star-btn").forEach((b) => {
      const on = b === btn;
      b.classList.toggle("is-selected", on);
      b.setAttribute("aria-pressed", String(on));
    });
  });
});

document.querySelectorAll(".fb-tag-pill").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".fb-tag-pill").forEach((b) => {
      const on = b === btn;
      b.classList.toggle("is-selected", on);
      b.setAttribute("aria-pressed", String(on));
    });
  });
});

document.getElementById("cust-feedback-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  const btn = document.getElementById("cust-btn-submit-fb");
  const prevTxt = btn?.textContent || "Submit Rating";
  const stars = Number(document.querySelector("#cust-star-row .star-btn.is-selected")?.dataset.stars || 5);
  const tag = document.querySelector(".fb-tag-pill.is-selected")?.dataset.fbTag || "";
  const comment = document.getElementById("cust-fb-comment")?.value.trim() || "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Submitting…";
  }
  try {
    state.lastLocalMutationAt = Date.now();
    const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/feedback`, {
      method: "POST",
      body: JSON.stringify({ rating: stars, tag, comment }),
    });
    upsertOrderInState(res.order);
    showToast(`Thank you for your ${stars}★ rating!`);
  } catch (err) {
    showToast(err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevTxt;
    }
  }
});

document.getElementById("cust-prefs-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  const btn = document.getElementById("cust-btn-save-prefs");
  const prevTxt = btn?.textContent || "Save Instructions";
  const dropMode = document.querySelector('#cust-prefs-form input[name="drop_mode"]:checked')?.value || "doorstep";
  const pickupPoint = document.querySelector('#cust-pickup-hubs-list input[name="pickup_point"]:checked')?.value || "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Saving…";
  }
  try {
    state.lastLocalMutationAt = Date.now();
    const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/preferences`, {
      method: "POST",
      body: JSON.stringify({
        leave_at_gate: Boolean(document.getElementById("pref-leave-gate")?.checked),
        call_before_arrival: Boolean(document.getElementById("pref-call-first")?.checked),
        no_doorbell: Boolean(document.getElementById("pref-no-bell")?.checked),
        safe_drop_otp: Boolean(document.getElementById("pref-safe-otp")?.checked),
        drop_mode: dropMode,
        pickup_point: pickupPoint,
        alternate_contact: document.getElementById("cust-pref-alt")?.value.trim() || "",
        delivery_note: document.getElementById("cust-pref-note")?.value.trim() || "",
      }),
    });
    upsertOrderInState(res.order);
    showToast("Saved rider & doorstep delivery instructions");
  } catch (err) {
    showToast(err.message);
  } finally {
    if (btn) {
      btn.textContent = prevTxt;
      const o = state.selectedOrder;
      btn.disabled = Boolean(o?.opted_out || o?.status_key === "returned");
    }
  }
});

document.getElementById("cust-btn-print-receipt")?.addEventListener("click", () => {
  window.print();
});

// ---------- ACCOUNT DELETION ----------

const custDelAccDialog = document.getElementById("cust-delete-account-dialog");
document.getElementById("cust-btn-delete-account")?.addEventListener("click", () => {
  const pwInput = document.getElementById("cust-del-pw");
  const errEl = document.getElementById("cust-del-acc-err");
  if (pwInput) pwInput.value = "";
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = "";
  }
  custDelAccDialog?.showModal();
});

document.getElementById("cust-delete-account-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("cust-btn-confirm-delete-account");
  const errEl = document.getElementById("cust-del-acc-err");
  const pwVal = document.getElementById("cust-del-pw")?.value || "";
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = "";
  }
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Deleting…";
  }
  try {
    await apiFetch("/api/auth/account", {
      method: "DELETE",
      body: JSON.stringify(pwVal ? { password: pwVal } : {}),
    });
    custDelAccDialog?.close("deleted");
    exitCustomerPortal();
    showToast("Your account has been permanently deleted.");
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    } else {
      showToast(err.message);
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Delete Account";
    }
  }
});

// ---------- REAL-TIME SSE UPDATES (SHARED ACROSS TABS) ----------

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
  if (state.realtimeSource) return;
  const pill = document.getElementById("cust-rt-pill");
  state.realtimeSource = createSharedRealtimeClient({
    onConnected: () => pill?.classList.add("is-live"),
    onDisconnected: () => pill?.classList.remove("is-live"),
    onUpdate: () => {
      if (Date.now() - state.lastLocalMutationAt < 350) return;
      if (state.realtimeTimer) clearTimeout(state.realtimeTimer);
      state.realtimeTimer = setTimeout(async () => {
        try {
          await loadCustomerOrders({ allowDemoSeed: false });
        } catch {
          // Ignore transient reconnect error
        }
      }, 120);
    },
  });
}

(async function bootstrapCustomerPortal() {
  try {
    const session = await apiFetch("/api/auth/me");
    if (session.authenticated && session.user) {
      await enterCustomerPortal(session.user);
      switchCustomerSection("orders");
      loadCatalog().catch(() => {});
      return;
    }
  } catch (err) {
    console.warn("Customer session check failed:", err);
  }
  exitCustomerPortal();
})();
