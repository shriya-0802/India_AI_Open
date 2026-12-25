/** Shared API client, human-friendly labels, toast stack, and accessibility helpers. */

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
    subtitle: "Preview and test the automated WhatsApp customer journey in 4 languages",
  },
  "view-brands": {
    title: "Brand Rules",
    subtitle: "Configure voice tone, permitted actions, and fallback behavior per brand",
  },
  "view-eval": {
    title: "Quality & Pincodes",
    subtitle: "Run the 300-conversation benchmark and verify delivery pincode coverage",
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

const AVATAR_CLASSES = ["avatar-teal", "avatar-amber", "avatar-blue", "avatar-rose", "avatar-violet"];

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
