/** Shared API client, human-friendly formatting, toast notifications, and view-transition helpers. */

export const VIEW_META = {
  "view-inbox": {
    title: "Customer Inbox",
    subtitle: "Manage failed COD deliveries, step in manually, or test customer replies",
  },
  "view-overview": {
    title: "Impact Overview",
    subtitle: "Track rescued deliveries, language performance, and freight cost savings",
  },
  "view-whatsapp": {
    title: "Customer Chat Simulator",
    subtitle: "Preview the customer's WhatsApp experience across 4 regional languages",
  },
  "view-brands": {
    title: "Brand Rules",
    subtitle: "Tailor assistant voice, allowed customer actions, and fallback triggers per brand",
  },
  "view-eval": {
    title: "Quality & Pincodes",
    subtitle: "Audit 300 real customer dialogues and verify serviceability before updating addresses",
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
  awaiting_confirmation: "Waiting confirm",
  resolved: "Delivery rescued",
  escalated: "Team follow-up",
  rto_confirmed: "Return confirmed",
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

const AVATAR_CLASSES = ["avatar-teal", "avatar-amber", "avatar-blue", "avatar-rose", "avatar-violet"];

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

export function runWithViewTransition(updateFn, focusTarget = null) {
  const prefersReduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  if (!document.startViewTransition || prefersReduced) {
    updateFn();
    focusTarget?.focus({ preventScroll: true });
    return;
  }
  const transition = document.startViewTransition(() => updateFn());
  if (focusTarget) {
    transition.finished.finally(() => focusTarget.focus({ preventScroll: true }));
  }
}

export function announce(msg) {
  const announcer = document.getElementById("live-announcer");
  if (!announcer) return;
  announcer.textContent = "";
  setTimeout(() => {
    announcer.textContent = msg;
  }, 60);
}

export function showToast(message) {
  const toastRegion = document.getElementById("toast-region");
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

  let closed = false;
  const closeToast = () => {
    if (closed) return;
    closed = true;
    item.classList.add("is-closing");
    setTimeout(() => item.remove(), 220);
  };
  closeBtn.addEventListener("click", closeToast);

  item.append(textSpan, closeBtn);
  toastRegion.appendChild(item);
  announce(message);

  let timer = setTimeout(closeToast, 4000);
  item.addEventListener("focusin", () => clearTimeout(timer));
  item.addEventListener("focusout", () => {
    timer = setTimeout(closeToast, 2400);
  });
}

export async function apiFetch(url, options = {}) {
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
