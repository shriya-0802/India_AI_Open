/** Shared API client, human-friendly formatting, animated counters, toast notifications, and view transitions. */

export const ROLE_PROFILES = {
  customer: {
    key: "customer",
    portalLabel: "Shopper Self-Service",
    subtitle: "Delivery Care Portal",
    defaultView: "view-whatsapp",
    allowedViews: ["view-whatsapp", "view-eval"],
    navOrder: ["view-whatsapp", "view-eval"],
    navLabels: {
      "view-whatsapp": "My Parcel Care",
      "view-eval": "Check Pincode",
    },
    viewMetaOverrides: {
      "view-whatsapp": {
        title: "My Parcel Care Portal",
        subtitle: "Track delayed COD deliveries, answer AI voice calls, reschedule slots, or pay via UPI",
      },
      "view-eval": {
        title: "Pincode Delivery Check",
        subtitle: "Check if your 6-digit Indian pincode is serviceable for re-delivery",
      },
    },
  },
  agent: {
    key: "agent",
    portalLabel: "Partner Care",
    subtitle: "Delivery Care Desk",
    defaultView: "view-inbox",
    allowedViews: ["view-inbox", "view-whatsapp", "view-eval"],
    navOrder: ["view-inbox", "view-whatsapp", "view-eval"],
    navLabels: {
      "view-inbox": "Orders Inbox",
      "view-whatsapp": "Shopper View",
      "view-eval": "Check Pincode",
    },
  },
  lead: {
    key: "lead",
    portalLabel: "Partner Desk",
    subtitle: "Delivery Partner Hub",
    defaultView: "view-inbox",
    allowedViews: ["view-inbox", "view-overview", "view-whatsapp", "view-brands", "view-eval"],
    navOrder: ["view-inbox", "view-overview", "view-whatsapp", "view-brands", "view-eval"],
    navLabels: {},
  },
  executive: {
    key: "executive",
    portalLabel: "Ops Command",
    subtitle: "National Delivery Ops",
    defaultView: "view-overview",
    allowedViews: ["view-overview", "view-inbox", "view-whatsapp", "view-brands", "view-eval"],
    navOrder: ["view-overview", "view-inbox", "view-whatsapp", "view-brands", "view-eval"],
    navLabels: {
      "view-overview": "Business Summary",
    },
  },
  brand: {
    key: "brand",
    portalLabel: "Brand Partner",
    subtitle: "D2C Partner Store",
    defaultView: "view-brands",
    allowedViews: ["view-brands", "view-overview", "view-whatsapp"],
    navOrder: ["view-brands", "view-overview", "view-whatsapp"],
    navLabels: {
      "view-brands": "Brand Rules",
      "view-overview": "Brand Summary",
      "view-whatsapp": "Shopper View",
    },
    viewMetaOverrides: {
      "view-brands": {
        title: "Your Brand Recovery Rules",
        subtitle: "Manage assistant tone, permitted actions, voice IVR fallback, and languages for your brand",
      },
      "view-overview": {
        title: "Brand Recovery Summary",
        subtitle: "View delivery recovery metrics, language outcomes, and freight savings scoped to your brand",
      },
    },
  },
};

export function resolveRoleProfile(user) {
  if (!user) return ROLE_PROFILES.lead;
  const k = String(user.role_key || "").toLowerCase();
  if (ROLE_PROFILES[k]) return ROLE_PROFILES[k];
  const r = String(user.role || "").toLowerCase();
  if (r.includes("customer") || r.includes("shopper")) return ROLE_PROFILES.customer;
  if (r.includes("brand")) return ROLE_PROFILES.brand;
  if (r.includes("head") || r.includes("exec") || r.includes("admin")) return ROLE_PROFILES.executive;
  if (r.includes("specialist") || r === "agent") return ROLE_PROFILES.agent;
  return ROLE_PROFILES.lead;
}

export const VIEW_META = {
  "view-inbox": {
    title: "Delivery Orders Inbox",
    subtitle: "Resolve missed COD orders across 4 languages with live dispatch sync",
  },
  "view-overview": {
    title: "Partner Business Summary",
    subtitle: "Shift recovery rate, live escalations, language breakdown, and freight savings",
  },
  "view-whatsapp": {
    title: "Shopper View Simulator",
    subtitle: "Preview and test the live shopper self-service flow across WhatsApp, UPI, and Voice",
  },
  "view-brands": {
    title: "Brand Partner Rules",
    subtitle: "Configure tone, permitted customer options, languages, and automated call fallback",
  },
  "view-eval": {
    title: "Pincode Serviceability & Audit",
    subtitle: "Check Indian pincode delivery coverage live and audit 300 customer recovery conversations",
  },
};

export const ISSUE_LABELS = {
  CUSTOMER_NOT_REACHABLE: "Customer unreachable",
  ADDRESS_ISSUE: "Address incomplete",
  COD_NOT_READY: "Cash not ready",
  CUSTOMER_REFUSED: "Delivery declined",
  FUTURE_DELIVERY_REQUESTED: "Asked for later date",
};

export const STATUS_LABELS = {
  open: "Needs reply",
  awaiting_confirmation: "Confirming",
  resolved: "Rescued",
  escalated: "Team follow-up",
  rto_confirmed: "Returned (RTO)",
  opted_out: "Unsubscribed",
};

export const LANG_LABELS = {
  en: "English",
  hinglish: "Hinglish",
  hi: "Hindi (हिन्दी)",
  ta: "Tamil (தமிழ்)",
};

export const PAYMENT_LABELS = {
  COD: "Cash on Delivery",
  PREPAID: "Paid Online",
  PREPAID_PENDING: "UPI Link Sent",
};

export const EVAL_ACTION_LABELS = {
  address_update: "Address updated",
  reattempt: "Re-attempt scheduled",
  no_reply: "No reply (reminder sent)",
  rto: "Return confirmed (RTO)",
  opt_out: "Unsubscribed (STOP)",
  close_politely: "Closed politely",
  close_polite: "Closed politely",
  prepaid: "Switched to UPI pay",
  redirect: "Alternate address / landmark",
  no_promise: "Policy guard (no discount)",
};

const AVATAR_CLASSES = ["avatar-orange", "avatar-green", "avatar-dark", "avatar-red", "avatar-amber"];

export const DOUBLE_CHECK_SVG =
  '<svg aria-hidden="true" class="msg-tick" viewBox="0 0 16 11" width="14" height="10" fill="none"><path d="M1.2 5.6L4.2 8.6L10.2 2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M5.4 8.6L7.4 8.6L13.6 2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function getInitials(name) {
  return (
    (name || "Customer")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() || "")
      .join("") || "CU"
  );
}

export function avatarColorClass(seed) {
  let hash = 0;
  for (const ch of String(seed || "x")) {
    hash = (hash * 31 + ch.charCodeAt(0)) % 997;
  }
  return AVATAR_CLASSES[hash % AVATAR_CLASSES.length];
}

export function humanIssue(code) {
  return ISSUE_LABELS[code] || code || "Delivery issue";
}

export function humanLang(code) {
  return LANG_LABELS[code] || code || "English";
}

export function humanPayment(mode) {
  return PAYMENT_LABELS[mode] || mode || "Cash on Delivery";
}

export function humanEvalAction(code) {
  return EVAL_ACTION_LABELS[code] || String(code || "").replaceAll("_", " ");
}

export function formatDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds || 0)));
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  const remSec = s % 60;
  if (mins < 60) return remSec ? `${mins}m ${remSec}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  if (hrs < 24) return remMin ? `${hrs}h ${remMin}m` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return remHrs ? `${days}d ${remHrs}h` : `${days}d`;
}

export function formatSignedInr(amount) {
  const val = Math.round(Number(amount || 0));
  if (val < 0) return `-₹${Math.abs(val).toLocaleString("en-IN")}`;
  return `₹${val.toLocaleString("en-IN")}`;
}

export function statusBadge(conv) {
  const s = conv.status || "open";
  const clsMap = {
    resolved: "badge-resolved",
    open: "badge-open",
    awaiting_confirmation: "badge-awaiting",
    escalated: "badge-escalated",
    rto_confirmed: "badge-rto",
    opted_out: "badge-opted",
  };
  return `<span class="badge ${clsMap[s] || "badge-neutral"}">${esc(STATUS_LABELS[s] || s)}</span>`;
}

export function formatTime(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return iso;
  }
}

/** Smoothly animate numeric KPI readout while respecting reduced-motion settings. */
export function animateCounter(el, targetValue, formatterFn) {
  if (!el) return;
  const prefersReduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  const target = Number(targetValue || 0);
  if (prefersReduced) {
    el.textContent = formatterFn(target);
    return;
  }
  const start = Number(el.dataset.prevNum ?? 0);
  if (start === target && el.textContent.trim() !== "0" && el.textContent.trim() !== "0%") {
    el.textContent = formatterFn(target);
    return;
  }
  el.dataset.prevNum = String(target);
  const duration = 520;
  const t0 = performance.now();
  function step(now) {
    const p = Math.min(1, (now - t0) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    const cur = start + (target - start) * eased;
    el.textContent = formatterFn(cur);
    if (p < 1) requestAnimationFrame(step);
    else el.textContent = formatterFn(target);
  }
  requestAnimationFrame(step);
}

export function runWithViewTransition(updateFn, focusTarget = null) {
  const prefersReduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  if (!document.startViewTransition || prefersReduced) {
    updateFn();
    focusTarget?.focus({ preventScroll: true });
    return;
  }
  const transition = document.startViewTransition(() => updateFn());
  transition.ready?.catch(() => { });
  transition.updateCallbackDone?.catch(() => { });
  transition.finished
    .catch(() => { })
    .finally(() => {
      if (focusTarget && !focusTarget.closest("[hidden]")) {
        focusTarget.focus({ preventScroll: true });
      }
    });
}

export function announce(msg) {
  if (typeof document.ariaNotify === "function") {
    try {
      document.ariaNotify(String(msg || ""));
      return;
    } catch {
      // Fall back to live region
    }
  }
  const announcer = document.getElementById("live-announcer");
  if (!announcer) return;
  announcer.textContent = "";
  setTimeout(() => {
    announcer.textContent = msg;
  }, 60);
}

if (typeof HTMLElement !== "undefined" && !Object.hasOwn(HTMLElement.prototype, "popover")) {
  import("https://unpkg.com/@oddbird/popover-polyfill@latest/dist/popover.min.js").catch(() => {});
}

export async function copyTextToClipboard(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.insetInlineStart = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

let _toastModalObsBound = false;

function _closeToastRegionIfEmpty(toastRegion) {
  if (!toastRegion || toastRegion.children.length > 0) return;
  toastRegion.classList.remove("is-visible");
  if (typeof toastRegion.hidePopover === "function") {
    try {
      toastRegion.hidePopover();
    } catch {
      // Ignore if already closed
    }
  }
}

function _bindToastModalObserver(toastRegion) {
  if (_toastModalObsBound || typeof MutationObserver === "undefined") return;
  _toastModalObsBound = true;
  const obs = new MutationObserver(() => {
    if (document.querySelector("dialog[open]") && toastRegion) {
      toastRegion.replaceChildren();
      _closeToastRegionIfEmpty(toastRegion);
    }
  });
  document.querySelectorAll("dialog").forEach((dlg) => {
    obs.observe(dlg, { attributes: true, attributeFilter: ["open"] });
  });
}

export function showToast(message) {
  const cleanMsg = String(message || "").trim();
  if (!cleanMsg) return;
  const toastRegion = document.getElementById("toast-region");
  if (!toastRegion) return;
  _bindToastModalObserver(toastRegion);
  announce(cleanMsg);
  if (document.querySelector("dialog[open]")) return;

  while (toastRegion.children.length >= 2) {
    toastRegion.firstElementChild?.remove();
  }

  const priorFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const item = document.createElement("div");
  item.className = "toast-item";
  const textSpan = document.createElement("span");
  textSpan.className = "toast-text";
  textSpan.textContent = cleanMsg;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "toast-close";
  closeBtn.setAttribute("aria-label", "Dismiss notification");
  closeBtn.textContent = "✕";

  let closed = false;
  const closeToast = (restoreFocus = false) => {
    if (closed) return;
    closed = true;
    const wasFocused = item.contains(document.activeElement);
    const nextSibling = item.nextElementSibling || item.previousElementSibling;
    item.classList.add("is-closing");
    setTimeout(() => {
      item.remove();
      _closeToastRegionIfEmpty(toastRegion);
      if (restoreFocus && wasFocused) {
        const nextBtn = nextSibling?.querySelector(".toast-close");
        if (nextBtn) nextBtn.focus();
        else if (priorFocus && document.contains(priorFocus)) priorFocus.focus();
      }
    }, 180);
  };
  closeBtn.addEventListener("click", () => closeToast(true));

  item.append(textSpan, closeBtn);
  toastRegion.appendChild(item);
  toastRegion.classList.add("is-visible");
  if (typeof toastRegion.showPopover === "function" && !toastRegion.matches(":popover-open")) {
    try {
      toastRegion.showPopover();
    } catch {
      // Fall back to .is-visible class
    }
  }

  let timer = setTimeout(() => closeToast(false), 3600);
  item.addEventListener("mouseenter", () => clearTimeout(timer));
  item.addEventListener("mouseleave", () => {
    clearTimeout(timer);
    timer = setTimeout(() => closeToast(false), 2200);
  });
  item.addEventListener("focusin", () => clearTimeout(timer));
  item.addEventListener("focusout", () => {
    clearTimeout(timer);
    timer = setTimeout(() => closeToast(false), 2200);
  });
}

export async function apiFetch(url, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 15000;
  const { timeoutMs: _drop, ...fetchOptions } = options;

  const attemptFetch = async () => {
    const ctrl = !fetchOptions.signal && typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl && timeoutMs > 0 ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    const opts = {
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(fetchOptions.headers || {}) },
      ...(ctrl ? { signal: ctrl.signal } : {}),
      ...fetchOptions,
    };
    try {
      return await fetch(url, opts);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  try {
    let resp;
    try {
      resp = await attemptFetch();
    } catch (firstErr) {
      if (firstErr?.name === "TypeError") {
        await new Promise((r) => setTimeout(r, 300));
        resp = await attemptFetch();
      } else {
        throw firstErr;
      }
    }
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
  } catch (err) {
    if (err?.name === "AbortError") {
      throw new Error("Server took too long to respond — please try again.");
    }
    if (err?.name === "TypeError") {
      throw new Error("Cannot reach Dellivery server on port 8000 — refresh page or ensure Uvicorn is running.");
    }
    throw err;
  }
}

/**
 * Subscribe to live workspace updates using a SharedWorker (one HTTP/1.1 SSE socket across all open tabs),
 * with a visibility-gated EventSource fallback so browser connections are never exhausted.
 */
export function createSharedRealtimeClient({ onConnected, onDisconnected, onUpdate }) {
  let closed = false;
  let workerPort = null;
  let fallbackEs = null;

  const stopFallback = () => {
    if (fallbackEs) {
      fallbackEs.close();
      fallbackEs = null;
    }
  };

  const onPageHide = () => close();
  window.addEventListener("pagehide", onPageHide);

  function close() {
    if (closed) return;
    closed = true;
    window.removeEventListener("pagehide", onPageHide);
    document.removeEventListener("visibilitychange", onVisibilityFallback);
    if (workerPort) {
      try {
        workerPort.postMessage({ type: "close" });
        workerPort.close();
      } catch {
        // Ignore worker teardown error
      }
      workerPort = null;
    }
    stopFallback();
    onDisconnected?.();
  }

  function startFallback() {
    if (closed || fallbackEs || typeof EventSource === "undefined" || document.hidden) return;
    const es = new EventSource("/api/events/stream");
    fallbackEs = es;
    es.addEventListener("connected", () => onConnected?.());
    es.onopen = () => onConnected?.();
    es.onerror = () => onDisconnected?.();
    es.addEventListener("update", (ev) => {
      let data = {};
      try {
        data = JSON.parse(ev.data || "{}");
      } catch {
        data = {};
      }
      onUpdate?.(data);
    });
  }

  function onVisibilityFallback() {
    if (document.hidden) {
      stopFallback();
    } else if (!workerPort) {
      startFallback();
    }
  }

  if (typeof SharedWorker !== "undefined") {
    try {
      const worker = new SharedWorker("/static/js/sse-worker.js?v=1", { name: "dellivery-sse-hub" });
      workerPort = worker.port;
      workerPort.onmessage = (ev) => {
        if (closed) return;
        const msg = ev.data || {};
        if (msg.type === "connected") onConnected?.();
        else if (msg.type === "disconnected") onDisconnected?.();
        else if (msg.type === "update") onUpdate?.(msg.data || {});
      };
      workerPort.start();
      return { close };
    } catch {
      workerPort = null;
    }
  }

  document.addEventListener("visibilitychange", onVisibilityFallback);
  startFallback();
  return { close };
}

export function attachImeSafeEnter(textarea, form) {
  if (!textarea || !form) return;
  textarea.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (event.isComposing || event.keyCode === 229) return;
      form.requestSubmit();
    }
  });
}

let sharedAudioCtx = null;
function getAudioCtx() {
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx) sharedAudioCtx = new Ctor();
  if (sharedAudioCtx.state === "suspended") {
    sharedAudioCtx.resume().catch(() => { });
  }
  return sharedAudioCtx;
}

/** Play a subtle Web Audio ringback chime when initiating an IVR call. */
export function playRingbackChime() {
  try {
    const ctx = getAudioCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    [0, 0.34].forEach((offset) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(440, now + offset);
      gain.gain.setValueAtTime(0.001, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.08, now + offset + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + 0.26);
    });
  } catch {
    // Ignore autoplay blocks
  }
}

/** Play authentic dual-tone DTMF keypad beep for digits 1, 2, or 3. */
export function playDtmfBeep(digit) {
  try {
    const ctx = getAudioCtx();
    if (!ctx) return;
    const freqs = {
      "1": [697, 1209],
      "2": [697, 1336],
      "3": [697, 1477],
    }[String(digit)] || [697, 1209];
    const now = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
    gain.connect(ctx.destination);
    freqs.forEach((f) => {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(f, now);
      osc.connect(gain);
      osc.start(now);
      osc.stop(now + 0.17);
    });
  } catch {
    // Ignore audio context restriction
  }
}

/** Speak text via Web Speech API reliably across Chromium/Safari voice-loading quirks. */
export function speakTextWithBrowserSpeech(text, langCode = "en", { onStart, onEnd, onError } = {}) {
  if (!text || !("speechSynthesis" in window)) {
    onError?.("Browser speech synthesis unavailable");
    return false;
  }
  const synth = window.speechSynthesis;
  try {
    synth.cancel();
    synth.resume();
  } catch {
    // Ignore cancel quirks
  }

  const targetLang = langCode === "ta" ? "ta-IN" : langCode === "hi" ? "hi-IN" : "en-IN";
  const prefix = targetLang.split("-")[0];

  const speakNow = () => {
    const voices = synth.getVoices ? synth.getVoices() : [];
    const exactVoice =
      voices.find((v) => v.lang.toLowerCase() === targetLang.toLowerCase()) ||
      voices.find((v) => v.lang.toLowerCase().startsWith(prefix)) ||
      voices.find((v) => v.lang.toLowerCase().includes("en-in")) ||
      voices[0] ||
      null;

    const u = new SpeechSynthesisUtterance(text);
    u.lang = exactVoice ? exactVoice.lang : targetLang;
    if (exactVoice) u.voice = exactVoice;
    u.rate = 0.98;
    u.onstart = () => onStart?.();
    u.onend = () => onEnd?.();
    u.onerror = (ev) => onError?.(ev?.error || "Speech failed");
    synth.speak(u);
  };

    setTimeout(() => {
      const voices = synth.getVoices ? synth.getVoices() : [];
      if (voices.length === 0 && "onvoiceschanged" in synth) {
        let ran = false;
        const done = () => {
          if (ran) return;
          ran = true;
          speakNow();
        };
        synth.addEventListener("voiceschanged", done, { once: true });
        setTimeout(done, 250);
      } else {
        speakNow();
      }
    }, 60);
    return true;
  }

/**
 * Sync ARIA invalid state, fallback validation classes, and polite announcements
 * after user interaction (`:user-invalid` guidance).
 */
export function initInteractiveValidation(root = document, announcerId = "live-announcer") {
  if (!root) return;
  const supportsUserInvalid = typeof CSS !== "undefined" && CSS.supports?.("selector(:user-invalid)");
  const dirtyState = new WeakMap();
  const flagged = new WeakSet();
  const announced = new WeakSet();
  let announceTimer = null;
  let announcedField = null;

  const linkError = (el, shown) => {
    const errorId = el.dataset?.error;
    if (!errorId) return;
    const ids = (el.getAttribute("aria-describedby") || "")
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length) el.setAttribute("aria-describedby", ids.join(" "));
    else el.removeAttribute("aria-describedby");
  };

  const announceError = (el) => {
    const errEl = el.dataset?.error ? document.getElementById(el.dataset.error) : null;
    const announcerEl = document.getElementById(announcerId);
    if (!errEl || !announcerEl) return;
    const labelText = el.labels?.[0]?.textContent?.trim() || "";
    const msg = errEl.textContent.replace(/\s+/g, " ").trim();
    clearTimeout(announceTimer);
    announcerEl.textContent = "";
    announcedField = el;
    announceTimer = setTimeout(() => {
      announcerEl.textContent = labelText ? `${labelText}: ${msg}` : msg;
    }, 450);
  };

  const syncAria = (el, announceErr = false) => {
    if (!el?.matches?.("input, select, textarea")) return;
    const invalid = supportsUserInvalid
      ? el.matches(":user-invalid")
      : Boolean(dirtyState.get(el)?.hasBlurred && !el.validity.valid);
    if (!supportsUserInvalid && dirtyState.get(el)?.hasBlurred) {
      el.classList.toggle("user-invalid-fallback", !el.validity.valid);
      el.classList.toggle("user-valid-fallback", el.validity.valid);
    }
    if (invalid) {
      if (announceErr && !announced.has(el)) {
        announceError(el);
        announced.add(el);
      }
      el.setAttribute("aria-invalid", "true");
      linkError(el, true);
      flagged.add(el);
    } else if (flagged.has(el) || el.getAttribute("aria-invalid") !== "true") {
      el.setAttribute("aria-invalid", "false");
      linkError(el, false);
      flagged.delete(el);
      announced.delete(el);
      if (announcedField === el) {
        clearTimeout(announceTimer);
        const announcerEl = document.getElementById(announcerId);
        if (announcerEl) announcerEl.textContent = "";
      }
    }
  };

  root.querySelectorAll("input, select, textarea").forEach((el) => {
    if (!el.hasAttribute("aria-invalid")) el.setAttribute("aria-invalid", "false");
  });

  root.addEventListener("blur", (e) => {
    const el = e.target;
    if (!el?.matches?.("input, select, textarea")) return;
    const st = dirtyState.get(el) || { hasInteracted: false, hasBlurred: false };
    st.hasBlurred = true;
    dirtyState.set(el, st);
    syncAria(el, true);
  }, true);

  root.addEventListener("input", (e) => {
    const el = e.target;
    if (!el?.matches?.("input, select, textarea")) return;
    const st = dirtyState.get(el) || { hasInteracted: false, hasBlurred: false };
    st.hasInteracted = true;
    dirtyState.set(el, st);
    if (el.hasAttribute("aria-invalid")) syncAria(el, false);
  });

  root.addEventListener("change", (e) => syncAria(e.target, true), true);
  root.addEventListener("invalid", (e) => {
    const el = e.target;
    dirtyState.set(el, { hasInteracted: true, hasBlurred: true });
    announced.add(el);
    syncAria(el, false);
  }, true);
  root.addEventListener("reset", (e) => {
    const controls = [...(e.target?.elements || [])];
    setTimeout(() => {
      controls.forEach((ctrl) => {
        dirtyState.delete(ctrl);
        ctrl.classList.remove("user-invalid-fallback", "user-valid-fallback");
        syncAria(ctrl, false);
      });
    });
  }, true);
}
