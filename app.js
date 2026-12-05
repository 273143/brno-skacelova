import { SkacelovaEngine } from "./engine.js";

const PREFS_KEY = "brno_skacelova_prefs_v1";
const DEFAULT_PREFS = {
  walkToSkMin: 0,
  walkToN28Min: 0,
  walkCeskaMin: 10,
  iosHintDismissed: false,
};

function defaultTabForNow(d = new Date()) {
  const m = d.getHours() * 60 + d.getMinutes();
  return m >= 6 * 60 && m < 15 * 60 + 30 ? "outbound" : "return";
}

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
  } catch (_) {}
  return { ...DEFAULT_PREFS };
}

function savePrefs(patch) {
  state.prefs = { ...state.prefs, ...patch };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(state.prefs));
  } catch (_) {}
}

const el = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const fmtMin = (v) => Number(v).toFixed(1).replace(".", ",");

const state = {
  prefs: loadPrefs(),
  activeTab: defaultTabForNow(),
  engine: new SkacelovaEngine(),
  snap: null,
  timer: null,
};

function openTab(tabName) {
  state.activeTab = tabName === "outbound" ? "outbound" : "return";
  el("tab-return").classList.toggle("active", state.activeTab === "return");
  el("tab-outbound").classList.toggle("active", state.activeTab === "outbound");
  for (const btn of document.querySelectorAll(".nav-btn")) {
    btn.classList.toggle("active", btn.dataset.tab === state.activeTab);
  }
  el("dirTitlePill").textContent = state.activeTab === "return"
    ? "Skácelova → 28. října"
    : "28. října → Skácelova";
}

function renderTopBar(snap) {
  const ws = snap.meta?.ws_state || "connecting";
  const badge = el("wsBadge");
  if (ws === "live") {
    badge.className = "badge badge-live";
    badge.textContent = "ŽIVĚ GPS · KORDIS";
  } else if (ws === "reconnecting") {
    badge.className = "badge badge-warn";
    badge.textContent = "OBNOVUJI GPS…";
  } else {
    badge.className = "badge badge-connecting";
    badge.textContent = "JÍZDNÍ ŘÁD · PŘIPOJUJI…";
  }
  el("obsTime").textContent = snap.meta?.obs_hm || "--:--";
}

function renderCompareCards(containerId, view, cardDefs) {
  const v = view.now_verdict || {};
  const imm = view.immediate || {};
  const visible = cardDefs.filter(({ key }) => imm[key] != null);
  el(containerId).innerHTML = visible.length
    ? visible.map(({ key, label }) => {
      const data = imm[key];
      const isWin = key === v.winner;
      const winCls = isWin ? (data.is_night ? "winner night-win" : "winner") : "";
      const pillCls = data.is_night && data.status === "green" ? "pill-night" : `pill-${esc(data.status)}`;
      const gps = data.active
        ? `📡 ${data.delay_min >= 0 ? "+" : ""}${Math.round(data.delay_min)}m · ${esc(data.last_name)}`
        : `📋 JŘ ${esc(data.sched_hm)}`;
      return `
        <div class="cmp-box ${winCls}">
          <div class="cmp-title">${esc(label)}</div>
          <div class="cmp-wait">${esc(data.arr_hm)} <span class="muted">(${Math.round(data.total_min)} min)</span></div>
          <div class="cmp-detail">${esc(data.chain)}</div>
          <div class="cmp-detail">${esc(data.detail)}</div>
          <div class="cmp-detail"><span class="pill ${pillCls}">${esc(data.badge)}</span> odjezd ${esc(data.dep_hm)} · ${gps}</div>
        </div>`;
    }).join("")
    : `<div class="cmp-box"><div class="cmp-title">Žádné spoje</div><div class="cmp-detail">V příštích ~2 hodinách nejede žádný spoj.</div></div>`;
}

function renderOptionsList(containerId, view, walkToStopMin, emptyText) {
  const opts = view.options || [];
  el(containerId).innerHTML = opts.length
    ? opts.map((o) => {
      const cardTone = o.is_night ? "st-night" : `st-${esc(o.status)}`;
      const pillCls = o.is_night ? "pill-night" : `pill-${esc(o.status)}`;
      const lv = o.leave_in_min;
      const lvCls = lv <= 0 ? "leave-late" : lv <= 3 ? "leave-warn" : "leave-now";
      const lvTxt = walkToStopMin > 0
        ? (lv <= 0 ? "VYRAZ TEĎ!" : `vyrazit za ${fmtMin(lv)}m (${esc(o.leave_hm)})`)
        : `odjezd za ${fmtMin(o.wait_sk_min)}m`;
      const gps = o.active
        ? `📡 živě (${esc(o.last_name)}, ${o.delay_min >= 0 ? "+" : ""}${Math.round(o.delay_min)}m)`
        : `📋 dle JŘ ${esc(o.sched_hm)}`;
      const altHtml = o.alt_note ? `<br/>${esc(o.alt_note)}` : "";
      return `
        <article class="dep-card ${cardTone}">
          <div class="dep-top">
            <div class="dep-line">${esc(o.line_label)} v <b>${esc(o.dep_hm)}</b> <span class="muted">· ${esc(o.platform)} → cíl ${esc(o.arr_hm)} (${Math.round(o.total_min)}m)</span></div>
            <div class="dep-leave ${lvCls}">${esc(lvTxt)}</div>
          </div>
          <div class="dep-mid">
            <span class="pill ${pillCls}">${esc(o.badge)}</span>
            <span>${esc(o.chain)}</span>
          </div>
          <div class="dep-foot">${gps} · ${esc(o.detail)}${altHtml}</div>
        </article>`;
    }).join("")
    : `<div class="dep-card"><div class="dep-foot">${esc(emptyText)}</div></div>`;
}

function renderRadarList(countId, listId, view) {
  const rdr = view.active_radar || [];
  el(countId).textContent = `${rdr.length} aktivních`;
  el(listId).innerHTML = rdr.length
    ? rdr.map((r) => `
      <div class="radar-row">
        <div>
          <b>${esc(r.line_label)}</b> <span class="muted">#${esc(r.veh_id)} · ${esc(r.last_name)} → ${esc(r.headsign)}</span>
        </div>
        <div class="radar-right">
          <b>${fmtMin(r.eta_min)}m</b> <span class="muted">${r.delay_min >= 0 ? "+" : ""}${Math.round(r.delay_min)}m · ${esc(r.stop_role)}</span>
        </div>
      </div>`).join("")
    : `<div class="dep-card"><div class="dep-foot">Teď žádná aktivní vozidla v datovém okně.</div></div>`;
}

function renderReturnTab(snap) {
  const rv = snap.return_view;
  if (!rv) return;
  const wSk = Number(state.prefs.walkToSkMin ?? 0);
  const wCe = Number(state.prefs.walkCeskaMin ?? 10);
  el("valSkMin").textContent = `${Math.round(wSk)} min`;
  el("valRetCeMin").textContent = `${Math.round(wCe)} min`;

  const v = rv.now_verdict || {};
  const tone = rv.is_night && v.winner !== "none"
    ? "tone-night"
    : (v.status === "green" ? "tone-green" : v.status === "red" ? "tone-red" : "tone-yellow");
  el("retHeroCard").className = `hero-card ${tone}`;
  el("retHeroCard").innerHTML = `
    <div class="hero-kicker">${rv.is_night ? "🌙 NOČNÍ ROZJEZDY · SKÁCELOVA → NÁM. 28. ŘÍJNA" : "SKÁCELOVA → NÁM. 28. ŘÍJNA"}</div>
    <div class="hero-decision">${esc(v.headline || "Bez dat")}</div>
    <div class="hero-reason">${esc(v.reason || "")}</div>`;

  const alertEl = el("retStopAlert");
  if (rv.stop_alert) {
    alertEl.textContent = `⚠ ${rv.stop_alert}`;
    alertEl.classList.remove("hidden");
  } else {
    alertEl.classList.add("hidden");
  }

  el("retSubHint").textContent = rv.is_night
    ? `Česká + ${Math.round(wCe)}m pěšky vs. N93 přímo`
    : "přímá L67 vs. L12 + přestup";

  renderCompareCards("retCompareGrid", rv, [
    { key: "direct_67", label: "PŘÍMÝ BUS L67 · Z6" },
    { key: "tram_12", label: "ŠALINA L12 · Z2 + PŘESTUP" },
    { key: "night_n99", label: `🌙 ROZJEZD N99 · Z2 (${Math.round(wCe)}m PĚŠKY)` },
    { key: "night_n93_walk", label: `🌙 ROZJEZD N93 · Z4 (${Math.round(wCe)}m PĚŠKY)` },
    { key: "night_n93_direct", label: "🌙 ROZJEZD N93 · Z4 PŘÍMO (0m CHŮZE)" },
  ]);
  renderOptionsList("retOptionsList", rv, wSk, "V příštích 90 min nejede ze Skácelovy žádný další spoj.");
  renderRadarList("retRadarCount", "retRadarList", rv);
}

function renderOutboundTab(snap) {
  const ov = snap.outbound_view;
  if (!ov) return;
  const wN28 = Number(state.prefs.walkToN28Min ?? 0);
  const wCe = Number(state.prefs.walkCeskaMin ?? 10);
  el("valN28Min").textContent = `${Math.round(wN28)} min`;
  el("valOutCeMin").textContent = `${Math.round(wCe)} min`;

  const v = ov.now_verdict || {};
  const tone = ov.is_night && v.winner !== "none"
    ? "tone-night"
    : (v.status === "green" ? "tone-green" : v.status === "red" ? "tone-red" : "tone-yellow");
  el("outHeroCard").className = `hero-card ${tone}`;
  el("outHeroCard").innerHTML = `
    <div class="hero-kicker">${ov.is_night ? "🌙 NOČNÍ ROZJEZDY · NÁM. 28. ŘÍJNA → SKÁCELOVA" : "NÁM. 28. ŘÍJNA → SKÁCELOVA"}</div>
    <div class="hero-decision">${esc(v.headline || "Bez dat")}</div>
    <div class="hero-reason">${esc(v.reason || "")}</div>`;

  const alertEl = el("outStopAlert");
  if (ov.stop_alert) {
    alertEl.textContent = `⚠ ${ov.stop_alert}`;
    alertEl.classList.remove("hidden");
  } else {
    alertEl.classList.add("hidden");
  }

  el("outSubHint").textContent = ov.is_night
    ? `N93 přímo z Z2 vs. Česká + N99`
    : "67 (Z3) vs. 3/5/(9)→12 (Z2)";

  renderCompareCards("outCompareGrid", ov, [
    { key: "direct_67", label: "PŘÍMÝ BUS L67 · Z3 (+100m)" },
    { key: "tram_combo", label: "ŠALINA 3/5/(9) · Z2 → L12" },
    { key: "walk_ceska_12", label: `PĚŠKY NA ČESKOU (${Math.round(wCe)}m) → L12` },
    { key: "night_n93", label: "🌙 ROZJEZD N93 · Z2 PŘÍMO (0m CHŮZE)" },
    { key: "night_walk_n99", label: `🌙 PĚŠKY ${Math.round(wCe)}m ČESKÁ → N99` },
  ]);
  renderOptionsList("outOptionsList", ov, wN28, "V příštích 90 min nejede z Nám. 28. října na Skácelovu žádný další spoj.");
  renderRadarList("outRadarCount", "outRadarList", ov);
}

function render() {
  if (!state.engine.scheduleData) return;
  const snap = state.engine.buildState(state.prefs);
  state.snap = snap;
  renderTopBar(snap);
  renderReturnTab(snap);
  renderOutboundTab(snap);
}

function setupIosInstallBanner() {
  const ua = navigator.userAgent || "";
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  const isStandalone = window.matchMedia?.("(display-mode: standalone)").matches || Boolean(navigator.standalone);
  if (isIos && !isStandalone && !state.prefs.iosHintDismissed) {
    el("iosInstallBanner").classList.remove("hidden");
  }
  el("btnDismissIos").addEventListener("click", () => {
    savePrefs({ iosHintDismissed: true });
    el("iosInstallBanner").classList.add("hidden");
  });
}

function bindEvents() {
  for (const btn of document.querySelectorAll(".nav-btn")) {
    btn.addEventListener("click", () => openTab(btn.dataset.tab));
  }

  const adj = (key, lo, hi, delta) => {
    const next = Math.max(lo, Math.min(hi, Math.round(Number(state.prefs[key] ?? 0) + delta)));
    savePrefs({ [key]: next });
    render();
  };
  el("btnSkMinus").addEventListener("click", () => adj("walkToSkMin", 0, 20, -1));
  el("btnSkPlus").addEventListener("click", () => adj("walkToSkMin", 0, 20, 1));
  el("btnRetCeMinus").addEventListener("click", () => adj("walkCeskaMin", 4, 25, -1));
  el("btnRetCePlus").addEventListener("click", () => adj("walkCeskaMin", 4, 25, 1));
  el("btnN28Minus").addEventListener("click", () => adj("walkToN28Min", 0, 20, -1));
  el("btnN28Plus").addEventListener("click", () => adj("walkToN28Min", 0, 20, 1));
  el("btnOutCeMinus").addEventListener("click", () => adj("walkCeskaMin", 4, 25, -1));
  el("btnOutCePlus").addEventListener("click", () => adj("walkCeskaMin", 4, 25, 1));

  el("btnRefresh").addEventListener("click", () => {
    state.engine.ensureConnected();
    render();
  });

  el("btnSettings").addEventListener("click", () => {
    el("inpWalkSk").value = state.prefs.walkToSkMin ?? 0;
    el("inpWalkN28").value = state.prefs.walkToN28Min ?? 0;
    el("inpWalkCeska").value = state.prefs.walkCeskaMin ?? 10;
    const si = state.snap?.schedule_info;
    el("schedValidity").textContent = si ? `Platnost staženého JŘ: ${si.valid_from} až ${si.valid_until} (dále záložní profil)` : "";
    el("settingsModal").classList.remove("hidden");
  });

  el("btnCloseSettings").addEventListener("click", () => {
    el("settingsModal").classList.add("hidden");
  });

  el("btnSaveSettings").addEventListener("click", () => {
    savePrefs({
      walkToSkMin: Math.max(0, Math.min(20, Number(el("inpWalkSk").value || 0))),
      walkToN28Min: Math.max(0, Math.min(20, Number(el("inpWalkN28").value || 0))),
      walkCeskaMin: Math.max(4, Math.min(25, Number(el("inpWalkCeska").value || 10))),
    });
    el("settingsModal").classList.add("hidden");
    render();
  });

  const wakeReconnect = () => {
    if (document.visibilityState === "hidden") return;
    state.engine.ensureConnected();
    render();
  };
  document.addEventListener("visibilitychange", wakeReconnect);
  window.addEventListener("pageshow", wakeReconnect);
  window.addEventListener("online", wakeReconnect);
}

async function init() {
  openTab(state.activeTab);
  setupIosInstallBanner();
  bindEvents();

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  await state.engine.loadSchedule();
  state.engine.start(() => render());
  render();

  state.timer = setInterval(() => {
    state.engine.ensureConnected();
    render();
  }, 15000);
}

init();
