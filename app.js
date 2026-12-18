/* ==========================================================================
   2027 Osaka & Kyoto 3-Person Mobile Web App — Logic & Sync Layer
   ========================================================================== */

/**
 * --------------------------------------------------------------------------
 * CLOUD SYNC ADAPTER HOOK (預留三人即時雲端同步介面)
 * --------------------------------------------------------------------------
 * 預設使用瀏覽器 localStorage 儲存；未來若要開啟 Kelly / Tiffany / Yoyo 即時同步，
 * 可擇一填入 Firebase Firestore REST/SDK 或 Google Apps Script Web App URL，
 * 並將 enabled 改為 true 即可無縫接軌。
 */
const CLOUD_SYNC_CONFIG = {
  enabled: true,
  provider: "apps_script",
  endpointUrl: "https://script.google.com/macros/s/AKfycbxcC1rsTsmj9n2bArqdxS-LgF7wFLwDQYNVCDCwRY5AaETlsbu4eL1TIfAONFX6G6ugDg/exec",
  pollIntervalMs: 8000,
};

const STORAGE_KEY = "osaka_kyoto_2027_state_v1";

const DEFAULT_STATE = {
  currentTraveler: "Kelly",
  hkdRate: 0.052,
  taxRate: 10,
  calcJpy: 0,
  // votes[itemId] = { love: ["Kelly", ...], like: ["Tiffany", ...] }
  votes: {},
  // taxChecklist[stepId] = true/false
  taxChecklist: {},
  // bookings[itemId] = "booked" | "pending"
  bookings: {},
};

const SyncStore = {
  state: structuredClone(DEFAULT_STATE),
  cloudStatus: "local", // "local" | "syncing" | "connected" | "error"
  pollTimer: null,

  getEndpoint() {
    if (CLOUD_SYNC_CONFIG.enabled && CLOUD_SYNC_CONFIG.endpointUrl) {
      return CLOUD_SYNC_CONFIG.endpointUrl.trim();
    }
    return (localStorage.getItem("osaka_kyoto_2027_cloud_url") || "").trim();
  },

  isCloudEnabled() {
    return Boolean(this.getEndpoint());
  },

  updateSyncBadge() {
    const btn = document.getElementById("btn-open-sync");
    if (!btn) return;
    if (!this.isCloudEnabled()) {
      btn.textContent = "📤 同步";
      btn.title = "一鍵傳送最新投票連結給 Kelly / Tiffany / Yoyo 自動合併";
    } else if (this.cloudStatus === "syncing") {
      btn.textContent = "🔄 同步中";
      btn.title = "正在同步三人最新投票與進度";
    } else if (this.cloudStatus === "error") {
      btn.textContent = "🟠 重試";
      btn.title = "雲端同步暫時失敗，點此檢查或手動同步";
    } else {
      btn.textContent = "🟢 同步中";
      btn.title = "已連線三人即時雲端同步";
    }
  },

  buildShareSyncUrl() {
    const travelers = ["Kelly", "Tiffany", "Yoyo"];
    const compactVotes = {};
    for (const [id, v] of Object.entries(this.state.votes || {})) {
      let loveMask = 0;
      let likeMask = 0;
      (v.love || []).forEach((n) => {
        const i = travelers.indexOf(n);
        if (i >= 0) loveMask |= 1 << i;
      });
      (v.like || []).forEach((n) => {
        const i = travelers.indexOf(n);
        if (i >= 0) likeMask |= 1 << i;
      });
      if (loveMask || likeMask) compactVotes[id] = [loveMask, likeMask];
    }
    const booked = Object.entries(this.state.bookings || {})
      .filter(([, st]) => st === "booked")
      .map(([id]) => id);
    const checks = Object.entries(this.state.taxChecklist || {})
      .filter(([, ok]) => !!ok)
      .map(([id]) => id);

    const payload = { v: compactVotes, b: booked, t: checks };
    const json = JSON.stringify(payload);
    const b64 = btoa(unescape(encodeURIComponent(json)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const base = window.location.href.split("#")[0];
    return `${base}#sync=${b64}`;
  },

  tryImportFromUrlHash() {
    const hash = window.location.hash || "";
    if (!hash.startsWith("#sync=")) return false;
    try {
      let b64 = hash.slice(6).replace(/-/g, "+").replace(/_/g, "/");
      while (b64.length % 4) b64 += "=";
      const json = decodeURIComponent(escape(atob(b64)));
      const data = JSON.parse(json);
      const travelers = ["Kelly", "Tiffany", "Yoyo"];

      const remote = { votes: {}, bookings: {}, taxChecklist: {} };
      if (data.v && typeof data.v === "object") {
        for (const [id, masks] of Object.entries(data.v)) {
          const [loveMask, likeMask] = masks;
          remote.votes[id] = {
            love: travelers.filter((_, i) => (loveMask & (1 << i)) !== 0),
            like: travelers.filter((_, i) => (likeMask & (1 << i)) !== 0),
          };
        }
      }
      if (Array.isArray(data.b)) {
        data.b.forEach((id) => {
          remote.bookings[id] = "booked";
        });
      }
      if (Array.isArray(data.t)) {
        data.t.forEach((id) => {
          remote.taxChecklist[id] = true;
        });
      }

      this.mergeRemoteState(remote);
      // Clean URL hash so refreshing doesn't re-import stale link
      history.replaceState(null, "", window.location.pathname + window.location.search);
      return true;
    } catch (err) {
      console.warn("Failed to decode #sync hash:", err);
      return false;
    }
  },

  load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        this.state = { ...structuredClone(DEFAULT_STATE), ...parsed };
      }
    } catch (err) {
      console.warn("localStorage load failed:", err);
    }
    this.importedFromLink = this.tryImportFromUrlHash();
    this.updateSyncBadge();
    if (this.isCloudEnabled()) {
      this.pullFromCloud();
      this.startPolling();
    }
  },

  saveLocal() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch (err) {
      console.warn("localStorage save failed:", err);
    }
  },

  save() {
    this.saveLocal();
  },

  startPolling() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (!this.isCloudEnabled()) return;
    this.pollTimer = setInterval(() => {
      if (document.visibilityState === "visible") {
        this.pullFromCloud(true);
      }
    }, CLOUD_SYNC_CONFIG.pollIntervalMs || 8000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && this.isCloudEnabled()) {
        this.pullFromCloud(true);
      }
    });
  },

  applyCloudSnapshot(remote) {
    if (!remote || typeof remote !== "object") return;
    if (remote.votes && typeof remote.votes === "object") {
      this.state.votes = remote.votes;
    }
    if (remote.bookings && typeof remote.bookings === "object") {
      this.state.bookings = remote.bookings;
    }
    if (remote.taxChecklist && typeof remote.taxChecklist === "object") {
      this.state.taxChecklist = remote.taxChecklist;
    }
    if (typeof applyDefaultBookings === "function") {
      applyDefaultBookings();
    }
    this.saveLocal();
  },

  async pullFromCloud(silent = false) {
    const url = this.getEndpoint();
    if (!url) return;
    if (!silent) {
      this.cloudStatus = "syncing";
      this.updateSyncBadge();
    }
    try {
      const sep = url.includes("?") ? "&" : "?";
      const res = await fetch(`${url}${sep}t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const remote = await res.json();
      this.applyCloudSnapshot(remote);
      this.cloudStatus = "connected";
      this.updateSyncBadge();
      if (TRIP) renderAll();
    } catch (err) {
      console.warn("Cloud pull failed:", err);
      this.cloudStatus = "error";
      this.updateSyncBadge();
    }
  },

  async sendCloudOp(payload) {
    const url = this.getEndpoint();
    if (!url) return;
    this.cloudStatus = "syncing";
    this.updateSyncBadge();
    try {
      // Use text/plain to avoid CORS preflight OPTIONS with Google Apps Script
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const latest = await res.json();
      this.applyCloudSnapshot(latest);
      this.cloudStatus = "connected";
      this.updateSyncBadge();
      if (TRIP) renderAll();
    } catch (err) {
      console.warn("Cloud push failed:", err);
      this.cloudStatus = "error";
      this.updateSyncBadge();
    }
  },

  mergeRemoteState(remote) {
    if (remote.votes) {
      for (const [id, v] of Object.entries(remote.votes)) {
        const cur = this.state.votes[id] || { love: [], like: [] };
        this.state.votes[id] = {
          love: Array.from(new Set([...(cur.love || []), ...(v.love || [])])),
          like: Array.from(new Set([...(cur.like || []), ...(v.like || [])])),
        };
      }
    }
    if (remote.taxChecklist) {
      this.state.taxChecklist = { ...this.state.taxChecklist, ...remote.taxChecklist };
    }
    if (remote.bookings) {
      this.state.bookings = { ...this.state.bookings, ...remote.bookings };
    }
    this.saveLocal();
    if (this.isCloudEnabled()) {
      this.sendCloudOp({ op: "mergeFull", state: { votes: this.state.votes, bookings: this.state.bookings, taxChecklist: this.state.taxChecklist } });
    }
  },
};

// --------------------------------------------------------------------------
// Global App Runtime State
// --------------------------------------------------------------------------
let TRIP = null;
let ITEM_MAP = {};
let HOTEL_MAP = {};

let uiState = {
  activeTab: "tab-itinerary",
  activeDay: 1,
  openStopsByDay: {},
  memoOpenByDay: {},
  openCatCards: new Set(),
  mustGo: { city: "全部", status: "全部", q: "" },
  mustEat: { city: "全部", status: "全部", q: "", sort: "default" },
  mustBuy: { city: "全部", status: "全部", q: "", sort: "default" },
  taxPlatform: "all",
  map: { day: "all", cat: "全部" },
  bookingTier: "全部",
};

let leafletMap = null;
let leafletLayerGroup = null;
let toastTimer = null;

// --------------------------------------------------------------------------
// Utilities
// --------------------------------------------------------------------------
function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtJpy(n) {
  return `¥${Math.round(Number(n) || 0).toLocaleString("en-US")}`;
}

function fmtHkd(jpy) {
  const hkd = (Number(jpy) || 0) * (Number(SyncStore.state.hkdRate) || 0.052);
  return `HK$${hkd.toFixed(hkd >= 100 ? 0 : 1)}`;
}

function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
}

function openStaffModal(jpName, zhName) {
  document.getElementById("staff-jp-text").textContent = jpName || zhName;
  document.getElementById("staff-zh-sub").textContent = zhName || "";
  document.getElementById("modal-staff").classList.add("open");
}

function closeModal(id) {
  document.getElementById(id)?.classList.remove("open");
}

function getVoteInfo(itemId) {
  const v = SyncStore.state.votes[itemId] || { love: [], like: [] };
  const loveArr = Array.isArray(v.love) ? v.love : [];
  const likeArr = Array.isArray(v.like) ? v.like : [];
  const me = SyncStore.state.currentTraveler;
  return {
    loveVoters: loveArr,
    likeVoters: likeArr,
    loveCount: loveArr.length,
    likeCount: likeArr.length,
    iLoved: loveArr.includes(me),
    iLiked: likeArr.includes(me),
    totalScore: loveArr.length * 2 + likeArr.length,
  };
}

function toggleVote(itemId, kind) {
  const me = SyncStore.state.currentTraveler;
  if (!SyncStore.state.votes[itemId]) {
    SyncStore.state.votes[itemId] = { love: [], like: [] };
  }
  const arr = SyncStore.state.votes[itemId][kind];
  const idx = arr.indexOf(me);
  if (idx >= 0) {
    arr.splice(idx, 1);
    showToast(`${me} 已取消投票`);
  } else {
    arr.push(me);
    showToast(`${me} 已投票！`);
  }
  SyncStore.saveLocal();
  renderCategoryViews();
  SyncStore.sendCloudOp({ op: "toggleVote", itemId, kind, traveler: me });
}

function matchesCityFilter(itemCity, selected) {
  if (selected === "全部") return true;
  if (selected === "京都") return itemCity === "京都";
  if (selected === "大阪") return itemCity === "大阪";
  if (selected === "通用／跨城") return itemCity.includes("通用") || itemCity.includes("↔");
  return itemCity === selected;
}

function matchesStatusFilter(item, selected) {
  if (selected === "全部") return true;
  if (selected === "⭐ 指定必食") return !!item.must_eat_locked;
  if (selected === "已排行程") return item.scheduled_day !== null;
  if (selected === "備案池") return item.in_backup_pool;
  return true;
}

function isItemBooked(item) {
  if (!item) return false;
  const st = SyncStore.state.bookings[item.id];
  if (st === "booked") return true;
  if (st === "pending") return false;
  return !!item.default_booked;
}

function applyDefaultBookings() {
  if (!TRIP || !Array.isArray(TRIP.items)) return;
  TRIP.items.forEach((it) => {
    if (it.default_booked && SyncStore.state.bookings[it.id] === undefined) {
      SyncStore.state.bookings[it.id] = "booked";
    }
  });
}

// --------------------------------------------------------------------------
// 1. Render: 每日行程 (Itinerary)
// --------------------------------------------------------------------------
function renderDayStrip() {
  const strip = document.getElementById("day-strip");
  strip.innerHTML = TRIP.days
    .map((d) => {
      const isOsaka = d.city === "大阪";
      const activeCls = d.day === uiState.activeDay ? "active" : "";
      return `
        <button type="button" class="day-pill ${isOsaka ? "is-osaka" : ""} ${activeCls}" data-select-day="${d.day}" role="tab" aria-selected="${d.day === uiState.activeDay}">
          <span class="dp-num">Day ${d.day}</span>
          <span class="dp-meta">${esc(d.date)} · ${esc(d.city)}</span>
        </button>
      `;
    })
    .join("");
}

function getDayOpenSet(dayNum) {
  if (!uiState.openStopsByDay[dayNum]) {
    uiState.openStopsByDay[dayNum] = new Set();
  }
  return uiState.openStopsByDay[dayNum];
}

function renderItinerary() {
  renderDayStrip();
  const dayObj = TRIP.days.find((d) => d.day === uiState.activeDay) || TRIP.days[0];
  const hotel = HOTEL_MAP[dayObj.hotel_id];
  const cityCls = dayObj.city === "京都" ? "kyoto" : "osaka";
  const openSet = getDayOpenSet(dayObj.day);
  const memoIsOpen = !!uiState.memoOpenByDay[dayObj.day];

  let flightHtml = "";
  if (dayObj.day === 1) {
    const fl = TRIP.meta.flights.outbound;
    flightHtml = `<div class="flight-strip">✈️ 去程航班：${esc(fl.route)} ｜ ${esc(fl.time)}（${esc(fl.note)}）</div>`;
  } else if (dayObj.day === 9) {
    const fl = TRIP.meta.flights.inbound;
    flightHtml = `<div class="flight-strip">✈️ 回程航班：${esc(fl.route)} ｜ ${esc(fl.time)}（${esc(fl.note)}）</div>`;
  }

  const mealMetaMap = {
    breakfast: { emoji: "🌅", cls: "meal-breakfast" },
    lunch: { emoji: "☀️", cls: "meal-lunch" },
    dinner: { emoji: "🌙", cls: "meal-dinner" },
    supper: { emoji: "🍢", cls: "meal-supper" },
  };

  const catEmojiMap = { 必去: "⛩️", 必買: "🛍️", 必食: "🍵" };

  const stopsHtml = dayObj.stops
    .map((stop, idx) => {
      const item = ITEM_MAP[stop.item_id];
      if (!item) return "";
      const hasClosedWarn = item.closed_days.includes("⚠️") || item.closed_days.includes("休");
      const mealMeta = stop.meal_type ? mealMetaMap[stop.meal_type] : null;
      const emoji = mealMeta ? mealMeta.emoji : (catEmojiMap[item.category] || "📍");
      const isBooked = isItemBooked(item);
      const isOpen = openSet.has(idx);
      const bookedBadgeText = item.booking_ref ? `✅ 已訂位 ${item.booking_ref}` : "✅ 已訂位";
      const displayTitle = stop.card_title || item.name_zh_en;
      const needsBookPill = !isBooked && (item.booking_tier === "must" || item.booking_tier === "recommended");

      return `
        <article class="stop-card cat-${esc(item.category)} ${mealMeta ? mealMeta.cls : ""} ${isOpen ? "is-open" : ""}" data-stop-idx="${idx}">
          <button type="button" class="stop-acc-head" data-toggle-stop="${idx}" aria-expanded="${isOpen}">
            <div class="stop-acc-main">
              <div class="stop-acc-meta">
                <span class="time-badge num">${emoji} ${esc(stop.time)}</span>
                <span class="stop-dur">約 ${esc(stop.duration)}</span>
                ${stop.group_tag ? `<span class="badge badge-split-group">${esc(stop.group_tag)}</span>` : ""}
                ${isBooked ? `<span class="badge badge-booked-ok">${esc(bookedBadgeText)}</span>` : ""}
                ${!isBooked && item.must_eat_locked ? `<span class="badge badge-must-eat">⭐ 必食</span>` : ""}
                ${needsBookPill ? `<span class="badge badge-book-soft">📌 ${item.booking_tier === "must" ? "必預約" : "建議預約"}</span>` : ""}
              </div>
              <h3 class="stop-card-title">${esc(displayTitle)}</h3>
              <p class="stop-card-sub">📍 ${esc(item.area)} · ${esc(item.name_jp)}</p>
            </div>
            <span class="stop-acc-chevron" aria-hidden="true">⌄</span>
          </button>

          <div class="stop-acc-body-wrap">
            <div class="stop-acc-body-inner">
              <div class="stop-acc-body">
                ${item.booking_summary ? `<div class="booking-confirmed-box">🎫 訂位確認（${esc(item.booking_ref)}）：${esc(item.booking_summary)}</div>` : ""}

                <div class="transit-hint"><strong>🚃 交通：</strong>${esc(stop.transit)}</div>

                ${stop.note ? `<p class="day-stop-note">✨ 本日重點：${esc(stop.note)}</p>` : ""}

                <div class="info-grid">
                  <div class="info-line"><span>⏰</span><span>${esc(item.opening_hours)}</span></div>
                  <div class="info-line ${hasClosedWarn ? "warn" : ""}"><span>📅</span><span>公休：${esc(item.closed_days)}</span></div>
                  ${!isBooked && (item.booking_tier === "must" || item.booking_tier === "recommended")
                    ? `<div class="info-line warn"><span>📌</span><span>預約：${esc(item.reservation_required)}</span></div>`
                    : ""}
                </div>

                <p class="place-highlights">${esc(item.highlights)}</p>

                <div class="card-actions">
                  <a class="btn btn-maps" href="${esc(item.maps_url)}" target="_blank" rel="noopener">📍 開啟 Google Maps 導航</a>
                  <button type="button" class="btn btn-outline" data-show-jp="${esc(item.name_jp)}" data-show-zh="${esc(displayTitle)}">🗣️ 給店員看</button>
                </div>
              </div>
            </div>
          </div>
        </article>
      `;
    })
    .join("");

  const allOpen = dayObj.stops.length > 0 && openSet.size === dayObj.stops.length;
  const formattedMemo = esc(dayObj.transport_memo).replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
  const formattedTip = esc(dayObj.ticket_tip).replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");

  const container = document.getElementById("itinerary-content");
  container.innerHTML = `
    <div class="day-banner">
      <div class="day-banner-top">
        <span class="city-tag ${cityCls}">Day ${dayObj.day} · ${esc(dayObj.date)} · ${esc(dayObj.city)}</span>
        <span class="section-count">共 ${dayObj.stops.length} 站 · 點擊卡片展開</span>
      </div>
      <h2 class="day-title">${esc(dayObj.title)}</h2>
      ${flightHtml}

      <details class="memo-inline" id="day-memo-details" ${memoIsOpen ? "open" : ""}>
        <summary class="memo-inline-summary">
          <span class="memo-inline-title">🏨 ${dayObj.day === 9 ? "當日退房" : "今晚入住"}：${hotel ? esc(hotel.name_zh) : "交通與住宿備忘"}</span>
          <span class="memo-chevron">▼</span>
        </summary>
        <div class="memo-body">
          ${hotel ? `
            <div class="memo-row">
              <span class="memo-row-icon">🏨</span>
              <div>
                <strong>${dayObj.day === 9 ? "當日退房住宿" : "今晚入住飯店"}：${esc(hotel.name_zh)}</strong><br />
                <span>${esc(hotel.name_jp)} · ${esc(hotel.station)}</span><br />
                <a class="memo-hotel-link" href="${esc(hotel.google_maps_url)}" target="_blank" rel="noopener">📍 開啟飯店 Google Maps 導航 ↗</a>
              </div>
            </div>
          ` : ""}
          <div class="memo-row">
            <span class="memo-row-icon">🚆</span>
            <div><strong>建議動線與交通：</strong>${formattedMemo}</div>
          </div>
          <div class="memo-row">
            <span class="memo-row-icon">🎫</span>
            <div><strong>票券與實用提醒：</strong>${formattedTip}</div>
          </div>
          ${dayObj.alert ? `<div class="alert-box">⚠️ ${esc(dayObj.alert)}</div>` : ""}
        </div>
      </details>
    </div>

    <div class="timeline-controls" aria-label="餐飲色塊與展開控制">
      <div class="meal-dots-legend">
        <span class="meal-dot-pill is-breakfast"><span class="mdot"></span>早</span>
        <span class="meal-dot-pill is-lunch"><span class="mdot"></span>午</span>
        <span class="meal-dot-pill is-dinner"><span class="mdot"></span>晚</span>
        <span class="meal-dot-pill is-supper"><span class="mdot"></span>宵</span>
      </div>
      <button type="button" class="btn-toggle-all" id="btn-toggle-all-stops">
        ${allOpen ? "全部收合" : "展開全部"}
      </button>
    </div>

    <div class="timeline">${stopsHtml}</div>

    <div style="margin-top:12px; text-align:center;">
      <button type="button" class="btn btn-outline" id="btn-jump-backup-city" data-jump-city="${esc(dayObj.city)}">
        🔍 想換行程？點我看「${esc(dayObj.city)}」備案池美食清單
      </button>
    </div>
  `;

  const memoEl = document.getElementById("day-memo-details");
  if (memoEl) {
    memoEl.addEventListener("toggle", () => {
      uiState.memoOpenByDay[dayObj.day] = memoEl.open;
    });
  }
}

// --------------------------------------------------------------------------
// 2, 3, 4. Render: 必去🤩 / 必食🤤 / 必買😍 Voting Lists
// --------------------------------------------------------------------------
function renderFilterChips(containerId, options, activeVal, attrName) {
  const el = document.getElementById(containerId);
  el.innerHTML = options
    .map(
      (opt) =>
        `<button type="button" class="chip ${opt === activeVal ? "active" : ""}" data-${attrName}="${esc(opt)}">${esc(opt)}</button>`
    )
    .join("");
}

function renderVoteCard(item, loveLabel, likeLabel) {
  const v = getVoteInfo(item.id);
  const isOpen = uiState.openCatCards.has(item.id);
  const isBooked = isItemBooked(item);
  const bookedBadgeText = item.booking_ref ? `✅ 已訂位 ${item.booking_ref}` : "✅ 已訂位";
  const dayBadge = item.scheduled_day
    ? `<span class="badge badge-day">Day ${item.scheduled_day}</span>`
    : `<span class="badge badge-backup">備案池</span>`;

  const miniVoteParts = [];
  if (v.loveCount > 0) miniVoteParts.push(`❤️ ${v.loveCount}`);
  if (v.likeCount > 0) miniVoteParts.push(`👍 ${v.likeCount}`);
  const miniVotePill = miniVoteParts.length
    ? `<span class="badge badge-vote-mini num">${miniVoteParts.join(" · ")}</span>`
    : "";

  const subLine =
    item.category === "必買" && item.ref_price_jpy > 0
      ? `💴 約 ${fmtJpy(item.ref_price_jpy)}（${fmtHkd(item.ref_price_jpy)}） · ${item.name_jp}`
      : `📍 ${item.name_jp}`;

  const priceHtml =
    item.category === "必買" && item.ref_price_jpy > 0
      ? `<div class="info-line"><span>💴</span><span class="price-tag num">參考價 ${fmtJpy(item.ref_price_jpy)}（約 ${fmtHkd(item.ref_price_jpy)}）</span></div>`
      : "";

  const voterParts = [];
  if (v.loveVoters.length) voterParts.push(`❤️ ${v.loveVoters.join("、")}`);
  if (v.likeVoters.length) voterParts.push(`👍 ${v.likeVoters.join("、")}`);
  const votersHtml = voterParts.length
    ? `<div style="margin:-2px 0 8px; font-size:0.74rem; color:var(--ink-secondary); font-weight:600;">🗳️ 已投票：${esc(voterParts.join(" ｜ "))}</div>`
    : "";

  return `
    <article class="place-card cat-${esc(item.category)} ${item.must_eat_locked ? "is-must-eat" : ""} ${isOpen ? "is-open" : ""}" data-cat-card-id="${esc(item.id)}">
      <button type="button" class="stop-acc-head" data-toggle-cat-card="${esc(item.id)}" data-card-cat="${esc(item.category)}" aria-expanded="${isOpen}">
        <div class="stop-acc-main">
          <div class="stop-acc-meta">
            ${isBooked ? `<span class="badge badge-booked-ok">${esc(bookedBadgeText)}</span>` : ""}
            ${item.must_eat_locked ? `<span class="badge badge-must-eat">⭐ 指定必食</span>` : ""}
            <span class="badge badge-cat-${esc(item.category)}">${esc(item.city)} · ${esc(item.area)}</span>
            ${dayBadge}
            ${!isBooked && item.booking_tier === "must" ? `<span class="badge badge-book-soft">📌 必預約</span>` : ""}
            ${miniVotePill}
          </div>
          <h3 class="stop-card-title">${esc(item.name_zh_en)}</h3>
          <p class="stop-card-sub">${esc(subLine)}</p>
        </div>
        <span class="stop-acc-chevron" aria-hidden="true">⌄</span>
      </button>

      <div class="stop-acc-body-wrap">
        <div class="stop-acc-body-inner">
          <div class="stop-acc-body">
            ${item.booking_summary ? `<div class="booking-confirmed-box">🎫 訂位確認（${esc(item.booking_ref)}）：${esc(item.booking_summary)}</div>` : ""}
            <div class="info-grid">
              <div class="info-line"><span>🚃</span><span>${esc(item.nearest_station)}</span></div>
              <div class="info-line"><span>⏰</span><span>${esc(item.opening_hours)}</span></div>
              <div class="info-line ${item.closed_days.includes("⚠️") ? "warn" : ""}"><span>📅</span><span>公休：${esc(item.closed_days)}</span></div>
              ${priceHtml}
            </div>
            <p class="place-highlights">${esc(item.highlights)}</p>
            ${votersHtml}
            <div class="card-actions">
              <button type="button" class="btn btn-vote ${v.iLoved ? "voted-love" : ""}" data-vote-id="${esc(item.id)}" data-vote-kind="love">
                ${loveLabel} <span class="vote-cnt">${v.loveCount}</span>
              </button>
              <button type="button" class="btn btn-vote ${v.iLiked ? "voted-like" : ""}" data-vote-id="${esc(item.id)}" data-vote-kind="like">
                ${likeLabel} <span class="vote-cnt">${v.likeCount}</span>
              </button>
              <a class="btn btn-maps" href="${esc(item.maps_url)}" target="_blank" rel="noopener">${item.category === "必買" ? "📍 地圖" : "📍 Google Maps"}</a>
              <button type="button" class="btn btn-outline" style="padding:0 10px;" data-show-jp="${esc(item.name_jp)}" data-show-zh="${esc(item.name_zh_en)}" title="放大給店員看">🗣️</button>
            </div>
          </div>
        </div>
      </div>
    </article>
  `;
}

function renderCategoryList({ cat, stateObj, listId, countId, cityContainerId, statusContainerId, loveLabel, likeLabel, cityOptions, withSort }) {
  renderFilterChips(cityContainerId, cityOptions, stateObj.city, `cat-city-${cat}`);
  let statusOpts = ["全部", "已排行程", "備案池"];
  if (cat === "必食") statusOpts = ["全部", "⭐ 指定必食", "已排行程", "備案池"];
  if (withSort) statusOpts.push("🔥 人氣最高");
  const activeStatusChip = stateObj.sort === "popular" ? "🔥 人氣最高" : stateObj.status;
  renderFilterChips(statusContainerId, statusOpts, activeStatusChip, `cat-status-${cat}`);

  const q = stateObj.q.trim().toLowerCase();
  let rows = TRIP.items.filter((it) => {
    if (it.category !== cat) return false;
    if (!matchesCityFilter(it.city, stateObj.city)) return false;
    if (!matchesStatusFilter(it, stateObj.status)) return false;
    if (q) {
      const hay = `${it.name_zh_en} ${it.name_jp} ${it.area} ${it.nearest_station} ${it.highlights}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (stateObj.sort === "popular") {
    rows = [...rows].sort((a, b) => getVoteInfo(b.id).totalScore - getVoteInfo(a.id).totalScore);
  } else if (cat === "必食") {
    // Bubble ⭐ 指定必食 to the top by default in 必食 tab for instant visibility
    rows = [...rows].sort((a, b) => Number(!!b.must_eat_locked) - Number(!!a.must_eat_locked));
  }

  document.getElementById(countId).textContent = `顯示 ${rows.length} 筆`;
  const listEl = document.getElementById(listId);
  if (!rows.length) {
    listEl.innerHTML = `<div class="empty-state">目前篩選條件下沒有符合的項目，試試切換地區或清空關鍵字！</div>`;
    return;
  }

  const allOpen = rows.every((it) => uiState.openCatCards.has(it.id));
  const rowIdsCsv = rows.map((it) => it.id).join(",");
  listEl.innerHTML = `
    <div class="cat-list-bar">
      <span class="cat-list-hint">👆 點擊任一張卡片展開詳情與投票</span>
      <button type="button" class="btn-toggle-all" data-toggle-all-cat="${esc(cat)}" data-visible-ids="${esc(rowIdsCsv)}">
        ${allOpen ? "全部收合" : "展開全部"}
      </button>
    </div>
    ${rows.map((it) => renderVoteCard(it, loveLabel, likeLabel)).join("")}
  `;
}

function renderCategoryViews() {
  renderCategoryList({
    cat: "必去",
    stateObj: uiState.mustGo,
    listId: "list-must-go",
    countId: "count-must-go",
    cityContainerId: "filter-must-go-city",
    statusContainerId: "filter-must-go-status",
    loveLabel: "必去 ❤️",
    likeLabel: "可去 👍",
    cityOptions: ["全部", "京都", "大阪", "通用／跨城"],
    withSort: false,
  });

  renderCategoryList({
    cat: "必食",
    stateObj: uiState.mustEat,
    listId: "list-must-eat",
    countId: "count-must-eat",
    cityContainerId: "filter-must-eat-city",
    statusContainerId: "filter-must-eat-status",
    loveLabel: "必去 ❤️",
    likeLabel: "可食 👍",
    cityOptions: ["全部", "京都", "大阪", "通用／跨城"],
    withSort: true,
  });

  renderCategoryList({
    cat: "必買",
    stateObj: uiState.mustBuy,
    listId: "list-must-buy",
    countId: "count-must-buy",
    cityContainerId: "filter-must-buy-city",
    statusContainerId: "filter-must-buy-status",
    loveLabel: "必買 ❤️",
    likeLabel: "可買 👍",
    cityOptions: ["全部", "京都", "大阪", "通用／跨城"],
    withSort: true,
  });
}

// --------------------------------------------------------------------------
// 5. Render: 購物與退稅 (Calculator, 2027 Guide, Buyer Shopping List)
// --------------------------------------------------------------------------
function updateTaxCalculator() {
  const jpy = Math.max(0, Number(SyncStore.state.calcJpy) || 0);
  const rate = Math.max(0.001, Number(SyncStore.state.hkdRate) || 0.052);
  const taxRate = Number(SyncStore.state.taxRate) === 8 ? 8 : 10;

  // Threshold: ¥5,000 tax-excluded => ¥5,500 (10%) or ¥5,400 (8%) tax-included
  const thresholdIncl = taxRate === 10 ? 5500 : 5400;
  const hkd = jpy * rate;

  const jpyInput = document.getElementById("input-jpy");
  if (document.activeElement !== jpyInput) {
    jpyInput.value = jpy ? String(jpy) : "";
  }
  document.getElementById("input-hkd-rate").value = rate;
  document.getElementById("output-hkd").textContent = `HK$${hkd.toFixed(hkd >= 100 ? 0 : 1)}`;

  document.querySelectorAll(".tax-toggle").forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.taxRate) === taxRate);
  });

  const pct = Math.min(100, Math.round((jpy / thresholdIncl) * 100));
  const bar = document.getElementById("tax-progress-bar");
  bar.style.width = `${pct}%`;

  const statusEl = document.getElementById("tax-status");
  if (jpy === 0) {
    bar.classList.remove("reached");
    statusEl.classList.remove("reached");
    statusEl.innerHTML = `同店同日含稅滿 <strong>${fmtJpy(thresholdIncl)}</strong>（未稅 ¥5,000）即達 2027 退稅門檻！`;
  } else if (jpy < thresholdIncl) {
    const diff = thresholdIncl - jpy;
    const diffExcl = Math.max(0, Math.ceil(5000 - jpy / (1 + taxRate / 100)));
    bar.classList.remove("reached");
    statusEl.classList.remove("reached");
    statusEl.innerHTML = `還差含稅 <strong>${fmtJpy(diff)}</strong>（約 ${fmtHkd(diff)}｜未稅差約 ${fmtJpy(diffExcl)}）即可達退稅門檻！`;
  } else {
    const estRefund = Math.floor(jpy - jpy / (1 + taxRate / 100));
    bar.classList.add("reached");
    statusEl.classList.add("reached");
    statusEl.innerHTML = `✅ 已達日本退稅門檻！結帳先付含稅 ${fmtJpy(jpy)}，機場核驗後預估可退稅約 <strong>${fmtJpy(estRefund)}</strong>（約 ${fmtHkd(estRefund)}）`;
  }
}

function renderTaxFreeGuide() {
  const g = TRIP.tax_free_guide_2027;
  const el = document.getElementById("tax-guide-body");
  if (!g || !el) return;

  const platformTabs = [
    { id: "all", label: "全部平台" },
    { id: "vjw", label: "VJW 官方" },
    { id: "globalblue", label: "Global Blue" },
    { id: "jtaxrefund", label: "J-TaxRefund" },
    { id: "pievat", label: "PIE VAT" },
    { id: "jprefund", label: "JPrefund" },
    { id: "others_kix", label: "其他＆KIX免稅" },
  ];

  const visiblePlatforms =
    uiState.taxPlatform === "all"
      ? g.platforms
      : g.platforms.filter((p) => p.id === uiState.taxPlatform);

  const checklistDone = g.checklist.filter((c) => SyncStore.state.taxChecklist[c.id]).length;

  el.innerHTML = `
    <!-- Section 1: Core 2027 Reform Rules -->
    <div class="guide-section-card">
      <h3 class="guide-section-title">
        <span>📘 一、2027 日本退稅新制核心規則</span>
        <span class="badge badge-book">先付後退</span>
      </h3>
      <div class="alert-box" style="margin:0 0 10px;">
        <strong>🚨 ${esc(g.effective_date)}</strong><br />
        ${esc(g.headline)}
      </div>
      <ul class="guide-list">
        ${g.key_changes
          .map(
            (c) =>
              `<li><strong>${esc(c.label)}：</strong>${esc(c.detail).replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")}</li>`
          )
          .join("")}
      </ul>
    </div>

    <!-- Section 2: Quick Comparison Table -->
    <div class="guide-section-card">
      <h3 class="guide-section-title">
        <span>📊 二、五大退稅系統一眼速查表</span>
        <span class="section-count">左右滑動 ⇄</span>
      </h3>
      <div class="compare-table-wrap">
        <table class="compare-table">
          <thead>
            <tr>
              <th>平台／系統</th>
              <th>需要裝 App？</th>
              <th>關西機場領現</th>
              <th>常見大阪／京都店家</th>
              <th>最大避雷重點</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>Visit Japan Web</strong></td>
              <td>免 App（網頁）</td>
              <td>不發款（核驗用）</td>
              <td>全日本通用對帳＋KIX 線上海關</td>
              <td>入境後須掃上陸許可開通；僅核驗不發錢</td>
            </tr>
            <tr>
              <td><strong>Global Blue</strong></td>
              <td>建議裝 Shop Tax Free App</td>
              <td>✅ KIX Cash Japan</td>
              <td>大丸、阪急、高島屋、伊勢丹、Yodobashi</td>
              <td>避開 Visa/MC 差匯 DCC，優先綁 JCB 或領現</td>
            </tr>
            <tr>
              <td><strong>J-TaxRefund</strong></td>
              <td>無 App（純網頁）</td>
              <td>✅ KIX（免登錄）</td>
              <td>唐吉訶德、松本清、大國、MUJI、UNIQLO</td>
              <td>綁卡需收 0 元簡訊 OTP；避綁 Visa 小額扣費</td>
            </tr>
            <tr>
              <td><strong>PIE VAT</strong></td>
              <td>⚠️ 強制裝 App</td>
              <td>❌ 不可領現</td>
              <td>三井 Outlet 門真、LaLaport、Montbell</td>
              <td>須店內現場用 App；離境後要手動按「提領」</td>
            </tr>
            <tr>
              <td><strong>JPrefund</strong></td>
              <td>無 App（純網頁）</td>
              <td>✅ KIX（須先確認）</td>
              <td>3COINS、阿卡將、COSMOS 藥妝</td>
              <td>需人臉自拍 eKYC；領現也要先上網站確認</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Section 3: Per-App Detailed Guides -->
    <div class="section-head" style="margin-top:6px;">
      <h2>📱 三、各退稅 App ＆ 平台詳細攻略</h2>
      <span class="section-count">${visiblePlatforms.length} 項</span>
    </div>
    <div class="chip-row" style="margin-bottom:10px;">
      ${platformTabs
        .map(
          (pt) =>
            `<button type="button" class="chip ${uiState.taxPlatform === pt.id ? "active" : ""}" data-tax-platform="${pt.id}">${esc(pt.label)}</button>`
        )
        .join("")}
    </div>

    ${visiblePlatforms
      .map(
        (p) => `
      <article class="platform-card">
        <div class="platform-head">
          <div class="card-badges" style="margin:0;">
            <span class="badge badge-day">${esc(p.type_badge)}</span>
            <span class="badge ${p.cash_support.includes("❌") ? "badge-book" : "badge-cat-必去"}">${esc(p.cash_support)}</span>
          </div>
          <h3 class="platform-name">${esc(p.name)}</h3>
        </div>
        <div class="platform-meta-grid">
          <div><strong>🏪 對應大阪／京都店家：</strong>${esc(p.stores)}</div>
          <div><strong>📲 使用方式：</strong>${esc(p.need_app)}</div>
          <div><strong>💸 手續費：</strong>${esc(p.fee)}</div>
          <div><strong>⏱️ 入帳速度：</strong>${esc(p.speed)}</div>
        </div>
        <ol class="step-ol">
          ${p.steps
            .map((st) => `<li>${esc(st).replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")}</li>`)
            .join("")}
        </ol>
        <div class="alert-box" style="margin-top:0;">${esc(p.pitfall)}</div>
      </article>
    `
      )
      .join("")}

    <!-- Section 4: KIX Day 9 Departure 4-Step Flow -->
    <div class="guide-section-card">
      <h3 class="guide-section-title">
        <span>✈️ 四、Day 9 關西機場（KIX）退稅 4 步驟</span>
        <span class="badge badge-area">17:20 起飛</span>
      </h3>
      ${g.kix_steps
        .map(
          (s) => `
          <div class="guide-step">
            <span class="step-num">${esc(s.step)}</span>
            <div>
              <strong>${esc(s.title)}</strong>
              <div style="margin-top:3px; color:var(--ink-secondary); white-space:pre-line;">${esc(s.desc).replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")}</div>
              ${s.step === "2"
                ? `<button type="button" class="wifi-pill" id="btn-copy-wifi">📶 點此複製海關專用 Wi-Fi 密碼：jcustoms</button>`
                : ""}
            </div>
          </div>`
        )
        .join("")}
    </div>

    <!-- Section 5: Interactive Tax-Free Prep Checklist -->
    <div class="guide-section-card">
      <h3 class="guide-section-title">
        <span>✅ 五、退稅行前 ＆ 機場防呆 Checklist</span>
        <span class="section-count num">已完成 ${checklistDone}/${g.checklist.length}</span>
      </h3>
      <div class="checklist-list">
        ${g.checklist
          .map((item) => {
            const checked = !!SyncStore.state.taxChecklist[item.id];
            return `
              <label class="checklist-item ${checked ? "done" : ""}">
                <input type="checkbox" ${checked ? "checked" : ""} data-toggle-tax-check="${esc(item.id)}" />
                <span>${esc(item.text)}</span>
              </label>
            `;
          })
          .join("")}
      </div>
    </div>
  `;
}

function renderTaxTab() {
  updateTaxCalculator();
  renderTaxFreeGuide();
}

// --------------------------------------------------------------------------
// 6. Render: 地圖與預約 (Leaflet Map + Booking Status List)
// --------------------------------------------------------------------------
function initOrUpdateMap() {
  const dayOpts = [
    { val: "all", label: "全部地點" },
    ...TRIP.days.map((d) => ({ val: String(d.day), label: `Day ${d.day}` })),
    { val: "backup", label: "備案池" },
  ];
  document.getElementById("filter-map-day").innerHTML = dayOpts
    .map(
      (o) =>
        `<button type="button" class="chip ${uiState.map.day === o.val ? "active" : ""}" data-map-day="${o.val}">${o.label}</button>`
    )
    .join("");

  renderFilterChips("filter-map-cat", ["全部", "必去", "必食", "必買"], uiState.map.cat, "map-cat");

  if (!window.L) return;
  if (!leafletMap) {
    leafletMap = L.map("trip-map", { zoomControl: true }).setView([34.82, 135.63], 10);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 18,
    }).addTo(leafletMap);
    leafletLayerGroup = L.layerGroup().addTo(leafletMap);
  }

  leafletLayerGroup.clearLayers();
  const bounds = [];

  // Filter items with coordinates
  const visibleItems = TRIP.items.filter((it) => {
    if (it.lat == null || it.lng == null) return false;
    if (uiState.map.cat !== "全部" && it.category !== uiState.map.cat) return false;
    if (uiState.map.day === "backup") return it.in_backup_pool;
    if (uiState.map.day !== "all") return it.scheduled_day === Number(uiState.map.day);
    return true;
  });

  // Add Hotels
  const activeHotels =
    uiState.map.day !== "all" && uiState.map.day !== "backup"
      ? TRIP.meta.hotels.filter((h) => h.days.includes(Number(uiState.map.day)) || (Number(uiState.map.day) === 9 && h.id === "HOTEL-3"))
      : TRIP.meta.hotels;

  activeHotels.forEach((h) => {
    const icon = L.divIcon({
      className: "",
      html: `<div class="custom-pin" style="width:28px;height:28px;background:#2F5577;font-size:13px;">🏨</div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
    });
    const m = L.marker([h.lat, h.lng], { icon }).bindPopup(
      `<strong>🏨 ${esc(h.name_zh)}</strong><br/><small>${esc(h.nights_label)}</small><br/><a href="${esc(h.google_maps_url)}" target="_blank" rel="noopener">開啟 Google Maps ↗</a>`
    );
    leafletLayerGroup.addLayer(m);
    bounds.push([h.lat, h.lng]);
  });

  // Add Place Markers
  const catColors = { 必去: "#3A6B50", 必食: "#C6513A", 必買: "#B28228" };
  const routeLatLngs = [];

  // If viewing a specific day, order by stops order for route polyline
  let orderedItems = visibleItems;
  if (uiState.map.day !== "all" && uiState.map.day !== "backup") {
    const dayObj = TRIP.days.find((d) => d.day === Number(uiState.map.day));
    if (dayObj) {
      const idxMap = Object.fromEntries(dayObj.stops.map((s, i) => [s.item_id, i]));
      orderedItems = [...visibleItems].sort((a, b) => (idxMap[a.id] ?? 99) - (idxMap[b.id] ?? 99));
    }
  }

  orderedItems.forEach((it, i) => {
    const color = catColors[it.category] || "#3A6B50";
    const label = uiState.map.day !== "all" && uiState.map.day !== "backup" ? String(i + 1) : it.category[1];
    const icon = L.divIcon({
      className: "",
      html: `<div class="custom-pin" style="width:24px;height:24px;background:${color};">${esc(label)}</div>`,
      iconSize: [24, 24],
      iconAnchor: [12, 12],
    });
    const popup = `
      <strong>${esc(it.name_zh_en)}</strong><br/>
      <small>${esc(it.name_jp)}</small><br/>
      <small>${it.scheduled_day ? `Day ${it.scheduled_day} ${esc(it.scheduled_time || "")}` : "備案池"} · ${esc(it.area)}</small><br/>
      <a href="${esc(it.maps_url)}" target="_blank" rel="noopener">📍 Google Maps 導航 ↗</a>
    `;
    const marker = L.marker([it.lat, it.lng], { icon }).bindPopup(popup);
    leafletLayerGroup.addLayer(marker);
    bounds.push([it.lat, it.lng]);
    if (uiState.map.day !== "all" && uiState.map.day !== "backup") {
      routeLatLngs.push([it.lat, it.lng]);
    }
  });

  if (routeLatLngs.length >= 2) {
    L.polyline(routeLatLngs, { color: "#2F5577", weight: 2.5, dashArray: "6, 6", opacity: 0.7 }).addTo(leafletLayerGroup);
  }

  document.getElementById("count-map-pins").textContent = `${visibleItems.length} 個點位`;

  setTimeout(() => {
    leafletMap.invalidateSize();
    if (bounds.length) {
      leafletMap.fitBounds(bounds, { padding: [28, 28], maxZoom: 15 });
    }
  }, 60);
}

function renderBookings() {
  const tiers = ["全部", "必預約", "建議預約", "現場抽券"];
  renderFilterChips("filter-booking-tier", tiers, uiState.bookingTier, "booking-tier");

  const tierMap = { 必預約: "must", 建議預約: "recommended", 現場抽券: "queue" };
  const allBooking = TRIP.items.filter((it) => it.booking_tier !== "none");

  const filtered = allBooking.filter((it) => {
    if (uiState.bookingTier === "全部") return true;
    return it.booking_tier === tierMap[uiState.bookingTier];
  });

  // Sort: must -> recommended -> queue, then scheduled_day
  const orderRank = { must: 0, recommended: 1, queue: 2 };
  filtered.sort((a, b) => {
    const r = orderRank[a.booking_tier] - orderRank[b.booking_tier];
    if (r !== 0) return r;
    return (a.scheduled_day ?? 99) - (b.scheduled_day ?? 99);
  });

  const bookedCount = allBooking.filter((x) => isItemBooked(x)).length;
  document.getElementById("count-bookings").textContent = `已訂位 ${bookedCount}/${allBooking.length}`;

  const tierLabels = {
    must: `<span class="badge badge-book">必須提前預約／購票</span>`,
    recommended: `<span class="badge badge-cat-必買">強烈建議預約</span>`,
    queue: `<span class="badge badge-area">現場排隊／抽整理券</span>`,
  };

  document.getElementById("list-bookings").innerHTML = filtered
    .map((it) => {
      const isBooked = isItemBooked(it);
      return `
        <article class="booking-card ${isBooked ? "is-booked" : ""}">
          <div class="booking-top">
            <div>
              <div class="card-badges">
                ${isBooked && it.booking_ref ? `<span class="badge badge-booked-ok">✅ 編號 ${esc(it.booking_ref)}</span>` : ""}
                ${it.must_eat_locked ? `<span class="badge badge-must-eat">⭐ 指定必食</span>` : ""}
                ${tierLabels[it.booking_tier]}
                ${it.scheduled_day ? `<span class="badge badge-day">Day ${it.scheduled_day}</span>` : `<span class="badge badge-backup">備案池</span>`}
              </div>
              <h3 class="place-name">${esc(it.name_zh_en)}</h3>
              <p class="place-jp" style="margin-bottom:4px;">${esc(it.name_jp)}</p>
            </div>
            <button type="button" class="status-toggle-btn ${isBooked ? "booked" : ""}" data-toggle-booking="${esc(it.id)}">
              ${isBooked ? "已訂位 ✓" : "待預約"}
            </button>
          </div>
          ${it.booking_summary ? `<div class="booking-confirmed-box">🎫 訂位確認（${esc(it.booking_ref)}）：${esc(it.booking_summary)}</div>` : ""}
          <div class="info-grid">
            ${it.booking_window ? `<div class="info-line ${isBooked ? "" : "warn"}"><span>🔔</span><span><strong>開放／預約提醒：</strong>${esc(it.booking_window)}</span></div>` : ""}
            <div class="info-line"><span>⏰</span><span>${esc(it.opening_hours)} ｜ 公休：${esc(it.closed_days)}</span></div>
          </div>
          <div class="card-actions">
            <a class="btn btn-outline" style="flex:1;" href="${esc(it.maps_url)}" target="_blank" rel="noopener">📍 查看地點 Google Maps</a>
          </div>
        </article>
      `;
    })
    .join("");
}

// --------------------------------------------------------------------------
// Navigation & Global Event Delegation
// --------------------------------------------------------------------------
function switchTab(tabId) {
  uiState.activeTab = tabId;
  document.querySelectorAll(".tab-view").forEach((el) => el.classList.toggle("active", el.id === tabId));
  document.querySelectorAll(".nav-btn").forEach((btn) => btn.classList.toggle("active", btn.dataset.tab === tabId));
  window.scrollTo({ top: 0, behavior: "instant" });
  if (tabId === "tab-map") {
    initOrUpdateMap();
    renderBookings();
  }
}

function renderAll() {
  document.getElementById("current-traveler-label").textContent = SyncStore.state.currentTraveler;
  renderItinerary();
  renderCategoryViews();
  renderTaxTab();
  renderBookings();
  if (uiState.activeTab === "tab-map") initOrUpdateMap();
}

function bindEvents() {
  // Bottom Nav
  document.querySelector(".bottom-nav").addEventListener("click", (e) => {
    const btn = e.target.closest(".nav-btn");
    if (btn) switchTab(btn.dataset.tab);
  });

  // Switch active traveler (Kelly -> Tiffany -> Yoyo)
  document.getElementById("btn-switch-traveler").addEventListener("click", () => {
    const list = TRIP.meta.travelers;
    const idx = (list.indexOf(SyncStore.state.currentTraveler) + 1) % list.length;
    SyncStore.state.currentTraveler = list[idx];
    SyncStore.save();
    document.getElementById("current-traveler-label").textContent = SyncStore.state.currentTraveler;
    renderCategoryViews();
    showToast(`已切換目前操作旅伴為：${SyncStore.state.currentTraveler}`);
  });

  // Sync modal
  document.getElementById("btn-open-sync").addEventListener("click", () => {
    document.getElementById("modal-sync").classList.add("open");
  });

  document.getElementById("btn-force-cloud-sync")?.addEventListener("click", async () => {
    closeModal("modal-sync");
    await SyncStore.pullFromCloud(false);
    showToast(SyncStore.cloudStatus === "connected" ? "✅ 已同步最新雲端進度！" : "⚠️ 雲端連線異常，請稍後再試");
  });

  document.getElementById("btn-share-sync-link").addEventListener("click", async () => {
    const url = SyncStore.isCloudEnabled() ? window.location.href.split("#")[0] : SyncStore.buildShareSyncUrl();
    const who = SyncStore.state.currentTraveler;
    const text = SyncStore.isCloudEnabled()
      ? `2027 大阪・京都 9天自由行互動行程表（三人即時自動同步）👉 ${url}`
      : `${who} 更新了大阪・京都行程投票！點開連結自動合併進度 👉 ${url}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: "2027 大阪・京都 9天自由行", text, url });
        closeModal("modal-sync");
        return;
      } catch {
        // User canceled or unsupported
      }
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener");
    closeModal("modal-sync");
  });

  document.getElementById("btn-copy-sync-link").addEventListener("click", async () => {
    const url = SyncStore.buildShareSyncUrl();
    try {
      await navigator.clipboard.writeText(url);
      closeModal("modal-sync");
      showToast("已複製同步連結！直接傳到 WhatsApp 給旅伴點開即可合併");
    } catch {
      document.getElementById("sync-import-input").value = url;
      showToast("已將同步連結填入下方框，請手動複製");
    }
  });

  document.getElementById("btn-export-state").addEventListener("click", async () => {
    const code = JSON.stringify(SyncStore.state);
    try {
      await navigator.clipboard.writeText(code);
      showToast("已複製進度代碼！直接貼到 WhatsApp 傳給旅伴");
    } catch {
      document.getElementById("sync-import-input").value = code;
      showToast("已將進度代碼填入下方框，請手動全選複製");
    }
  });

  document.getElementById("btn-import-state").addEventListener("click", () => {
    const raw = document.getElementById("sync-import-input").value.trim();
    if (!raw) return showToast("請先貼上進度代碼");
    try {
      const parsed = JSON.parse(raw);
      SyncStore.mergeRemoteState(parsed);
      renderAll();
      closeModal("modal-sync");
      showToast("已成功合併旅伴的投票與訂位進度！");
    } catch {
      showToast("進度代碼格式不正確，請確認完整複製");
    }
  });

  // Copy JP text in Staff Modal
  document.getElementById("btn-copy-jp").addEventListener("click", async () => {
    const txt = document.getElementById("staff-jp-text").textContent;
    try {
      await navigator.clipboard.writeText(txt);
      showToast("已複製日文原名！");
    } catch {
      showToast("請長按上方文字複製");
    }
  });

  // Search inputs
  document.getElementById("search-must-go").addEventListener("input", (e) => {
    uiState.mustGo.q = e.target.value;
    renderCategoryViews();
  });
  document.getElementById("search-must-eat").addEventListener("input", (e) => {
    uiState.mustEat.q = e.target.value;
    renderCategoryViews();
  });
  document.getElementById("search-must-buy").addEventListener("input", (e) => {
    uiState.mustBuy.q = e.target.value;
    renderCategoryViews();
  });

  // Calculator inputs
  document.getElementById("input-jpy").addEventListener("input", (e) => {
    SyncStore.state.calcJpy = Number(e.target.value) || 0;
    SyncStore.save();
    updateTaxCalculator();
  });
  document.getElementById("input-hkd-rate").addEventListener("input", (e) => {
    const v = Number(e.target.value);
    if (v > 0) {
      SyncStore.state.hkdRate = v;
      SyncStore.save();
      updateTaxCalculator();
      renderCategoryViews();
    }
  });
  document.getElementById("btn-clear-jpy").addEventListener("click", () => {
    SyncStore.state.calcJpy = 0;
    SyncStore.save();
    updateTaxCalculator();
  });

  // Global delegated click handler
  document.addEventListener("click", async (e) => {
    const t = e.target;

    // Close modals
    const closeBtn = t.closest("[data-close-modal]");
    if (closeBtn) return closeModal(closeBtn.dataset.closeModal);
    if (t.classList.contains("modal-backdrop")) return t.classList.remove("open");

    // Day selector
    const dayBtn = t.closest("[data-select-day]");
    if (dayBtn) {
      uiState.activeDay = Number(dayBtn.dataset.selectDay);
      renderItinerary();
      return;
    }

    // Collapsible stop card toggle (in-place class toggle for smooth animation)
    const stopToggleBtn = t.closest("[data-toggle-stop]");
    if (stopToggleBtn) {
      const idx = Number(stopToggleBtn.dataset.toggleStop);
      const dayObj = TRIP.days.find((d) => d.day === uiState.activeDay) || TRIP.days[0];
      const openSet = getDayOpenSet(dayObj.day);
      if (openSet.has(idx)) openSet.delete(idx);
      else openSet.add(idx);
      const card = stopToggleBtn.closest(".stop-card");
      const nowOpen = openSet.has(idx);
      if (card) card.classList.toggle("is-open", nowOpen);
      stopToggleBtn.setAttribute("aria-expanded", String(nowOpen));
      const allBtn = document.getElementById("btn-toggle-all-stops");
      if (allBtn) {
        allBtn.textContent = openSet.size === dayObj.stops.length ? "全部收合" : "展開全部";
      }
      return;
    }

    // Expand / collapse all stops on current day
    if (t.closest("#btn-toggle-all-stops")) {
      const dayObj = TRIP.days.find((d) => d.day === uiState.activeDay) || TRIP.days[0];
      const openSet = getDayOpenSet(dayObj.day);
      if (openSet.size === dayObj.stops.length) {
        openSet.clear();
      } else {
        dayObj.stops.forEach((_, i) => openSet.add(i));
      }
      renderItinerary();
      return;
    }

    // Collapsible category card toggle (必去 / 必食 / 必買)
    const catCardBtn = t.closest("[data-toggle-cat-card]");
    if (catCardBtn) {
      const id = catCardBtn.dataset.toggleCatCard;
      const cat = catCardBtn.dataset.cardCat;
      if (uiState.openCatCards.has(id)) uiState.openCatCards.delete(id);
      else uiState.openCatCards.add(id);
      const nowOpen = uiState.openCatCards.has(id);
      const card = catCardBtn.closest(".place-card");
      if (card) card.classList.toggle("is-open", nowOpen);
      catCardBtn.setAttribute("aria-expanded", String(nowOpen));
      const allBtn = document.querySelector(`[data-toggle-all-cat="${cat}"]`);
      if (allBtn) {
        const ids = (allBtn.dataset.visibleIds || "").split(",").filter(Boolean);
        allBtn.textContent = ids.length && ids.every((x) => uiState.openCatCards.has(x)) ? "全部收合" : "展開全部";
      }
      return;
    }

    // Expand / collapse all visible cards in a category tab
    const catAllBtn = t.closest("[data-toggle-all-cat]");
    if (catAllBtn) {
      const ids = (catAllBtn.dataset.visibleIds || "").split(",").filter(Boolean);
      const allOpen = ids.length > 0 && ids.every((x) => uiState.openCatCards.has(x));
      if (allOpen) {
        ids.forEach((x) => uiState.openCatCards.delete(x));
      } else {
        ids.forEach((x) => uiState.openCatCards.add(x));
      }
      renderCategoryViews();
      return;
    }

    // Jump to backup pool for city
    const jumpBtn = t.closest("#btn-jump-backup-city");
    if (jumpBtn) {
      uiState.mustEat.city = jumpBtn.dataset.jumpCity;
      uiState.mustEat.status = "備案池";
      uiState.mustEat.sort = "default";
      renderCategoryViews();
      switchTab("tab-must-eat");
      showToast(`已切換至「${jumpBtn.dataset.jumpCity}」備案美食池`);
      return;
    }

    // Show-to-staff modal
    const staffBtn = t.closest("[data-show-jp]");
    if (staffBtn) {
      openStaffModal(staffBtn.dataset.showJp, staffBtn.dataset.showZh);
      return;
    }

    // Vote buttons
    const voteBtn = t.closest("[data-vote-id]");
    if (voteBtn) {
      toggleVote(voteBtn.dataset.voteId, voteBtn.dataset.voteKind);
      return;
    }

    // Quick add JPY
    const addJpyBtn = t.closest("[data-add-jpy]");
    if (addJpyBtn) {
      SyncStore.state.calcJpy = (Number(SyncStore.state.calcJpy) || 0) + Number(addJpyBtn.dataset.addJpy);
      SyncStore.save();
      updateTaxCalculator();
      return;
    }

    // Tax rate toggle (10% vs 8%)
    const taxBtn = t.closest("[data-tax-rate]");
    if (taxBtn) {
      SyncStore.state.taxRate = Number(taxBtn.dataset.taxRate);
      SyncStore.save();
      updateTaxCalculator();
      return;
    }

    // Tax platform filter chips
    const platBtn = t.closest("[data-tax-platform]");
    if (platBtn) {
      uiState.taxPlatform = platBtn.dataset.taxPlatform;
      renderTaxFreeGuide();
      return;
    }

    // Copy KIX Customs Wi-Fi password
    if (t.closest("#btn-copy-wifi")) {
      try {
        await navigator.clipboard.writeText("jcustoms");
        showToast("已複製海關專用 Wi-Fi 密碼：jcustoms");
      } catch {
        showToast("SSID: Customs_WiFi_For_TaxRefund / 密碼: jcustoms");
      }
      return;
    }

    // Category City & Status filter chips
    for (const [cat, key] of [["必去", "mustGo"], ["必食", "mustEat"], ["必買", "mustBuy"]]) {
      const cBtn = t.closest(`[data-cat-city-${cat}]`);
      if (cBtn) {
        uiState[key].city = cBtn.getAttribute(`data-cat-city-${cat}`);
        renderCategoryViews();
        return;
      }
      const sBtn = t.closest(`[data-cat-status-${cat}]`);
      if (sBtn) {
        const val = sBtn.getAttribute(`data-cat-status-${cat}`);
        if (val === "🔥 人氣最高") {
          uiState[key].sort = uiState[key].sort === "popular" ? "default" : "popular";
          uiState[key].status = "全部";
        } else {
          uiState[key].sort = "default";
          uiState[key].status = val;
        }
        renderCategoryViews();
        return;
      }
    }

    // Map filters
    const mDay = t.closest("[data-map-day]");
    if (mDay) {
      uiState.map.day = mDay.dataset.mapDay;
      initOrUpdateMap();
      return;
    }
    const mCat = t.closest("[data-map-cat]");
    if (mCat) {
      uiState.map.cat = mCat.dataset.mapCat;
      initOrUpdateMap();
      return;
    }

    // Booking tier filter & status toggle
    const bTier = t.closest("[data-booking-tier]");
    if (bTier) {
      uiState.bookingTier = bTier.dataset.bookingTier;
      renderBookings();
      return;
    }
    const bToggle = t.closest("[data-toggle-booking]");
    if (bToggle) {
      const id = bToggle.dataset.toggleBooking;
      const next = isItemBooked(ITEM_MAP[id]) ? "pending" : "booked";
      SyncStore.state.bookings[id] = next;
      SyncStore.saveLocal();
      renderBookings();
      renderItinerary();
      renderCategoryViews();
      showToast(next === "booked" ? "已標記為「已訂位 ✓」" : "已改回「待預約」");
      SyncStore.sendCloudOp({ op: "setBooking", itemId: id, status: next });
      return;
    }
  });

  // Tax-free prep checklist checkbox change
  document.addEventListener("change", (e) => {
    const chk = e.target.closest("[data-toggle-tax-check]");
    if (chk) {
      const id = chk.dataset.toggleTaxCheck;
      SyncStore.state.taxChecklist[id] = chk.checked;
      SyncStore.saveLocal();
      renderTaxFreeGuide();
      showToast(chk.checked ? "已完成退稅準備步驟 ✓" : "已取消勾選");
      SyncStore.sendCloudOp({ op: "setTaxCheck", stepId: id, checked: chk.checked });
    }
  });
}

// --------------------------------------------------------------------------
// Bootstrap Application
// --------------------------------------------------------------------------
async function boot() {
  SyncStore.load();

  try {
    if (window.__EMBEDDED_TRIP_DATA__) {
      TRIP = window.__EMBEDDED_TRIP_DATA__;
    } else {
      const res = await fetch("./trip_data.json", { cache: "no-cache" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      TRIP = await res.json();
    }
  } catch (err) {
    document.getElementById("itinerary-content").innerHTML = `
      <div class="alert-box">
        無法讀取 <code>./trip_data.json</code>（${esc(err.message)}）。<br/>
        請確認已透過本地伺服器（如 <code>python3 -m http.server 8080</code>）開啟 <code>web_app/</code> 資料夾。
      </div>
    `;
    return;
  }

  ITEM_MAP = Object.fromEntries(TRIP.items.map((it) => [it.id, it]));
  HOTEL_MAP = Object.fromEntries(TRIP.meta.hotels.map((h) => [h.id, h]));
  applyDefaultBookings();

  document.getElementById("app-title").textContent = TRIP.meta.title;
  document.getElementById("app-subtitle").textContent = TRIP.meta.subtitle;

  bindEvents();
  renderAll();
  if (SyncStore.importedFromLink) {
    showToast("✅ 已自動合併旅伴的最新投票與訂位進度！");
  }
}

boot();
