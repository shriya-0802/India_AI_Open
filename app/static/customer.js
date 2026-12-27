import {
  apiFetch,
  attachImeSafeEnter,
  createSharedRealtimeClient,
  esc,
  formatTime,
  getInitials,
  initInteractiveValidation,
} from "/static/js/api.js?v=23";

const state = {
  user: null,
  customerPrefs: {
    preferred_language: "en",
    sms_alerts: true,
    call_before_delivery: true,
    leave_at_gate: false,
  },
  orders: [],
  addresses: [],
  wishlistIds: [],
  bag: [],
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
  workingDates: [],
  shopCategory: "all",
  shopBrand: "all",
  shopQuery: "",
  shopSort: "featured",
  shopDeal: "",
  checkoutProduct: null,
  quickViewProduct: null,
  quickViewQty: 1,
  uiLang: "en",
  pendingToasts: [],
};

const BAG_STORAGE_KEY = "dellivery_customer_bag_v1";

const PORTAL_COPY = {
  en: {
    brandSub: "Orders & Delivery Help",
    tabOrders: "My Orders",
    tabShop: "Shop Products",
    savedAddrBtn: "Saved Addresses",
    wishlistLabel: "Saved",
    langLabel: "Choose Language",
    bagLabel: "Bag",
    liveLabel: "Live",
    shopHintTitle: "Shop Directly From Brands",
    shopHintCopy: "Anything you order appears straight in My Orders, visible only to you.",
    emptyTitle: "No orders in your account yet",
    emptyBtn: "Browse Products",
    nextPrefix: "Next step:",
    tabSlot: "🕒 Time Slot & Instructions",
    tabBill: "🧾 Items & Payment Bill",
    tabHelp: "📍 History, Rate & Help",
    confirmBtn: "Confirm New Time",
    editAddrBtn: "Change Address",
    callbackBtn: "Call Me Back",
    reportBtn: "Report Problem",
    cancelBtn: "Cancel Order",
    reorderBtn: "Order Again",
    otpTitle: "Delivery OTP Code",
    otpHelp: "Give this 4-digit code to your rider only after your parcel is in your hands.",
    chatSub: "Reply in English, Hinglish, हिन्दी, or தமிழ்",
    qrConfirm: "✓ Yes, confirm",
    qrConfirmMsg: "Yes confirm please",
    qrs: [
      { label: "Tomorrow morning", msg: "Deliver tomorrow morning please" },
      { label: "Tomorrow evening", msg: "Deliver tomorrow evening between 5 PM and 9 PM" },
      { label: "Call at gate", msg: "Please call when outside my gate" },
    ],
  },
  hinglish: {
    brandSub: "Orders aur Delivery Madad",
    tabOrders: "Mere Orders",
    tabShop: "Shopping Karein",
    savedAddrBtn: "Saved Addresses",
    wishlistLabel: "Saved",
    langLabel: "Bhasha Chunein",
    bagLabel: "Bag",
    liveLabel: "Live",
    shopHintTitle: "Brands Se Direct Order Karein",
    shopHintCopy: "Aapka har order turant Mere Orders mein dikhega.",
    emptyTitle: "Abhi koi active order nahi hai",
    emptyBtn: "Products Dekhein",
    nextPrefix: "Agla step:",
    tabSlot: "🕒 Time Slot aur Instructions",
    tabBill: "🧾 Samaan aur Bill",
    tabHelp: "📍 Track History aur Help",
    confirmBtn: "Naya Time Confirm Karein",
    editAddrBtn: "Address Badlein",
    callbackBtn: "Call Request Karein",
    reportBtn: "Problem Batayein",
    cancelBtn: "Order Cancel Karein",
    reorderBtn: "Dobara Order Karein",
    otpTitle: "Delivery OTP Code",
    otpHelp: "Parcel haath mein milne ke baad hi rider ko yeh 4-digit code dein.",
    chatSub: "Hinglish, English, हिन्दी ya தமிழ் mein baat karein",
    qrConfirm: "✓ Haan sahi hai",
    qrConfirmMsg: "Haan sahi hai",
    qrs: [
      { label: "Kal subah bhejein", msg: "Kal subah deliver kar dena please" },
      { label: "Parso shaam", msg: "Parso shaam mein aa jao bhaiya" },
      { label: "Gate par call karein", msg: "Gate par aakar call kar lena" },
    ],
  },
  hi: {
    brandSub: "ऑर्डर और डिलीवरी सहायता",
    tabOrders: "मेरे ऑर्डर",
    tabShop: "शॉपिंग करें",
    savedAddrBtn: "सहेजे गए पते",
    wishlistLabel: "सहेजे गए",
    langLabel: "भाषा चुनें",
    bagLabel: "बैग",
    liveLabel: "लाइव",
    shopHintTitle: "सीधे ब्रांड से ऑर्डर करें",
    shopHintCopy: "आपका हर ऑर्डर सीधे मेरे ऑर्डर में दिखेगा।",
    emptyTitle: "अभी कोई सक्रिय ऑर्डर नहीं है",
    emptyBtn: "प्रोडक्ट्स देखें",
    nextPrefix: "अगला कदम:",
    tabSlot: "🕒 समय स्लॉट और निर्देश",
    tabBill: "🧾 सामान और बिल",
    tabHelp: "📍 इतिहास, रेटिंग और मदद",
    confirmBtn: "नया समय पक्का करें",
    editAddrBtn: "पता बदलें",
    callbackBtn: "कॉल वापस पाएं",
    reportBtn: "समस्या बताएं",
    cancelBtn: "ऑर्डर रद्द करें",
    reorderBtn: "फिर से ऑर्डर करें",
    otpTitle: "डिलीवरी OTP कोड",
    otpHelp: "पार्सल हाथ में मिलने के बाद ही राइडर को यह 4 अंकों का कोड बताएं।",
    chatSub: "हिन्दी, Hinglish, English या தமிழ் में लिखें",
    qrConfirm: "✓ हाँ सही है",
    qrConfirmMsg: "हाँ सही है",
    qrs: [
      { label: "कल सुबह भेजें", msg: "कल सुबह डिलीवर करें" },
      { label: "कल शाम 5-9 बजे", msg: "कल शाम 5 से 9 बजे के बीच भेजें" },
      { label: "गेट पर कॉल करें", msg: "गेट पर आकर कॉल करें" },
    ],
  },
  ta: {
    brandSub: "ஆர்டர்கள் & டெலிவரி உதவி",
    tabOrders: "என் ஆர்டர்கள்",
    tabShop: "பொருட்கள் வாங்க",
    savedAddrBtn: "சேமித்த முகவரிகள்",
    wishlistLabel: "சேமித்தவை",
    langLabel: "மொழியைத் தேர்ந்தெடுக்கவும்",
    bagLabel: "பை",
    liveLabel: "நேரலை",
    shopHintTitle: "பிராண்டுகளிடம் நேரடியாக வாங்க",
    shopHintCopy: "நீங்கள் ஆர்டர் செய்யும் அனைத்தும் என் ஆர்டர்கள் பகுதியில் தெரியும்.",
    emptyTitle: "செயலில் ஆர்டர்கள் எதுவும் இல்லை",
    emptyBtn: "பொருட்களைப் பார்க்க",
    nextPrefix: "அடுத்த படி:",
    tabSlot: "🕒 நேரம் & குறிப்புகள்",
    tabBill: "🧾 பொருட்கள் & பில்",
    tabHelp: "📍 நிலை & உதவி",
    confirmBtn: "புதிய நேரத்தை உறுதி செய்க",
    editAddrBtn: "முகவரி மாற்று",
    callbackBtn: "அழைப்பு கோருங்கள்",
    reportBtn: "புகார் தெரிவிக்க",
    cancelBtn: "ஆர்டர் ரத்து செய்",
    reorderBtn: "மீண்டும் ஆர்டர் செய்",
    otpTitle: "டெலிவரி OTP குறியீடு",
    otpHelp: "பார்சலைப் பெற்ற பிறகே இந்த 4 இலக்க குறியீட்டை ரைடரிடம் சொல்லுங்கள்.",
    chatSub: "தமிழ், English, Hinglish அல்லது हिन्दी-யில் பேசுங்கள்",
    qrConfirm: "✓ ஆம் சரி",
    qrConfirmMsg: "ஆம் சரி",
    qrs: [
      { label: "நாளை காலை", msg: "நாளை காலை டெலிவரி செய்யுங்கள்" },
      { label: "நாளை மாலை", msg: "நாளை மாலை 5 முதல் 9 மணிக்குள் அனுப்புங்கள்" },
      { label: "கேட்டில் கால் செய்யுங்கள்", msg: "வெளியே வந்ததும் கால் செய்யுங்கள்" },
    ],
  },
};

function applyPortalLanguage(langCode) {
  const code = PORTAL_COPY[langCode] ? langCode : "en";
  state.uiLang = code;
  const t = PORTAL_COPY[code];
  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };
  setTxt("ui-brand-sub", t.brandSub);
  setTxt("nav-cust-orders", t.tabOrders);
  setTxt("nav-cust-shop", t.tabShop);
  setTxt("ui-saved-addr-btn", t.savedAddrBtn);
  setTxt("ui-wishlist-btn-label", t.wishlistLabel || "Saved");
  setTxt("ui-lang-label", t.langLabel);
  setTxt("ui-bag-btn-label", t.bagLabel);
  setTxt("ui-live-label", t.liveLabel);
  setTxt("ui-shop-hint-title", t.shopHintTitle);
  setTxt("ui-shop-hint-copy", t.shopHintCopy);
  setTxt("ui-empty-title", t.emptyTitle);
  setTxt("cust-empty-browse-btn", t.emptyBtn);
  setTxt("ui-next-step-prefix", t.nextPrefix);
  setTxt("tab-btn-slots", t.tabSlot);
  setTxt("tab-btn-bill", t.tabBill);
  setTxt("tab-btn-help", t.tabHelp);
  setTxt("cust-btn-reschedule", t.confirmBtn);
  setTxt("cust-btn-edit-addr", t.editAddrBtn);
  setTxt("cust-btn-open-issue", t.reportBtn);
  setTxt("cust-btn-open-cancel", t.cancelBtn);
  setTxt("cust-btn-reorder", t.reorderBtn);
  setTxt("ui-otp-title", t.otpTitle);
  setTxt("ui-otp-help", t.otpHelp);
  setTxt("ui-chat-sub", t.chatSub);
  const cb = document.getElementById("cust-btn-callback");
  if (cb && !state.selectedOrder?.callback_requested) cb.textContent = t.callbackBtn;
  const qrConf = document.getElementById("cust-qr-confirm");
  if (qrConf) {
    qrConf.textContent = t.qrConfirm;
    qrConf.dataset.msg = t.qrConfirmMsg;
  }
  ["cust-qr-1", "cust-qr-2", "cust-qr-3"].forEach((id, idx) => {
    const el = document.getElementById(id);
    if (el && t.qrs[idx]) {
      el.textContent = t.qrs[idx].label;
      el.dataset.msg = t.qrs[idx].msg;
    }
  });
  document.querySelectorAll("#cust-lang-bar [data-cust-lang]").forEach((btn) => {
    const on = btn.dataset.custLang === code;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", String(on));
  });
}

// Progressive enhancement polyfill for Popover API (Modern Web Guidance)
if (!Object.hasOwn(HTMLElement.prototype, "popover")) {
  import("https://unpkg.com/@oddbird/popover-polyfill@latest/dist/popover.min.js").catch(() => {});
}

function hasOpenModalDialog() {
  return Boolean(document.querySelector("dialog[open]"));
}

function openToastContainer(region) {
  if (!region) return;
  region.classList.add("is-visible");
  if (typeof region.showPopover === "function" && !region.matches(":popover-open")) {
    try {
      region.showPopover();
    } catch {
      // Fallback relies on .is-visible class
    }
  }
}

function closeToastContainerIfEmpty(region) {
  if (!region || region.children.length > 0) return;
  region.classList.remove("is-visible");
  if (typeof region.hidePopover === "function") {
    try {
      region.hidePopover();
    } catch {
      // Ignore if already hidden
    }
  }
}

function announceNotificationText(text) {
  if (typeof document.ariaNotify === "function") {
    try {
      document.ariaNotify(text);
      return;
    } catch {
      // Fall back to live region
    }
  }
  const announcer = document.getElementById("cust-live-announcer");
  if (announcer) {
    announcer.textContent = "";
    requestAnimationFrame(() => {
      announcer.textContent = text;
    });
  }
}

function dismissToastElement(item, { restoreFocus = false, triggerEl = null } = {}) {
  if (!item || !item.isConnected) return;
  const region = item.parentElement;
  const wasFocused = item.contains(document.activeElement);
  const nextSibling = item.nextElementSibling || item.previousElementSibling;
  item.remove();
  closeToastContainerIfEmpty(region);
  if (restoreFocus && wasFocused) {
    const nextBtn = nextSibling?.querySelector(".toast-close-btn");
    if (nextBtn) {
      nextBtn.focus();
    } else if (triggerEl && typeof triggerEl.focus === "function" && document.contains(triggerEl)) {
      triggerEl.focus();
    }
  }
}

function showToast(text, { allowDuringModal = false } = {}) {
  const cleanText = String(text || "").trim();
  if (!cleanText) return;
  announceNotificationText(cleanText);
  if (!allowDuringModal && hasOpenModalDialog()) {
    return;
  }
  const region = document.getElementById("cust-toast-region");
  if (!region) return;
  while (region.children.length >= 2) {
    region.firstElementChild?.remove();
  }
  const priorFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const item = document.createElement("div");
  item.className = "toast-item";

  const span = document.createElement("span");
  span.className = "toast-item-text";
  span.textContent = cleanText;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "toast-close-btn";
  closeBtn.setAttribute("aria-label", "Close notification");
  closeBtn.textContent = "✕";

  item.append(span, closeBtn);
  region.appendChild(item);
  openToastContainer(region);

  let timerId = null;
  const scheduleDismiss = () => {
    clearTimeout(timerId);
    timerId = setTimeout(() => {
      if (item.matches(":focus-within") || item.matches(":hover")) {
        scheduleDismiss();
        return;
      }
      dismissToastElement(item);
    }, 3400);
  };
  closeBtn.addEventListener("click", () => {
    clearTimeout(timerId);
    dismissToastElement(item, { restoreFocus: true, triggerEl: priorFocus });
  });
  item.addEventListener("mouseenter", () => clearTimeout(timerId));
  item.addEventListener("mouseleave", scheduleDismiss);
  item.addEventListener("focusin", () => clearTimeout(timerId));
  item.addEventListener("focusout", scheduleDismiss);
  scheduleDismiss();
}

function clearVisibleToasts() {
  const region = document.getElementById("cust-toast-region");
  if (!region) return;
  region.replaceChildren();
  closeToastContainerIfEmpty(region);
}

const _dialogOpenObs = new MutationObserver(() => {
  if (hasOpenModalDialog()) clearVisibleToasts();
});
document.querySelectorAll("dialog").forEach((dlg) => {
  _dialogOpenObs.observe(dlg, { attributes: true, attributeFilter: ["open"] });
});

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

// Interactive Shopper Language Teaser & Motion Control
const SHOPPER_AUTH_LANGS = {
  hinglish: {
    msg: '"Hi Ananya! Aapka Mamaearth parcel kal subah 10 AM bhej dein?"',
    ack: '✓ "Haan kal morning lock kar do" · Saved',
  },
  en: {
    msg: '"Hello Ananya! Would tomorrow 9 AM–1 PM suit for your parcel?"',
    ack: '✓ "Morning works great!" · Slot saved',
  },
  hi: {
    msg: '"नमस्ते अनन्या! क्या आपका पार्सल कल सुबह 9–1 बजे भेज दें?"',
    ack: '✓ "जी हाँ, सुबह भेज दीजिए" · समय तय',
  },
  ta: {
    msg: '"வணக்கம் அனன்யா! உங்கள் பார்சலை நாளை காலை 9–1 மணிக்கு அனுப்பலாமா?"',
    ack: '✓ "ஆம், காலை நேரம் சரி" · சேமிக்கப்பட்டது',
  },
};

document.querySelectorAll("#cust-lang-preview-pills .cust-lang-pill").forEach((pill) => {
  pill.addEventListener("click", () => {
    const langKey = pill.dataset.lang || "hinglish";
    const copy = SHOPPER_AUTH_LANGS[langKey] || SHOPPER_AUTH_LANGS.hinglish;
    document.querySelectorAll("#cust-lang-preview-pills .cust-lang-pill").forEach((p) => {
      const selected = p === pill;
      p.classList.toggle("active", selected);
      p.setAttribute("aria-selected", selected ? "true" : "false");
    });
    const msgEl = document.getElementById("cust-preview-msg");
    const ackEl = document.getElementById("cust-preview-ack");
    if (msgEl) msgEl.textContent = copy.msg;
    if (ackEl) ackEl.textContent = copy.ack;
  });
});

const custMotionToggle = document.getElementById("cust-motion-toggle");
const custAuthScreen = document.getElementById("cust-auth-screen");
if (custMotionToggle && custAuthScreen) {
  custMotionToggle.addEventListener("click", () => {
    const paused = custAuthScreen.classList.toggle("motion-paused");
    custMotionToggle.textContent = paused ? "Play motion" : "Pause motion";
  });
}

initInteractiveValidation(custAuthScreen, "cust-live-announcer");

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
  restoreBagFromStorage();
  updateBagUI();
  updateWishlistUI();
  applyPortalLanguage(state.uiLang || "en");

  connectRealtimeStream();
  await Promise.all([
    loadCustomerOrders({ allowDemoSeed: true }),
    loadSavedAddresses(),
    loadWishlist(),
    loadCustomerProfile(),
  ]);
}

function exitCustomerPortal() {
  disconnectRealtimeStream();
  state.user = null;
  state.customerPrefs = {
    preferred_language: "en",
    sms_alerts: true,
    call_before_delivery: true,
    leave_at_gate: false,
  };
  state.orders = [];
  state.addresses = [];
  state.wishlistIds = [];
  state.bag = [];
  state.catalog = [];
  state.selectedId = null;
  state.selectedOrder = null;
  state.shopBrand = "all";
  state.shopCategory = "all";
  state.shopDeal = "";
  state.shopQuery = "";
  state.uiLang = "en";
  state.pendingToasts = [];
  updateBagUI();
  updateWishlistUI();
  renderSavedAddressesUI();
  applyPortalLanguage("en");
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
    const defAddr = state.addresses.find((a) => a.is_default) || state.addresses[0];
    document.getElementById("hdr-addr-text").textContent = defAddr
      ? `${defAddr.label}: ${defAddr.address_line1}`
      : "Enter Tracking # to track";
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
      ? `CONFIRMED · VISIT #${order.attempt_no || 1}`
      : order.status_key === "returned"
        ? `CANCELLED · RETURNING TO STORE`
        : order.status_key === "unsubscribed"
          ? `ALERTS PAUSED`
          : `DELIVERY #${order.attempt_no || 1} MISSED · CHOOSE NEXT STEP`;
  const awbCodeEl = document.getElementById("det-awb-code");
  if (awbCodeEl) awbCodeEl.textContent = order.awb;

  const headingEl = document.getElementById("cust-order-heading");
  const copyEl = document.getElementById("cust-issue-copy");
  if (order.status_key === "scheduled") {
    headingEl.textContent = order.scheduled_summary || "Delivery confirmed!";
    copyEl.textContent = order.is_paid
      ? "Already paid online — ₹0 cash needed when your parcel reaches you."
      : `Delivery booked for Tracking #${order.awb}.`;
  } else if (order.status_key === "returned") {
    headingEl.textContent = "Order cancelled & heading back";
    copyEl.textContent = "Our rider won't attempt delivery again unless you tap Resume.";
  } else if (order.status_key === "unsubscribed") {
    headingEl.textContent = "Order notifications are paused";
    copyEl.textContent = "Tap Resume above whenever you want delivery updates or to pick a slot.";
  } else {
    headingEl.textContent = "Choose when we should deliver next";
    copyEl.textContent = order.issue_summary;
  }
  document.getElementById("det-status-pill").textContent = order.status_label;
  const plainNextEl = document.getElementById("det-plain-next-step");
  if (plainNextEl) plainNextEl.textContent = order.plain_next_step || "";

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

  // Delivery Address, Deliverable Location Route, Items, Rider Preferences & Bill
  document.getElementById("det-addr-line").textContent = order.address_display;
  const loc = order.location_info || {};
  const locCard = document.getElementById("cust-location-card");
  if (locCard) {
    const zoneEl = document.getElementById("det-loc-zone");
    const srvEl = document.getElementById("det-loc-service");
    const etaEl = document.getElementById("det-loc-eta");
    const coordsEl = document.getElementById("det-loc-coords");
    const mapsEl = document.getElementById("cust-btn-maps-link");
    const hubEl = document.getElementById("det-loc-hub");
    const stageEl = document.getElementById("det-loc-stage");
    const progEl = document.getElementById("det-loc-progress");
    const pinDotEl = document.getElementById("det-loc-pin-dot");
    const dropEl = document.getElementById("det-loc-drop-spot");
    const lmEl = document.getElementById("det-loc-landmark");
    const lmInp = document.getElementById("cust-loc-landmark-input");

    if (zoneEl) zoneEl.textContent = loc.zone_label || `${order.city || "Metro"} · PIN ${order.pincode || "—"}`;
    if (srvEl) {
      srvEl.textContent = loc.serviceability_label || "Express Zone Active";
      srvEl.classList.toggle("is-warn", loc.serviceable === false);
    }
    if (etaEl) etaEl.textContent = `~${loc.distance_km ?? 3.2} km · ${loc.eta_minutes ?? 18} mins`;
    if (coordsEl && loc.dest_coords) {
      coordsEl.textContent = `${loc.dest_coords.lat}°, ${loc.dest_coords.lng}°`;
    }
    if (mapsEl && loc.maps_url) mapsEl.href = loc.maps_url;
    if (hubEl) hubEl.textContent = loc.dispatch_hub || order.hub_label || "Express Hub";
    if (stageEl) stageEl.textContent = loc.current_stage_location || "Staged at dispatch hub";
    const pct = Math.max(10, Math.min(95, Number(loc.route_progress_pct || 36)));
    if (progEl) progEl.style.inlineSize = `${pct}%`;
    if (pinDotEl) pinDotEl.style.insetInlineStart = `${pct}%`;
    if (dropEl) dropEl.textContent = loc.drop_spot || "Customer Doorstep";
    if (lmEl) lmEl.textContent = loc.landmark ? `Near ${loc.landmark}` : (order.address_line1 || "Confirm landmark below");
    if (lmInp && document.activeElement !== lmInp) lmInp.value = loc.landmark || "";

    const curSpot = loc.drop_spot || "Customer Doorstep";
    document.querySelectorAll("#cust-loc-pin-form .loc-spot-chip").forEach((chip) => {
      const matched = curSpot.toLowerCase() === (chip.dataset.dropSpot || "").toLowerCase();
      chip.classList.toggle("is-selected", matched);
      chip.disabled = isPausedOrReturned;
    });
    const savePinBtn = document.getElementById("cust-btn-save-loc-pin");
    if (savePinBtn) savePinBtn.disabled = isPausedOrReturned;
  }

  const cbBtn = document.getElementById("cust-btn-callback");
  if (cbBtn) {
    cbBtn.textContent = order.callback_requested ? "Callback Requested ✓" : "Request Callback";
    cbBtn.disabled = isPausedOrReturned;
  }

  const itemsListEl = document.getElementById("cust-items-list");
  if (itemsListEl) {
    const items = order.items || [{ name: order.item_title, qty: 1 }];
    itemsListEl.innerHTML = items
      .map((it) => {
        const thumb = it.image_url
          ? `<img src="${esc(it.image_url)}" alt="" class="item-thumb-mini" width="46" height="36" loading="lazy">`
          : "";
        const priceNote = it.unit_price_inr ? ` · ₹${Math.round(it.unit_price_inr)}` : "";
        return `
        <li class="item-row">
          <div class="item-row-left">
            ${thumb}
            <div>
              <strong>${esc(it.name || order.item_title)}</strong>
              <span class="muted-xs">${esc(order.brand)} · Tracking #${esc(order.awb)}${esc(priceNote)}</span>
            </div>
          </div>
          <span class="item-qty-chip mono-num">Qty ${Number(it.qty || 1)}</span>
        </li>
      `;
      })
      .join("");
  }

  const toggleAlertsBtn = document.getElementById("cust-btn-toggle-alerts");
  if (toggleAlertsBtn) {
    toggleAlertsBtn.textContent = order.opted_out ? "Turn Alerts On" : "Pause Alerts";
    toggleAlertsBtn.disabled = order.status_key === "returned";
  }

  const issuesBox = document.getElementById("cust-issues-box");
  const issuesList = document.getElementById("cust-issues-list");
  const reports = order.issue_reports || [];
  if (issuesBox && issuesList) {
    issuesBox.hidden = reports.length === 0;
    issuesList.innerHTML = reports
      .map(
        (rep) => `
      <li class="issue-ticket-row">
        <div>
          <strong>${esc(rep.issue_label)} · <span class="mono-num">${esc(rep.id)}</span></strong>
          <span class="muted-xs">${esc(rep.note || "")}</span>
        </div>
        <span class="slot-badge">${esc(rep.status_label || "Open")}</span>
      </li>
    `
      )
      .join("");
  }

  const reportBtn = document.getElementById("cust-btn-open-issue");
  if (reportBtn) reportBtn.disabled = Boolean(order.opted_out);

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

  applyPortalLanguage(order.language || "en");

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
  if (confirmQr) confirmQr.hidden = order.status_key !== "confirming";

  // Live Chat Messages
  document.getElementById("cust-chat-title").textContent = `${order.brand} Delivery Help`;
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
    showTrackErr("Enter a valid Tracking # (e.g. DLV884120).");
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
  document.getElementById("upi-dialog-sub").textContent = `Tracking #${o.awb} · Instant payment confirmation with ₹0 cash at door.`;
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

document.getElementById("cust-btn-copy-loc")?.addEventListener("click", async () => {
  const o = state.selectedOrder;
  if (!o) return;
  const loc = o.location_info || {};
  const txt = `${o.awb} Drop Spot: ${loc.drop_spot || "Doorstep"} · ${o.address_display}${loc.landmark ? ` (Near ${loc.landmark})` : ""} · Hub: ${loc.dispatch_hub || o.hub_label || "Express Hub"}`;
  try {
    await navigator.clipboard.writeText(txt);
    showToast("Copied deliverable location & hub info");
  } catch {
    showToast(o.address_display || "Location copied");
  }
});

async function saveDeliverableLocationPin(spot, landmark) {
  if (!state.selectedId) return;
  const cleanSpot = (spot || "").trim() || "Customer Doorstep";
  const cleanLm = (landmark || "").trim();
  const data = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/location-pin`, {
    method: "POST",
    body: JSON.stringify({ drop_spot: cleanSpot, landmark: cleanLm }),
  });
  state.lastLocalMutationAt = Date.now();
  upsertOrderInState(data.order);
  showToast(`Deliverable location pinned: ${cleanSpot}`);
}

document.querySelectorAll("#cust-loc-pin-form .loc-spot-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    const spot = chip.dataset.dropSpot || "Customer Doorstep";
    document.querySelectorAll("#cust-loc-pin-form .loc-spot-chip").forEach((c) => c.classList.toggle("is-selected", c === chip));
    const dropEl = document.getElementById("det-loc-drop-spot");
    if (dropEl) dropEl.textContent = spot;
    const lm = document.getElementById("cust-loc-landmark-input")?.value || "";
    saveDeliverableLocationPin(spot, lm).catch((err) => showToast(err.message));
  });
});

document.getElementById("cust-loc-pin-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  const btn = document.getElementById("cust-btn-save-loc-pin");
  const lm = document.getElementById("cust-loc-landmark-input")?.value.trim() || "";
  const activeChip = document.querySelector("#cust-loc-pin-form .loc-spot-chip.is-selected");
  const spot = activeChip?.dataset.dropSpot || state.selectedOrder?.location_info?.drop_spot || "Customer Doorstep";
  if (btn) btn.disabled = true;
  try {
    await saveDeliverableLocationPin(spot, lm);
  } catch (err) {
    showToast(err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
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
  if (!o) {
    openSavedAddressesDialog();
    return;
  }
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
  renderQuickSavedAddressPills("addr-saved-quick", ({ address_line1, landmark, pincode }) => {
    addrLineEl.value = address_line1 || "";
    const lm = document.getElementById("cust-addr-landmark");
    if (lm) lm.value = landmark || "";
    addrPinEl.value = pincode || "";
    checkPincodeCoverage(pincode);
  });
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
    if (document.getElementById("cust-addr-save-book")?.checked) {
      await apiFetch("/api/customer/addresses", {
        method: "POST",
        body: JSON.stringify({ label: "Home", address_line1: line1, landmark, pincode: pin, make_default: true }),
      }).catch(() => {});
      await loadSavedAddresses();
    }
    addrDialog.close();
    upsertOrderInState(res.order);
    showToast(`Delivery address updated for PIN ${pin}`);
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

function getBagCount() {
  return (state.bag || []).reduce((sum, item) => sum + Number(item.quantity || 0), 0);
}

function getBagItemQty(productId) {
  const found = (state.bag || []).find((i) => i.product_id === productId);
  return found ? Number(found.quantity || 0) : 0;
}

function persistBagToStorage() {
  try {
    localStorage.setItem(BAG_STORAGE_KEY, JSON.stringify(state.bag || []));
  } catch {
    // Ignore storage quota / privacy mode
  }
}

function restoreBagFromStorage() {
  try {
    const raw = JSON.parse(localStorage.getItem(BAG_STORAGE_KEY) || "[]");
    if (Array.isArray(raw)) {
      state.bag = raw
        .filter((x) => x && typeof x.product_id === "string" && Number(x.quantity) > 0)
        .map((x) => ({ product_id: x.product_id, quantity: Math.min(5, Math.max(1, Number(x.quantity))) }));
    }
  } catch {
    state.bag = [];
  }
}

function withBagTransition(fn) {
  if (
    typeof document.startViewTransition === "function" &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    document.startViewTransition(() => fn());
  } else {
    fn();
  }
}

function buildBagCardControlHtml(prod) {
  const inBagQty = getBagItemQty(prod.id);
  if (inBagQty > 0) {
    return `<span class="prod-qty-mini">
      <button type="button" class="prod-qty-step" data-bag-dec="${esc(prod.id)}" aria-label="Remove one ${esc(prod.name)}">−</button>
      <span class="prod-qty-num mono-num">${inBagQty}</span>
      <button type="button" class="prod-qty-step" data-bag-inc="${esc(prod.id)}" aria-label="Add one more ${esc(prod.name)}">+</button>
    </span>`;
  }
  return `<button type="button" class="prod-add-bag-btn" data-bag-add="${esc(prod.id)}">+ Add</button>`;
}

function syncCatalogCardBagControls(productId) {
  const prod = (state.catalog || []).find((p) => p.id === productId);
  const slot = document.querySelector(`.prod-bag-slot[data-bag-slot="${CSS.escape(productId)}"]`);
  if (!prod || !slot) return;
  slot.innerHTML = buildBagCardControlHtml(prod);
  slot.querySelector("[data-bag-add]")?.addEventListener("click", () => setBagItemQty(productId, 1, { isDelta: true }));
  slot.querySelector("[data-bag-inc]")?.addEventListener("click", () => setBagItemQty(productId, 1, { isDelta: true }));
  slot.querySelector("[data-bag-dec]")?.addEventListener("click", () => setBagItemQty(productId, -1, { isDelta: true }));
}

function setBagItemQty(productId, deltaOrAbs, { isDelta = false, announce = true } = {}) {
  const prod = (state.catalog || []).find((p) => p.id === productId);
  const idx = (state.bag || []).findIndex((i) => i.product_id === productId);
  const prevQty = idx >= 0 ? Number(state.bag[idx].quantity || 0) : 0;
  if (!prod && isDelta && deltaOrAbs > 0) return;

  if (isDelta && deltaOrAbs > 0 && prevQty >= 5) {
    if (announce && prod) showToast(`Max 5 units per item (${prod.name})`);
    return;
  }

  const nextQty = Math.min(5, Math.max(0, isDelta ? prevQty + deltaOrAbs : Number(deltaOrAbs || 0)));
  if (nextQty === prevQty) return;

  // Always mutate state & storage synchronously so rapid clicks & toast copy stay exact
  if (nextQty <= 0) {
    if (idx >= 0) state.bag.splice(idx, 1);
  } else if (idx >= 0) {
    state.bag[idx].quantity = nextQty;
  } else {
    state.bag.push({ product_id: productId, quantity: nextQty });
  }
  persistBagToStorage();
  updateBagUI();
  syncCatalogCardBagControls(productId);

  if (bagDrawer?.open) {
    withBagTransition(() => renderBagDrawerContents());
  } else {
    renderBagDrawerContents();
  }

  if (announce && prod) {
    if (prevQty === 0 && nextQty > 0) {
      showToast(`Added ${prod.name} to Bag`);
    } else if (nextQty <= 0) {
      showToast(`Removed ${prod.name} from Bag`);
    } else {
      showToast(`Updated ${prod.name} (${nextQty} in Bag)`);
    }
  }
}

function updateBagUI() {
  const count = getBagCount();
  const badge = document.getElementById("bag-count-badge");
  const hdrBtn = document.getElementById("hdr-btn-bag");
  if (badge) badge.textContent = String(count);
  if (hdrBtn) hdrBtn.classList.toggle("has-items", count > 0);
}

function renderCatalogBrands() {
  const sel = document.getElementById("shop-brand-select");
  if (!sel) return;
  const brands = [...new Set((state.catalog || []).map((p) => p.brand).filter(Boolean))];
  sel.innerHTML = [
    `<option value="all">All Brands (${brands.length})</option>`,
    ...brands.map((b) => `<option value="${esc(b)}">${esc(b)}</option>`),
  ].join("");
  sel.value = brands.includes(state.shopBrand) ? state.shopBrand : "all";
}

function populateWorkingDateSelect(selectId) {
  const sel = document.getElementById(selectId);
  if (!sel) return;
  const dates = state.workingDates || [];
  if (!dates.length) {
    sel.innerHTML = `<option value="">Next working day</option>`;
    return;
  }
  sel.innerHTML = dates
    .map((d, i) => `<option value="${esc(d.date)}">${i === 0 ? `Tomorrow · ${esc(d.label)}` : esc(d.label)}</option>`)
    .join("");
}

function renderCatalogGrid() {
  const grid = document.getElementById("shop-products-grid");
  const emptyNote = document.getElementById("shop-empty-note");
  if (!grid) return;
  const q = (state.shopQuery || "").trim().toLowerCase();
  const wishSet = new Set(state.wishlistIds || []);
  let filtered = (state.catalog || []).filter((p) => {
    if (state.shopCategory !== "all" && p.category !== state.shopCategory) return false;
    if (state.shopBrand !== "all" && p.brand !== state.shopBrand) return false;
    if (state.shopDeal === "under600" && Number(p.price_inr || 0) > 600) return false;
    if (state.shopDeal === "discount40" && Number(p.discount_pct || 0) < 40) return false;
    if (state.shopDeal === "wishlist" && !wishSet.has(p.id)) return false;
    if (q) {
      const hay = `${p.name} ${p.brand} ${p.category} ${p.description}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (state.shopSort === "price_asc") {
    filtered = [...filtered].sort((a, b) => Number(a.price_inr) - Number(b.price_inr));
  } else if (state.shopSort === "price_desc") {
    filtered = [...filtered].sort((a, b) => Number(b.price_inr) - Number(a.price_inr));
  } else if (state.shopSort === "rating") {
    filtered = [...filtered].sort((a, b) => Number(b.rating) - Number(a.rating));
  } else if (state.shopSort === "discount") {
    filtered = [...filtered].sort((a, b) => Number(b.discount_pct || 0) - Number(a.discount_pct || 0));
  }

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
      const imgBg = esc(p.image_bg || "#ffffff");
      const isSaved = wishSet.has(p.id);
      return `
        <li class="product-card" data-prod-card="${esc(p.id)}">
          <div class="prod-art-box" style="background:${imgBg}">
            <button type="button" class="prod-art-trigger" data-prod-view="${esc(p.id)}" aria-label="View details for ${esc(p.name)}">
              <img src="${imgSrc}" alt="${esc(p.name)}" class="prod-studio-img" width="280" height="210" loading="lazy" decoding="async">
            </button>
            ${p.badge ? `<span class="prod-badge">${esc(p.badge)}</span>` : ""}
            <button type="button" class="prod-wish-btn${isSaved ? " is-saved" : ""}" data-wish-toggle="${esc(p.id)}" aria-pressed="${isSaved}" aria-label="${isSaved ? "Remove" : "Save"} ${esc(p.name)} from wishlist">${isSaved ? "♥" : "♡"}</button>
          </div>
          <div class="prod-body">
            <div class="prod-brand-line">
              ${brandEmblemMark(p.brand, p.brand_color)}
              <span>${esc(p.brand)}</span>
              <span class="prod-rating mono-num">${esc(p.rating)} ★</span>
            </div>
            <h3 class="prod-title">
              <button type="button" class="prod-title-btn" data-prod-view="${esc(p.id)}">${esc(p.name)}</button>
            </h3>
            <p class="prod-desc">${esc(p.description || p.tagline || "")}</p>
            <div class="prod-tags">${tags}</div>
            <div class="prod-price-row">
              <div>
                <strong class="prod-price mono-num">₹${Math.round(price)}</strong>
                ${mrp > price ? `<span class="prod-mrp mono-num">₹${Math.round(mrp)}</span>` : ""}
                ${savePct > 0 ? `<span class="prod-save">${savePct}% OFF</span>` : ""}
              </div>
              <div class="prod-actions-col">
                <span class="prod-bag-slot" data-bag-slot="${esc(p.id)}">${buildBagCardControlHtml(p)}</span>
                <button type="button" class="btn btn-primary btn-sm prod-order-btn" data-prod-id="${esc(p.id)}">Buy Now</button>
              </div>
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
  grid.querySelectorAll("[data-bag-add]").forEach((btn) => {
    btn.addEventListener("click", () => setBagItemQty(btn.dataset.bagAdd, 1, { isDelta: true }));
  });
  grid.querySelectorAll("[data-bag-inc]").forEach((btn) => {
    btn.addEventListener("click", () => setBagItemQty(btn.dataset.bagInc, 1, { isDelta: true }));
  });
  grid.querySelectorAll("[data-bag-dec]").forEach((btn) => {
    btn.addEventListener("click", () => setBagItemQty(btn.dataset.bagDec, -1, { isDelta: true }));
  });
  grid.querySelectorAll("[data-wish-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => toggleWishlistProduct(btn.dataset.wishToggle));
  });
  grid.querySelectorAll("[data-prod-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const prod = (state.catalog || []).find((x) => x.id === btn.dataset.prodView);
      if (prod) openProductQuickView(prod);
    });
  });
}

async function loadCatalog() {
  const data = await apiFetch("/api/customer/catalog");
  state.catalog = data.products || [];
  state.categories = data.categories || [];
  state.workingDates = data.working_dates || [];
  const brandCount = new Set(state.catalog.map((p) => p.brand)).size;
  const brandCountEl = document.getElementById("shop-brand-count");
  if (brandCountEl && brandCount > 0) brandCountEl.textContent = String(brandCount);
  populateWorkingDateSelect("shop-date-select");
  populateWorkingDateSelect("bag-date-select");
  renderCatalogBrands();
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

async function checkPinHintElement(pin, hintEl) {
  if (!hintEl) return;
  const clean = (pin || "").trim();
  if (!/^\d{6}$/.test(clean)) {
    hintEl.textContent = "Enter a 6-digit PIN code";
    hintEl.className = "field-hint";
    return;
  }
  try {
    const res = await apiFetch(`/api/pincodes/${encodeURIComponent(clean)}`);
    if (res.serviceable) {
      hintEl.textContent = `✓ We deliver to PIN ${res.pincode} (${res.city || "Express Hub"})`;
      hintEl.className = "field-hint is-ok";
    } else {
      hintEl.textContent = `✕ Delivery unavailable for PIN ${res.pincode}`;
      hintEl.className = "field-hint is-bad";
    }
  } catch {
    hintEl.textContent = "Enter a serviceable 6-digit PIN code";
    hintEl.className = "field-hint";
  }
}

function attachPincodeInputChecker(inputEl, hintEl) {
  if (!inputEl) return;
  inputEl.addEventListener("input", () => {
    const clean = (inputEl.value || "").replace(/\D/g, "").slice(0, 6);
    if (inputEl.value !== clean) inputEl.value = clean;
    checkPinHintElement(clean, hintEl);
  });
}

function applyDefaultAddressToForm(lineEl, lmEl, pinEl) {
  const defAddr = state.addresses.find((a) => a.is_default) || state.addresses[0];
  if (defAddr) {
    if (lineEl && !lineEl.value) lineEl.value = defAddr.address_line1 || "";
    if (lmEl && !lmEl.value) lmEl.value = defAddr.landmark || "";
    if (pinEl && !pinEl.value) pinEl.value = defAddr.pincode || "";
    return;
  }
  const cityHint = state.user?.hub || "Bengaluru";
  if (lineEl && !lineEl.value) lineEl.value = `14th Main, Indiranagar, ${cityHint}`;
  if (lmEl && !lmEl.value) lmEl.value = "Near Metro Station";
  if (pinEl && !pinEl.value) pinEl.value = "560038";
}

function openShopCheckout(prod, initialQty = 1) {
  state.checkoutProduct = prod;
  document.getElementById("shop-checkout-brand").textContent = `${prod.brand} · ${prod.eta_label || "Fast Delivery"}`;
  document.getElementById("shop-checkout-item").textContent = prod.name;
  document.getElementById("shop-checkout-unit").textContent = `₹${Math.round(prod.price_inr)} per unit`;
  document.getElementById("shop-qty-select").value = String(Math.min(5, Math.max(1, Number(initialQty) || 1)));
  const addrInput = document.getElementById("shop-addr-line1");
  const lmInput = document.getElementById("shop-addr-landmark");
  const pinInput = document.getElementById("shop-addr-pincode");
  applyDefaultAddressToForm(addrInput, lmInput, pinInput);
  renderQuickSavedAddressPills("shop-saved-quick", ({ address_line1, landmark, pincode }) => {
    if (addrInput) addrInput.value = address_line1 || "";
    if (lmInput) lmInput.value = landmark || "";
    if (pinInput) pinInput.value = pincode || "";
    checkPinHintElement(pincode, document.getElementById("shop-pin-live"));
  });
  populateWorkingDateSelect("shop-date-select");
  const noteEl = document.getElementById("shop-delivery-note");
  if (noteEl) noteEl.value = "";
  const langSelect = document.getElementById("shop-lang-select");
  if (langSelect && state.uiLang) langSelect.value = state.uiLang;
  const errEl = document.getElementById("shop-checkout-err");
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = "";
  }
  updateShopCheckoutTotal();
  checkPinHintElement(pinInput?.value || "", document.getElementById("shop-pin-live"));
  document.getElementById("shop-checkout-dialog")?.showModal();
}

document.getElementById("nav-cust-orders")?.addEventListener("click", () => switchCustomerSection("orders"));
document.getElementById("nav-cust-shop")?.addEventListener("click", () => switchCustomerSection("shop"));
document.getElementById("cust-empty-browse-btn")?.addEventListener("click", () => switchCustomerSection("shop"));

document.getElementById("shop-search-input")?.addEventListener("input", (e) => {
  state.shopQuery = e.target.value || "";
  renderCatalogGrid();
});
document.getElementById("shop-brand-select")?.addEventListener("change", (e) => {
  state.shopBrand = e.target.value || "all";
  renderCatalogGrid();
});
document.getElementById("shop-sort-select")?.addEventListener("change", (e) => {
  state.shopSort = e.target.value || "featured";
  renderCatalogGrid();
});
function syncShopDealButtons() {
  const map = [
    ["shop-deal-under600", "under600"],
    ["shop-deal-40off", "discount40"],
    ["shop-deal-wishlist", "wishlist"],
  ];
  map.forEach(([id, key]) => {
    const el = document.getElementById(id);
    if (!el) return;
    const on = state.shopDeal === key;
    el.classList.toggle("active", on);
    el.setAttribute("aria-pressed", String(on));
  });
}
[
  ["shop-deal-under600", "under600"],
  ["shop-deal-40off", "discount40"],
  ["shop-deal-wishlist", "wishlist"],
].forEach(([id, key]) => {
  document.getElementById(id)?.addEventListener("click", () => {
    state.shopDeal = state.shopDeal === key ? "" : key;
    syncShopDealButtons();
    renderCatalogGrid();
  });
});
document.getElementById("shop-clear-filters-btn")?.addEventListener("click", () => {
  state.shopCategory = "all";
  state.shopBrand = "all";
  state.shopQuery = "";
  state.shopDeal = "";
  const searchEl = document.getElementById("shop-search-input");
  if (searchEl) searchEl.value = "";
  const brandEl = document.getElementById("shop-brand-select");
  if (brandEl) brandEl.value = "all";
  syncShopDealButtons();
  renderCatalogCategories();
  renderCatalogGrid();
});

document.getElementById("shop-qty-select")?.addEventListener("change", updateShopCheckoutTotal);
attachPincodeInputChecker(document.getElementById("shop-addr-pincode"), document.getElementById("shop-pin-live"));
attachPincodeInputChecker(document.getElementById("bag-addr-pincode"), document.getElementById("bag-pin-live"));
attachPincodeInputChecker(document.getElementById("sa-pincode"), document.getElementById("sa-pin-live"));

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
    const saveAddr = Boolean(document.getElementById("shop-save-addr")?.checked);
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
        delivery_date: document.getElementById("shop-date-select")?.value || null,
        delivery_note: document.getElementById("shop-delivery-note")?.value.trim() || "",
        language: document.getElementById("shop-lang-select")?.value || "en",
        save_address: saveAddr,
        address_label: "Home",
      }),
    });
    document.getElementById("shop-checkout-dialog")?.close();
    if (saveAddr) await loadSavedAddresses();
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
      showToast(`Order placed! Tracking #${created.awb} added to My Orders.`);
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
    const langCode = btn.dataset.custLang || "en";
    applyPortalLanguage(langCode);
    if (!state.selectedId) {
      showToast(`Portal language set to ${btn.textContent.trim()}`);
      return;
    }
    btn.disabled = true;
    try {
      state.lastLocalMutationAt = Date.now();
      const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/language`, {
        method: "POST",
        body: JSON.stringify({ language: langCode }),
      });
      upsertOrderInState(res.order);
      showToast(`Language changed to ${btn.textContent.trim()}`);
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

function renderOrderReceiptDialog(o) {
  const mount = document.getElementById("receipt-body");
  if (!mount || !o) return;
  const rows = (o.items && o.items.length ? o.items : [{ name: o.item_title || "Order", qty: 1, unit_price_inr: o.amount_inr }])
    .map((it) => {
      const qty = Number(it.qty || 1);
      const unit = Number(it.unit_price_inr || o.amount_inr || 0);
      return `
        <tr>
          <td>${esc(it.name)}</td>
          <td class="mono-num">${qty}</td>
          <td class="mono-num">₹${Math.round(unit)}</td>
          <td class="mono-num">₹${Math.round(unit * qty)}</td>
        </tr>
      `;
    })
    .join("");
  const payMeta = o.payment_receipt?.txn_id
    ? `Paid Online (${o.payment_receipt.app_label || "UPI"}) · ${o.payment_receipt.txn_id}`
    : o.payment_status_label || "Pay at Doorstep";
  mount.innerHTML = `
    <div class="receipt-head-grid">
      <div><span>Tracking Number</span><strong class="mono-num">${esc(o.awb)}</strong></div>
      <div><span>Partner Brand</span><strong>${esc(o.brand)}</strong></div>
      <div><span>Delivering To</span><strong>${esc(o.address_display || o.address_line1)}</strong></div>
      <div><span>Payment Status</span><strong>${esc(payMeta)}</strong></div>
    </div>
    <table class="receipt-items-table">
      <thead>
        <tr><th>Item</th><th>Qty</th><th>Unit</th><th>Total</th></tr>
      </thead>
      <tbody>${rows}</tbody>
      <tfoot>
        <tr><td colspan="3">Re-delivery Fee</td><td><strong>FREE</strong></td></tr>
        <tr><td colspan="3"><strong>Total Order Value</strong></td><td class="mono-num"><strong>₹${Math.round(o.amount_inr || 0)}</strong></td></tr>
      </tfoot>
    </table>
  `;
}

document.getElementById("cust-btn-print-receipt")?.addEventListener("click", () => {
  if (!state.selectedOrder) {
    window.print();
    return;
  }
  renderOrderReceiptDialog(state.selectedOrder);
  document.getElementById("receipt-dialog")?.showModal();
});
document.getElementById("receipt-copy-btn")?.addEventListener("click", async () => {
  const o = state.selectedOrder;
  if (!o) return;
  const txt = [
    `Dellivery Order Receipt`,
    `Tracking #: ${o.awb}`,
    `Brand: ${o.brand}`,
    `Items: ${o.item_title}`,
    `Deliver to: ${o.address_display || o.address_line1}`,
    `Amount: ₹${Math.round(o.amount_inr || 0)} (${o.payment_status_label || "COD"})`,
  ].join("\n");
  const ok = await copyTextToClipboard(txt);
  const btn = document.getElementById("receipt-copy-btn");
  if (btn) {
    const prev = btn.textContent;
    btn.textContent = ok ? "Copied ✓" : "Copy failed";
    setTimeout(() => {
      btn.textContent = prev;
    }, 1500);
  }
});
document.getElementById("receipt-print-btn")?.addEventListener("click", () => {
  document.getElementById("receipt-dialog")?.close();
  setTimeout(() => window.print(), 80);
});

// ---------- SAVED ADDRESSES BOOK ----------

async function loadSavedAddresses() {
  try {
    const data = await apiFetch("/api/customer/addresses");
    state.addresses = data.addresses || [];
  } catch {
    state.addresses = [];
  }
  renderSavedAddressesUI();
  return state.addresses;
}

function renderSavedAddressesUI() {
  const countEl = document.getElementById("rail-addr-count");
  if (countEl) countEl.textContent = String((state.addresses || []).length);

  if (state.orders.length === 0) {
    const defAddr = state.addresses.find((a) => a.is_default) || state.addresses[0];
    const hdrText = document.getElementById("hdr-addr-text");
    if (hdrText) {
      hdrText.textContent = defAddr ? `${defAddr.label}: ${defAddr.address_line1}` : "Enter Tracking # to track";
    }
  }

  const list = document.getElementById("saved-addresses-list");
  if (!list) return;
  if (!state.addresses.length) {
    list.innerHTML = `<li class="muted-sm">No saved addresses yet. Add Home or Office below to checkout in 1 tap.</li>`;
    return;
  }
  list.innerHTML = state.addresses
    .map((addr) => {
      const defTag = addr.is_default ? `<span class="slot-badge">Default</span>` : "";
      const makeDefBtn = addr.is_default
        ? ""
        : `<button type="button" class="btn btn-outline btn-xs" data-addr-def="${esc(addr.id)}">Set Default</button>`;
      const useBtn = state.selectedOrder
        ? `<button type="button" class="btn btn-primary btn-xs" data-addr-use="${esc(addr.id)}">Use for Current Order</button>`
        : "";
      return `
        <li class="saved-addr-card${addr.is_default ? " is-default" : ""}">
          <div>
            <strong>${esc(addr.label)} ${defTag}</strong>
            <p>${esc(addr.address_line1)}${addr.landmark ? `, ${esc(addr.landmark)}` : ""} · ${esc(addr.city)} ${esc(addr.pincode)}</p>
          </div>
          <div class="saved-addr-card-actions">
            ${useBtn}
            ${makeDefBtn}
            <button type="button" class="btn btn-link-danger btn-xs" data-addr-del="${esc(addr.id)}">Delete</button>
          </div>
        </li>
      `;
    })
    .join("");

  list.querySelectorAll("[data-addr-def]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const res = await apiFetch(`/api/customer/addresses/${encodeURIComponent(btn.dataset.addrDef)}/default`, {
        method: "POST",
      });
      state.addresses = res.addresses || [];
      renderSavedAddressesUI();
      showToast("Updated default delivery address");
    });
  });

  list.querySelectorAll("[data-addr-del]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const res = await apiFetch(`/api/customer/addresses/${encodeURIComponent(btn.dataset.addrDel)}`, {
        method: "DELETE",
      });
      state.addresses = res.addresses || [];
      renderSavedAddressesUI();
      showToast("Removed saved address");
    });
  });

  list.querySelectorAll("[data-addr-use]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const addr = state.addresses.find((a) => a.id === btn.dataset.addrUse);
      if (!addr || !state.selectedId) return;
      try {
        state.lastLocalMutationAt = Date.now();
        const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/address`, {
          method: "POST",
          body: JSON.stringify({
            address_line1: addr.address_line1,
            landmark: addr.landmark || "",
            pincode: addr.pincode,
          }),
        });
        document.getElementById("addresses-dialog")?.close();
        upsertOrderInState(res.order);
        showToast(`Switched order address to ${addr.label}`);
      } catch (err) {
        showToast(err.message);
      }
    });
  });
}

function renderQuickSavedAddressPills(containerId, onSelect) {
  const wrap = document.getElementById(containerId);
  if (!wrap) return;
  if (!state.addresses.length) {
    wrap.hidden = true;
    wrap.innerHTML = "";
    return;
  }
  wrap.hidden = false;
  wrap.innerHTML = `
    <span class="saved-addr-quick-label">Quick fill saved address:</span>
    <div class="saved-addr-pills">
      ${state.addresses
        .map(
          (a) =>
            `<button type="button" class="saved-addr-pill" data-pick-id="${esc(a.id)}">📍 ${esc(a.label)} · ${esc(a.pincode)}</button>`
        )
        .join("")}
    </div>
  `;
  wrap.querySelectorAll("[data-pick-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const found = state.addresses.find((x) => x.id === btn.dataset.pickId);
      if (!found) return;
      wrap.querySelectorAll(".saved-addr-pill").forEach((b) => b.classList.toggle("is-active", b === btn));
      onSelect(found);
      showToast(`Filled ${found.label} address`);
    });
  });
}

function openSavedAddressesDialog() {
  const errEl = document.getElementById("sa-err");
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = "";
  }
  renderSavedAddressesUI();
  document.getElementById("addresses-dialog")?.showModal();
}

document.getElementById("rail-btn-addresses")?.addEventListener("click", openSavedAddressesDialog);
document.getElementById("hdr-btn-addresses")?.addEventListener("click", openSavedAddressesDialog);

document.getElementById("saved-addr-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("sa-save-btn");
  const errEl = document.getElementById("sa-err");
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = "";
  }
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Saving…";
  }
  try {
    const res = await apiFetch("/api/customer/addresses", {
      method: "POST",
      body: JSON.stringify({
        label: document.getElementById("sa-label")?.value || "Home",
        address_line1: document.getElementById("sa-line1")?.value.trim() || "",
        landmark: document.getElementById("sa-landmark")?.value.trim() || "",
        pincode: document.getElementById("sa-pincode")?.value.trim() || "",
        make_default: true,
      }),
    });
    state.addresses = res.addresses || [];
    document.getElementById("sa-line1").value = "";
    document.getElementById("sa-landmark").value = "";
    renderSavedAddressesUI();
    showToast("Address saved to your address book");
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
      btn.textContent = "Save Address";
    }
  }
});

// ---------- PRODUCT QUICK VIEW MODAL ----------

function openProductQuickView(prod) {
  state.quickViewProduct = prod;
  state.quickViewQty = 1;
  document.getElementById("pd-brand-cat").textContent = `${prod.brand} · ${prod.category}`;
  document.getElementById("pd-title").textContent = prod.name;
  const imgEl = document.getElementById("pd-img");
  if (imgEl) {
    imgEl.src = prod.image_url || "/static/images/prod-boat-airdopes.jpg";
    imgEl.alt = prod.name;
  }
  document.getElementById("pd-rating").textContent = `${prod.rating || "4.8"} ★`;
  document.getElementById("pd-badge").textContent = prod.badge || "Fast Delivery";
  document.getElementById("pd-desc").textContent = prod.description || prod.tagline || "";
  document.getElementById("pd-price").textContent = `₹${Math.round(prod.price_inr || 0)}`;
  const mrpEl = document.getElementById("pd-mrp");
  if (mrpEl) {
    const showMrp = Number(prod.mrp_inr || 0) > Number(prod.price_inr || 0);
    mrpEl.hidden = !showMrp;
    mrpEl.textContent = `₹${Math.round(prod.mrp_inr || 0)}`;
  }
  document.getElementById("pd-discount").textContent = prod.discount_pct ? `${prod.discount_pct}% OFF` : "";
  document.getElementById("pd-eta").textContent = prod.eta_label || "Fast delivery in 1–2 days";
  const hlWrap = document.getElementById("pd-highlights");
  if (hlWrap) {
    hlWrap.innerHTML = (prod.highlights || []).map((h) => `<span class="prod-tag">${esc(h)}</span>`).join("");
  }
  syncQuickViewWishlistButton(prod.id);
  document.getElementById("pd-qty-val").textContent = "1";
  document.getElementById("product-detail-dialog")?.showModal();
}

function syncQuickViewWishlistButton(productId) {
  const btn = document.getElementById("pd-wishlist-btn");
  if (!btn) return;
  const saved = (state.wishlistIds || []).includes(productId);
  btn.classList.toggle("is-saved", saved);
  btn.setAttribute("aria-pressed", String(saved));
  btn.textContent = saved ? "♥ Saved" : "♡ Save";
}

document.getElementById("pd-wishlist-btn")?.addEventListener("click", async () => {
  if (!state.quickViewProduct) return;
  await toggleWishlistProduct(state.quickViewProduct.id, { quiet: true });
  syncQuickViewWishlistButton(state.quickViewProduct.id);
});
document.getElementById("pd-qty-dec")?.addEventListener("click", () => {
  state.quickViewQty = Math.max(1, (state.quickViewQty || 1) - 1);
  document.getElementById("pd-qty-val").textContent = String(state.quickViewQty);
});
document.getElementById("pd-qty-inc")?.addEventListener("click", () => {
  state.quickViewQty = Math.min(5, (state.quickViewQty || 1) + 1);
  document.getElementById("pd-qty-val").textContent = String(state.quickViewQty);
});
document.getElementById("pd-add-bag-btn")?.addEventListener("click", () => {
  if (!state.quickViewProduct) return;
  const prod = state.quickViewProduct;
  const qty = state.quickViewQty || 1;
  document.getElementById("product-detail-dialog")?.close();
  setBagItemQty(prod.id, qty, { isDelta: true });
});
document.getElementById("pd-buy-now-btn")?.addEventListener("click", () => {
  const prod = state.quickViewProduct;
  const qty = state.quickViewQty || 1;
  document.getElementById("product-detail-dialog")?.close();
  if (prod) openShopCheckout(prod, qty);
});

// ---------- SLIDE-OUT SHOPPING BAG DRAWER (Modern Web Guidance) ----------

const bagDrawer = document.getElementById("bag-drawer-dialog");
const bagOpenBtn = document.getElementById("hdr-btn-bag");
const bagCloseBtn = document.getElementById("bag-drawer-close");
const bagScroller = bagDrawer?.querySelector(".Drawer-scroller");
const bagSheet = bagDrawer?.querySelector(".Drawer-sheet");

function renderBagDrawerContents() {
  const emptyEl = document.getElementById("bag-empty-state");
  const bodyEl = document.getElementById("bag-filled-body");
  const listEl = document.getElementById("bag-items-list");
  if (!emptyEl || !bodyEl || !listEl) return;

  const entries = (state.bag || [])
    .map((entry) => ({
      entry,
      prod: (state.catalog || []).find((p) => p.id === entry.product_id),
    }))
    .filter((x) => Boolean(x.prod));

  const hasItems = entries.length > 0;
  emptyEl.hidden = hasItems;
  bodyEl.hidden = !hasItems;
  if (!hasItems) return;

  let subtotal = 0;
  let mrpTotal = 0;
  listEl.innerHTML = entries
    .map(({ entry, prod }) => {
      const qty = Number(entry.quantity || 1);
      const price = Math.round(prod.price_inr || 0);
      const mrp = Math.round(prod.mrp_inr || price);
      subtotal += price * qty;
      mrpTotal += Math.max(mrp, price) * qty;
      return `
        <li class="bag-item-row" style="view-transition-name:bag-item-${esc(prod.id)}">
          <img src="${esc(prod.image_url)}" alt="${esc(prod.name)}" class="bag-item-thumb" width="60" height="46">
          <div class="bag-item-copy">
            <strong>${esc(prod.name)}</strong>
            <span>${esc(prod.brand)} · ₹${price} each</span>
          </div>
          <div class="bag-item-right">
            <strong class="mono-num">₹${price * qty}</strong>
            <span class="prod-qty-mini">
              <button type="button" class="prod-qty-step" data-drawer-dec="${esc(prod.id)}" aria-label="Decrease ${esc(prod.name)}">−</button>
              <span class="prod-qty-num mono-num">${qty}</span>
              <button type="button" class="prod-qty-step" data-drawer-inc="${esc(prod.id)}" aria-label="Increase ${esc(prod.name)}">+</button>
            </span>
          </div>
        </li>
      `;
    })
    .join("");

  document.getElementById("bag-subtotal-amt").textContent = `₹${subtotal}`;
  document.getElementById("bag-savings-amt").textContent = `-₹${Math.max(0, mrpTotal - subtotal)}`;
  document.getElementById("bag-grand-total").textContent = `₹${subtotal}`;

  listEl.querySelectorAll("[data-drawer-dec]").forEach((btn) => {
    btn.addEventListener("click", () => setBagItemQty(btn.dataset.drawerDec, -1, { isDelta: true, announce: false }));
  });
  listEl.querySelectorAll("[data-drawer-inc]").forEach((btn) => {
    btn.addEventListener("click", () => setBagItemQty(btn.dataset.drawerInc, 1, { isDelta: true, announce: false }));
  });
}

async function openBagDrawer() {
  if (!bagDrawer || !bagScroller) return;
  if (!state.catalog.length) await loadCatalog().catch(() => {});
  renderBagDrawerContents();
  const addrEl = document.getElementById("bag-addr-line1");
  const lmEl = document.getElementById("bag-addr-landmark");
  const pinEl = document.getElementById("bag-addr-pincode");
  applyDefaultAddressToForm(addrEl, lmEl, pinEl);
  checkPinHintElement(pinEl?.value || "", document.getElementById("bag-pin-live"));
  renderQuickSavedAddressPills("bag-saved-quick", ({ address_line1, landmark, pincode }) => {
    if (addrEl) addrEl.value = address_line1 || "";
    if (lmEl) lmEl.value = landmark || "";
    if (pinEl) pinEl.value = pincode || "";
    checkPinHintElement(pincode, document.getElementById("bag-pin-live"));
  });
  const bagLangEl = document.getElementById("bag-lang-select");
  if (bagLangEl && state.uiLang) bagLangEl.value = state.uiLang;
  populateWorkingDateSelect("bag-date-select");
  const bagNoteEl = document.getElementById("bag-delivery-note");
  if (bagNoteEl) bagNoteEl.value = "";

  if (!bagDrawer.open) bagDrawer.showModal();
  if (!CSS.supports("scroll-initial-target", "nearest")) {
    bagScroller.scrollTo({ left: 0, behavior: "instant" });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }
  bagScroller.scrollTo({ left: bagScroller.scrollWidth, behavior: "auto" });
}

function closeBagDrawer() {
  if (!bagDrawer || !bagScroller) return;
  bagScroller.scrollTo({ left: 0, behavior: "auto" });
}

if (bagDrawer && bagScroller && bagSheet) {
  if (!CSS.supports("animation-timeline: scroll()")) {
    bagScroller.addEventListener("scroll", () => {
      const ratio = bagSheet.offsetWidth ? Math.min(1, Math.max(0, bagScroller.scrollLeft / bagSheet.offsetWidth)) : 0;
      bagDrawer.style.setProperty("--drawer-backdrop", String(ratio));
    });
  }
  const threshold = 1 / Math.max(320, window.innerWidth);
  const obs = new IntersectionObserver(
    (entries) => {
      const entry = entries.at(-1);
      if (!entry) return;
      if (entry.intersectionRatio < threshold && bagDrawer.open) {
        bagDrawer.close();
        bagOpenBtn?.setAttribute("aria-expanded", "false");
      } else if (entry.intersectionRatio >= 0.99 && bagDrawer.open) {
        bagOpenBtn?.setAttribute("aria-expanded", "true");
      }
    },
    { root: bagDrawer, threshold: [threshold, 0.99] }
  );
  obs.observe(bagSheet);
  bagOpenBtn?.addEventListener("click", openBagDrawer);
  bagCloseBtn?.addEventListener("click", closeBagDrawer);
  bagDrawer.addEventListener("click", (ev) => {
    if (!bagSheet.contains(ev.target)) closeBagDrawer();
  });
  bagDrawer.addEventListener("cancel", (ev) => {
    if (ev.cancelable) {
      ev.preventDefault();
      closeBagDrawer();
    }
  });
}

document.getElementById("bag-browse-btn")?.addEventListener("click", () => {
  closeBagDrawer();
  switchCustomerSection("shop");
});
document.getElementById("bag-clear-btn")?.addEventListener("click", () => {
  state.bag = [];
  persistBagToStorage();
  updateBagUI();
  renderCatalogGrid();
  if (bagDrawer?.open) {
    withBagTransition(() => renderBagDrawerContents());
  } else {
    renderBagDrawerContents();
    showToast("Cleared your shopping bag");
  }
});

document.getElementById("bag-checkout-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.bag.length) return;
  const btn = document.getElementById("bag-submit-order-btn");
  const errEl = document.getElementById("bag-checkout-err");
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = "";
  }
  btn.disabled = true;
  btn.textContent = "Placing order…";
  try {
    state.lastLocalMutationAt = Date.now();
    const payMode = document.querySelector('#bag-checkout-form input[name="bag_payment_mode"]:checked')?.value || "COD";
    const saveAddr = Boolean(document.getElementById("bag-save-addr")?.checked);
    const res = await apiFetch("/api/customer/shop/cart-order", {
      method: "POST",
      body: JSON.stringify({
        items: state.bag.map((x) => ({ product_id: x.product_id, quantity: x.quantity })),
        payment_mode: payMode,
        address_line1: document.getElementById("bag-addr-line1")?.value.trim() || "",
        landmark: document.getElementById("bag-addr-landmark")?.value.trim() || "",
        pincode: document.getElementById("bag-addr-pincode")?.value.trim() || "",
        delivery_slot: document.getElementById("bag-slot-select")?.value || "morning",
        delivery_date: document.getElementById("bag-date-select")?.value || null,
        delivery_note: document.getElementById("bag-delivery-note")?.value.trim() || "",
        language: document.getElementById("bag-lang-select")?.value || "en",
        save_address: saveAddr,
        address_label: "Home",
      }),
    });
    state.bag = [];
    persistBagToStorage();
    updateBagUI();
    renderCatalogGrid();
    if (bagDrawer?.open) bagDrawer.close();
    if (saveAddr) await loadSavedAddresses();
    const created = res.order;
    if (created) {
      if (!state.orders.some((o) => o.id === created.id)) state.orders.unshift(created);
      state.selectedId = created.id;
      state.selectedOrder = created;
      document.getElementById("cust-parcel-total").textContent = String(state.orders.length);
      renderParcelList();
      switchCustomerSection("orders");
      upsertOrderInState(created);
      showToast(`Combined order placed! Tracking #${created.awb} is now in My Orders.`);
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
    btn.textContent = "Place Combined Order";
  }
});

// ---------- REORDER, ISSUE REPORT & ALERT TOGGLE ----------

document.getElementById("cust-btn-reorder")?.addEventListener("click", async () => {
  const o = state.selectedOrder;
  if (!o) return;
  if (!state.catalog.length) await loadCatalog().catch(() => {});
  let added = 0;
  for (const it of o.items || []) {
    const match =
      (it.product_id && state.catalog.find((p) => p.id === it.product_id)) ||
      state.catalog.find((p) => p.name.toLowerCase() === String(it.name || "").toLowerCase());
    if (match) {
      setBagItemQty(match.id, Number(it.qty || 1), { isDelta: true, announce: false });
      added += 1;
    }
  }
  if (added > 0) {
    switchCustomerSection("shop");
    await openBagDrawer();
  } else {
    switchCustomerSection("shop");
    showToast("Browse similar products in Shop Products");
  }
});

// ---------- SAVED WISHLIST & ACCOUNT PROFILE ----------

async function loadWishlist() {
  try {
    const res = await apiFetch("/api/customer/wishlist");
    state.wishlistIds = res.product_ids || [];
  } catch {
    state.wishlistIds = [];
  }
  updateWishlistUI();
  renderCatalogGrid();
  return state.wishlistIds;
}

function updateWishlistUI() {
  const count = (state.wishlistIds || []).length;
  const badge = document.getElementById("wishlist-count-badge");
  const btn = document.getElementById("hdr-btn-wishlist");
  if (badge) badge.textContent = String(count);
  if (btn) btn.classList.toggle("has-items", count > 0);
}

async function toggleWishlistProduct(productId, { quiet = false } = {}) {
  const prod = (state.catalog || []).find((p) => p.id === productId);
  try {
    const res = await apiFetch(`/api/customer/wishlist/${encodeURIComponent(productId)}`, { method: "POST" });
    state.wishlistIds = res.product_ids || [];
    updateWishlistUI();
    const cardBtn = document.querySelector(`[data-wish-toggle="${CSS.escape(productId)}"]`);
    if (cardBtn) {
      cardBtn.classList.toggle("is-saved", Boolean(res.saved));
      cardBtn.setAttribute("aria-pressed", String(Boolean(res.saved)));
      cardBtn.textContent = res.saved ? "♥" : "♡";
    }
    if (state.shopDeal === "wishlist") renderCatalogGrid();
    renderWishlistModal();
    if (!quiet && prod) {
      showToast(res.saved ? `Saved ${prod.name} to your Wishlist` : `Removed ${prod.name} from Wishlist`);
    }
  } catch (err) {
    showToast(err.message);
  }
}

function renderWishlistModal() {
  const emptyEl = document.getElementById("wishlist-empty-state");
  const listEl = document.getElementById("wishlist-modal-list");
  const moveAllBtn = document.getElementById("wishlist-move-all-btn");
  if (!emptyEl || !listEl) return;

  const items = (state.wishlistIds || [])
    .map((pid) => (state.catalog || []).find((p) => p.id === pid))
    .filter(Boolean);
  const has = items.length > 0;
  emptyEl.hidden = has;
  listEl.hidden = !has;
  if (moveAllBtn) moveAllBtn.hidden = !has;
  if (!has) {
    listEl.innerHTML = "";
    return;
  }

  listEl.innerHTML = items
    .map(
      (p) => `
      <li class="wish-item-row">
        <img src="${esc(p.image_url)}" alt="${esc(p.name)}" class="wish-item-thumb" width="64" height="50">
        <div class="wish-item-copy">
          <strong>${esc(p.name)}</strong>
          <span>${esc(p.brand)} · ₹${Math.round(p.price_inr || 0)}</span>
        </div>
        <div class="wish-item-actions">
          <button type="button" class="btn btn-primary btn-xs" data-wish-bag="${esc(p.id)}">+ Bag</button>
          <button type="button" class="btn btn-outline btn-xs" data-wish-buy="${esc(p.id)}">Buy</button>
          <button type="button" class="btn btn-link-danger btn-xs" data-wish-rm="${esc(p.id)}">✕</button>
        </div>
      </li>
    `
    )
    .join("");

  listEl.querySelectorAll("[data-wish-bag]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pid = btn.dataset.wishBag;
      setBagItemQty(pid, 1, { isDelta: true, announce: false });
      btn.textContent = "In Bag ✓";
    });
  });
  listEl.querySelectorAll("[data-wish-buy]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const prod = (state.catalog || []).find((x) => x.id === btn.dataset.wishBuy);
      document.getElementById("wishlist-dialog")?.close();
      if (prod) openShopCheckout(prod, 1);
    });
  });
  listEl.querySelectorAll("[data-wish-rm]").forEach((btn) => {
    btn.addEventListener("click", () => toggleWishlistProduct(btn.dataset.wishRm, { quiet: true }));
  });
}

document.getElementById("hdr-btn-wishlist")?.addEventListener("click", async () => {
  if (!state.catalog.length) await loadCatalog().catch(() => {});
  renderWishlistModal();
  document.getElementById("wishlist-dialog")?.showModal();
});
document.getElementById("wishlist-move-all-btn")?.addEventListener("click", async () => {
  const count = (state.wishlistIds || []).length;
  (state.wishlistIds || []).forEach((pid) => setBagItemQty(pid, 1, { isDelta: true, announce: false }));
  document.getElementById("wishlist-dialog")?.close();
  if (count > 0) {
    await openBagDrawer();
  }
});

async function loadCustomerProfile() {
  try {
    const res = await apiFetch("/api/customer/profile");
    if (res.preferences) {
      state.customerPrefs = res.preferences;
      const prefLang = res.preferences.preferred_language;
      if (prefLang && PORTAL_COPY[prefLang]) applyPortalLanguage(prefLang);
    }
  } catch {
    // Keep defaults if offline
  }
}

document.getElementById("cust-btn-profile")?.addEventListener("click", () => {
  const u = state.user || {};
  const p = state.customerPrefs || {};
  const nameEl = document.getElementById("prof-name");
  const hubEl = document.getElementById("prof-hub");
  const langEl = document.getElementById("prof-lang");
  const smsEl = document.getElementById("prof-sms-alerts");
  const callEl = document.getElementById("prof-call-first");
  const gateEl = document.getElementById("prof-leave-gate");
  const errEl = document.getElementById("prof-err");
  const savedEl = document.getElementById("prof-saved-note");

  if (nameEl) nameEl.value = u.full_name || "";
  if (hubEl) hubEl.value = u.hub || "Bengaluru";
  if (langEl) langEl.value = p.preferred_language || state.uiLang || "en";
  if (smsEl) smsEl.checked = p.sms_alerts !== false;
  if (callEl) callEl.checked = p.call_before_delivery !== false;
  if (gateEl) gateEl.checked = Boolean(p.leave_at_gate);
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = "";
  }
  if (savedEl) savedEl.hidden = true;

  document.getElementById("prof-stat-orders").textContent = String((state.orders || []).length);
  document.getElementById("prof-stat-addrs").textContent = String((state.addresses || []).length);
  document.getElementById("prof-stat-wish").textContent = String((state.wishlistIds || []).length);
  document.getElementById("profile-dialog")?.showModal();
});

document.getElementById("profile-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("prof-save-btn");
  const errEl = document.getElementById("prof-err");
  const savedEl = document.getElementById("prof-saved-note");
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = "";
  }
  if (savedEl) savedEl.hidden = true;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Saving…";
  }
  try {
    const res = await apiFetch("/api/customer/profile", {
      method: "PATCH",
      body: JSON.stringify({
        full_name: document.getElementById("prof-name")?.value.trim() || "",
        hub: document.getElementById("prof-hub")?.value.trim() || "Bengaluru",
        preferred_language: document.getElementById("prof-lang")?.value || "en",
        sms_alerts: Boolean(document.getElementById("prof-sms-alerts")?.checked),
        call_before_delivery: Boolean(document.getElementById("prof-call-first")?.checked),
        leave_at_gate: Boolean(document.getElementById("prof-leave-gate")?.checked),
      }),
    });
    if (res.user) {
      state.user = res.user;
      const first = (res.user.full_name || "Shopper").trim().split(/\s+/)[0];
      document.getElementById("cust-user-initials").textContent = getInitials(res.user.full_name);
      document.getElementById("cust-user-name").textContent = first;
    }
    if (res.preferences) {
      state.customerPrefs = res.preferences;
      applyPortalLanguage(res.preferences.preferred_language || "en");
    }
    if (savedEl) {
      savedEl.textContent = "✓ Profile & delivery alert preferences saved!";
      savedEl.hidden = false;
    }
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
      btn.textContent = "Save Preferences";
    }
  }
});

function openIssueReportDialog() {
  if (!state.selectedOrder) return;
  const noteEl = document.getElementById("issue-note-input");
  const errEl = document.getElementById("issue-report-err");
  if (noteEl) noteEl.value = "";
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = "";
  }
  document.getElementById("issue-report-dialog")?.showModal();
}

document.getElementById("cust-btn-open-issue")?.addEventListener("click", openIssueReportDialog);
document.getElementById("cust-btn-report-more")?.addEventListener("click", openIssueReportDialog);

document.getElementById("issue-report-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  const btn = document.getElementById("issue-submit-btn");
  const errEl = document.getElementById("issue-report-err");
  const issueType = document.querySelector('#issue-report-form input[name="issue_type"]:checked')?.value || "other";
  const note = document.getElementById("issue-note-input")?.value.trim() || "";
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = "";
  }
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Sending…";
  }
  try {
    state.lastLocalMutationAt = Date.now();
    const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(state.selectedId)}/report-issue`, {
      method: "POST",
      body: JSON.stringify({ issue_type: issueType, note }),
    });
    document.getElementById("issue-report-dialog")?.close();
    upsertOrderInState(res.order);
    showToast(`Help request ${res.ticket_id} sent to our support team`);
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
      btn.textContent = "Send Help Request";
    }
  }
});

document.getElementById("cust-btn-toggle-alerts")?.addEventListener("click", async () => {
  const o = state.selectedOrder;
  if (!o) return;
  const enable = Boolean(o.opted_out);
  try {
    state.lastLocalMutationAt = Date.now();
    const res = await apiFetch(`/api/customer/orders/${encodeURIComponent(o.id)}/notifications`, {
      method: "POST",
      body: JSON.stringify({ alerts_enabled: enable }),
    });
    upsertOrderInState(res.order);
    showToast(enable ? "Order alerts turned back on" : "Order alerts paused");
  } catch (err) {
    showToast(err.message);
  }
});

const custResetProtoDialog = document.getElementById("cust-reset-proto-dialog");
document.getElementById("hdr-btn-reset-proto")?.addEventListener("click", () => {
  custResetProtoDialog?.showModal();
});

document.getElementById("cust-btn-confirm-reset-proto")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Resetting…";
  try {
    state.lastLocalMutationAt = Date.now();
    const res = await apiFetch("/api/prototype/reset", { method: "POST" });
    state.bag = [];
    persistBagToStorage();
    updateBagUI();
    state.selectedId = null;
    state.selectedOrder = null;
    state.listFilter = "all";
    const filterInput = document.getElementById("cust-filter-q");
    if (filterInput) filterInput.value = "";
    document.querySelectorAll("[data-cust-filter]").forEach((b) => {
      const on = b.dataset.custFilter === "all";
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
    });
    state.shopBrand = "all";
    state.shopCategory = "all";
    state.shopDeal = "";
    state.shopQuery = "";
    applyPortalLanguage("en");
    custResetProtoDialog?.close("reset");
    await Promise.all([
      loadCustomerOrders({ allowDemoSeed: true }),
      loadSavedAddresses(),
      loadWishlist(),
      loadCustomerProfile(),
    ]);
    switchCustomerSection("orders");
    showToast(`Prototype data reset (${res.total || 0} clean sample deliveries restored)`);
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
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
    onUpdate: (payload = {}) => {
      if (Date.now() - state.lastLocalMutationAt < 350) return;
      if (state.realtimeTimer) clearTimeout(state.realtimeTimer);
      state.realtimeTimer = setTimeout(async () => {
        try {
          if (payload?.type === "database_reset") {
            state.selectedId = null;
            state.selectedOrder = null;
            await Promise.all([
              loadCustomerOrders({ allowDemoSeed: true }),
              loadSavedAddresses(),
              loadWishlist(),
              loadCustomerProfile(),
            ]);
            return;
          }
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
