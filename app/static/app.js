/** Main application controller tying auth, 3-pane inbox, overview charts, simulator, brands, and eval. */

import {
  DOUBLE_CHECK_SVG,
  ROLE_PROFILES,
  VIEW_META,
  animateCounter,
  apiFetch,
  attachImeSafeEnter,
  avatarColorClass,
  copyTextToClipboard,
  createSharedRealtimeClient,
  esc,
  formatDuration,
  formatSignedInr,
  formatTime,
  getInitials,
  humanEvalAction,
  humanIssue,
  humanLang,
  humanPayment,
  initInteractiveValidation,
  playDtmfBeep,
  playRingbackChime,
  resolveRoleProfile,
  runWithViewTransition,
  showToast,
  speakTextWithBrowserSpeech,
  statusBadge,
} from "./js/api.js?v=23";
import {
  renderAccuracyGaugeSvg,
  renderBrandLeaderboard,
  renderDeskAttentionCard,
  renderHubNetworkCard,
  renderOutcomeBreakdown,
  renderPincodeRadarGraphic,
  renderRecoveryTrajectory,
  renderStageTracker,
  updateOverviewRing,
} from "./js/charts.js?v=21";

const EYE_OPEN_SVG =
  '<svg aria-hidden="true" viewBox="0 0 20 20" width="16" height="16" fill="none"><path d="M2.5 10s2.8-5 7.5-5 7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5Z" stroke="currentColor" stroke-width="1.5"/><circle cx="10" cy="10" r="2.2" stroke="currentColor" stroke-width="1.5"/></svg>';
const EYE_OFF_SVG =
  '<svg aria-hidden="true" viewBox="0 0 20 20" width="16" height="16" fill="none"><path d="M3.5 3.5l13 13M8.2 8.2a2.2 2.2 0 0 0 3.1 3.1M5.4 6.2C3.7 7.6 2.5 10 2.5 10s2.8 5 7.5 5c1.5 0 2.9-.4 4-.9m2.2-1.8c.8-.9 1.3-2.3 1.3-2.3s-2.8-5-7.5-5c-.7 0-1.4.1-2.1.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

const state = {
  user: null,
  roleProfile: ROLE_PROFILES.lead,
  activeView: "view-inbox",
  composeMode: "ops",
  conversations: [],
  overviewConversations: [],
  overviewBrand: "all",
  availableBrands: [],
  selectedId: null,
  selectedDetail: null,
  metrics: null,
  commandSummary: null,
  brands: [],
  selectedBrand: null,
  triageFilter: "all",
  timelineFilter: "all",
  pendingChatRequests: 0,
  aiStatus: null,
  audioBlobUrls: {},
  realtimeSource: null,
  realtimeTimer: null,
  lastLocalMutationAt: 0,
};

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

function setAuthMode(mode, animate = true) {
  const focusTarget = mode === "signin" ? document.getElementById("login-email") : document.getElementById("signup-name");
  const apply = () => {
    showAuthAlert("");
    authTabs.forEach((t) => {
      const isSelected = t.dataset.authMode === mode;
      t.setAttribute("aria-selected", isSelected ? "true" : "false");
      t.classList.toggle("active", isSelected);
    });
    loginForm.hidden = mode !== "signin";
    signupForm.hidden = mode !== "signup";
  };
  if (animate) {
    runWithViewTransition(apply, focusTarget);
  } else {
    apply();
  }
}

authTabs.forEach((t) => t.addEventListener("click", () => setAuthMode(t.dataset.authMode)));
document.querySelectorAll("[data-switch-auth]").forEach((btn) => {
  btn.addEventListener("click", () => setAuthMode(btn.dataset.switchAuth));
});

document.querySelectorAll(".pw-toggle").forEach((btn) => {
  btn.addEventListener("click", () => {
    const input = document.getElementById(btn.dataset.target);
    if (!input) return;
    const willReveal = input.type === "password";
    input.type = willReveal ? "text" : "password";
    btn.setAttribute("aria-pressed", String(willReveal));
    btn.innerHTML = willReveal ? EYE_OFF_SVG : EYE_OPEN_SVG;
    btn.setAttribute("aria-label", willReveal ? "Hide password" : "Show password");
  });
});

// Signup live password strength indicator
const signupPwInput = document.getElementById("signup-password");
const pwBar = document.getElementById("pw-strength-bar");
const pwLabel = document.getElementById("pw-strength-label");
if (signupPwInput && pwBar && pwLabel) {
  signupPwInput.addEventListener("input", () => {
    const val = signupPwInput.value || "";
    let score = 0;
    if (val.length >= 8) score += 1;
    if (/[A-Z]/.test(val) && /[a-z]/.test(val)) score += 1;
    if (/\d/.test(val)) score += 1;
    if (/[^A-Za-z0-9]/.test(val) || val.length >= 12) score += 1;

    const widths = ["0%", "28%", "55%", "80%", "100%"];
    const colors = ["#d5d7df", "#e23744", "#d97706", "#fc8019", "#0c831f"];
    const labels = ["Min 8 characters", "Too short / weak", "Fair password", "Strong password", "Excellent password"];
    pwBar.style.inlineSize = val.length === 0 ? "0%" : widths[score];
    pwBar.style.backgroundColor = colors[score];
    pwLabel.textContent = val.length === 0 ? labels[0] : labels[score];
  });
}

const signupRoleSelect = document.getElementById("signup-role");
const signupHubLabel = document.getElementById("signup-hub-label");
if (signupRoleSelect && signupHubLabel) {
  signupRoleSelect.addEventListener("change", () => {
    const val = signupRoleSelect.value.toLowerCase();
    signupHubLabel.textContent = val.includes("customer") ? "Delivery region / city" : "Delivery hub";
  });
}

function syncMobileNavClone() {
  if (!desktopNav || !mobileMount) return;
  mobileMount.innerHTML = "";
  const clone = desktopNav.cloneNode(true);
  clone.querySelectorAll("[id]").forEach((el) => {
    el.dataset.syncId = el.id;
    el.removeAttribute("id");
  });
  mobileMount.appendChild(clone);
  bindNavHandlers(mobileMount);
}

function applyRoleExperience(user, animateSwitch = true) {
  const profile = resolveRoleProfile(user);
  state.roleProfile = profile;
  document.body.dataset.roleKey = profile.key;

  const subEl = document.getElementById("sidebar-portal-subtitle");
  const pillEl = document.getElementById("sidebar-role-pill");
  if (subEl) subEl.textContent = profile.subtitle;
  if (pillEl) pillEl.textContent = profile.portalLabel;

  // Save default nav labels once before role-specific relabeling
  if (desktopNav) {
    const buttons = [...desktopNav.querySelectorAll(".nav-item")];
    buttons.forEach((btn) => {
      const lbl = btn.querySelector(".nav-label");
      if (lbl && !btn.dataset.defaultLabel) btn.dataset.defaultLabel = lbl.textContent;
    });

    const allowed = new Set(profile.allowedViews);
    const byView = new Map(buttons.map((b) => [b.dataset.view, b]));
    profile.navOrder.forEach((vId) => {
      const btn = byView.get(vId);
      if (btn) desktopNav.appendChild(btn);
    });
    buttons.forEach((btn) => {
      const vId = btn.dataset.view;
      btn.hidden = !allowed.has(vId);
      const lbl = btn.querySelector(".nav-label");
      if (lbl) lbl.textContent = profile.navLabels[vId] || btn.dataset.defaultLabel || lbl.textContent;
    });
    syncMobileNavClone();
  }

  const isCustomer = profile.key === "customer";
  const isBrand = profile.key === "brand";
  const isStaff = ["agent", "lead", "executive"].includes(profile.key);
  const isAdminLead = ["lead", "executive"].includes(profile.key);

  const tmsCard = document.getElementById("sidebar-tms-card");
  if (tmsCard) tmsCard.hidden = !(isAdminLead || isBrand);
  const openTmsBtn = document.getElementById("btn-open-tms-modal");
  if (openTmsBtn) openTmsBtn.hidden = !isAdminLead;
  const quickPullBtn = document.getElementById("btn-sidebar-quick-pull");
  if (quickPullBtn) quickPullBtn.hidden = !isAdminLead;
  const liveStrip = document.getElementById("tms-card-live-strip");
  if (liveStrip) liveStrip.hidden = !isAdminLead;
  const metaRow = document.getElementById("tms-card-meta-row");
  if (metaRow) metaRow.hidden = !isAdminLead;
  const cardRpm = document.getElementById("tms-card-rpm");
  if (cardRpm) cardRpm.hidden = !isAdminLead;
  const pillStatus = document.getElementById("health-pill");
  if (isBrand && pillStatus) {
    pillStatus.textContent = `${user?.entity_brand || "D2C"} · Brand Scope`;
  }

  const aiBtn = document.getElementById("btn-open-ai-modal");
  if (aiBtn) aiBtn.hidden = !isStaff;

  const custVoiceHdr = document.getElementById("btn-customer-voice-header");
  if (custVoiceHdr) custVoiceHdr.hidden = !isCustomer;

  const seedBtn = document.getElementById("btn-seed-pilot");
  if (seedBtn) seedBtn.hidden = !isStaff;

  const ovBrandSel = document.getElementById("ov-brand-filter");
  if (ovBrandSel) ovBrandSel.hidden = isBrand || isCustomer;
  const ovRemindBtn = document.getElementById("ov-btn-remind-pending");
  if (ovRemindBtn) ovRemindBtn.hidden = isBrand || isCustomer;
  const ovVoiceSweepBtn = document.getElementById("ov-btn-voice-sweep");
  if (ovVoiceSweepBtn) ovVoiceSweepBtn.hidden = !isAdminLead;
  const agentDeskStrip = document.getElementById("agent-desk-strip");
  if (agentDeskStrip) agentDeskStrip.hidden = profile.key !== "agent";
  const leadDispatchPanel = document.getElementById("lead-dispatch-panel");
  if (leadDispatchPanel) leadDispatchPanel.hidden = !isAdminLead;
  const execCmdPanel = document.getElementById("exec-command-panel");
  if (execCmdPanel) execCmdPanel.hidden = profile.key !== "executive";
  const teamWlCard = document.getElementById("team-workload-card");
  if (teamWlCard) teamWlCard.hidden = !isAdminLead;
  const claimBtn = document.getElementById("btn-claim-conv");
  if (claimBtn) claimBtn.hidden = !isStaff || isAdminLead;
  const assignSel = document.getElementById("assign-specialist-select");
  if (assignSel) assignSel.hidden = !isAdminLead;
  const priorityBtn = document.getElementById("btn-priority-toggle");
  if (priorityBtn) priorityBtn.hidden = !isStaff;
  const langSwitchSel = document.getElementById("ops-thread-lang");
  if (langSwitchSel) langSwitchSel.hidden = !isStaff;
  const triageWrap = document.getElementById("queue-triage-chips");
  if (triageWrap) triageWrap.hidden = !isStaff;
  state.triageFilter = "all";
  state.timelineFilter = "all";
  document.querySelectorAll(".triage-chip").forEach((c) => c.classList.toggle("is-active", c.dataset.triage === "all"));
  document.querySelectorAll(".tl-chip").forEach((c) => c.classList.toggle("is-active", c.dataset.tlSource === "all"));
  const brandSimCard = document.getElementById("brand-policy-tester");
  if (brandSimCard) brandSimCard.hidden = !(isBrand || isAdminLead);
  const brandWatchCard = document.getElementById("brand-watchlist-card");
  if (brandWatchCard) brandWatchCard.hidden = !(isBrand || isAdminLead);
  const inboxBrandSel = document.getElementById("filter-brand");
  if (inboxBrandSel) inboxBrandSel.hidden = isBrand || isCustomer;
  state.overviewBrand = "all";

  const exportBtn = document.getElementById("btn-export-csv");
  if (exportBtn) exportBtn.hidden = !isStaff;

  const newNdrBtn = document.getElementById("btn-sidebar-new-ndr");
  if (newNdrBtn) newNdrBtn.hidden = !isStaff;

  const resetProtoBtn = document.getElementById("btn-reset-prototype");
  if (resetProtoBtn) resetProtoBtn.hidden = isCustomer;
  const resetDbBtn = document.getElementById("btn-reset-db");
  if (resetDbBtn) resetDbBtn.hidden = !isAdminLead;

  const custWelcome = document.getElementById("customer-portal-welcome");
  if (custWelcome) custWelcome.hidden = !isCustomer;
  const custHeading = document.getElementById("customer-welcome-heading");
  if (custHeading && user?.full_name) {
    const first = user.full_name.trim().split(/\s+/)[0];
    custHeading.textContent = `Welcome back, ${first}! Manage your deliveries`;
  }

  const waLaunchForm = document.getElementById("wa-quickstart-form");
  if (waLaunchForm) waLaunchForm.hidden = isCustomer || isBrand;
  const toggleWaBtn = document.getElementById("btn-toggle-wa-state");
  if (toggleWaBtn) toggleWaBtn.hidden = isCustomer || isBrand;
  const waDrawer = document.getElementById("wa-state-drawer");
  if (waDrawer && (isCustomer || isBrand)) waDrawer.hidden = true;

  const waListTitle = document.getElementById("wa-list-heading");
  const waListSub = document.getElementById("wa-list-sub");
  if (waListTitle) {
    waListTitle.textContent = isCustomer ? "My Delivery Holds" : isBrand ? `${user?.entity_brand || "Brand"} Threads` : "Customer Threads";
  }
  if (waListSub) {
    waListSub.textContent = isCustomer
      ? "Select any parcel below to pick a delivery slot or start a call"
      : isBrand
        ? "Masked shopper previews scoped strictly to your brand"
        : "Switch shoppers or start a fresh test conversation";
  }

  const evalAuditCard = document.getElementById("eval-audit-card");
  if (evalAuditCard) evalAuditCard.hidden = !isAdminLead;

  switchView(profile.defaultView, animateSwitch);
}

function enterWorkspace(user) {
  const profile = resolveRoleProfile(user);
  if (profile.key === "customer") {
    window.location.assign(user?.portal_path || "/customer");
    return;
  }
  state.user = user;
  state.roleProfile = profile;
  runWithViewTransition(() => {
    authScreen.hidden = true;
    appShell.hidden = false;
    document.getElementById("user-initials").textContent = getInitials(user.full_name);
    document.getElementById("user-display-name").textContent = user.full_name || "Operator";
    document.getElementById("user-display-sub").textContent = `${user.role || "Ops"} · ${user.hub || "Gurugram"}`;
    applyRoleExperience(user, false);
  }, document.getElementById("view-title"));
  loadInitialWorkspace().catch((err) => console.error(err));
}

function exitWorkspace() {
  disconnectRealtimeStream();
  state.user = null;
  state.selectedId = null;
  state.selectedDetail = null;
  state.conversations = [];
  state.overviewConversations = [];
  state.overviewBrand = "all";
  state.availableBrands = [];
  state.metrics = null;
  state.commandSummary = null;
  state.brands = [];
  state.selectedBrand = null;
  state.triageFilter = "all";
  state.timelineFilter = "all";
  state.selectedBrand = null;
  state.roleProfile = ROLE_PROFILES.lead;
  delete document.body.dataset.roleKey;
  appShell.hidden = true;
  authScreen.hidden = false;
  setAuthMode("signin", false);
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

// Interactive Role Spotlight & Showcase Motion Control (Partner Sign-In)
const PARTNER_AUTH_LENSES = {
  lead: {
    badge: "Team Lead View · Gurugram",
    title: "Fatima checks in with morning riders & confirms shopper slots cleanly",
    meta: "Every missed parcel turned into a smiling second knock",
    chatQ: '"Kal subah 10 AM bhej dein?"',
    chatA: "Shopper confirmed · Slot locked ✓",
    heroHeading: "Every brand promise, kept warmly at the doorstep.",
    heroCopy: "Speak to shoppers in English, Hinglish, Hindi, or Tamil so everyone gets their parcel at a time that actually works for them.",
    highlights: [
      { title: "4 Languages", desc: "Natural shopper conversations" },
      { title: "1-Tap Slots", desc: "Morning, afternoon & evening" },
      { title: "Happy Buyers", desc: "Clear landmarks & easy online pay" },
    ],
  },
  agent: {
    badge: "Care Specialist View · Daily Queue",
    title: "Karan answers shoppers politely in Hindi, Tamil & Hinglish in seconds",
    meta: "Confirm apartment landmarks or send a gentle reminder anytime",
    chatQ: '"நாளை காலை 9–1 மணி சரிதான்!"',
    chatA: "Morning delivery confirmed ✓",
    heroHeading: "Warm, stress-free conversations with every buyer.",
    heroCopy: "Switch seamlessly between chat replies and helpful phone check-ins so busy shoppers can reschedule in seconds.",
    highlights: [
      { title: "One Queue", desc: "Priority shoppers clearly lined up" },
      { title: "Landmark Help", desc: "Verify building & gate notes live" },
      { title: "Friendly Call", desc: "Kind voice check when chat is quiet" },
    ],
  },
  brand: {
    badge: "Brand Store Partner · boAt",
    title: "Neha sees delighted boAt buyers confirming drop times across cities",
    meta: "Shopper phone & street details always stay private & protected",
    chatQ: '"Paid ₹1,299 online via UPI!"',
    chatA: "Ready for smooth doorstep handoff ✓",
    heroHeading: "Delight your D2C customers from cart to doorbell.",
    heroCopy: "Personalize your store voice, let buyers pay online anytime, and track every order brought safely home.",
    highlights: [
      { title: "Your Brand Voice", desc: "Custom tone & preferred languages" },
      { title: "Privacy First", desc: "Personal numbers kept protected" },
      { title: "Instant Online Pay", desc: "Shoppers switch from cash in 1 tap" },
    ],
  },
  executive: {
    badge: "City Operations View · All 4 Hubs",
    title: "Ritu oversees Bengaluru, Mumbai, Gurugram & Chennai hubs in real time",
    meta: "Calm daily coordination from morning dispatch to evening drop",
    chatQ: '"All afternoon hub slots confirmed ✓"',
    chatA: "Seamless delivery across 4 cities",
    heroHeading: "A calm, clear view across every neighborhood hub.",
    heroCopy: "See how every store and regional crew collaborates so more parcels arrive smiling on the very next knock.",
    highlights: [
      { title: "4-City Pulse", desc: "Bengaluru, Mumbai, Delhi NCR, Chennai" },
      { title: "Team Coordination", desc: "Share morning workload effortlessly" },
      { title: "Clear Milestones", desc: "Every delivery step visible live" },
    ],
  },
  shopper: {
    badge: "Shopper Self-Service Preview",
    title: "Ananya picks tomorrow morning for her parcel while shopping boAt & Plum",
    meta: "9 AM – 9 PM slots · Pin main gate · Pay via GPay or PhonePe",
    chatQ: '"Please leave parcel at main gate"',
    chatA: "Drop-off note saved for rider ✓",
    heroHeading: "Missed the doorbell? Your parcel waits for your schedule.",
    heroCopy: "Choose morning, afternoon, or evening, pin your landmark on the map, or browse loved Indian D2C brands.",
    highlights: [
      { title: "Your Schedule", desc: "Pick convenient 9 AM – 9 PM slots" },
      { title: "Exact Drop Pin", desc: "Gate, guard, or neighbor notes" },
      { title: "Zero Extra Fee", desc: "Pay safely online anytime" },
    ],
  },
};

function applyPartnerLens(lensKey) {
  const data = PARTNER_AUTH_LENSES[lensKey] || PARTNER_AUTH_LENSES.lead;
  const effectiveTab = lensKey === "shopper" ? "lead" : lensKey;
  document.querySelectorAll("#partner-lens-bar .role-lens-pill").forEach((pill) => {
    const active = pill.dataset.lens === effectiveTab;
    pill.classList.toggle("active", active);
    pill.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.querySelectorAll(".demo-login-btn").forEach((chip) => {
    chip.classList.toggle("is-previewing", chip.dataset.lens === lensKey);
  });
  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  setText("partner-spot-badge", data.badge);
  setText("partner-spot-title", data.title);
  setText("partner-spot-meta", data.meta);
  setText("partner-chat-greeting", data.chatQ);
  setText("partner-chat-reply", data.chatA);
  setText("partner-hero-heading", data.heroHeading);
  setText("partner-hero-copy", data.heroCopy);
  const grid = document.getElementById("partner-highlights-grid");
  if (grid && Array.isArray(data.highlights)) {
    grid.innerHTML = data.highlights
      .map((item) => `<div class="showcase-metric"><strong>${esc(item.title)}</strong><span>${esc(item.desc)}</span></div>`)
      .join("");
  }
}

document.querySelectorAll("#partner-lens-bar .role-lens-pill").forEach((pill) => {
  pill.addEventListener("click", () => applyPartnerLens(pill.dataset.lens));
});
document.querySelectorAll(".demo-login-btn[data-lens]").forEach((chip) => {
  chip.addEventListener("mouseenter", () => applyPartnerLens(chip.dataset.lens));
  chip.addEventListener("focus", () => applyPartnerLens(chip.dataset.lens));
});

const partnerMotionToggle = document.getElementById("partner-motion-toggle");
if (partnerMotionToggle && authScreen) {
  partnerMotionToggle.addEventListener("click", () => {
    const paused = authScreen.classList.toggle("motion-paused");
    partnerMotionToggle.textContent = paused ? "Play motion" : "Pause motion";
  });
}

initInteractiveValidation(authScreen, "live-announcer");

document.getElementById("btn-logout").addEventListener("click", async () => {
  await apiFetch("/api/auth/logout", { method: "POST" }).catch(() => { });
  runWithViewTransition(() => exitWorkspace(), document.getElementById("login-email"));
});

// ---------- NAVIGATION & SIDEBAR ----------

const mobileDrawer = document.getElementById("mobile-nav-drawer");
const mobileMount = document.getElementById("mobile-nav-mount");
const desktopNav = document.querySelector(".sidebar-nav");
const leftSidebar = document.getElementById("left-sidebar");
const btnToggleSidebar = document.getElementById("btn-toggle-sidebar");
const btnOpenMobileNav = document.getElementById("btn-open-mobile-nav");

function applySidebarCollapsed(collapsed) {
  if (!leftSidebar || !appShell) return;
  appShell.classList.toggle("sidebar-collapsed", collapsed);
  if (btnToggleSidebar) {
    btnToggleSidebar.setAttribute("aria-expanded", String(!collapsed));
    btnToggleSidebar.setAttribute("aria-label", collapsed ? "Expand side panel" : "Collapse side panel");
  }
  try {
    localStorage.setItem("dellivery_sidebar_collapsed", collapsed ? "1" : "0");
  } catch {
    // Ignore storage quota errors
  }
}

try {
  if (localStorage.getItem("dellivery_sidebar_collapsed") === "1") {
    applySidebarCollapsed(true);
  }
} catch {
  // Ignore unavailable storage
}

btnToggleSidebar?.addEventListener("click", () => {
  applySidebarCollapsed(!appShell.classList.contains("sidebar-collapsed"));
});

mobileDrawer?.addEventListener("close", () => {
  btnOpenMobileNav?.setAttribute("aria-expanded", "false");
});

function switchView(viewId, animate = true) {
  const apply = () => {
    state.activeView = viewId;
    document.querySelectorAll(".app-view").forEach((v) => {
      v.hidden = v.id !== viewId;
    });
    document.querySelectorAll(".nav-item").forEach((btn) => {
      const isCur = btn.dataset.view === viewId;
      if (isCur) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
      btn.classList.toggle("active", isCur);
    });
    const roleMeta = state.roleProfile?.viewMetaOverrides?.[viewId];
    const meta = roleMeta || VIEW_META[viewId] || VIEW_META["view-inbox"];
    document.getElementById("view-title").textContent = meta.title;
    document.getElementById("view-subtitle").textContent = meta.subtitle;
  };

  if (mobileDrawer.open) mobileDrawer.close();
  if (animate) runWithViewTransition(apply, document.getElementById("view-title"));
  else apply();

  if (viewId === "view-overview" && state.metrics) renderOverview(state.metrics);
  if (viewId === "view-brands") {
    if (state.brands.length === 0) loadBrands();
    else renderBrandWatchlist();
  }
  if (viewId === "view-whatsapp") renderWhatsAppChannelList();
  if (viewId === "view-inbox" && !state.selectedDetail && state.conversations.length > 0) {
    selectConversation(state.selectedId || state.conversations[0].id).catch((err) => showToast(err.message));
  }
}

function bindNavHandlers(container) {
  container.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });
}

if (desktopNav) {
  bindNavHandlers(desktopNav);
  syncMobileNavClone();
}

btnOpenMobileNav?.addEventListener("click", () => {
  btnOpenMobileNav.setAttribute("aria-expanded", "true");
  mobileDrawer.showModal();
});
document.getElementById("btn-close-mobile-nav").addEventListener("click", () => mobileDrawer.close());

// ---------- HEALTH, METRICS & OVERVIEW ----------

function updateAiStatusUI(aiStatus) {
  state.aiStatus = aiStatus || {};
  const pillBtn = document.getElementById("btn-open-ai-modal");
  const pillLabel = document.getElementById("ai-pill-label");
  const curText = document.getElementById("ai-current-status");
  const modelSel = document.getElementById("ai-chat-model");
  const ttsSel = document.getElementById("ai-tts-model");
  const enabled = Boolean(aiStatus?.enabled);

  if (pillBtn) pillBtn.classList.toggle("is-live", enabled);
  if (pillLabel) pillLabel.textContent = enabled ? `Gemini AI · ${aiStatus.model || "Active"}` : "Connect Gemini AI";
  if (curText) {
    curText.textContent = enabled
      ? `Connected (${aiStatus.provider} · ${aiStatus.model} · Voice: ${aiStatus.tts_model}) Key ${aiStatus.key_masked}`
      : "No active Gemini API key — deterministic engine + browser voice active.";
  }
  if (modelSel && aiStatus?.model && [...modelSel.options].some((o) => o.value === aiStatus.model)) {
    modelSel.value = aiStatus.model;
  }
  if (ttsSel && aiStatus?.tts_model && [...ttsSel.options].some((o) => o.value === aiStatus.tts_model)) {
    ttsSel.value = aiStatus.tts_model;
  }
}

function syncBrandDropdownOptions(metricsByBrand = {}) {
  const discovered = Object.keys(metricsByBrand || {}).filter(Boolean);
  const combined = [...new Set([...(state.availableBrands || []), ...discovered])].sort((a, b) => a.localeCompare(b));
  state.availableBrands = combined;

  const syncSelect = (selId, currentVal, allLabel) => {
    const sel = document.getElementById(selId);
    if (!sel) return;
    const targetVal = combined.includes(currentVal) ? currentVal : "all";
    sel.innerHTML = [
      `<option value="all">${allLabel}</option>`,
      ...combined.map((b) => `<option value="${esc(b)}">${esc(b)}</option>`),
    ].join("");
    sel.value = targetVal;
  };

  syncSelect("ov-brand-filter", state.overviewBrand || "all", "All Partner Brands");
  const curInboxBrand = document.getElementById("filter-brand")?.value || "all";
  syncSelect("filter-brand", curInboxBrand, "All brands");
}

async function refreshHealthAndMetrics() {
  const brandScope = state.user?.role_key !== "brand" && state.overviewBrand && state.overviewBrand !== "all"
    ? state.overviewBrand
    : "";
  const metricsUrl = brandScope ? `/api/metrics?brand=${encodeURIComponent(brandScope)}` : "/api/metrics";
  const convUrl = brandScope ? `/api/conversations?limit=200&brand=${encodeURIComponent(brandScope)}` : "/api/conversations?limit=200";
  const isStaff = ["agent", "lead", "executive"].includes(state.roleProfile?.key);
  const [health, metrics, convRes, cmdRes] = await Promise.all([
    apiFetch("/api/health"),
    apiFetch(metricsUrl),
    apiFetch(convUrl).catch(() => null),
    isStaff ? apiFetch(brandScope ? `/api/ops/command-summary?brand=${encodeURIComponent(brandScope)}` : "/api/ops/command-summary").catch(() => null) : Promise.resolve(null),
  ]);
  state.metrics = metrics;
  if (cmdRes) state.commandSummary = cmdRes;
  syncBrandDropdownOptions(metrics.by_brand);
  if ((metrics?.total_conversations || 0) === 0 && !brandScope) {
    state.availableBrands = [];
    syncBrandDropdownOptions({});
  }
  if (convRes?.conversations) {
    state.overviewConversations = convRes.conversations;
  } else if ((metrics?.total_conversations || 0) === 0) {
    state.overviewConversations = [];
  }

  const isAdminLead = ["lead", "executive"].includes(state.roleProfile?.key);
  const tmsCard = document.getElementById("sidebar-tms-card");
  const dot = document.getElementById("tms-dot");
  const pill = document.getElementById("health-pill");
  const openTmsBtn = document.getElementById("btn-open-tms-modal");
  const quickPullBtn = document.getElementById("btn-sidebar-quick-pull");
  const cardRpm = document.getElementById("tms-card-rpm");
  const cardMetaRow = document.getElementById("tms-card-meta-row");
  const cardMeta = document.getElementById("tms-card-meta");
  const cardOutboxChip = document.getElementById("tms-card-outbox-chip");
  const liveStrip = document.getElementById("tms-card-live-strip");
  const autoPollBtn = document.getElementById("btn-sidebar-autopoll");

  const hasKey = Boolean(health.has_tms_api_key);
  const isLocal = health.tms_mode === "local_sandbox";
  const rl = health.rate_limit || {};
  const ob = health.outbox_stats || {};

  if (tmsCard) tmsCard.classList.toggle("is-live", hasKey && isAdminLead);

  if (hasKey) {
    dot?.classList.add("is-live");
    if (pill) pill.textContent = isLocal ? "Local TMS" : "TMS Live";
    if (openTmsBtn) openTmsBtn.textContent = "Manage TMS";
  } else {
    dot?.classList.remove("is-live");
    if (pill) pill.textContent = "Local Pilot Mode";
    if (openTmsBtn) openTmsBtn.textContent = "Connect Live TMS";
  }

  if (isAdminLead) {
    if (quickPullBtn) quickPullBtn.hidden = !hasKey;
    if (liveStrip) liveStrip.hidden = !hasKey;
    if (cardRpm) {
      cardRpm.hidden = !hasKey;
      cardRpm.textContent = `${rl.used ?? 0}/${rl.limit ?? 29} rpm`;
    }
    if (cardMetaRow) cardMetaRow.hidden = false;
    if (cardMeta) {
      cardMeta.textContent = hasKey
        ? (isLocal ? `${health.tms_key_masked || "Local"} · /v1` : (health.tms_key_masked || "Configured"))
        : "No TMS key active";
    }
    if (cardOutboxChip) {
      const failTag = ob.failed ? ` · ${ob.failed} err` : "";
      cardOutboxChip.textContent = `${ob.succeeded ?? 0} synced${failTag}`;
    }
    if (autoPollBtn) {
      const autoOn = Boolean(health.auto_poll_tms);
      autoPollBtn.setAttribute("aria-pressed", autoOn ? "true" : "false");
      autoPollBtn.textContent = autoOn ? `Auto-Poll: ${health.poll_interval_seconds || 25}s` : "Auto-Poll: Off";
    }
  } else {
    if (quickPullBtn) quickPullBtn.hidden = true;
    if (liveStrip) liveStrip.hidden = true;
    if (cardRpm) cardRpm.hidden = true;
    if (cardMetaRow) cardMetaRow.hidden = true;
  }

  const baseInput = document.getElementById("modal-tms-base-url");
  if (baseInput && document.activeElement !== baseInput && health.tms_base_url) {
    baseInput.value = health.tms_base_url;
  }
  const autoSwitch = document.getElementById("tms-autopoll-switch");
  if (autoSwitch) autoSwitch.checked = Boolean(health.auto_poll_tms);

  const diagRpm = document.getElementById("tms-diag-rpm");
  if (diagRpm) diagRpm.textContent = `${rl.used ?? 0} / ${rl.limit ?? 29} rpm`;
  const diagOutbox = document.getElementById("tms-diag-outbox");
  if (diagOutbox) {
    diagOutbox.textContent = `${ob.succeeded ?? 0} ok` + (ob.failed ? ` · ${ob.failed} fail` : ob.pending ? ` · ${ob.pending} pending` : "");
  }
  const diagLastPoll = document.getElementById("tms-diag-last-poll");
  if (diagLastPoll) {
    diagLastPoll.textContent = health.last_poll_at
      ? `${formatTime(health.last_poll_at)}${health.last_poll_summary ? ` (${health.last_poll_summary.created ?? 0} new)` : ""}`
      : "Never";
  }
  const diagLat = document.getElementById("tms-diag-latency");
  if (diagLat && !diagLat.dataset.measured) {
    diagLat.textContent = hasKey ? (isLocal ? "Local Sandbox" : "CloudFront Ready") : "Disconnected";
  }

  const tmsStat = document.getElementById("tms-key-status");
  if (tmsStat) {
    if (hasKey) {
      const modeLabel = isLocal ? "Local TMS Sandbox" : "Hosted CloudFront TMS";
      tmsStat.textContent = `Active: ${health.tms_key_masked || "Configured"} · ${modeLabel} (${health.tms_base_url})`;
    } else {
      tmsStat.textContent = `No TMS key saved yet · Paste a tms_... key or click Create Sandbox Key`;
    }
  }

  updateAiStatusUI(health.ai_status);

  document.querySelectorAll('#nav-badge-open, [data-sync-id="nav-badge-open"]').forEach((badgeEl) => {
    badgeEl.textContent = metrics.total_conversations;
  });
  if (state.user?.role_key === "brand" && pill) {
    pill.textContent = `${state.user.entity_brand || "D2C"} · Brand Scope`;
  }
  renderOverview(metrics);
  if (state.activeView === "view-brands" && state.brands.length) renderBrandWatchlist();
}

async function openInboxFiltered({ status = "all", reason = "all", lang = "all", brand = "all", needsHuman = false, search = "", selectId = null } = {}) {
  if (state.roleProfile?.key === "brand") {
    if (selectId) {
      switchView("view-whatsapp");
      await selectConversation(selectId).catch((err) => showToast(err.message));
      return;
    }
    switchView("view-brands");
    if (status && status !== "all") {
      const watchSel = document.getElementById("brand-watch-status");
      if (watchSel && [...watchSel.options].some((o) => o.value === status)) watchSel.value = status;
    }
    renderBrandWatchlist();
    return;
  }
  const fSearch = document.getElementById("filter-search");
  const fStatus = document.getElementById("filter-status");
  const fReason = document.getElementById("filter-reason");
  const fLang = document.getElementById("filter-lang");
  const fBrand = document.getElementById("filter-brand");
  const fHuman = document.getElementById("filter-needs-human");
  if (fSearch) fSearch.value = search;
  if (fStatus) fStatus.value = status;
  if (fReason) fReason.value = reason;
  if (fLang) fLang.value = lang;
  if (fBrand) fBrand.value = state.availableBrands.includes(brand) ? brand : "all";
  if (fHuman) fHuman.checked = Boolean(needsHuman);
  switchView("view-inbox");
  await loadQueue({ fromFilter: !selectId }).catch((err) => showToast(err.message));
  if (selectId) {
    await selectConversation(selectId).catch((err) => showToast(err.message));
  }
}

document.getElementById("ov-btn-open-queue")?.addEventListener("click", () => openInboxFiltered({ status: "open" }));
document.getElementById("ov-btn-escalated-queue")?.addEventListener("click", () => openInboxFiltered({ needsHuman: true }));
document.getElementById("ov-btn-view-all-inbox")?.addEventListener("click", () => openInboxFiltered({}));

document.getElementById("ov-brand-filter")?.addEventListener("change", (e) => {
  state.overviewBrand = e.target.value || "all";
  refreshHealthAndMetrics().catch((err) => showToast(err.message));
});

document.getElementById("ov-btn-remind-pending")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const prevText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Reminding…";
  try {
    const brandArg = state.overviewBrand && state.overviewBrand !== "all" ? state.overviewBrand : null;
    const res = await apiFetch("/api/conversations/remind-pending", {
      method: "POST",
      body: JSON.stringify({ brand: brandArg, limit: 25 }),
    });
    state.lastLocalMutationAt = Date.now();
    await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
    showToast(
      res.sent_count > 0
        ? `Sent 1 reminder to ${res.sent_count} waiting customer${res.sent_count === 1 ? "" : "s"}`
        : "No unanswered open orders eligible for a reminder right now"
    );
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = prevText;
  }
});

document.getElementById("ov-btn-copy-shift")?.addEventListener("click", async () => {
  const m = state.metrics;
  if (!m) {
    showToast("Load sample deliveries first to build shift report");
    return;
  }
  const hub = state.user?.hub || "Gurugram NDR Desk";
  const who = state.user?.full_name || "Fatima Khan";
  const scope = state.overviewBrand && state.overviewBrand !== "all" ? ` (${state.overviewBrand})` : "";
  const pendingRows = (state.overviewConversations || [])
    .filter((c) => ["escalated", "open", "awaiting_confirmation"].includes(c.status) || c.handed_to_ops)
    .slice(0, 5)
    .map((c) => `- ${c.awb} (${c.brand} · ${c.customer_name || "Customer"}): ${c.status}`)
    .join("\n");
  const summary = [
    `Dellivery COD Recovery Shift Report${scope}`,
    `Lead: ${who} · ${hub}`,
    `Contacted: ${m.contacted} | Rescued: ${m.rescued_count} (${m.rescued_pct}%) | Team Follow-up: ${m.escalated_count} | RTO: ${m.rto_count}`,
    `Net Freight Saved: ₹${Math.round(m.net_savings_inr || 0)} (Spend ₹${Math.round(m.total_cost_inr || 0)} vs ₹${m.assumed_rto_cost_inr || 175}/RTO)`,
    pendingRows ? `Priority Open Threads:\n${pendingRows}` : "Priority Open Threads: None",
  ].join("\n");
  const ok = await copyTextToClipboard(summary);
  showToast(ok ? "Copied shift handover summary to clipboard" : "Could not access clipboard");
});

document.getElementById("ov-btn-voice-sweep")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const prevText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Calling…";
  try {
    const brandArg = state.overviewBrand && state.overviewBrand !== "all" ? state.overviewBrand : null;
    const res = await apiFetch("/api/conversations/voice-sweep", {
      method: "POST",
      body: JSON.stringify({ brand: brandArg, limit: 15 }),
    });
    state.lastLocalMutationAt = Date.now();
    await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
    showToast(
      res.triggered_count > 0
        ? `Triggered ${res.triggered_count} automated IVR voice call${res.triggered_count === 1 ? "" : "s"}`
        : "No unanswered voice-eligible orders right now"
    );
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = prevText;
  }
});

document.getElementById("btn-exec-goto-eval")?.addEventListener("click", () => switchView("view-eval"));

document.getElementById("btn-exec-save-rto")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const sel = document.getElementById("exec-rto-cost-select");
  const cost = Number(sel?.value || 175);
  btn.disabled = true;
  try {
    await apiFetch("/api/ops/policy", {
      method: "POST",
      body: JSON.stringify({ assumed_rto_cost_inr: cost }),
    });
    state.lastLocalMutationAt = Date.now();
    await refreshHealthAndMetrics();
    showToast(`Applied national RTO benchmark ₹${cost} / order`);
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btn-exec-toggle-autopoll")?.addEventListener("click", (e) => {
  const isOn = e.currentTarget.getAttribute("aria-pressed") === "true";
  toggleTmsAutoPoll(!isOn, e.currentTarget);
});

document.getElementById("btn-exec-retry-outbox")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    const res = await apiFetch("/api/tms/outbox/retry", { method: "POST" });
    state.lastLocalMutationAt = Date.now();
    await refreshHealthAndMetrics();
    showToast(
      res.retried > 0
        ? `Retried ${res.retried} write-backs: ${res.succeeded} succeeded`
        : "All remote TMS write-backs are already synced"
    );
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("exec-scale-select")?.addEventListener("change", () => {
  renderExecScaleProjection(state.metrics || {});
});

document.getElementById("btn-lead-auto-assign")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const fb = document.getElementById("lead-assign-feedback");
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Distributing…";
  try {
    const brandArg = state.overviewBrand && state.overviewBrand !== "all" ? state.overviewBrand : null;
    const res = await apiFetch("/api/ops/auto-distribute", {
      method: "POST",
      body: JSON.stringify({ brand: brandArg, limit: 12 }),
    });
    state.lastLocalMutationAt = Date.now();
    await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
    if (fb) {
      fb.hidden = false;
      const distText = Object.entries(res.distribution || {})
        .map(([name, cnt]) => `${name.split(" ")[0]}: ${cnt}`)
        .join(" · ");
      fb.textContent = res.assigned_count > 0
        ? `Assigned ${res.assigned_count} open holds (${distText})`
        : "All active holds are already assigned";
    }
    showToast(
      res.assigned_count > 0
        ? `Balanced ${res.assigned_count} unclaimed orders across desk specialists`
        : "No unclaimed active orders right now"
    );
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
});

document.getElementById("btn-exec-export-brief")?.addEventListener("click", () => {
  const m = state.metrics;
  if (!m) {
    showToast("Load sample deliveries first to generate Executive Brief");
    return;
  }
  const cmd = state.commandSummary || {};
  const scope = state.overviewBrand && state.overviewBrand !== "all" ? state.overviewBrand : "All Partner Brands";
  const topBrands = Object.entries(m.by_brand || {})
    .sort((a, b) => (b[1].rescued || 0) - (a[1].rescued || 0))
    .slice(0, 8)
    .map(([b, v]) => `- **${b}**: ${v.rescued}/${v.total} rescued (${v.rto || 0} RTO, ${v.escalated || 0} desk)`)
    .join("\n");
  const teamLines = (cmd.team_workload || [])
    .map((t) => `- **${t.name}** (${t.role}): ${t.rescued} rescued · ${t.active} active · ${t.escalated} desk`)
    .join("\n");
  const md = [
    `# Dellivery National COD Recovery Executive Brief`,
    `- **Generated by:** ${state.user?.full_name || "Ritu Malhotra"} (${state.user?.role || "Head of Last-Mile Ops"})`,
    `- **Scope:** ${scope}`,
    `- **RTO Cost Benchmark:** ₹${m.assumed_rto_cost_inr || 175} / order`,
    ``,
    `## Shift Recovery Summary`,
    `- **Contacted:** ${m.contacted}`,
    `- **Rescued:** ${m.rescued_count} (${m.rescued_pct}%)`,
    `- **Net Freight Saved:** ₹${Math.round(m.net_savings_inr || 0)} (Spend ₹${Math.round(m.total_cost_inr || 0)})`,
    `- **Median Turnaround:** ${formatDuration(m.median_time_to_resolve_sec || 0)}`,
    ``,
    `## SLA & Infrastructure Posture`,
    `- Unclaimed active orders: ${cmd.sla?.unclaimed_open ?? 0}`,
    `- Voice IVR eligible: ${cmd.sla?.voice_eligible_open ?? 0}`,
    `- Outbox ledger: ${cmd.outbox_stats?.succeeded ?? 0} ok / ${cmd.outbox_stats?.failed ?? 0} failed`,
    ``,
    `## Partner Brand Performance`,
    topBrands || "- No brand orders loaded",
    ``,
    `## Ownership & Automation Attribution`,
    teamLines || "- No assignments recorded",
    ``,
  ].join("\n");
  const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `dellivery-executive-brief-${new Date().toISOString().slice(0, 10)}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast("Downloaded Executive Brief (.md)");
});

function renderOverview(m) {
  const firstName = (state.user?.full_name || "Fatima").trim().split(/\s+/)[0];
  const hour = new Date().getHours();
  const salutation = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const greetEl = document.getElementById("ov-greeting");
  if (greetEl) {
    greetEl.textContent = state.user?.role_key === "brand"
      ? `${salutation}, ${firstName} · ${state.user?.entity_brand || "Brand Desk"}`
      : `${salutation}, ${firstName}`;
  }
  const metaEl = document.getElementById("ov-shift-meta");
  if (metaEl) {
    const hub = state.user?.hub || "Gurugram NDR Desk";
    metaEl.textContent = `${hub} · ${new Date().toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })}`;
  }
  const sumEl = document.getElementById("ov-shift-summary");
  if (sumEl) {
    const total = m.total_conversations || 0;
    const activeCount = (m.open_count || 0) + (m.awaiting_confirmation_count || 0);
    const savedStr = formatSignedInr(Math.round(m.net_savings_inr || 0));
    sumEl.textContent = total
      ? `${m.rescued_count || 0} of ${total} recovered (${savedStr} net saved) · ${activeCount} waiting on reply · ${m.escalated_count || 0} in desk queue`
      : "No active COD delivery holds right now — load sample orders or connect your TMS key to begin today's shift.";
  }

  animateCounter(document.getElementById("kpi-contacted"), m.contacted || 0, (v) => String(Math.round(v)));
  const openTotal = (m.open_count || 0) + (m.awaiting_confirmation_count || 0);
  const openPill = document.getElementById("kpi-open-pill");
  if (openPill) openPill.textContent = `${openTotal} open`;
  document.getElementById("kpi-open-sub").textContent = `${m.open_count} waiting reply · ${m.awaiting_confirmation_count} confirming`;

  animateCounter(
    document.getElementById("kpi-rescued"),
    m.rescued_pct || 0,
    (v) => `${(Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, "")}%`
  );
  const rescuedBar = document.getElementById("kpi-rescued-bar");
  if (rescuedBar) rescuedBar.style.inlineSize = `${Math.min(100, Math.max(0, Number(m.rescued_pct || 0)))}%`;
  const rescuedPill = document.getElementById("kpi-rescued-pill");
  if (rescuedPill) rescuedPill.textContent = `${m.rescued_count || 0} recovered`;
  document.getElementById("kpi-rescued-sub").textContent = `${m.rescued_count} rescued via chat or IVR`;

  animateCounter(document.getElementById("kpi-ttr"), m.median_time_to_resolve_sec || 0, (v) => formatDuration(Math.round(v)));
  const slaPill = document.getElementById("kpi-sla-pill");
  if (slaPill) {
    slaPill.textContent = (m.median_time_to_resolve_sec || 0) <= 300 ? "Within 5m SLA" : "Needs attention";
  }
  document.getElementById("kpi-resolved-sub").textContent = `${m.resolved_pct}% closed · Avg ${formatDuration(m.avg_time_to_resolve_sec)}`;

  animateCounter(document.getElementById("kpi-savings"), m.net_savings_inr || 0, (v) => formatSignedInr(Math.round(v)));
  const unitPill = document.getElementById("kpi-rto-unit");
  if (unitPill) unitPill.textContent = `₹${m.assumed_rto_cost_inr || 175} / RTO`;
  document.getElementById("kpi-cost-sub").textContent = `₹${m.avg_cost_per_rescued_inr} cost / rescue vs ₹${m.assumed_rto_cost_inr} RTO`;

  updateOverviewRing(m.rescued_pct);
  const ringSub = document.getElementById("ov-ring-sub");
  if (ringSub) {
    ringSub.textContent = `${m.rescued_count || 0} rescued · ${openTotal} active · ${m.escalated_count || 0} desk · ${m.rto_count || 0} RTO`;
  }

  const overviewRows = (m.total_conversations || 0) === 0
    ? []
    : (state.overviewConversations?.length ? state.overviewConversations : state.conversations);
  renderOutcomeBreakdown(document.getElementById("dist-bars"), m, (st) => openInboxFiltered({ status: st }));
  renderRecoveryTrajectory(document.getElementById("trajectory-mount"), m);
  renderDeskAttentionCard(
    document.getElementById("desk-attention-mount"),
    overviewRows,
    avatarColorClass,
    getInitials,
    (cid) => openInboxFiltered({ selectId: cid })
  );
  renderHubNetworkCard(
    document.getElementById("hub-network-mount"),
    m,
    overviewRows,
    (city) => openInboxFiltered({ search: city })
  );
  renderBrandLeaderboard(
    document.getElementById("brand-perf-grid"),
    m.by_brand,
    avatarColorClass,
    getInitials,
    m.assumed_rto_cost_inr || 175,
    (brand) => openInboxFiltered({ brand })
  );

  const renderMetricTable = (elId, map, labelFn, filterType) => {
    const el = document.getElementById(elId);
    const entries = Object.entries(map || {}).sort((a, b) => (b[1].total || 0) - (a[1].total || 0));
    if (entries.length === 0) {
      el.innerHTML = '<tr><td colspan="5" class="muted-xs">Load sample deliveries from the header to view analytics.</td></tr>';
      return;
    }
    el.innerHTML = entries
      .map(([k, v]) => {
        const total = Math.max(1, v.total || 0);
        const rescued = v.rescued || 0;
        const escalated = v.escalated || 0;
        const rto = v.rto || 0;
        const rescueShare = Math.round((rescued / total) * 100);
        const dotTone = rescueShare >= 40 ? "#0c831f" : rescueShare > 0 ? "#fc8019" : "#9ca3af";
        return `
          <tr class="clickable-metric-row" data-metric-kind="${esc(filterType)}" data-metric-key="${esc(k)}" title="Click to view these orders in Inbox">
            <th scope="row">${esc(labelFn(k))}</th>
            <td class="num-col mono-num">
              <span class="table-rate-cell">
                <i class="legend-dot" style="background:${dotTone}" aria-hidden="true"></i>
                <strong class="${rescueShare >= 40 ? "text-green" : ""}">${rescueShare}%</strong>
              </span>
            </td>
            <td class="num-col mono-num"><strong>${rescued}</strong>/${v.total}</td>
            <td class="num-col mono-num">${escalated}</td>
            <td class="num-col mono-num">${rto}</td>
          </tr>
        `;
      })
      .join("");

    el.querySelectorAll("[data-metric-key]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const key = tr.dataset.metricKey;
        if (tr.dataset.metricKind === "lang") openInboxFiltered({ lang: key });
        else openInboxFiltered({ reason: key });
      });
    });
  };

  renderMetricTable("table-by-lang", m.by_language, humanLang, "lang");
  renderMetricTable("table-by-reason", m.by_reason, humanIssue, "reason");
  renderExecutiveAndTeamCommand(m);
}

function renderExecScaleProjection(m) {
  const mult = Number(document.getElementById("exec-scale-select")?.value || 1);
  const rescuesEl = document.getElementById("exec-proj-rescues");
  const savingsEl = document.getElementById("exec-proj-savings");
  const costEl = document.getElementById("exec-proj-cost");
  const projRescues = Math.round((m?.rescued_count || 0) * mult);
  const projSavings = Math.round((m?.net_savings_inr || 0) * mult);
  const avgCost = Number(m?.avg_cost_per_rescued_inr || 0).toFixed(2);
  if (rescuesEl) rescuesEl.textContent = projRescues.toLocaleString("en-IN");
  if (savingsEl) savingsEl.textContent = formatSignedInr(projSavings);
  if (costEl) costEl.textContent = `₹${avgCost}`;
}

function renderExecutiveAndTeamCommand(m) {
  const cmd = state.commandSummary;
  const unclaimedEl = document.getElementById("exec-unclaimed-val");
  const voiceEl = document.getElementById("exec-voice-ready-val");
  const outboxEl = document.getElementById("exec-outbox-val");
  const rpmEl = document.getElementById("exec-rpm-val");
  const rtoSel = document.getElementById("exec-rto-cost-select");
  const aiPostureEl = document.getElementById("exec-ai-posture");
  const execAutoPollBtn = document.getElementById("btn-exec-toggle-autopoll");

  // Agent Shift Scorecard strip (Karan Malhotra)
  const agentClaimed = document.getElementById("agent-kpi-claimed");
  const agentRescued = document.getElementById("agent-kpi-rescued");
  const agentUrgent = document.getElementById("agent-kpi-urgent");
  const agentUnclaimed = document.getElementById("agent-kpi-unclaimed");
  if (cmd) {
    if (agentClaimed) agentClaimed.textContent = String(cmd.my_summary?.claimed_total ?? 0);
    if (agentRescued) agentRescued.textContent = String(cmd.my_summary?.claimed_rescued ?? 0);
    if (agentUrgent) agentUrgent.textContent = String(cmd.my_summary?.urgent_count ?? 0);
    if (agentUnclaimed) agentUnclaimed.textContent = String(cmd.sla?.unclaimed_open ?? 0);

    if (unclaimedEl) unclaimedEl.textContent = String(cmd.sla?.unclaimed_open ?? 0);
    if (voiceEl) voiceEl.textContent = String(cmd.sla?.voice_eligible_open ?? 0);
    if (outboxEl) {
      const ob = cmd.outbox_stats || {};
      outboxEl.textContent = `${ob.succeeded ?? 0} ok${ob.failed ? ` · ${ob.failed} fail` : ""}`;
    }
    if (rpmEl) {
      const rl = cmd.rate_limit || {};
      rpmEl.textContent = `${rl.used ?? 0} / ${rl.limit ?? 29}`;
    }
    if (aiPostureEl) {
      const aiOn = Boolean(cmd.ai_status?.enabled);
      aiPostureEl.textContent = aiOn ? `Gemini Live · ${cmd.ai_status?.model || "flash-lite"}` : "Guardrail Ready";
    }
    if (execAutoPollBtn) {
      const apOn = Boolean(cmd.auto_poll_tms);
      execAutoPollBtn.setAttribute("aria-pressed", String(apOn));
      execAutoPollBtn.textContent = apOn ? "Auto-Poll: On" : "Auto-Poll: Off";
    }
    if (rtoSel && cmd.assumed_rto_cost_inr) {
      const val = String(Math.round(cmd.assumed_rto_cost_inr));
      if (![...rtoSel.options].some((o) => o.value === val)) {
        const opt = document.createElement("option");
        opt.value = val;
        opt.textContent = `₹${val} / RTO`;
        rtoSel.appendChild(opt);
      }
      rtoSel.value = val;
    }
  }
  renderExecScaleProjection(m);

  // Lead Dispatch Urgent Watch & Pincode Hotspots (Fatima / Ritu)
  const urgentWrap = document.getElementById("lead-urgent-list");
  if (urgentWrap) {
    const urgents = cmd?.urgent_orders || [];
    urgentWrap.innerHTML = urgents.length
      ? urgents
          .map(
            (u) => `
              <button type="button" class="lead-chip-btn is-urgent" data-urgent-id="${esc(u.id)}">
                <span class="mono-num">${esc(u.awb)}</span> · ${esc(u.customer_name || u.brand)}
              </button>
            `
          )
          .join("")
      : `<span class="muted-xs">No urgent escalations flagged right now.</span>`;
    urgentWrap.querySelectorAll("[data-urgent-id]").forEach((btn) => {
      btn.addEventListener("click", () => openInboxFiltered({ selectId: btn.dataset.urgentId }));
    });
  }

  const hotspotWrap = document.getElementById("lead-hotspot-list");
  if (hotspotWrap) {
    const spots = cmd?.pincode_hotspots || [];
    hotspotWrap.innerHTML = spots.length
      ? spots
          .map(
            (h) => `
              <button type="button" class="lead-chip-btn" data-hotspot-pin="${esc(h.pincode)}">
                <span class="mono-num">${esc(h.pincode)}</span> · ${esc(h.city)} (${h.open} open)
              </button>
            `
          )
          .join("")
      : `<span class="muted-xs">No high-failure pincode clusters detected.</span>`;
    hotspotWrap.querySelectorAll("[data-hotspot-pin]").forEach((btn) => {
      btn.addEventListener("click", () => openInboxFiltered({ search: btn.dataset.hotspotPin }));
    });
  }

  const wlMount = document.getElementById("team-workload-mount");
  if (!wlMount) return;
  const team = cmd?.team_workload || [];
  if (!team.length) {
    wlMount.innerHTML = `<p class="muted-xs">Load deliveries or assign orders in Inbox to view team &amp; automation attribution.</p>`;
    return;
  }
  wlMount.innerHTML = `
    <div class="team-wl-list">
      ${team
        .map((row) => {
          const avCls = row.key === "__ai_autopilot__" ? "avatar-green" : row.key === "__unassigned_desk__" ? "avatar-amber" : avatarColorClass(row.name);
          const initials = row.key === "__ai_autopilot__" ? "AI" : row.key === "__unassigned_desk__" ? "DQ" : getInitials(row.name);
          return `
            <button type="button" class="team-wl-row team-wl-row-btn" data-owner-key="${esc(row.key)}">
              <div class="team-wl-left">
                <span class="avatar-circle avatar-sm ${avCls}" aria-hidden="true">${esc(initials)}</span>
                <div class="team-wl-meta">
                  <strong>${esc(row.name)}</strong>
                  <span class="muted-xs">${esc(row.role)}</span>
                </div>
              </div>
              <div class="team-wl-nums mono-num">
                <span class="text-green"><strong>${row.rescued}</strong> rescued</span>
                <span>${row.active} active</span>
                ${row.escalated ? `<span class="badge badge-escalated">${row.escalated} desk</span>` : ""}
              </div>
            </button>
          `;
        })
        .join("")}
    </div>
  `;
  wlMount.querySelectorAll(".team-wl-row-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const ownerKey = (btn.dataset.ownerKey || "").toLowerCase();
      if (ownerKey === "__unassigned_desk__") {
        await openInboxFiltered({ status: "escalated" });
        return;
      }
      if (ownerKey === "__ai_autopilot__") {
        await openInboxFiltered({ status: "resolved" });
        return;
      }
      const pool = state.overviewConversations?.length ? state.overviewConversations : state.conversations;
      const firstMatch = (pool || []).find((c) => (c.draft?.assigned_specialist?.email || "").toLowerCase() === ownerKey);
      if (state.user?.email && state.user.email.toLowerCase() === ownerKey) {
        state.triageFilter = "mine";
        document.querySelectorAll(".triage-chip").forEach((c) => c.classList.toggle("is-active", c.dataset.triage === "mine"));
      }
      await openInboxFiltered({ selectId: firstMatch?.id || null });
    });
  });
}

// ---------- QUEUE LIST & CONVERSATION INBOX ----------

function getPortalScopedConversations() {
  if (state.roleProfile?.key !== "customer") return state.conversations;
  const firstName = (state.user?.full_name || "").trim().split(/\s+/)[0]?.toLowerCase();
  if (!firstName) return state.conversations;
  const mine = state.conversations.filter((c) => (c.customer_name || "").toLowerCase().includes(firstName));
  return mine.length > 0 ? mine : state.conversations;
}

function syncCustomerPortalKpis() {
  const scopedCust = getPortalScopedConversations();
  const custOpen = document.getElementById("cust-kpi-open");
  const custRescued = document.getElementById("cust-kpi-rescued");
  const custUpi = document.getElementById("cust-kpi-upi");
  if (custOpen && custRescued && custUpi) {
    custOpen.textContent = scopedCust.filter((c) => ["open", "awaiting_confirmation"].includes(c.status)).length;
    custRescued.textContent = scopedCust.filter((c) => c.status === "resolved").length;
    custUpi.textContent = scopedCust.filter((c) => c.payment_mode === "PREPAID_PENDING").length;
  }
  return scopedCust;
}

async function loadQueue({ fromFilter = false } = {}) {
  const params = new URLSearchParams();
  const q = document.getElementById("filter-search").value.trim();
  const status = document.getElementById("filter-status").value;
  const reason = document.getElementById("filter-reason").value;
  const lang = document.getElementById("filter-lang").value;
  const brand = document.getElementById("filter-brand")?.value || "all";
  const needsHuman = document.getElementById("filter-needs-human").checked;

  if (q) params.set("search", q);
  if (status !== "all") params.set("status", status);
  if (reason !== "all") params.set("reason_code", reason);
  if (lang !== "all") params.set("language", lang);
  if (brand !== "all") params.set("brand", brand);
  if (needsHuman) params.set("needs_human", "true");

  const clearBtn = document.getElementById("btn-clear-filters");
  if (clearBtn) {
    clearBtn.hidden = !(q || status !== "all" || reason !== "all" || lang !== "all" || brand !== "all" || needsHuman);
  }

  const data = await apiFetch(`/api/conversations?${params.toString()}`);
  state.conversations = data.conversations || [];
  renderQueueList();
  renderWhatsAppChannelList();
  if (state.metrics) renderOverview(state.metrics);
  if (state.activeView === "view-brands" && state.brands.length) renderBrandWatchlist();

  const scopedCust = syncCustomerPortalKpis();

  const pickList = state.roleProfile?.key === "customer" ? scopedCust : state.conversations;
  if (!state.selectedId && pickList.length > 0) {
    await selectConversation(pickList[0].id);
  } else if (fromFilter && state.selectedId && !pickList.some((c) => c.id === state.selectedId)) {
    if (pickList.length > 0) {
      await selectConversation(pickList[0].id);
    } else {
      showEmptyInboxSelection();
    }
  } else if (!state.selectedId && pickList.length === 0) {
    showEmptyInboxSelection();
  }
}

function showEmptyInboxSelection() {
  document.getElementById("detail-empty").hidden = false;
  document.getElementById("detail-center").hidden = true;
  document.getElementById("context-empty").hidden = false;
  document.getElementById("context-panel").hidden = true;
}

function getFilteredQueueConversations() {
  const mode = state.triageFilter || "all";
  const myEmail = (state.user?.email || "").trim().toLowerCase();
  return (state.conversations || []).filter((c) => {
    const owner = c.draft?.assigned_specialist;
    if (mode === "mine") return owner && String(owner.email || "").toLowerCase() === myEmail;
    if (mode === "unclaimed") return !owner?.name;
    if (mode === "reminded") return Boolean(c.reminder_sent && c.status === "open");
    return true;
  });
}

function renderQueueList() {
  const listEl = document.getElementById("queue-list");
  const visible = getFilteredQueueConversations();
  document.getElementById("queue-count").textContent = `${visible.length} deliveries`;

  if (visible.length === 0) {
    listEl.innerHTML = state.triageFilter !== "all"
      ? '<div class="empty-list-msg">No matching orders in this triage view. Switch back to All orders above.</div>'
      : '<div class="empty-list-msg">No matching deliveries. Clear filters or load sample deliveries.</div>';
    return;
  }

  listEl.innerHTML = visible
    .map((c) => {
      const selected = c.id === state.selectedId ? "true" : "false";
      const time = c.last_message ? formatTime(c.last_message.created_at) : formatTime(c.created_at);
      const cname = c.customer_name || "Customer";
      const itemText = c.items && c.items[0] ? `${c.items[0].name} · ` : "";
      const avClass = avatarColorClass(cname + c.brand);
      const ownerName = c.draft?.assigned_specialist?.name;
      const ownerTag = ownerName ? ` · Owner: ${ownerName.split(" ")[0]}` : "";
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
              <span class="queue-issue-text">${esc(humanIssue(c.reason_code))} · ${esc(humanLang(c.language))}${esc(ownerTag)}</span>
              ${statusBadge(c)}
            </span>
          </span>
        </button>
      `;
    })
    .join("");

  listEl.querySelectorAll(".queue-row").forEach((btn) => {
    btn.addEventListener("click", () => selectConversation(btn.dataset.convId).catch((err) => showToast(err.message)));
  });
}

function renderWhatsAppChannelList() {
  const listEl = document.getElementById("wa-thread-list");
  if (!listEl) return;
  const rows = getPortalScopedConversations();
  const countBadge = document.getElementById("wa-thread-count");
  if (countBadge) countBadge.textContent = String(rows.length);
  if (rows.length === 0) {
    listEl.innerHTML = '<div class="empty-list-msg">No delivery holds found right now.</div>';
    return;
  }
  listEl.innerHTML = rows
    .map((c) => {
      const selected = c.id === state.selectedId ? "true" : "false";
      const cname = c.customer_name || "Customer";
      const avClass = avatarColorClass(cname + c.brand);
      return `
        <button type="button" class="queue-row wa-strip-card" role="option" data-conv-id="${esc(c.id)}" aria-selected="${selected}">
          <span class="avatar-circle avatar-sm ${avClass}" aria-hidden="true">${esc(getInitials(cname))}</span>
          <span class="queue-row-body">
            <span class="queue-row-top">
              <span class="queue-customer">${esc(cname)}</span>
              ${statusBadge(c)}
            </span>
            <span class="queue-order-line">${esc(c.brand)} · ${esc(humanLang(c.language))}</span>
          </span>
        </button>
      `;
    })
    .join("");
  listEl.querySelectorAll(".queue-row").forEach((btn) => {
    btn.addEventListener("click", () => selectConversation(btn.dataset.convId).catch((err) => showToast(err.message)));
  });
  const activeCard = listEl.querySelector('.queue-row[aria-selected="true"]');
  if (activeCard && state.activeView === "view-whatsapp") {
    activeCard.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

async function selectConversation(convId, syncTms = false) {
  state.selectedId = convId;
  renderQueueList();
  renderWhatsAppChannelList();

  const detail = await apiFetch(`/api/conversations/${encodeURIComponent(convId)}?sync_tms=${syncTms ? "true" : "false"}`);
  state.selectedDetail = detail;
  if (detail?.conversation) {
    const idx = state.conversations.findIndex((x) => x.id === convId);
    if (idx >= 0) {
      state.conversations[idx] = { ...state.conversations[idx], ...detail.conversation };
      renderQueueList();
      renderWhatsAppChannelList();
      syncCustomerPortalKpis();
    }
  }
  renderInboxDetail(detail);
  renderWhatsAppView(detail);
}

function buildMessagesHtml(messages) {
  const datePill = '<div class="stream-date-pill">Today · COD Recovery Outreach</div>';
  const bubbles = (messages || [])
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
      const ticks = m.sender === "customer" ? "" : DOUBLE_CHECK_SVG;
      return `
        <div class="msg-bubble ${cls}" lang="${esc(m.language === "hi" || m.language === "ta" ? m.language : "en")}">
          ${esc(m.text)}
          <span class="msg-meta">${esc(who)} · ${esc(formatTime(m.created_at))} ${ticks}</span>
        </div>
      `;
    })
    .join("");
  return datePill + bubbles;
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
  const assigned = c.draft?.assigned_specialist;
  if (assigned?.name) badges.push(`<span class="badge badge-neutral">Owner: ${esc(assigned.name)}</span>`);
  const isUrgent = c.draft?.priority_flag?.level === "urgent";
  if (isUrgent) badges.push('<span class="badge badge-rto">URGENT</span>');
  if (c.human_takeover) badges.push('<span class="badge badge-escalated">Human handling</span>');
  if (c.opted_out) badges.push('<span class="badge badge-rto">Unsubscribed (STOP)</span>');
  document.getElementById("det-badges").innerHTML = badges.join(" ");

  const prioBtn = document.getElementById("btn-priority-toggle");
  if (prioBtn) {
    prioBtn.setAttribute("aria-pressed", String(isUrgent));
    prioBtn.textContent = isUrgent ? "Urgent ✓" : "Mark Urgent";
  }
  const langSwitchSel = document.getElementById("ops-thread-lang");
  if (langSwitchSel && c.language) {
    langSwitchSel.value = ["en", "hinglish", "hi", "ta"].includes(c.language) ? c.language : "en";
  }

  const myEmail = (state.user?.email || "").trim().toLowerCase();
  const isMine = Boolean(assigned?.email && assigned.email.toLowerCase() === myEmail);
  const claimBtn = document.getElementById("btn-claim-conv");
  if (claimBtn) {
    claimBtn.textContent = isMine ? "Release Claim" : assigned?.name ? "Reclaim for Me" : "Claim for Shift";
  }
  const assignSel = document.getElementById("assign-specialist-select");
  if (assignSel) {
    const curEmail = (assigned?.email || "").toLowerCase();
    assignSel.value = [...assignSel.options].some((o) => o.value.toLowerCase() === curEmail) ? curEmail : "";
  }
  renderOpsMacros(c);

  document.getElementById("btn-takeover").hidden = Boolean(c.human_takeover || c.opted_out);
  document.getElementById("btn-release").hidden = Boolean(!c.human_takeover || c.opted_out);
  const remBtn = document.getElementById("btn-reminder");
  const isFinal = ["resolved", "rto_confirmed", "opted_out"].includes(c.status);
  remBtn.disabled = Boolean(c.reminder_sent || c.opted_out || isFinal);
  remBtn.textContent = c.reminder_sent ? "Reminder sent (1/1)" : isFinal ? "Delivery finalized" : "Send reminder (1 max)";
  document.getElementById("btn-voice-call").disabled = Boolean(c.opted_out);

  document.querySelectorAll(".ops-quick-action").forEach((btn) => {
    const active = c.outcome_action === btn.dataset.action && ["resolved", "rto_confirmed"].includes(c.status);
    btn.setAttribute("aria-pressed", String(active));
  });
  const chosenDtmf = voice_calls?.[0]?.dtmf_choice || null;
  document.querySelectorAll(".dtmf-btn, .portal-dtmf-btn").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(Boolean(chosenDtmf && btn.dataset.digit === String(chosenDtmf))));
  });

  renderStageTracker(document.getElementById("stage-tracker-mount"), c, messages);

  const feed = document.getElementById("det-transcript");
  feed.innerHTML = buildMessagesHtml(messages);
  feed.scrollTop = feed.scrollHeight;

  const composerInput = document.getElementById("inbox-composer-input");
  const sendBtn = document.getElementById("btn-inbox-send");
  composerInput.disabled = Boolean(c.opted_out);
  sendBtn.disabled = Boolean(c.opted_out);

  const itemSummary = c.items && c.items.length ? c.items.map((it) => `${it.name} ×${it.qty || 1}`).join(", ") : "Standard parcel";
  const prefs = c.draft?.delivery_preferences || null;
  const prefTags = [];
  if (prefs?.drop_spot && prefs.drop_spot !== "Customer Doorstep") prefTags.push(`Drop: ${prefs.drop_spot}`);
  if (prefs?.leave_at_gate) prefTags.push("Leave at gate");
  if (prefs?.call_before_arrival) prefTags.push("Call first");
  if (prefs?.no_doorbell) prefTags.push("Silent drop");
  if (prefs?.safe_drop_otp) prefTags.push("Safe-Drop PIN");
  if (prefs?.alternate_contact) prefTags.push(`Alt: ${prefs.alternate_contact}`);
  if (prefs?.delivery_note) prefTags.push(prefs.delivery_note);
  const receiptTxn = c.draft?.payment_receipt?.txn_id || c.outcome_payload?.txn_id;

  document.getElementById("prop-grid").innerHTML = `
    <dt>Issue</dt><dd>${esc(humanIssue(c.reason_code))}</dd>
    <dt>Brand</dt><dd>${esc(c.brand)}</dd>
    <dt>Items</dt><dd>${esc(itemSummary)}</dd>
    <dt>Payment</dt><dd>₹${Math.round(c.cod_amount || 0)} · ${esc(humanPayment(c.payment_mode))}${receiptTxn ? ` <span class="badge badge-resolved mono-num">${esc(receiptTxn)}</span>` : c.payment_link ? ` <a href="${esc(c.payment_link)}" target="_blank" rel="noopener noreferrer" class="inline-verify-btn">Pay link ↗</a>` : ""}</dd>
    <dt>Address</dt><dd>${esc(c.address_line1 || "—")}</dd>
    <dt>Pincode</dt><dd class="mono-num">${esc(c.pincode || "—")} ${c.pincode ? '<button type="button" id="btn-inline-pin-verify" class="inline-verify-btn">Check</button>' : ""}</dd>
    ${prefTags.length ? `<dt>Rider Note</dt><dd>${esc(prefTags.join(" · "))}</dd>` : ""}
    <dt>Waybill</dt><dd class="mono-num">${esc(c.awb)}</dd>
    <dt>Outreach</dt><dd class="mono-num">₹${(c.cost_inr || 0).toFixed(2)}</dd>
  `;

  const opsDateSel = document.getElementById("ops-date-select");
  if (opsDateSel && Array.isArray(c.working_dates) && c.working_dates.length) {
    const prevDate = opsDateSel.value;
    opsDateSel.innerHTML = c.working_dates
      .map((d) => `<option value="${esc(d.date)}">${esc(d.label)}</option>`)
      .join("");
    if (prevDate && c.working_dates.some((d) => d.date === prevDate)) {
      opsDateSel.value = prevDate;
    }
  }

  const inlinePinBtn = document.getElementById("btn-inline-pin-verify");
  if (inlinePinBtn && c.pincode) {
    inlinePinBtn.addEventListener("click", async () => {
      inlinePinBtn.disabled = true;
      try {
        const r = await apiFetch(`/api/pincodes/${encodeURIComponent(c.pincode)}`);
        showToast(`Pincode ${r.pincode}: ${r.serviceable ? "Serviceable" : "Not serviceable"} (${r.source})`);
      } catch (err) {
        showToast(err.message);
      } finally {
        inlinePinBtn.disabled = false;
      }
    });
  }

  // Sync inline address edit form values whenever thread changes
  const addrForm = document.getElementById("ops-address-edit-form");
  const addrToggle = document.getElementById("btn-ops-edit-addr");
  if (addrForm) addrForm.hidden = true;
  if (addrToggle) addrToggle.setAttribute("aria-expanded", "false");
  const addrLine = document.getElementById("ops-addr-line1");
  const addrLm = document.getElementById("ops-addr-landmark");
  const addrCity = document.getElementById("ops-addr-city");
  const addrPin = document.getElementById("ops-addr-pin");
  const addrFb = document.getElementById("ops-addr-feedback");
  if (addrLine) addrLine.value = c.address_line1 || "";
  if (addrLm) addrLm.value = c.draft?.landmark || "";
  if (addrCity) addrCity.value = c.city || "";
  if (addrPin) addrPin.value = c.pincode || "";
  if (addrFb) addrFb.hidden = true;

  // Render internal desk handover notes (private to Ops team)
  const notesList = document.getElementById("ops-notes-list");
  if (notesList) {
    const notes = c.draft?.internal_notes || [];
    notesList.innerHTML = notes.length
      ? notes
          .slice()
          .reverse()
          .map(
            (n) => `
              <li class="ops-note-item">
                <div class="ops-note-head">
                  <strong>${esc(n.author || "Partner Desk")}</strong>
                  <span class="muted-xs mono-num">${esc(formatTime(n.created_at))}</span>
                </div>
                <p>${esc(n.note)}</p>
              </li>
            `
          )
          .join("")
      : `<li class="ops-note-empty muted-xs">No shift notes yet for this order.</li>`;
  }

  const voicePanel = document.getElementById("voice-panel");
  const voiceEq = document.getElementById("voice-eq");
  const voiceBadge = document.getElementById("voice-status-badge");
  const voiceAudioEl = document.getElementById("voice-audio-player");
  if (voice_calls && voice_calls.length > 0) {
    voicePanel.hidden = false;
    document.getElementById("voice-script-preview").textContent = voice_calls[0].script;
    voiceEq.classList.toggle("is-playing", voice_calls[0].status === "initiated");
    if (voiceBadge) {
      voiceBadge.textContent = voice_calls[0].status === "completed" ? `DTMF ${voice_calls[0].dtmf_choice || "OK"}` : "Ready";
      voiceBadge.className = `badge ${voice_calls[0].status === "completed" ? "badge-resolved" : "badge-awaiting"}`;
    }
    if (voiceAudioEl) {
      voiceAudioEl.src = `/api/voice/audio/${encodeURIComponent(c.id)}?call_id=${encodeURIComponent(voice_calls[0].id)}`;
    }
  } else {
    voicePanel.hidden = true;
    voiceEq.classList.remove("is-playing");
    if (voiceAudioEl) voiceAudioEl.removeAttribute("src");
  }

  renderInboxTimelineList(timeline || []);
}

function renderOpsMacros(conv) {
  const bar = document.getElementById("ops-macros-bar");
  if (!bar) return;
  if (!conv || state.composeMode === "customer") {
    bar.hidden = true;
    return;
  }
  const isStaff = ["agent", "lead", "executive"].includes(state.roleProfile?.key);
  bar.hidden = !isStaff;
  if (!isStaff) return;

  const lang = conv.language || "en";
  const macrosByLang = {
    hinglish: [
      { label: "Ask Landmark", text: `Namaste! AWB ${conv.awb} ke liye flat no., nazdeeki landmark aur 6-digit pincode share kar dein.` },
      { label: "Offer AM Slot", text: `Kya hum aapka order kal subah (9 AM - 1 PM) mein re-deliver karein? Confirm kar dein.` },
      { label: "UPI Option", text: `Aap chahein toh door par cash ki jagah online UPI link se abhi pay kar sakte hain.` },
      { label: "Polite Close", text: `Dhanyavaad! Humne aapki request update kar di hai — delivery team jald reach karegi.` },
    ],
    hi: [
      { label: "लैंडमार्क पूछें", text: `नमस्ते! ऑर्डर ${conv.awb} के लिए कृपया नजदीकी लैंडमार्क और 6 अंकों का पिनकोड साझा करें।` },
      { label: "सुबह का स्लॉट", text: `क्या हम आपका ऑर्डर अगले कार्यदिवस सुबह 9 बजे से 1 बजे के बीच डिलीवर कर दें?` },
      { label: "ऑनलाइन UPI", text: `आप चाहें तो कैश की जगह अभी ऑनलाइन UPI लिंक से भुगतान कर सकते हैं।` },
      { label: "धन्यवाद क्लोज़", text: `धन्यवाद! आपका अपडेट सेव कर लिया गया है। डिलीवरी टीम समय पर संपर्क करेगी।` },
    ],
    ta: [
      { label: "அடையாளம் கேட்க", text: `வணக்கம்! ஆர்டர் ${conv.awb}-க்கு சரியான தெரு பெயர், அருகிலுள்ள அடையாளம் மற்றும் பின்கோடு பகிரவும்.` },
      { label: "காலை நேரம்", text: `அடுத்த வேலை நாள் காலை (9 AM – 1 PM) டெலிவரி செய்யலாமா? உறுதிப்படுத்தவும்.` },
      { label: "UPI இணைப்பு", text: `பணத்திற்கு பதிலாக ஆன்லைன் UPI இணைப்பு மூலம் இப்போது செலுத்தலாமா?` },
      { label: "நன்றி முடிவு", text: `நன்றி! உங்கள் விவரம் புதுப்பிக்கப்பட்டது.` },
    ],
    en: [
      { label: "Ask Landmark", text: `Hi! Could you share a nearby landmark and confirm your 6-digit pincode for AWB ${conv.awb}?` },
      { label: "Offer AM Slot", text: `Would you like us to schedule your ${conv.brand} delivery for the next working morning (9 AM – 1 PM)?` },
      { label: "Share UPI Link", text: `If cash isn't handy, I can enable an instant online UPI payment link for ₹${Math.round(conv.cod_amount || 0)}.` },
      { label: "Polite Close", text: `Thank you for confirming! Your delivery preference is saved and synced with our courier hub.` },
    ],
  };

  const macros = macrosByLang[lang] || macrosByLang.en;
  bar.innerHTML = macros
    .map((m) => `<button type="button" class="ops-macro-chip" data-macro="${esc(m.text)}">${esc(m.label)}</button>`)
    .join("");
  bar.querySelectorAll(".ops-macro-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const inp = document.getElementById("inbox-composer-input");
      if (!inp) return;
      inp.value = btn.dataset.macro || "";
      inp.style.blockSize = inp.value.length > 90 ? "72px" : "";
      inp.focus();
    });
  });
}

function renderInboxTimelineList(timeline) {
  const ul = document.getElementById("det-timeline");
  if (!ul) return;
  const srcFilter = state.timelineFilter || "all";
  const rows = (timeline || []).filter((ev) => srcFilter === "all" || (ev.source || "agent").toLowerCase() === srcFilter);
  if (!rows.length) {
    ul.innerHTML = `<li class="muted-xs">No timeline events recorded${srcFilter !== "all" ? ` for ${esc(srcFilter.toUpperCase())}` : ""}.</li>`;
    return;
  }
  ul.innerHTML = rows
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
  const { conversation: c, messages, voice_calls } = detail;
  const brandTag = document.getElementById("portal-brand-tag");
  const orderTitle = document.getElementById("portal-order-title");
  const orderSub = document.getElementById("portal-order-sub");
  const statusEl = document.getElementById("portal-status-badge");
  const firstItem = c.items && c.items[0] ? c.items[0].name : "COD Parcel";

  if (brandTag) brandTag.textContent = `${c.brand} · ${humanPayment(c.payment_mode)} ₹${Math.round(c.cod_amount || 0)}`;
  if (orderTitle) orderTitle.textContent = `${c.customer_name || "Customer"} — ${firstItem}`;
  if (orderSub) orderSub.textContent = `${humanIssue(c.reason_code)} · ${c.city || "Last-mile hub"} ${c.pincode || ""} · Waybill ${c.awb}`;
  if (statusEl) statusEl.innerHTML = statusBadge(c);
  renderStageTracker(document.getElementById("wa-stage-mount"), c, messages);

  // Sync interactive Customer Portal Voice IVR panel
  const pScript = document.getElementById("portal-voice-script");
  const pStatus = document.getElementById("portal-voice-status");
  const pAudio = document.getElementById("portal-voice-audio");
  const pEq = document.getElementById("portal-voice-eq");
  const latestCall = voice_calls && voice_calls.length > 0 ? voice_calls[0] : null;
  if (pScript) {
    pScript.textContent = latestCall
      ? latestCall.script
      : `Tap Call Me Now to receive an automated voice call for your ${c.brand} order (${c.awb}).`;
  }
  if (pStatus) {
    pStatus.textContent = latestCall ? (latestCall.status === "completed" ? `DTMF ${latestCall.dtmf_choice || "OK"}` : "Call Active") : "Available";
    pStatus.className = `badge ${latestCall?.status === "completed" ? "badge-resolved" : latestCall ? "badge-awaiting" : "badge-neutral"}`;
  }
  if (pEq) pEq.classList.toggle("is-playing", latestCall?.status === "initiated");
  if (pAudio) {
    const cidParam = latestCall ? `?call_id=${encodeURIComponent(latestCall.id)}` : "";
    pAudio.src = `/api/voice/audio/${encodeURIComponent(c.id)}${cidParam}`;
  }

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

async function seedPilotDeliveries(e) {
  const btn = e?.currentTarget instanceof HTMLElement ? e.currentTarget : document.getElementById("btn-seed-pilot");
  const prevText = btn ? btn.textContent : "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Loading…";
  }
  try {
    const res = await apiFetch("/api/conversations/seed-pilot", { method: "POST", body: JSON.stringify({ limit: 18 }) });
    await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
    showToast(res.created > 0 ? `Loaded ${res.created} sample deliveries across 4 languages` : "Sample deliveries already loaded");
  } catch (err) {
    showToast(err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevText;
    }
  }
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

["filter-search", "filter-status", "filter-reason", "filter-lang", "filter-brand", "filter-needs-human"].forEach((id) => {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener(id === "filter-search" ? "input" : "change", () => {
    loadQueue({ fromFilter: true }).catch((err) => showToast(err.message));
  });
});

document.getElementById("btn-clear-filters")?.addEventListener("click", () => {
  const s = document.getElementById("filter-search");
  if (s) s.value = "";
  ["filter-status", "filter-reason", "filter-lang", "filter-brand"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = "all";
  });
  const chk = document.getElementById("filter-needs-human");
  if (chk) chk.checked = false;
  state.triageFilter = "all";
  document.querySelectorAll(".triage-chip").forEach((c) => c.classList.toggle("is-active", c.dataset.triage === "all"));
  loadQueue({ fromFilter: true }).catch((err) => showToast(err.message));
});

document.querySelectorAll("#queue-triage-chips .triage-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    state.triageFilter = chip.dataset.triage || "all";
    document.querySelectorAll("#queue-triage-chips .triage-chip").forEach((b) => b.classList.toggle("is-active", b === chip));
    renderQueueList();
  });
});

document.getElementById("btn-claim-conv")?.addEventListener("click", async (e) => {
  if (!state.selectedId) return;
  const btn = e.currentTarget;
  const assignedEmail = (state.selectedDetail?.conversation?.draft?.assigned_specialist?.email || "").toLowerCase();
  const myEmail = (state.user?.email || "").toLowerCase();
  const isMine = Boolean(assignedEmail && myEmail && assignedEmail === myEmail);
  btn.disabled = true;
  try {
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/claim`, {
      method: "POST",
      body: JSON.stringify(isMine ? { release: true } : { assignee_email: state.user?.email }),
    });
    state.lastLocalMutationAt = Date.now();
    await Promise.all([refreshHealthAndMetrics(), loadQueue(), selectConversation(state.selectedId)]);
    showToast(isMine ? "Released shift claim" : "Order claimed to My Claimed queue");
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("assign-specialist-select")?.addEventListener("change", async (e) => {
  if (!state.selectedId) return;
  const val = e.target.value;
  if (!val) return;
  const payload =
    val === "__release__"
      ? { release: true }
      : val === "me"
        ? { assignee_email: state.user?.email, assignee_name: state.user?.full_name }
        : { assignee_email: val };
  try {
    const res = await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/claim`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    state.lastLocalMutationAt = Date.now();
    await Promise.all([refreshHealthAndMetrics(), loadQueue(), selectConversation(state.selectedId)]);
    showToast(res.assigned_specialist?.name ? `Assigned to ${res.assigned_specialist.name}` : "Order owner cleared");
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById("btn-agent-claim-next")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Claiming…";
  try {
    const brandVal = document.getElementById("filter-brand")?.value || null;
    const langVal = document.getElementById("filter-lang")?.value || null;
    const res = await apiFetch("/api/ops/claim-next", {
      method: "POST",
      body: JSON.stringify({
        brand: brandVal && brandVal !== "all" ? brandVal : null,
        language: langVal && langVal !== "all" ? langVal : null,
      }),
    });
    if (!res.claimed || !res.conversation?.id) {
      showToast(res.message || "All open holds already have an owner");
      return;
    }
    state.lastLocalMutationAt = Date.now();
    await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
    await selectConversation(res.conversation.id);
    showToast(`Claimed next open hold: ${res.conversation.awb}`);
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
});

document.getElementById("btn-priority-toggle")?.addEventListener("click", async (e) => {
  if (!state.selectedId) return;
  const btn = e.currentTarget;
  const isCurrentlyUrgent = btn.getAttribute("aria-pressed") === "true";
  const nextLevel = isCurrentlyUrgent ? "normal" : "urgent";
  btn.disabled = true;
  try {
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/priority`, {
      method: "POST",
      body: JSON.stringify({
        priority_level: nextLevel,
        reason: nextLevel === "urgent" ? "Flagged urgent from Partner Inbox" : "Cleared urgent flag",
      }),
    });
    state.lastLocalMutationAt = Date.now();
    await Promise.all([refreshHealthAndMetrics(), loadQueue(), selectConversation(state.selectedId)]);
    showToast(nextLevel === "urgent" ? "Flagged order as URGENT for Desk Lead" : "Cleared urgent priority flag");
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("ops-thread-lang")?.addEventListener("change", async (e) => {
  if (!state.selectedId) return;
  const lang = e.target.value;
  try {
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/language`, {
      method: "POST",
      body: JSON.stringify({ language: lang }),
    });
    state.lastLocalMutationAt = Date.now();
    await Promise.all([loadQueue(), selectConversation(state.selectedId)]);
    showToast(`Switched conversation & quick macros to ${humanLang(lang)}`);
  } catch (err) {
    showToast(err.message);
  }
});

document.querySelectorAll("#timeline-filter-bar .tl-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    state.timelineFilter = chip.dataset.tlSource || "all";
    document.querySelectorAll("#timeline-filter-bar .tl-chip").forEach((b) => b.classList.toggle("is-active", b === chip));
    renderInboxTimelineList(state.selectedDetail?.timeline || []);
  });
});

document.getElementById("btn-seed-pilot").addEventListener("click", seedPilotDeliveries);
document.getElementById("btn-empty-seed").addEventListener("click", seedPilotDeliveries);
document.getElementById("btn-empty-sim").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    await launchSimulatedChat("CUSTOMER_NOT_REACHABLE", "hinglish");
    showToast("Started fresh customer conversation");
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btn-refresh-all").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
    if (state.selectedId) await selectConversation(state.selectedId);
    showToast("Inbox refreshed");
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

const composerInput = document.getElementById("inbox-composer-input");
const composerForm = document.getElementById("inbox-composer-form");
const quickWrap = document.getElementById("quick-phrase-wrap");
const btnTogglePresets = document.getElementById("btn-toggle-presets");
attachImeSafeEnter(composerInput, composerForm);

if (btnTogglePresets) {
  btnTogglePresets.addEventListener("click", () => {
    quickWrap.hidden = !quickWrap.hidden;
    btnTogglePresets.textContent = quickWrap.hidden ? "Sample Replies ▾" : "Hide Sample Replies ▴";
  });
}

document.querySelectorAll("[data-compose-mode]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.composeMode = btn.dataset.composeMode;
    document.querySelectorAll("[data-compose-mode]").forEach((b) => b.classList.toggle("is-active", b === btn));
    const isCustomer = state.composeMode === "customer";
    quickWrap.hidden = !isCustomer;
    const macroBar = document.getElementById("ops-macros-bar");
    if (macroBar) macroBar.hidden = isCustomer || !state.selectedDetail;
    if (btnTogglePresets) {
      btnTogglePresets.hidden = !isCustomer;
      btnTogglePresets.textContent = isCustomer ? "Hide Sample Replies ▴" : "Sample Replies ▾";
    }
    composerInput.placeholder = isCustomer
      ? "Write as the customer (English, Hinglish, हिन्दी, தமிழ்) or tap a sample reply above…"
      : "Write a warm, helpful reply to the shopper (switches thread to human care)…";
    composerInput.focus();
  });
});

async function sendCustomerMessage(text) {
  if (!state.selectedId) return;
  const typingRow = document.getElementById("inbox-typing");
  state.pendingChatRequests += 1;
  typingRow.hidden = false;
  try {
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/customer-message`, {
      method: "POST",
      body: JSON.stringify({ text }),
    });
    state.lastLocalMutationAt = Date.now();
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
  } catch (err) {
    showToast(err.message);
  } finally {
    state.pendingChatRequests = Math.max(0, state.pendingChatRequests - 1);
    if (state.pendingChatRequests === 0) {
      typingRow.hidden = true;
    }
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
  composerInput.style.blockSize = "";

  try {
    if (state.composeMode === "customer") {
      await sendCustomerMessage(text);
    } else {
      await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/ops-message`, {
        method: "POST",
        body: JSON.stringify({ text }),
      });
      state.lastLocalMutationAt = Date.now();
      await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
      showToast("Specialist reply sent");
    }
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById("btn-takeover").addEventListener("click", async (e) => {
  if (!state.selectedId) return;
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/takeover`, { method: "POST" });
    state.lastLocalMutationAt = Date.now();
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
    showToast("Human takeover enabled — automated replies paused");
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btn-release").addEventListener("click", async (e) => {
  if (!state.selectedId) return;
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/release`, { method: "POST" });
    state.lastLocalMutationAt = Date.now();
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
    showToast("Conversation handed back to assistant");
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btn-reminder").addEventListener("click", async (e) => {
  if (!state.selectedId) return;
  const btn = e.currentTarget;
  btn.disabled = true;
  const prevText = btn.textContent;
  btn.textContent = "Sending…";
  try {
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/reminder`, { method: "POST" });
    state.lastLocalMutationAt = Date.now();
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
    showToast("Sent 1 reminder message in real time");
  } catch (err) {
    btn.disabled = false;
    btn.textContent = prevText;
    showToast(err.message);
  }
});

async function playInteractiveVoiceAudio({ convId, callId, script, lang, audioEl, eqEl, statusEl }) {
  if (!convId || !audioEl) return;
  playRingbackChime();
  if (eqEl) eqEl.classList.add("is-playing");
  if (statusEl) {
    statusEl.textContent = "Connecting AI Voice…";
    statusEl.className = "badge badge-awaiting";
  }
  try {
    const qs = callId ? `?call_id=${encodeURIComponent(callId)}&t=${Date.now()}` : `?t=${Date.now()}`;
    const resp = await fetch(`/api/voice/audio/${encodeURIComponent(convId)}${qs}`, { credentials: "same-origin" });
    if (!resp.ok) throw new Error(`Voice audio error (${resp.status})`);
    const engine = resp.headers.get("X-Voice-Engine") || "web-speech-fallback";
    const blob = await resp.blob();
    const key = audioEl.id || "default";
    if (state.audioBlobUrls[key]) URL.revokeObjectURL(state.audioBlobUrls[key]);
    const blobUrl = URL.createObjectURL(blob);
    state.audioBlobUrls[key] = blobUrl;

    audioEl.src = blobUrl;
    audioEl.onplay = () => eqEl?.classList.add("is-playing");
    audioEl.onpause = () => eqEl?.classList.remove("is-playing");
    audioEl.onended = () => {
      eqEl?.classList.remove("is-playing");
      if (statusEl && engine.startsWith("gemini:")) statusEl.textContent = "Gemini Voice Played";
    };

    if (engine.startsWith("gemini:")) {
      if (statusEl) {
        statusEl.textContent = "Gemini AI Voice";
        statusEl.className = "badge badge-resolved";
      }
      await audioEl.play().catch(() => { });
    } else {
      if (statusEl) {
        statusEl.textContent = "Browser Voice + IVR Tone";
        statusEl.className = "badge badge-awaiting";
      }
      await audioEl.play().catch(() => { });
      setTimeout(() => {
        speakTextWithBrowserSpeech(script, lang, {
          onStart: () => eqEl?.classList.add("is-playing"),
          onEnd: () => {
            eqEl?.classList.remove("is-playing");
            if (statusEl) statusEl.textContent = "Voice Played";
          },
          onError: () => {
            eqEl?.classList.remove("is-playing");
          },
        });
      }, 360);
    }
  } catch (err) {
    eqEl?.classList.remove("is-playing");
    if (statusEl) {
      statusEl.textContent = "Fallback Speech";
      statusEl.className = "badge badge-neutral";
    }
    speakTextWithBrowserSpeech(script, lang);
    showToast(err.message);
  }
}

async function triggerAndPlayVoiceCall(targetSurface = "inbox") {
  if (!state.selectedId) return;
  try {
    const res = await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/voice-call`, { method: "POST" });
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
    const call = res.voice_call;
    const isPortal = targetSurface === "portal";
    const panel = document.getElementById(isPortal ? "portal-voice-panel" : "voice-panel");
    const audioEl = document.getElementById(isPortal ? "portal-voice-audio" : "voice-audio-player");
    const eqEl = document.getElementById(isPortal ? "portal-voice-eq" : "voice-eq");
    const statusEl = document.getElementById(isPortal ? "portal-voice-status" : "voice-status-badge");
    if (targetSurface === "inbox") {
      panel?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    showToast("Outbound voice IVR call connected");
    await playInteractiveVoiceAudio({
      convId: state.selectedId,
      callId: call?.id,
      script: call?.script || "",
      lang: state.selectedDetail?.conversation?.language || "en",
      audioEl,
      eqEl,
      statusEl,
    });
  } catch (err) {
    showToast(err.message);
  }
}

document.getElementById("btn-voice-call").addEventListener("click", () => triggerAndPlayVoiceCall("inbox"));
document.getElementById("btn-portal-trigger-voice")?.addEventListener("click", () => triggerAndPlayVoiceCall("portal"));
document.getElementById("btn-customer-voice-header")?.addEventListener("click", () => {
  switchView("view-whatsapp");
  triggerAndPlayVoiceCall("portal");
});

document.getElementById("btn-sync-tms").addEventListener("click", async (e) => {
  if (!state.selectedId) return;
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    await selectConversation(state.selectedId, true);
    showToast("Delivery history refreshed from TMS");
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btn-copy-awb")?.addEventListener("click", async () => {
  const awb = state.selectedDetail?.conversation?.awb;
  if (!awb) return;
  const ok = await copyTextToClipboard(awb);
  showToast(ok ? `Copied AWB ${awb}` : "Could not access clipboard");
});

document.getElementById("btn-ops-edit-addr")?.addEventListener("click", () => {
  const form = document.getElementById("ops-address-edit-form");
  const btn = document.getElementById("btn-ops-edit-addr");
  if (!form) return;
  form.hidden = !form.hidden;
  btn?.setAttribute("aria-expanded", String(!form.hidden));
  if (!form.hidden) document.getElementById("ops-addr-line1")?.focus();
});

document.getElementById("btn-ops-cancel-addr")?.addEventListener("click", () => {
  const form = document.getElementById("ops-address-edit-form");
  const btn = document.getElementById("btn-ops-edit-addr");
  if (form) form.hidden = true;
  btn?.setAttribute("aria-expanded", "false");
});

document.getElementById("btn-ops-addr-pin-check")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const pin = (document.getElementById("ops-addr-pin")?.value || "").trim();
  const fb = document.getElementById("ops-addr-feedback");
  if (!/^\d{6}$/.test(pin)) {
    if (fb) {
      fb.hidden = false;
      fb.textContent = "Enter a valid 6-digit pincode first.";
    }
    return;
  }
  btn.disabled = true;
  try {
    const r = await apiFetch(`/api/pincodes/${encodeURIComponent(pin)}`);
    if (fb) {
      fb.hidden = false;
      fb.textContent = r.serviceable
        ? `✓ PIN ${r.pincode} serviceable (${r.city || "Express Hub"})`
        : `✕ PIN ${r.pincode} unavailable (${r.source})`;
    }
  } catch (err) {
    if (fb) {
      fb.hidden = false;
      fb.textContent = err.message;
    }
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("ops-address-edit-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  const btn = document.getElementById("btn-ops-save-addr");
  const prev = btn?.textContent || "Save & Sync Address";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Syncing…";
  }
  try {
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/ops-action`, {
      method: "POST",
      body: JSON.stringify({
        action: "address_update",
        line1: document.getElementById("ops-addr-line1")?.value.trim() || "",
        landmark: document.getElementById("ops-addr-landmark")?.value.trim() || "",
        city: document.getElementById("ops-addr-city")?.value.trim() || "",
        pincode: document.getElementById("ops-addr-pin")?.value.trim() || "",
      }),
    });
    state.lastLocalMutationAt = Date.now();
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
    showToast("Updated delivery address & synced to TMS");
  } catch (err) {
    const fb = document.getElementById("ops-addr-feedback");
    if (fb) {
      fb.hidden = false;
      fb.textContent = err.message;
    }
    showToast(err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prev;
    }
  }
});

document.getElementById("ops-note-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  const input = document.getElementById("ops-note-input");
  const btn = document.getElementById("btn-ops-save-note");
  const note = input?.value.trim() || "";
  if (!note) return;
  if (btn) btn.disabled = true;
  try {
    await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/ops-note`, {
      method: "POST",
      body: JSON.stringify({ note }),
    });
    state.lastLocalMutationAt = Date.now();
    if (input) input.value = "";
    await selectConversation(state.selectedId);
    showToast("Saved internal shift note");
  } catch (err) {
    showToast(err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
});

document.getElementById("btn-speak-voice").addEventListener("click", () => {
  const txt = document.getElementById("voice-script-preview").textContent;
  const callId = state.selectedDetail?.voice_calls?.[0]?.id || null;
  playInteractiveVoiceAudio({
    convId: state.selectedId,
    callId,
    script: txt,
    lang: state.selectedDetail?.conversation?.language || "en",
    audioEl: document.getElementById("voice-audio-player"),
    eqEl: document.getElementById("voice-eq"),
    statusEl: document.getElementById("voice-status-badge"),
  });
});

document.getElementById("btn-portal-play-voice")?.addEventListener("click", () => {
  const txt = document.getElementById("portal-voice-script")?.textContent || "";
  const callId = state.selectedDetail?.voice_calls?.[0]?.id || null;
  playInteractiveVoiceAudio({
    convId: state.selectedId,
    callId,
    script: txt,
    lang: state.selectedDetail?.conversation?.language || "en",
    audioEl: document.getElementById("portal-voice-audio"),
    eqEl: document.getElementById("portal-voice-eq"),
    statusEl: document.getElementById("portal-voice-status"),
  });
});

async function handleDtmfDigit(digit, triggerBtn = null) {
  if (!state.selectedId) return;
  playDtmfBeep(digit);
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const res = await apiFetch(`/api/voice/gather/${encodeURIComponent(state.selectedId)}`, {
      method: "POST",
      body: JSON.stringify({ digits: digit }),
    });
    state.lastLocalMutationAt = Date.now();
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
    const act = res?.conversation?.outcome_action || "";
    const msg =
      digit === "1"
        ? `Keypad 1 · Re-attempt scheduled (${res?.conversation?.outcome_payload?.date || "next working morning"})`
        : digit === "2"
          ? "Keypad 2 · Switched to online UPI pay link"
          : `Keypad 3 · Order marked for return (${act || "RTO"})`;
    showToast(msg);
  } catch (err) {
    showToast(err.message);
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

document.querySelectorAll(".dtmf-btn, .portal-dtmf-btn").forEach((btn) => {
  btn.addEventListener("click", () => handleDtmfDigit(btn.dataset.digit, btn));
});

document.getElementById("btn-ai-suggest")?.addEventListener("click", async (e) => {
  if (!state.selectedId) return;
  const btn = e.currentTarget;
  btn.disabled = true;
  const prevLabel = btn.textContent;
  btn.textContent = "Drafting…";
  try {
    const res = await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/ai-suggest`, { method: "POST" });
    state.composeMode = "ops";
    document.querySelectorAll("[data-compose-mode]").forEach((b) => b.classList.toggle("is-active", b.dataset.composeMode === "ops"));
    quickWrap.hidden = true;
    if (btnTogglePresets) btnTogglePresets.hidden = true;
    composerInput.value = res.suggestion || "";
    composerInput.style.blockSize = (res.suggestion || "").length > 90 ? "76px" : "";
    const macroBar = document.getElementById("ops-macros-bar");
    if (macroBar) macroBar.hidden = false;
    composerInput.focus();
    showToast(res.source === "gemini" ? `Drafted reply with Gemini (${res.model})` : "Loaded localized reply template");
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = prevLabel;
  }
});

document.querySelectorAll(".ops-quick-action").forEach((btn) => {
  btn.addEventListener("click", async () => {
    if (!state.selectedId) return;
    btn.disabled = true;
    const prev = btn.textContent;
    btn.textContent = "Applying…";
    try {
      const res = await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/ops-action`, {
        method: "POST",
        body: JSON.stringify({ action: btn.dataset.action }),
      });
      state.lastLocalMutationAt = Date.now();
      await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
      const payload = res?.conversation?.outcome_payload || {};
      const toastMsg =
        btn.dataset.action === "reattempt"
          ? `Re-attempt scheduled for ${payload.date || "next working morning"}`
          : btn.dataset.action === "prepaid"
            ? "Switched parcel to UPI online payment link"
            : "Marked parcel for Return (RTO)";
      showToast(toastMsg);
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  });
});

document.getElementById("ops-custom-slot-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.selectedId) return;
  const dateVal = document.getElementById("ops-date-select")?.value || null;
  const slotVal = document.getElementById("ops-slot-select")?.value || "morning";
  const btn = document.getElementById("btn-ops-custom-schedule");
  if (btn) btn.disabled = true;
  try {
    const res = await apiFetch(`/api/conversations/${encodeURIComponent(state.selectedId)}/ops-action`, {
      method: "POST",
      body: JSON.stringify({ action: "reattempt", date: dateVal, slot: slotVal }),
    });
    state.lastLocalMutationAt = Date.now();
    await Promise.all([refreshHealthAndMetrics(), selectConversation(state.selectedId)]);
    const payload = res?.conversation?.outcome_payload || {};
    showToast(`Scheduled re-attempt: ${payload.date || dateVal} (${payload.slot || slotVal})`);
  } catch (err) {
    showToast(err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
});

document.getElementById("btn-export-csv")?.addEventListener("click", () => {
  const rows = state.conversations || [];
  if (!rows.length) {
    showToast("Load or select orders before exporting CSV");
    return;
  }
  const csvEsc = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
  const headers = ["AWB", "Customer", "Brand", "Status", "Issue", "Language", "City", "Pincode", "Payment", "AmountINR", "OutreachCostINR"];
  const lines = [
    headers.join(","),
    ...rows.map((r) =>
      [
        r.awb,
        r.customer_name || "",
        r.brand,
        r.status,
        r.reason_code,
        r.language,
        r.city || "",
        r.pincode || "",
        r.payment_mode,
        Math.round(r.cod_amount || 0),
        (r.cost_inr || 0).toFixed(2),
      ]
        .map(csvEsc)
        .join(",")
    ),
  ];
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `dellivery-orders-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast(`Exported ${rows.length} orders to CSV`);
});

document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && appShell && !appShell.hidden) {
    const searchEl = document.getElementById("filter-search");
    if (searchEl && state.activeView === "view-inbox") {
      e.preventDefault();
      searchEl.focus();
    }
  }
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
  const btn = e.currentTarget.querySelector('button[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    const awb = await launchSimulatedChat(document.getElementById("qs-reason").value, document.getElementById("qs-lang").value);
    showToast(`Started WhatsApp simulation (${awb})`);
  } catch (err) {
    showToast(err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
});

document.getElementById("btn-toggle-wa-state").addEventListener("click", (e) => {
  const drawer = document.getElementById("wa-state-drawer");
  drawer.hidden = !drawer.hidden;
  e.currentTarget.textContent = drawer.hidden ? "Inspect Sync State" : "Hide Sync State";
});

// ---------- BRAND RULES ----------

function buildSampleToneMessage(brand, tone) {
  if (tone === "youthful") {
    return `Hey! Your ${brand} COD order missed drop-off today — no worries! Want us to re-attempt tomorrow morning or send a quick UPI link?`;
  }
  if (tone === "formal") {
    return `Greetings from ${brand} Dispatch Desk. Your cash-on-delivery shipment could not be completed. Kindly reply with your preferred delivery slot.`;
  }
  return `Hi there! Your ${brand} parcel couldn't be delivered today. Tell us a convenient slot (morning or evening) or ask for an instant UPI link.`;
}

async function loadBrands() {
  const data = await apiFetch("/api/brands");
  state.brands = data.brands || [];
  if (!state.selectedBrand && state.brands.length > 0) {
    state.selectedBrand = state.brands[0].brand;
  }
  renderBrandList();
  renderBrandEditor();
  renderBrandWatchlist();
}

function getSelectedBrandShipments() {
  const brand = state.user?.role_key === "brand" ? (state.user.entity_brand || state.selectedBrand) : state.selectedBrand;
  const pool = state.overviewConversations?.length ? state.overviewConversations : state.conversations;
  const scoped = (pool || []).filter((c) => !brand || String(c.brand || "").toLowerCase() === String(brand).toLowerCase());
  const st = document.getElementById("brand-watch-status")?.value || "all";
  const filtered = st === "all" ? scoped : scoped.filter((c) => c.status === st);
  return { brand: brand || "D2C", allScoped: scoped, filtered };
}

function renderBrandWatchlist() {
  const card = document.getElementById("brand-watchlist-card");
  if (!card || card.hidden) return;
  const kpiWrap = document.getElementById("brand-watch-kpis");
  const listWrap = document.getElementById("brand-watch-list");
  const titleEl = document.getElementById("brand-watchlist-title");
  if (!kpiWrap || !listWrap) return;

  const { brand, allScoped, filtered } = getSelectedBrandShipments();
  if (titleEl) {
    titleEl.textContent = state.roleProfile?.key === "brand" ? `${brand} · Masked Shipment Watchlist` : `${brand} · Brand Shipment Watchlist`;
  }
  const rescued = allScoped.filter((c) => c.status === "resolved").length;
  const active = allScoped.filter((c) => ["open", "awaiting_confirmation", "escalated"].includes(c.status)).length;
  const pct = allScoped.length ? Math.round((rescued / allScoped.length) * 100) : 0;
  const saved = rescued * (state.metrics?.assumed_rto_cost_inr || 175);

  kpiWrap.innerHTML = `
    <div class="brand-watch-kpi"><span>Total Shipments</span><strong class="mono-num">${allScoped.length}</strong></div>
    <div class="brand-watch-kpi"><span>Rescue Rate</span><strong class="mono-num text-green">${pct}% (${rescued})</strong></div>
    <div class="brand-watch-kpi"><span>Needs Action</span><strong class="mono-num">${active}</strong></div>
    <div class="brand-watch-kpi"><span>Freight Saved</span><strong class="mono-num text-green">₹${Math.round(saved).toLocaleString("en-IN")}</strong></div>
  `;

  const roiBox = document.getElementById("brand-reason-roi-box");
  if (roiBox) {
    const rtoCost = state.metrics?.assumed_rto_cost_inr || 175;
    const byReason = {};
    for (const c of allScoped) {
      const rc = c.reason_code || "CUSTOMER_NOT_REACHABLE";
      if (!byReason[rc]) byReason[rc] = { total: 0, rescued: 0 };
      byReason[rc].total += 1;
      if (c.status === "resolved") byReason[rc].rescued += 1;
    }
    const entries = Object.entries(byReason).sort((a, b) => b[1].total - a[1].total);
    roiBox.innerHTML = entries.length
      ? entries
          .map(([rc, st]) => {
            const pctVal = Math.round((st.rescued / Math.max(1, st.total)) * 100);
            const inr = Math.round(st.rescued * rtoCost).toLocaleString("en-IN");
            return `
              <div class="brand-reason-roi-tile">
                <span>${esc(humanIssue(rc))}</span>
                <strong class="mono-num">${st.rescued}/${st.total} rescued (${pctVal}%) · ₹${inr} saved</strong>
              </div>
            `;
          })
          .join("")
      : `<div class="brand-reason-roi-tile"><span>Failure Reason ROI</span><strong class="muted-xs">No holds for ${esc(brand)} yet</strong></div>`;
  }

  if (!filtered.length) {
    listWrap.innerHTML = `<p class="muted-xs">No matching shipments for ${esc(brand)} right now.</p>`;
    return;
  }

  listWrap.innerHTML = filtered
    .slice(0, 20)
    .map((c) => `
      <div class="brand-watch-row">
        <div class="brand-watch-row-main">
          <div class="brand-watch-row-top">
            <strong class="mono-num">${esc(c.awb)}</strong>
            <span class="muted-xs">${esc(c.customer_name || "Shopper")} · ${esc(humanLang(c.language))}</span>
            ${statusBadge(c)}
          </div>
          <span class="muted-xs">${esc(humanIssue(c.reason_code))} · ${esc(c.address_line1 || c.city || "Masked address")} · ₹${Math.round(c.cod_amount || 0)}</span>
        </div>
        <div class="brand-watch-row-right">
          <button type="button" class="btn btn-xs btn-outline brand-preview-btn" data-watch-id="${esc(c.id)}">
            ${state.roleProfile?.key === "brand" ? "Preview Chat →" : "Inspect Order →"}
          </button>
        </div>
      </div>
    `)
    .join("");

  listWrap.querySelectorAll(".brand-preview-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const targetId = btn.dataset.watchId;
      if (!targetId) return;
      if (state.roleProfile?.key === "brand") {
        switchView("view-whatsapp");
        await selectConversation(targetId).catch((err) => showToast(err.message));
      } else {
        await openInboxFiltered({ selectId: targetId });
      }
    });
  });
}

document.getElementById("brand-watch-status")?.addEventListener("change", () => renderBrandWatchlist());

document.getElementById("btn-brand-export-csv")?.addEventListener("click", () => {
  const { brand, filtered } = getSelectedBrandShipments();
  if (!filtered.length) {
    showToast("No brand shipments to export");
    return;
  }
  const csvEsc = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
  const headers = ["AWB", "Brand", "MaskedCustomer", "Status", "Issue", "Language", "MaskedLocation", "AmountINR"];
  const lines = [
    headers.join(","),
    ...filtered.map((r) =>
      [r.awb, r.brand, r.customer_name || "Masked", r.status, r.reason_code, r.language, r.address_line1 || r.pincode || "Masked", Math.round(r.cod_amount || 0)]
        .map(csvEsc)
        .join(",")
    ),
  ];
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${brand.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-masked-watchlist-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast(`Exported ${filtered.length} masked ${brand} orders`);
});

function renderBrandList() {
  const el = document.getElementById("brand-selector-list");
  el.innerHTML = state.brands
    .map((b) => {
      const cur = b.brand === state.selectedBrand ? 'aria-current="true"' : "";
      const avClass = avatarColorClass(b.brand);
      const langCount = (b.languages || []).length;
      return `
        <button type="button" class="brand-nav-btn" data-brand="${esc(b.brand)}" ${cur}>
          <span class="avatar-circle ${avClass}" aria-hidden="true">${esc(getInitials(b.brand))}</span>
          <span class="brand-nav-meta">
            <span>${esc(b.brand)}</span>
            <span class="brand-nav-sub">${langCount} languages · ${b.voice_fallback_enabled ? "Voice IVR on" : "Chat only"}</span>
          </span>
        </button>
      `;
    })
    .join("");
  el.querySelectorAll(".brand-nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedBrand = btn.dataset.brand;
      const simOut = document.getElementById("brand-sim-output");
      if (simOut) simOut.hidden = true;
      renderBrandList();
      renderBrandEditor();
      renderBrandWatchlist();
    });
  });
}

async function runBrandPolicySimulator(triggerBtn = null) {
  const brand = state.user?.role_key === "brand" ? (state.user.entity_brand || state.selectedBrand) : state.selectedBrand;
  if (!brand) {
    showToast("Select a brand first to test policy rules");
    return;
  }
  const out = document.getElementById("brand-sim-output");
  const reasonCode = document.getElementById("brand-sim-reason")?.value || "COD_NOT_READY";
  const lang = document.getElementById("brand-sim-lang")?.value || "hinglish";
  const form = document.getElementById("brand-edit-form");
  const body = { reason_code: reasonCode, language: lang };
  if (form) {
    const toneVal = form.querySelector("#brand-tone")?.value;
    if (toneVal) body.tone = toneVal;
    body.allowed_actions = [...form.querySelectorAll('input[name="act"]:checked')].map((i) => i.value);
    const voiceChk = form.querySelector('input[name="voice"]');
    if (voiceChk) body.voice_fallback_enabled = voiceChk.checked;
    const daysVal = Number(form.querySelector("#brand-max-days")?.value || 3);
    if (daysVal) body.max_reattempt_days = daysVal;
  }
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const res = await apiFetch(`/api/brands/${encodeURIComponent(brand)}/preview-message`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    if (out) {
      out.hidden = false;
      const acts = (res.allowed_actions || []).join(", ") || "none";
      out.innerHTML = `
        <div class="ops-note-head mb-xs">
          <strong>${esc(res.brand)} · ${esc(humanIssue(res.reason_code))} (${esc(humanLang(res.language))})</strong>
          <span class="badge badge-resolved">${esc(res.tone)} · ${res.max_reattempt_days}d window${res.voice_fallback_enabled ? " · IVR On" : ""}</span>
        </div>
        <p>${esc(res.message)}</p>
        <div class="muted-xs mt-xs">Allowed actions: <strong class="mono-num">${esc(acts)}</strong> · Zero customer PII included</div>
      `;
    }
  } catch (err) {
    showToast(err.message);
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

document.getElementById("btn-brand-run-sim")?.addEventListener("click", (e) => runBrandPolicySimulator(e.currentTarget));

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
      return `<label class="check-pill"><input type="checkbox" class="checkbox-custom" name="act" value="${act}" ${chk}><span>${lbl}</span></label>`;
    })
    .join("");
  const langsHtml = ["en", "hinglish", "hi", "ta"]
    .map((l) => {
      const chk = (b.languages || []).includes(l) ? "checked" : "";
      return `<label class="check-pill"><input type="checkbox" class="checkbox-custom" name="lang" value="${l}" ${chk}><span>${humanLang(l)}</span></label>`;
    })
    .join("");
  const curDays = Number(b.max_reattempt_days || 3);
  const daysHtml = [1, 2, 3, 4, 5]
    .map((d) => `<option value="${d}" ${curDays === d ? "selected" : ""}>Up to ${d} working ${d === 1 ? "day" : "days"}</option>`)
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
        <select id="brand-tone" name="tone" class="branded-select">
          <option value="friendly" ${b.tone === "friendly" ? "selected" : ""}>Friendly &amp; reassuring</option>
          <option value="youthful" ${b.tone === "youthful" ? "selected" : ""}>Casual &amp; youthful</option>
          <option value="formal" ${b.tone === "formal" ? "selected" : ""}>Crisp &amp; formal</option>
        </select>
      </div>
      <div class="form-field">
        <label for="brand-max-days">Maximum re-attempt window &amp; ops escalation note</label>
        <div class="brand-sim-controls">
          <select id="brand-max-days" name="max_reattempt_days" class="branded-select">${daysHtml}</select>
          <input id="brand-ops-note" name="ops_escalation_note" type="text" class="ops-inline-input" maxlength="160" value="${esc(b.ops_escalation_note || "")}" placeholder="Optional escalation note for Dellivery Desk...">
        </div>
      </div>
      <div class="form-field">
        <span class="label-row"><strong>Permitted customer actions</strong></span>
        <div class="check-pills-grid">${actionsHtml}</div>
      </div>
      <div class="form-field">
        <span class="label-row"><strong>Supported customer languages</strong></span>
        <div class="check-pills-grid">${langsHtml}</div>
      </div>
      <label class="switch-row">
        <span>
          <strong>Automated voice IVR fallback</strong>
          <span>Place an automated outbound voice call if a shopper does not reply in chat</span>
        </span>
        <input type="checkbox" switch class="toggle-switch" name="voice" ${b.voice_fallback_enabled ? "checked" : ""}>
      </label>

      <div class="brand-preview-panel">
        <div class="brand-preview-head">
          <span>Live Customer Greeting Preview</span>
          <span id="brand-preview-tone-tag">${esc(b.tone || "friendly")}</span>
        </div>
        <div id="brand-live-preview" class="brand-preview-bubble">${esc(buildSampleToneMessage(b.brand, b.tone))}</div>
      </div>

      <div>
        <button type="submit" class="btn btn-brand">Save brand preferences</button>
      </div>
    </form>
  `;

  const toneSel = document.getElementById("brand-tone");
  toneSel.addEventListener("change", () => {
    document.getElementById("brand-live-preview").textContent = buildSampleToneMessage(b.brand, toneSel.value);
    document.getElementById("brand-preview-tone-tag").textContent = toneSel.value;
  });

  document.getElementById("brand-edit-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const submitBtn = form.querySelector('button[type="submit"]');
    const tone = form.querySelector("#brand-tone").value;
    const max_reattempt_days = Number(form.querySelector("#brand-max-days")?.value || 3);
    const ops_escalation_note = form.querySelector("#brand-ops-note")?.value.trim() || "";
    const allowed_actions = [...form.querySelectorAll('input[name="act"]:checked')].map((i) => i.value);
    const languages = [...form.querySelectorAll('input[name="lang"]:checked')].map((i) => i.value);
    const voice_fallback_enabled = form.querySelector('input[name="voice"]').checked;
    if (submitBtn) submitBtn.disabled = true;
    try {
      const updated = await apiFetch(`/api/brands/${encodeURIComponent(b.brand)}`, {
        method: "PUT",
        body: JSON.stringify({ tone, allowed_actions, languages, voice_fallback_enabled, max_reattempt_days, ops_escalation_note }),
      });
      const idx = state.brands.findIndex((x) => x.brand === b.brand);
      if (idx >= 0) state.brands[idx] = updated.brand_config;
      renderBrandList();
      if (!document.getElementById("brand-sim-output")?.hidden) {
        await runBrandPolicySimulator();
      }
      const badge = document.getElementById("brand-saved-msg");
      if (badge) {
        badge.hidden = false;
        setTimeout(() => {
          badge.hidden = true;
        }, 2200);
      }
      showToast(`Saved rules for ${b.brand}`);
    } catch (err) {
      showToast(err.message);
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

// ---------- QUALITY BENCHMARK & PINCODE CHECK ----------

document.getElementById("btn-run-eval").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const prevLabel = btn.textContent;
  const box = document.getElementById("eval-metrics-box");
  btn.disabled = true;
  btn.textContent = "Running Audit…";
  box.innerHTML = '<p class="muted-xs">Testing all 300 customer conversations…</p>';
  try {
    const rep = await apiFetch("/api/eval/summary?refresh=true");

    const actionRows = Object.entries(rep.by_action || {})
      .map(([a, s]) => {
        const pct = s.total ? Math.round((s.passed / s.total) * 100) : 0;
        return `
          <tr>
            <td><strong>${esc(humanEvalAction(a))}</strong></td>
            <td>
              <div class="eval-bar-cell">
                <span class="micro-bar" aria-hidden="true"><span class="micro-bar-fill" style="inline-size:${pct}%"></span></span>
                <span class="mono-num">${s.passed} / ${s.total}</span>
              </div>
            </td>
            <td class="mono-num">${pct}%</td>
          </tr>
        `;
      })
      .join("");
    const langRows = Object.entries(rep.by_language || {})
      .map(([l, s]) => {
        const pct = s.total ? Math.round((s.passed / s.total) * 100) : 0;
        return `
          <tr>
            <td><strong>${esc(humanLang(l))}</strong></td>
            <td>
              <div class="eval-bar-cell">
                <span class="micro-bar" aria-hidden="true"><span class="micro-bar-fill" style="inline-size:${pct}%"></span></span>
                <span class="mono-num">${s.passed} / ${s.total}</span>
              </div>
            </td>
            <td class="mono-num">${pct}%</td>
          </tr>
        `;
      })
      .join("");

    box.innerHTML = `
      <div class="eval-summary-hero">
        ${renderAccuracyGaugeSvg(rep.passed, rep.total)}
        <div class="kpi-row eval-kpi-row">
          <div class="kpi-tile kpi-tile-emerald"><span class="kpi-name">Passed</span><strong class="kpi-num mono-num">${rep.passed}/${rep.total}</strong></div>
          <div class="kpi-tile"><span class="kpi-name">Safety Violations</span><strong class="kpi-num mono-num">${rep.safety_violations}</strong></div>
          <div class="kpi-tile kpi-tile-warm"><span class="kpi-name">Cost / Rescued</span><strong class="kpi-num mono-num">₹${rep.avg_cost_per_rescued_inr}</strong><span class="kpi-foot">Net saved ₹${Math.round(rep.net_savings_inr).toLocaleString("en-IN")}</span></div>
        </div>
      </div>
      <table class="data-table"><thead><tr><th>Outcome Type</th><th>Passed</th><th>Accuracy</th></tr></thead><tbody>${actionRows}</tbody></table>
      <table class="data-table"><thead><tr><th>Language</th><th>Passed</th><th>Accuracy</th></tr></thead><tbody>${langRows}</tbody></table>
    `;
    showToast(`300-conversation benchmark complete: ${rep.accuracy_pct}% accuracy`);
  } catch (err) {
    box.innerHTML = `<div class="inline-alert inline-alert-error" role="alert">${esc(err.message)}</div>`;
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = prevLabel;
  }
});

const pincodeForm = document.getElementById("pincode-form");
const pincodeInput = document.getElementById("pincode-input");
const pincodeRadarMount = document.getElementById("pincode-radar-mount");
if (pincodeRadarMount) {
  pincodeRadarMount.innerHTML = renderPincodeRadarGraphic("idle", "6-DIGIT PIN");
}

async function checkPincode(rawPin) {
  const resultEl = document.getElementById("pincode-result");
  const clean = (rawPin || "").trim();
  if (!/^\d{6}$/.test(clean)) {
    if (pincodeRadarMount) {
      pincodeRadarMount.innerHTML = renderPincodeRadarGraphic("invalid", clean || "INVALID");
    }
    resultEl.className = "pincode-box mt-sm is-invalid";
    resultEl.innerHTML = `
      <strong class="mono-num">Pincode ${esc(clean || "—")}</strong> ·
      <span class="badge badge-rto">Invalid 6-digit format</span>
      <div class="muted-xs mt-sm">Indian postal pincodes must be exactly 6 numeric digits.</div>
    `;
    return;
  }
  const res = await apiFetch(`/api/pincodes/${encodeURIComponent(clean)}`);
  if (pincodeRadarMount) {
    pincodeRadarMount.innerHTML = renderPincodeRadarGraphic(res.serviceable ? "valid" : "invalid", res.pincode || clean);
  }
  const sourceLabel =
    res.source === "local_format_validator"
      ? "Local 6-digit PIN format check"
      : res.source === "local_tms_sandbox"
        ? "Local TMS Sandbox Registry"
        : res.source === "tms_sandbox"
          ? "Live TMS serviceability registry"
          : res.source;
  resultEl.className = `pincode-box mt-sm ${res.serviceable ? "is-valid" : "is-invalid"}`;
  resultEl.innerHTML = `
    <strong class="mono-num">Pincode ${esc(res.pincode)}</strong> ·
    ${res.serviceable ? '<span class="badge badge-resolved">Delivery available</span>' : '<span class="badge badge-rto">Not serviceable / blocked</span>'}
    <div class="muted-xs mt-sm">Valid format: ${res.valid ? "Yes" : "No"} · Verification source: ${esc(sourceLabel)}</div>
  `;
}

pincodeForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!pincodeInput.checkValidity()) {
    pincodeInput.focus();
  }
  try {
    await checkPincode(pincodeInput.value);
  } catch (err) {
    showToast(err.message);
  }
});

document.querySelectorAll(".pin-sample-chip").forEach((btn) => {
  btn.addEventListener("click", async () => {
    pincodeInput.value = btn.dataset.pin;
    try {
      await checkPincode(btn.dataset.pin);
    } catch (err) {
      showToast(err.message);
    }
  });
});

// ---------- TMS SANDBOX & CONTROL CENTER DIALOG ----------

const tmsModal = document.getElementById("tms-modal");

async function loadTmsDiagnostics() {
  if (!["lead", "executive"].includes(state.roleProfile?.key)) return;
  try {
    const diag = await apiFetch("/api/tms/status");
    const whInput = document.getElementById("tms-webhook-url");
    if (whInput && !whInput.value && diag.webhook_endpoint) {
      whInput.value = diag.webhook_endpoint;
    }
    const lookupInput = document.getElementById("tms-lookup-awb");
    if (lookupInput && !lookupInput.value && state.selectedDetail?.conversation?.awb) {
      lookupInput.value = state.selectedDetail.conversation.awb;
    }
    renderTmsOutboxList(diag.recent_outbox || []);
  } catch {
    // Non-blocking diagnostics load
  }
}

function renderTmsOutboxList(entries) {
  const listEl = document.getElementById("tms-outbox-list");
  if (!listEl) return;
  if (!entries || entries.length === 0) {
    listEl.innerHTML = '<p class="muted-xs">No TMS outbox writes recorded yet. Resolve an order on a live TMS key to audit idempotent writes.</p>';
    return;
  }
  listEl.innerHTML = entries
    .map((row) => {
      const stClass = row.status === "succeeded" ? "badge-resolved" : row.status === "failed" ? "badge-rto" : "badge-awaiting";
      return `
        <div class="tms-outbox-row">
          <div class="tms-outbox-left">
            <strong>${esc(row.awb)} · ${esc(row.action)}</strong>
            <span class="tms-outbox-key mono-num">Key: ${esc(row.idempotency_key)} · ${esc(row.attempts)} try</span>
          </div>
          <span class="badge ${stClass}">${esc(row.status)}</span>
        </div>
      `;
    })
    .join("");
}

async function runQuickTmsPoll({ triggerBtn = null, silentFeedback = false } = {}) {
  const prev = triggerBtn ? triggerBtn.textContent : "";
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = "Pulling…";
  }
  const key = document.getElementById("modal-tms-key")?.value.trim() || undefined;
  const maxPages = Number(document.getElementById("poll-pages-select")?.value || 2);
  const statusVal = document.getElementById("poll-status-select")?.value || "open";
  const syncFb = document.getElementById("tms-sync-feedback");
  try {
    const res = await apiFetch("/api/tms/poll", {
      method: "POST",
      body: JSON.stringify({ tms_api_key: key, max_pages: maxPages, per_page: 50, status: statusVal }),
    });
    state.lastLocalMutationAt = Date.now();
    await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
    const msg = `Pulled ${res.fetched} ${statusVal} NDRs (${res.created} new, ${res.skipped_existing || 0} existing)`;
    if (!silentFeedback && syncFb) {
      syncFb.hidden = false;
      syncFb.className = "inline-alert badge-resolved";
      syncFb.textContent = msg;
    }
    showToast(msg);
  } catch (err) {
    if (!silentFeedback && syncFb) {
      syncFb.hidden = false;
      syncFb.className = "inline-alert inline-alert-error";
      syncFb.textContent = err.message;
    }
    showToast(err.message);
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = prev;
    }
  }
}

async function runTmsLatencyPing(triggerBtn = null) {
  const prev = triggerBtn ? triggerBtn.textContent : "";
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = "Pinging…";
  }
  const fb = document.getElementById("tms-key-feedback");
  const diagLat = document.getElementById("tms-diag-latency");
  try {
    const res = await apiFetch("/api/tms/ping", { method: "POST" });
    await refreshHealthAndMetrics();
    if (diagLat) {
      diagLat.dataset.measured = "1";
      diagLat.textContent = res.ok ? `${res.latency_ms} ms ✓` : "Error";
    }
    if (fb) {
      fb.hidden = false;
      fb.className = res.ok ? "inline-alert badge-resolved" : "inline-alert inline-alert-error";
      fb.textContent = res.ok
        ? `TMS reachable in ${res.latency_ms} ms · ${res.total_open_ndrs ?? 0} open NDRs · Rate ${res.rate_limit?.used ?? 0}/${res.rate_limit?.limit ?? 29} rpm`
        : `TMS ping failed (${res.latency_ms} ms): ${res.error || "Unavailable"}`;
    }
    showToast(res.ok ? `TMS online (${res.latency_ms} ms · ${res.total_open_ndrs} open NDRs)` : (res.error || "TMS ping failed"));
  } catch (err) {
    showToast(err.message);
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = prev;
    }
  }
}

async function toggleTmsAutoPoll(nextEnabled, triggerBtn = null) {
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const res = await apiFetch("/api/tms/auto-poll", {
      method: "POST",
      body: JSON.stringify({ enabled: Boolean(nextEnabled) }),
    });
    await refreshHealthAndMetrics();
    showToast(
      res.auto_poll_tms
        ? `Background Auto-Poll enabled (every ${res.poll_interval_seconds}s via SSE)`
        : "Background Auto-Poll paused"
    );
  } catch (err) {
    showToast(err.message);
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

document.getElementById("btn-open-tms-modal").addEventListener("click", async () => {
  const fb = document.getElementById("tms-key-feedback");
  const syncFb = document.getElementById("tms-sync-feedback");
  const lookupRes = document.getElementById("tms-lookup-result");
  if (fb) fb.hidden = true;
  if (syncFb) syncFb.hidden = true;
  if (lookupRes) lookupRes.hidden = true;
  await Promise.all([refreshHealthAndMetrics().catch(() => {}), loadTmsDiagnostics()]);
  tmsModal.showModal();
});
document.getElementById("btn-sidebar-new-ndr")?.addEventListener("click", async () => {
  const fb = document.getElementById("tms-key-feedback");
  if (fb) fb.hidden = true;
  await Promise.all([refreshHealthAndMetrics().catch(() => {}), loadTmsDiagnostics()]);
  tmsModal.showModal();
  document.getElementById("sb-name")?.focus();
});
document.getElementById("btn-close-modal").addEventListener("click", () => tmsModal.close());
document.getElementById("btn-sidebar-quick-pull")?.addEventListener("click", (e) => runQuickTmsPoll({ triggerBtn: e.currentTarget, silentFeedback: true }));
document.getElementById("btn-sidebar-tms-ping")?.addEventListener("click", (e) => runTmsLatencyPing(e.currentTarget));
document.getElementById("btn-sidebar-autopoll")?.addEventListener("click", (e) => {
  const isOn = e.currentTarget.getAttribute("aria-pressed") === "true";
  toggleTmsAutoPoll(!isOn, e.currentTarget);
});
document.getElementById("btn-copy-tms-key")?.addEventListener("click", async () => {
  const raw = document.getElementById("modal-tms-key")?.value.trim();
  if (!raw) {
    showToast("Paste or click Create Sandbox Key first to copy");
    return;
  }
  const ok = await copyTextToClipboard(raw);
  showToast(ok ? "Copied TMS API key to clipboard" : "Could not access clipboard");
});

function attachDialogBackdropDismiss(dlg) {
  if (!dlg || "closedBy" in HTMLDialogElement.prototype) return;
  const isOutside = (e) => {
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let downOutside = false;
  dlg.addEventListener("pointerdown", (e) => {
    downOutside = isOutside(e);
  });
  dlg.addEventListener("pointerup", (e) => {
    if (downOutside && isOutside(e) && dlg.open) dlg.close();
    downOutside = false;
  });
}

attachDialogBackdropDismiss(mobileDrawer);
attachDialogBackdropDismiss(tmsModal);

const resetDbModal = document.getElementById("reset-db-dialog");
attachDialogBackdropDismiss(resetDbModal);

document.getElementById("btn-reset-db")?.addEventListener("click", () => {
  const seedChk = document.getElementById("reset-db-seed-pilot");
  if (seedChk) seedChk.checked = false;
  resetDbModal?.showModal();
});

document.getElementById("btn-cancel-reset-db")?.addEventListener("click", () => {
  resetDbModal?.close("cancel");
});

document.getElementById("btn-confirm-reset-db")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const seedPilot = Boolean(document.getElementById("reset-db-seed-pilot")?.checked);
  const prevText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Resetting…";
  try {
    state.lastLocalMutationAt = Date.now();
    const res = await apiFetch("/api/admin/reset-db", {
      method: "POST",
      body: JSON.stringify({ seed_pilot: seedPilot, reset_brands: true, preserve_demo_users: true }),
    });
    resetDbModal?.close("reset");
    state.selectedId = null;
    state.selectedDetail = null;
    state.conversations = [];
    state.overviewConversations = [];
    state.overviewBrand = "all";
    state.availableBrands = [];
    state.brands = [];
    state.selectedBrand = null;
    await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
    if (state.activeView === "view-brands") await loadBrands();
    showToast(
      seedPilot
        ? `Database reset & reloaded ${res.seeded_created || res.total || 0} sample deliveries`
        : "Database reset cleanly (0 active deliveries)"
    );
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = prevText;
  }
});

const resetProtoModal = document.getElementById("reset-prototype-dialog");
attachDialogBackdropDismiss(resetProtoModal);

document.getElementById("btn-reset-prototype")?.addEventListener("click", () => {
  resetProtoModal?.showModal();
});

document.getElementById("btn-cancel-reset-proto")?.addEventListener("click", () => {
  resetProtoModal?.close("cancel");
});

document.getElementById("btn-confirm-reset-proto")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const prevText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Resetting…";
  try {
    state.lastLocalMutationAt = Date.now();
    const res = await apiFetch("/api/prototype/reset", { method: "POST" });
    resetProtoModal?.close("reset");
    state.selectedId = null;
    state.selectedDetail = null;
    state.conversations = [];
    state.overviewConversations = [];
    state.overviewBrand = "all";
    state.triageFilter = "all";
    state.timelineFilter = "all";
    state.availableBrands = [];
    state.brands = [];
    state.selectedBrand = null;

    const searchInp = document.getElementById("filter-search");
    if (searchInp) searchInp.value = "";
    ["filter-status", "filter-reason", "filter-lang", "filter-brand"].forEach((id) => {
      const sel = document.getElementById(id);
      if (sel) sel.value = "all";
    });
    const humanChk = document.getElementById("filter-needs-human");
    if (humanChk) humanChk.checked = false;
    document.querySelectorAll(".triage-chip").forEach((c) => c.classList.toggle("is-active", c.dataset.triage === "all"));
    document.querySelectorAll(".tl-chip").forEach((c) => c.classList.toggle("is-active", c.dataset.tlSource === "all"));
    const leadFb = document.getElementById("lead-assign-feedback");
    if (leadFb) leadFb.hidden = true;
    const simOut = document.getElementById("brand-sim-output");
    if (simOut) simOut.hidden = true;
    const scaleSel = document.getElementById("exec-scale-select");
    if (scaleSel) scaleSel.value = "1";

    await Promise.all([
      refreshHealthAndMetrics(),
      loadQueue(),
      state.activeView === "view-brands" || state.roleProfile?.key === "brand" ? loadBrands() : Promise.resolve(),
    ]);
    showToast(`Prototype data reset (${res.total || 0} baseline sample deliveries restored)`);
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = prevText;
  }
});

const opsDelAccountModal = document.getElementById("ops-delete-account-dialog");
attachDialogBackdropDismiss(opsDelAccountModal);

document.getElementById("btn-delete-account")?.addEventListener("click", () => {
  const pwInput = document.getElementById("ops-del-pw");
  const errEl = document.getElementById("ops-del-acc-err");
  if (pwInput) pwInput.value = "";
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = "";
  }
  opsDelAccountModal?.showModal();
});

document.getElementById("btn-cancel-delete-account")?.addEventListener("click", () => {
  opsDelAccountModal?.close("cancel");
});

document.getElementById("ops-delete-account-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("btn-confirm-delete-account");
  const errEl = document.getElementById("ops-del-acc-err");
  const pwVal = document.getElementById("ops-del-pw")?.value || "";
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
    opsDelAccountModal?.close("deleted");
    runWithViewTransition(() => exitWorkspace(), document.getElementById("login-email"));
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

document.getElementById("btn-tms-preset-cloudfront")?.addEventListener("click", () => {
  const baseEl = document.getElementById("modal-tms-base-url");
  if (baseEl) baseEl.value = "https://d2fx6o52qv8n2b.cloudfront.net";
  showToast("Selected CloudFront TMS endpoint — click Save & Verify or Create Sandbox Key");
});

document.getElementById("btn-tms-preset-local")?.addEventListener("click", () => {
  const baseEl = document.getElementById("modal-tms-base-url");
  if (baseEl) baseEl.value = window.location.origin;
  showToast("Selected built-in /v1/* sandbox URL");
});

document.getElementById("btn-ping-tms")?.addEventListener("click", (e) => runTmsLatencyPing(e.currentTarget));

document.getElementById("btn-clear-tms-key")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    await apiFetch("/api/tms/config/clear", { method: "POST", body: JSON.stringify({ persist_to_env: false }) });
    const keyInput = document.getElementById("modal-tms-key");
    if (keyInput) keyInput.value = "";
    const fb = document.getElementById("tms-key-feedback");
    if (fb) fb.hidden = true;
    const diagLat = document.getElementById("tms-diag-latency");
    if (diagLat) {
      delete diagLat.dataset.measured;
      diagLat.textContent = "Disconnected";
    }
    await refreshHealthAndMetrics();
    showToast("Disconnected active TMS key (Local Pilot Mode)");
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btn-create-tenant").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    const data = await apiFetch("/api/tms/sandbox-tenant", { method: "POST", body: JSON.stringify({ name: "dellivery-ops-ui" }) });
    if (data.api_key) document.getElementById("modal-tms-key").value = data.api_key;
    await Promise.all([refreshHealthAndMetrics(), loadTmsDiagnostics()]);
    showToast(
      data.mode === "local_sandbox"
        ? `Local TMS key activated (${data.api_key})`
        : `Connected to hosted TMS (${data.api_key})`
    );
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btn-save-tms-key")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const keyInput = document.getElementById("modal-tms-key");
  const baseInput = document.getElementById("modal-tms-base-url");
  const fb = document.getElementById("tms-key-feedback");
  const rawKey = keyInput?.value.trim() || "";
  const baseUrl = baseInput?.value.trim() || null;
  if (!rawKey) {
    showToast("Paste a TMS API key first or click Create Sandbox Key");
    keyInput?.focus();
    return;
  }
  btn.disabled = true;
  if (fb) fb.hidden = true;
  try {
    const res = await apiFetch("/api/tms/config", {
      method: "POST",
      body: JSON.stringify({ tms_api_key: rawKey, tms_base_url: baseUrl, persist_to_env: true, verify: true }),
    });
    await Promise.all([refreshHealthAndMetrics(), loadTmsDiagnostics()]);
    if (fb) {
      fb.hidden = false;
      if (res.verified) {
        fb.className = "inline-alert badge-resolved";
        fb.textContent = `TMS key activated & verified (${res.tms_key_masked} · ${res.total_ndrs ?? 0} open NDRs).`;
      } else {
        fb.className = "inline-alert inline-alert-error";
        fb.textContent = `Key saved (${res.tms_key_masked}), verification note: ${res.verify_error || "Unavailable"}`;
      }
    }
    showToast(res.verified ? "TMS API key updated & verified" : "TMS API key saved");
  } catch (err) {
    if (fb) {
      fb.hidden = false;
      fb.className = "inline-alert inline-alert-error";
      fb.textContent = err.message;
    }
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

function syncPollButtonLabel() {
  const statusEl = document.getElementById("poll-status-select");
  const pagesEl = document.getElementById("poll-pages-select");
  const pollBtn = document.getElementById("btn-poll-tms");
  if (!pollBtn || !statusEl || !pagesEl) return;
  const stLabel = statusEl.value === "closed" ? "Closed" : "Open";
  const pg = Number(pagesEl.value || 2);
  pollBtn.textContent = `Pull ${stLabel} NDRs (${pg} ${pg === 1 ? "page" : "pages"})`;
}

document.getElementById("poll-status-select")?.addEventListener("change", syncPollButtonLabel);
document.getElementById("poll-pages-select")?.addEventListener("change", syncPollButtonLabel);

document.getElementById("btn-poll-tms").addEventListener("click", (e) => runQuickTmsPoll({ triggerBtn: e.currentTarget }));

document.getElementById("tms-autopoll-switch")?.addEventListener("change", (e) => {
  toggleTmsAutoPoll(e.currentTarget.checked, e.currentTarget);
});

document.getElementById("btn-register-webhook")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const url = document.getElementById("tms-webhook-url")?.value.trim() || "";
  const syncFb = document.getElementById("tms-sync-feedback");
  if (!url) {
    showToast("Enter a webhook URL first");
    return;
  }
  btn.disabled = true;
  try {
    const res = await apiFetch("/api/tms/webhooks/register", {
      method: "POST",
      body: JSON.stringify({ url }),
    });
    if (syncFb) {
      syncFb.hidden = false;
      syncFb.className = "inline-alert badge-resolved";
      syncFb.textContent = `Registered webhook in TMS: ${res.url}`;
    }
    showToast("Registered webhook listener with TMS");
  } catch (err) {
    if (syncFb) {
      syncFb.hidden = false;
      syncFb.className = "inline-alert inline-alert-error";
      syncFb.textContent = err.message;
    }
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btn-test-webhook-push")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Pushing…";
  const syncFb = document.getElementById("tms-sync-feedback");
  try {
    const res = await apiFetch("/api/tms/webhooks/test-push", {
      method: "POST",
      body: JSON.stringify({
        reason_code: document.getElementById("sb-reason")?.value || "CUSTOMER_NOT_REACHABLE",
        language: document.getElementById("sb-lang")?.value || "hinglish",
        customer_name: document.getElementById("sb-name")?.value.trim() || "Riya Sharma",
      }),
    });
    state.lastLocalMutationAt = Date.now();
    await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
    if (syncFb) {
      syncFb.hidden = false;
      syncFb.className = "inline-alert badge-resolved";
      syncFb.textContent = `Webhook NDR received live: ${res.conversation.awb} (${res.conversation.language})`;
    }
    await selectConversation(res.conversation.id);
    showToast(`Webhook pushed NDR ${res.conversation.awb} live`);
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
});

document.getElementById("btn-refresh-outbox")?.addEventListener("click", async () => {
  try {
    const data = await apiFetch("/api/tms/outbox");
    renderTmsOutboxList(data.entries || []);
    showToast(`Outbox: ${data.stats?.succeeded ?? 0} synced, ${data.stats?.failed ?? 0} failed`);
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById("btn-retry-outbox")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    const res = await apiFetch("/api/tms/outbox/retry", { method: "POST" });
    await Promise.all([loadTmsDiagnostics(), refreshHealthAndMetrics()]);
    showToast(
      res.retried > 0
        ? `Retried ${res.retried} failed write-backs: ${res.succeeded} succeeded`
        : "No failed remote TMS outbox writes to retry"
    );
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("tms-awb-lookup-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const awb = document.getElementById("tms-lookup-awb")?.value.trim() || "";
  const box = document.getElementById("tms-lookup-result");
  const btn = document.getElementById("btn-lookup-tms-awb");
  if (!awb) {
    showToast("Enter an AWB to look up in TMS");
    return;
  }
  if (btn) btn.disabled = true;
  try {
    const res = await apiFetch(`/api/tms/shipments/${encodeURIComponent(awb)}`);
    const s = res.shipment || {};
    if (box) {
      box.hidden = false;
      box.innerHTML = `
        <div class="ops-note-head">
          <strong>${esc(s.awb || awb)} · ${esc(s.brand || "Dellivery")}</strong>
          <span class="badge badge-resolved">${esc(s.status || "UNKNOWN")}</span>
        </div>
        <div class="muted-xs mt-sm">
          Payment: <strong>${esc(s.payment_mode || "COD")}</strong> · Address: ${esc(s.address?.line1 || "—")}, ${esc(s.address?.pincode || "—")}
          ${s.next_attempt ? ` · Next slot: <strong>${esc(s.next_attempt.date)} (${esc(s.next_attempt.slot)})</strong>` : ""}
          ${s.opted_out ? " · <strong>OPTED OUT</strong>" : ""}
        </div>
      `;
    }
    if (res.outbox_entries?.length) renderTmsOutboxList(res.outbox_entries);
  } catch (err) {
    if (box) {
      box.hidden = false;
      box.innerHTML = `<span class="text-danger">${esc(err.message)}</span>`;
    }
    showToast(err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
});

document.getElementById("sandbox-ndr-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.currentTarget.querySelector('button[type="submit"]');
  const prev = btn ? btn.textContent : "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Creating…";
  }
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
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prev;
    }
  }
});

// ---------- GEMINI AI CONFIG DIALOG & BOOTSTRAP ----------

const aiModal = document.getElementById("ai-modal");
attachDialogBackdropDismiss(aiModal);
document.getElementById("btn-open-ai-modal")?.addEventListener("click", async () => {
  try {
    const st = await apiFetch("/api/ai/status");
    updateAiStatusUI(st);
  } catch {
    // Ignore transient fetch
  }
  const fb = document.getElementById("ai-test-feedback");
  if (fb) fb.hidden = true;
  aiModal?.showModal();
});
document.getElementById("btn-close-ai-modal")?.addEventListener("click", () => aiModal?.close());

document.getElementById("ai-config-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("btn-save-ai-config");
  const fb = document.getElementById("ai-test-feedback");
  btn.disabled = true;
  if (fb) fb.hidden = true;
  try {
    const apiKey = document.getElementById("ai-key-input").value.trim() || null;
    const model = document.getElementById("ai-chat-model").value;
    const ttsModel = document.getElementById("ai-tts-model").value;
    const res = await apiFetch("/api/ai/config", {
      method: "POST",
      body: JSON.stringify({ api_key: apiKey, provider: "gemini", model, tts_model: ttsModel, test: true }),
    });
    updateAiStatusUI(res.ai_status);
    document.getElementById("ai-key-input").value = "";
    if (fb) {
      fb.hidden = false;
      if (res.test_result?.ok) {
        fb.className = "inline-alert badge-resolved";
        fb.textContent = `Gemini connected and verified (${res.test_result.model}).`;
      } else {
        fb.className = "inline-alert inline-alert-error";
        fb.textContent = `Saved config, but test returned: ${res.test_result?.error || "Unavailable"}`;
      }
    }
    showToast(res.test_result?.ok ? `Gemini verified (${res.test_result.model})` : "Updated AI settings");
  } catch (err) {
    if (fb) {
      fb.hidden = false;
      fb.className = "inline-alert inline-alert-error";
      fb.textContent = err.message;
    }
  } finally {
    btn.disabled = false;
  }
});

function disconnectRealtimeStream() {
  if (state.realtimeTimer) {
    clearTimeout(state.realtimeTimer);
    state.realtimeTimer = null;
  }
  if (state.realtimeSource) {
    state.realtimeSource.close();
    state.realtimeSource = null;
  }
  document.getElementById("realtime-pill")?.classList.remove("is-live");
}

function connectRealtimeStream() {
  if (state.realtimeSource) return;
  const rtPill = document.getElementById("realtime-pill");
  state.realtimeSource = createSharedRealtimeClient({
    onConnected: () => rtPill?.classList.add("is-live"),
    onDisconnected: () => rtPill?.classList.remove("is-live"),
    onUpdate: (payload = {}) => {
      if (Date.now() - state.lastLocalMutationAt < 350) return;

      if (state.realtimeTimer) clearTimeout(state.realtimeTimer);
      state.realtimeTimer = setTimeout(async () => {
        try {
          if (payload.type === "database_reset") {
            state.selectedId = null;
            state.selectedDetail = null;
            const leadFb = document.getElementById("lead-assign-feedback");
            if (leadFb) leadFb.hidden = true;
            const simOut = document.getElementById("brand-sim-output");
            if (simOut) simOut.hidden = true;
            const scaleSel = document.getElementById("exec-scale-select");
            if (scaleSel) scaleSel.value = "1";
          }
          await Promise.all([refreshHealthAndMetrics(), loadQueue({ fromFilter: payload.type === "database_reset" })]);
          if (tmsModal?.open) {
            await loadTmsDiagnostics();
          }
          if (
            state.selectedId &&
            state.conversations.some((c) => c.id === state.selectedId) &&
            (!payload.conversation_id || payload.conversation_id === state.selectedId)
          ) {
            await selectConversation(state.selectedId);
          }
          if ((payload.type === "brand_updated" || payload.type === "database_reset") && (state.activeView === "view-brands" || state.roleProfile?.key === "brand")) {
            await loadBrands();
          }
        } catch {
          // Ignore transient sync error during reconnect
        }
      }, 100);
    },
  });
}

async function loadInitialWorkspace() {
  connectRealtimeStream();
  await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
  if (state.roleProfile?.key === "customer" && state.conversations.length === 0) {
    await apiFetch("/api/conversations/seed-pilot", { method: "POST", body: JSON.stringify({ limit: 18 }) }).catch(() => { });
    await Promise.all([refreshHealthAndMetrics(), loadQueue()]);
  }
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
