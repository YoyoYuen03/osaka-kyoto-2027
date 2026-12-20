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
  openMallSubCards: new Set(),
  mallFilterByStop: {},
  openCatCards: new Set(),
  mustGo: { city: "全部", status: "全部", q: "" },
  mustEat: { city: "全部", status: "全部", q: "", sort: "default" },
  mustBuy: { city: "全部", status: "全部", q: "", sort: "default" },
  taxPlatform: "all",
  map: { day: "all", cat: "全部" },
  bookingTier: "全部",
  japanese: { cat: "all", q: "" },
  openJpCards: new Set(),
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

function speakJapanese(text) {
  if (!("speechSynthesis" in window)) {
    showToast("此裝置瀏覽器不支援語音朗讀");
    return;
  }
  const clean = String(text || "")
    .replace(/（〇〇）|〇〇/g, "これ")
    .replace(/（／[^）]+）/g, "");
  if (!clean.trim()) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(clean);
  utter.lang = "ja-JP";
  utter.rate = 0.9;
  window.speechSynthesis.speak(utter);
  showToast("🔊 正在播放日文發音…");
}

function openStaffModal(jpName, zhName, romaji = "") {
  document.getElementById("staff-jp-text").textContent = jpName || zhName;
  const romajiEl = document.getElementById("staff-romaji-sub");
  if (romajiEl) {
    if (romaji) {
      romajiEl.textContent = romaji;
      romajiEl.style.display = "block";
    } else {
      romajiEl.textContent = "";
      romajiEl.style.display = "none";
    }
  }
  document.getElementById("staff-zh-sub").textContent = zhName ? `中文：${zhName}` : "";
  document.getElementById("modal-staff").classList.add("open");
}

function closeModal(id) {
  document.getElementById(id)?.classList.remove("open");
}

function getDoneLabel(category) {
  if (category === "必去") return "已去";
  if (category === "必食") return "已食";
  if (category === "必買") return "已買";
  return "已完成";
}

function isItemDone(itemId) {
  return !!SyncStore.state.taxChecklist[`done:${itemId}`];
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

function getBuyerBadgeMeta(buyersArr) {
  const arr = Array.isArray(buyersArr) && buyersArr.length ? buyersArr : ["共用"];
  const label = arr.join(" & ");
  if (arr.length > 1) return { label, cls: "buyer-multi" };
  if (arr[0] === "Kelly") return { label, cls: "buyer-kelly" };
  if (arr[0] === "Yoyo") return { label, cls: "buyer-yoyo" };
  if (arr[0] === "Tiffany") return { label, cls: "buyer-tiffany" };
  return { label: "共用", cls: "buyer-shared" };
}

function renderMallShoppingSection(stop, dayNum) {
  const mallList = Array.isArray(stop.mall_items) ? stop.mall_items : [];
  if (!mallList.length) return "";

  const stopKey = `${dayNum}:${stop.item_id}`;
  const validEntries = mallList
    .map((m) => ({ shop: m.shop, item: ITEM_MAP[m.item_id] }))
    .filter((x) => !!x.item);
  if (!validEntries.length) return "";

  const total = validEntries.length;
  const bought = validEntries.filter((x) => isItemDone(x.item.id)).length;
  const unbought = total - bought;
  const pct = Math.round((bought / total) * 100);
  const activeFilter = uiState.mallFilterByStop[stopKey] || "全部";

  const hasKelly = validEntries.some((x) => (x.item.buyers || []).includes("Kelly"));
  const hasYoyo = validEntries.some((x) => (x.item.buyers || []).includes("Yoyo"));
  const hasTiffany = validEntries.some((x) => (x.item.buyers || []).includes("Tiffany"));

  const filterOpts = [
    { key: "全部", label: `全部 (${total})` },
    { key: "未買", label: `未買 (${unbought})` },
  ];
  if (hasKelly) filterOpts.push({ key: "Kelly", label: "Kelly" });
  if (hasTiffany) filterOpts.push({ key: "Tiffany", label: "Tiffany" });
  if (hasYoyo) filterOpts.push({ key: "Yoyo", label: "Yoyo" });

  const filtered = validEntries.filter((x) => {
    if (activeFilter === "未買") return !isItemDone(x.item.id);
    if (activeFilter === "Kelly" || activeFilter === "Tiffany" || activeFilter === "Yoyo") {
      return (x.item.buyers || []).includes(activeFilter);
    }
    return true;
  });

  const subCardsHtml = filtered.length
    ? filtered
        .map(({ shop, item: subItem }) => {
          const subKey = `${stopKey}::${subItem.id}`;
          const subOpen = uiState.openMallSubCards.has(subKey);
          const subDone = isItemDone(subItem.id);
          const bMeta = getBuyerBadgeMeta(subItem.buyers);
          const priceText = subItem.ref_price_jpy ? `約 ${fmtJpy(subItem.ref_price_jpy)}` : "";

          return `
            <div class="mall-sub-card ${subDone ? "is-done-sub" : ""} ${subOpen ? "is-open" : ""}">
              <div class="mall-sub-row">
                <label class="mall-sub-check" title="勾選標記為已買（全站雲端同步）">
                  <input type="checkbox" data-toggle-item-done="${esc(subItem.id)}" data-done-label="已買" ${subDone ? "checked" : ""} />
                  <span>已買</span>
                </label>
                <button type="button" class="mall-sub-head" data-toggle-mall-sub="${esc(subKey)}" aria-expanded="${subOpen}">
                  <div class="mall-sub-main">
                    <div class="mall-sub-tags">
                      <span class="mall-shop-tag">📍 ${esc(shop)}</span>
                      <span class="mall-buyer-tag ${bMeta.cls}">${esc(bMeta.label)}</span>
                      ${priceText ? `<span class="mall-price-tag num">${esc(priceText)}</span>` : ""}
                    </div>
                    <div class="mall-sub-title">${esc(subItem.name_zh_en)}</div>
                  </div>
                  <span class="mall-sub-chevron" aria-hidden="true">▾</span>
                </button>
              </div>
              <div class="mall-sub-body-wrap">
                <div class="mall-sub-body-inner">
                  <div class="mall-sub-body">
                    <div class="mall-sub-jp-box">
                      <div style="min-width:0;">
                        <div class="mall-sub-jp-label">🇯🇵 日文原名</div>
                        <div class="mall-sub-jp-text">${esc(subItem.name_jp)}</div>
                      </div>
                      <button type="button" class="btn-mini-staff" data-show-jp="${esc(subItem.name_jp)}" data-show-zh="${esc(subItem.name_zh_en)}">🗣️ 給店員看</button>
                    </div>
                    <p class="mall-sub-note">${esc(subItem.highlights)}</p>
                  </div>
                </div>
              </div>
            </div>
          `;
        })
        .join("")
    : `<div class="mall-sub-empty">🎉 此篩選條件下的商品都已經買完囉！</div>`;

  return `
    <div class="mall-shop-section">
      <div class="mall-shop-head">
        <span class="mall-shop-title">🛍️ 館內可買必買清單（勾選跨商場同步）</span>
        <span class="mall-shop-progress-text num ${bought === total ? "all-done" : ""}">已買 ${bought} / ${total}</span>
      </div>
      <div class="mall-progress-track">
        <div class="mall-progress-fill" style="width:${pct}%"></div>
      </div>
      <div class="mall-filter-row">
        ${filterOpts
          .map(
            (opt) => `
          <button type="button" class="mall-filter-pill ${activeFilter === opt.key ? "active" : ""}"
            data-mall-filter-stop="${esc(stopKey)}" data-mall-filter-val="${esc(opt.key)}">
            ${esc(opt.label)}
          </button>
        `
          )
          .join("")}
      </div>
      <div class="mall-sub-list">${subCardsHtml}</div>
    </div>
  `;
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
      const isDone = isItemDone(item.id);
      const doneLabel = getDoneLabel(item.category);
      const bookedBadgeText = item.booking_ref ? `✅ 已訂位 ${item.booking_ref}` : "✅ 已訂位";
      const displayTitle = stop.card_title || item.name_zh_en;
      const needsBookPill = !isBooked && (item.booking_tier === "must" || item.booking_tier === "recommended");

      const mallEntries = (Array.isArray(stop.mall_items) ? stop.mall_items : []).filter((m) => !!ITEM_MAP[m.item_id]);
      const mallTotal = mallEntries.length;
      const mallBought = mallTotal ? mallEntries.filter((m) => isItemDone(m.item_id)).length : 0;
      const mallBadgeHtml = mallTotal
        ? `<span class="badge-mall-count num ${mallBought === mallTotal ? "all-done" : ""}">🛍️ 可買 ${mallTotal} 樣${mallBought > 0 ? `（已買 ${mallBought}）` : ""}</span>`
        : "";
      const mallSectionHtml = mallTotal ? renderMallShoppingSection(stop, dayObj.day) : "";

      return `
        <article class="stop-card cat-${esc(item.category)} ${mealMeta ? mealMeta.cls : ""} ${isOpen ? "is-open" : ""} ${isDone ? "is-done-card" : ""}" data-stop-idx="${idx}">
          <div class="stop-acc-row">
            <label class="done-check-pill ${isDone ? "is-done" : ""}" title="勾選標記為${doneLabel}">
              <input type="checkbox" class="done-checkbox" data-toggle-item-done="${esc(item.id)}" data-done-label="${doneLabel}" ${isDone ? "checked" : ""} />
              <span>${doneLabel}</span>
            </label>
            <button type="button" class="stop-acc-head" data-toggle-stop="${idx}" aria-expanded="${isOpen}">
              <div class="stop-acc-main">
                <div class="stop-acc-meta">
                  <span class="time-badge num">${emoji} ${esc(stop.time)}</span>
                  <span class="stop-dur">約 ${esc(stop.duration)}</span>
                  ${mallBadgeHtml}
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
          </div>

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

                ${mallSectionHtml}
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
                <a class="memo-hotel-link" href="${esc(hotel.google_maps_url)}" target="_blank" rel="noopener">📍 查看飯店 Google Maps ↗</a>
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
  const isDone = isItemDone(item.id);
  const doneLabel = getDoneLabel(item.category);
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

  const buyerPill =
    item.category === "必買"
      ? (() => {
          const bMeta = getBuyerBadgeMeta(item.buyers);
          return `<span class="mall-buyer-tag ${bMeta.cls}">${esc(bMeta.label)}</span>`;
        })()
      : "";

  return `
    <article class="place-card cat-${esc(item.category)} ${item.must_eat_locked ? "is-must-eat" : ""} ${isOpen ? "is-open" : ""} ${isDone ? "is-done-card" : ""}" data-cat-card-id="${esc(item.id)}">
      <div class="stop-acc-row">
        <label class="done-check-pill ${isDone ? "is-done" : ""}" title="勾選標記為${doneLabel}">
          <input type="checkbox" class="done-checkbox" data-toggle-item-done="${esc(item.id)}" data-done-label="${doneLabel}" ${isDone ? "checked" : ""} />
          <span>${doneLabel}</span>
        </label>
        <button type="button" class="stop-acc-head" data-toggle-cat-card="${esc(item.id)}" data-card-cat="${esc(item.category)}" aria-expanded="${isOpen}">
          <div class="stop-acc-main">
            <div class="stop-acc-meta">
              ${isBooked ? `<span class="badge badge-booked-ok">${esc(bookedBadgeText)}</span>` : ""}
              ${item.must_eat_locked ? `<span class="badge badge-must-eat">⭐ 指定必食</span>` : ""}
              ${buyerPill}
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
      </div>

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
  const statusOpts = ["全部", "已排行程", "備案池"];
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
    rows = rows
      .filter((it) => getVoteInfo(it.id).totalScore > 0)
      .sort((a, b) => getVoteInfo(b.id).totalScore - getVoteInfo(a.id).totalScore);
  } else if (cat === "必食") {
    // Bubble ⭐ 指定必食 to the top by default in 必食 tab for instant visibility
    rows = [...rows].sort((a, b) => Number(!!b.must_eat_locked) - Number(!!a.must_eat_locked));
  }

  document.getElementById(countId).textContent = `顯示 ${rows.length} 筆`;
  const listEl = document.getElementById(listId);
  if (!rows.length) {
    const emptyMsg =
      stateObj.sort === "popular"
        ? `目前還沒有已投票的「${esc(cat)}」項目，快去點開卡片按 ❤️ 或 👍 投票吧！`
        : "目前篩選條件下沒有符合的項目，試試切換地區或清空關鍵字！";
    listEl.innerHTML = `<div class="empty-state">${emptyMsg}</div>`;
    return;
  }

  const allOpen = rows.every((it) => uiState.openCatCards.has(it.id));
  const rowIdsCsv = rows.map((it) => it.id).join(",");
  listEl.innerHTML = `
    <div class="cat-list-bar">
      <span class="cat-list-hint">👆 左側可勾選「${esc(getDoneLabel(cat))}」・點擊展開詳情與投票</span>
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
    loveLabel: "必食 ❤️",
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
// 7. Render: 實用旅行日文 🗣️ (64 Curated Phrases Across 6 Categories)
// --------------------------------------------------------------------------
const JP_CATEGORIES = [
  { id: "all",      label: "全部",       icon: "✨" },
  { id: "transit",  label: "搭車交通",   icon: "🚇" },
  { id: "dining",   label: "餐廳點餐",   icon: "🍽️" },
  { id: "shopping", label: "購物退稅",   icon: "🛍️" },
  { id: "beauty",   label: "美妝香氛",   icon: "💄" },
  { id: "photo",    label: "拍照打卡",   icon: "📸" },
  { id: "general",  label: "飯店＆萬用", icon: "🏨" },
];

const JP_CAT_META = {
  transit:  { badge: "🚇 搭車交通", badgeClass: "badge-jp-transit",  cardClass: "jp-cat-transit" },
  dining:   { badge: "🍽️ 餐廳點餐", badgeClass: "badge-jp-dining",   cardClass: "jp-cat-dining" },
  shopping: { badge: "🛍️ 購物退稅", badgeClass: "badge-jp-shopping", cardClass: "jp-cat-shopping" },
  beauty:   { badge: "💄 美妝香氛", badgeClass: "badge-jp-beauty",   cardClass: "jp-cat-beauty" },
  photo:    { badge: "📸 拍照打卡", badgeClass: "badge-jp-photo",    cardClass: "jp-cat-photo" },
  general:  { badge: "🏨 飯店＆萬用", badgeClass: "badge-jp-general", cardClass: "jp-cat-general" },
};

const JP_PHRASES = [
  // 🚇 搭車交通 (12)
  {
    id: "tr-01", cat: "transit", hot: true,
    zh: "請問這班電車有到（〇〇）嗎？",
    jp: "この電車は（〇〇）に行きますか？",
    kana: "この でんしゃ は （〇〇） に いきますか？",
    romaji: "Kono densha wa (__) ni ikimasu ka?",
    tip: "可直接指著手機地圖上的日文站名（如 京都 / 梅田 / 難波 / 関西空港）給站務員或乘客看！"
  },
  {
    id: "tr-02", cat: "transit", hot: true,
    zh: "請問往（〇〇）要在幾號月台搭車？",
    jp: "（〇〇）行きは何番ホームですか？",
    kana: "（〇〇） ゆき は なんばん ホーム ですか？",
    romaji: "(__)-yuki wa nanban hōmu desu ka?",
    tip: "在京都站、大阪站（梅田）等大站超實用，月台編號說「〇番線 / 〇番ホーム」。"
  },
  {
    id: "tr-03", cat: "transit", hot: false,
    zh: "請問需要轉車嗎？",
    jp: "乗り換えは必要ですか？",
    kana: "のりかえ は ひつよう ですか？",
    romaji: "Norikae wa hitsuyō desu ka?",
    tip: "若對方回「はい (Hai)」代表要轉車，「いいえ、直通です」代表直達免轉車。"
  },
  {
    id: "tr-04", cat: "transit", hot: true,
    zh: "請問搭這班車需要另外買「特急券」嗎？",
    jp: "これは特急券が必要ですか？",
    kana: "これ は とっきゅうけん が ひつよう ですか？",
    romaji: "Kore wa tokkyūken ga hitsuyō desu ka?",
    tip: "搭 JR HARUKA、南海 Rapi:t 時要特急券；阪急特急・京阪特急通常免加價，不確定時問這句最安心！"
  },
  {
    id: "tr-05", cat: "transit", hot: false,
    zh: "請問（〇〇）出口怎麼走？",
    jp: "（〇〇）出口はどちらですか？",
    kana: "（〇〇） でぐち は どちら ですか？",
    romaji: "(__) deguchi wa dochira desu ka?",
    tip: "大阪梅田地下街像迷宮，問出口方向可省超多冤枉路。"
  },
  {
    id: "tr-06", cat: "transit", hot: false,
    zh: "請問可以使用 ICOCA / Suica 嗎？",
    jp: "ICOCA（スイカ）は使えますか？",
    kana: "イコカ（スイカ） は つかえますか？",
    romaji: "ICOCA (Suika) wa tsukaemasu ka?",
    tip: "關西地鐵、JR、巴士、超商幾乎全面通用（勝尾寺直達巴士僅收交通卡或信用卡，不收現金）。"
  },
  {
    id: "tr-07", cat: "transit", hot: false,
    zh: "請問哪裡可以幫 IC 卡儲值（加值）？",
    jp: "ICカードのチャージはどこでできますか？",
    kana: "ICカード の チャージ は どこで できますか？",
    romaji: "IC kādo no chāji wa doko de dekimasu ka?",
    tip: "站內售票機、精算機或 7-11 ATM 皆可現金儲值；Apple Pay ICOCA/Suica 可直接手機刷卡加值。"
  },
  {
    id: "tr-08", cat: "transit", hot: true,
    zh: "請問往「勝尾寺」的巴士乘車處在哪裡？",
    jp: "勝尾寺行きのバス乗り場はどこですか？",
    kana: "かつおうじ ゆき の バス のりば は どこですか？",
    romaji: "Katsuōji-yuki no basu noriba wa doko desu ka?",
    tip: "Day 7 專用！在「箕面萱野站」北剪票口出站往 8 號乘車處（8番のりば）。"
  },
  {
    id: "tr-09", cat: "transit", hot: false,
    zh: "請問大型行李寄物櫃在哪裡？",
    jp: "大きいコインロッカーはどこですか？",
    kana: "おおきい コインロッカー は どこですか？",
    romaji: "Ōkii koin rokkā wa doko desu ka?",
    tip: "28–29 吋行李箱通常要找「特大 / 大型」格（約 ¥700–¥900）。"
  },
  {
    id: "tr-10", cat: "transit", hot: false,
    zh: "請問電梯在哪裡？（拖大行李時）",
    jp: "エレベーターはどこですか？",
    kana: "エレベーター は どこですか？",
    romaji: "Erebētā wa doko desu ka?",
    tip: "心齋橋站、京都站轉車拖行李必問，不用扛行李爬長樓梯。"
  },
  {
    id: "tr-11", cat: "transit", hot: false,
    zh: "不好意思，閘門刷不過，可以幫忙看一下嗎？",
    jp: "すみません、改札が通れませんでした。見ていただけますか？",
    kana: "すみません、かいさつ が とおれませんでした。みて いただけますか？",
    romaji: "Sumimasen, kaisatsu ga tōremasen deshita. Mite itadakemasu ka?",
    tip: "IC 卡餘額不足或上一次沒刷成功時，走人工改札口出示這句給站員即可迅速處理。"
  },
  {
    id: "tr-12", cat: "transit", hot: false,
    zh: "請問最後一班電車是幾點？",
    jp: "終電は何時ですか？",
    kana: "しゅうでん は なんじ ですか？",
    romaji: "Shūden wa nanji desu ka?",
    tip: "吃北新地宵夜或吉次牛舌宵夜時，注意大阪地鐵末班車多在 23:45–00:10 左右。"
  },

  // 🍽️ 餐廳點餐 (14)
  {
    id: "dn-01", cat: "dining", hot: true,
    zh: "不好意思，我們一共 3 位（沒有預約）。",
    jp: "すみません、3人です。予約していません。",
    kana: "すみません、さんにん です。よやく していません。",
    romaji: "Sumimasen, sannin desu. Yoyaku shite imasen.",
    tip: "若只有 2 位（如 Day 8 熟成鮨 利他）改說「2人です (Futari desu)」。"
  },
  {
    id: "dn-02", cat: "dining", hot: true,
    zh: "我有預約，預約的名字是 〇〇。",
    jp: "予約しています。名前は（〇〇）です。",
    kana: "よやく しています。なまえ は （〇〇） です。",
    romaji: "Yoyaku shite imasu. Namae wa (__) desu.",
    tip: "去吾一 堂山店、熟成鮨 利他、モリタ屋、燒肉 Ushigoro 時，搭配預約確認畫面出示最順暢！"
  },
  {
    id: "dn-03", cat: "dining", hot: false,
    zh: "請問現在大概需要等多久？",
    jp: "どのくらい待ちますか？",
    kana: "どのくらい まちますか？",
    romaji: "Dono kurai machimasu ka?",
    tip: "排隊名店（如千房、AFURI、鴨拉麵、Afternoon Tea）評估候位時間超好用。"
  },
  {
    id: "dn-04", cat: "dining", hot: true,
    zh: "請問有中文或英文菜單嗎？",
    jp: "中国語か英語のメニューはありますか？",
    kana: "ちゅうごくご か えいご の メニュー は ありますか？",
    romaji: "Chūgokugo ka eigo no menyū wa arimasu ka?",
    tip: "若沒有外語菜單，可請店員推薦或用手機相機即時翻譯。"
  },
  {
    id: "dn-05", cat: "dining", hot: true,
    zh: "不好意思，我們要點餐！",
    jp: "すみません、注文をお願いします。",
    kana: "すみません、ちゅうもん を おねがいします。",
    romaji: "Sumimasen, chūmon o onegaishimasu.",
    tip: "舉起手並微笑說這句，日本店員立刻就會過來。"
  },
  {
    id: "dn-06", cat: "dining", hot: true,
    zh: "我要這個，一份／兩份／三份。",
    jp: "これを一つ／二つ／三つお願いします。",
    kana: "これ を ひとつ／ふたつ／みっつ おねがいします。",
    romaji: "Kore o hitotsu / futatsu / mittsu onegaishimasu.",
    tip: "指著菜單圖片直接唸，零日文基礎也能 100% 精準點餐！"
  },
  {
    id: "dn-07", cat: "dining", hot: false,
    zh: "請問店裡最推薦哪一道？",
    jp: "おすすめはどれですか？",
    kana: "おすすめ は どれ ですか？",
    romaji: "Osusume wa dore desu ka?",
    tip: "在居酒屋、燒鳥店、抹茶甜點店不知道點什麼時必問！"
  },
  {
    id: "dn-08", cat: "dining", hot: false,
    zh: "不好意思，我們想再加點。",
    jp: "すみません、追加注文をお願いします。",
    kana: "すみません、ついか ちゅうもん を おねがいします。",
    romaji: "Sumimasen, tsuika chūmon o onegaishimasu.",
    tip: "燒肉、關東煮、居酒屋中途追加肉盤或飲料時使用。"
  },
  {
    id: "dn-09", cat: "dining", hot: false,
    zh: "我不吃（〇〇），可以不要加嗎？",
    jp: "（〇〇）が苦手なので、抜いてもらえますか？",
    kana: "（〇〇） が にがて なので、ぬいて もらえますか？",
    romaji: "(__) ga nigate na node, nuite moraemasu ka?",
    tip: "常見替換詞：生食＝生もの (namamono)｜蔥＝ネギ (negi)｜香菜＝パクチー (pakuchī)｜芥末＝わさび (wasabi)。"
  },
  {
    id: "dn-10", cat: "dining", hot: false,
    zh: "麻煩給我水（／飲料去冰）。",
    jp: "お水をお願いします。（／氷なしでお願いします。）",
    kana: "おみず を おねがいします。（／こおり なし で おねがいします。）",
    romaji: "Omizu o onegaishimasu. (/ Kōri nashi de onegaishimasu.)",
    tip: "冬天去日本餐廳常給滿滿冰塊，想少冰或去冰說「氷なし (Kōri nashi)」很管用。"
  },
  {
    id: "dn-11", cat: "dining", hot: false,
    zh: "請問可以外帶嗎？",
    jp: "持ち帰りできますか？",
    kana: "もちかえり できますか？",
    romaji: "Mochikaeri dekimasu ka?",
    tip: "咖啡廳、麵包店、甜點店（如 ÉCHIRÉ、MIGNON、抹茶店）常用，外帶消費稅是 8%！"
  },
  {
    id: "dn-12", cat: "dining", hot: true,
    zh: "麻煩結帳！",
    jp: "お会計をお願いします。",
    kana: "おかいけい を おねがいします。",
    romaji: "Okaikei o onegaishimasu.",
    tip: "也可雙手食指交叉比一個「✕」手勢，日本服務生馬上秒懂。"
  },
  {
    id: "dn-13", cat: "dining", hot: true,
    zh: "請問可以刷信用卡嗎？",
    jp: "クレジットカードは使えますか？",
    kana: "クレジットカード は つかえますか？",
    romaji: "Kurejitto kādo wa tsukaemasu ka?",
    tip: "⚠️ 提醒：吾一 堂山店、部分拉麵/小店可能偏好現金或僅收現金，進店前或結帳前可先確認。"
  },
  {
    id: "dn-14", cat: "dining", hot: false,
    zh: "謝謝招待，非常好食！",
    jp: "ごちそうさまでした！とても美味しかったです。",
    kana: "ごちそうさまでした！とても おいしかったです。",
    romaji: "Gochisōsama deshita! Totemo oishikatta desu.",
    tip: "離開餐廳前跟主廚或店員說這句，對方一定會超開心！"
  },

  // 🛍️ 購物退稅 (12)
  {
    id: "sh-01", cat: "shopping", hot: true,
    zh: "請問這個多少錢？（有含稅嗎？）",
    jp: "これはいくらですか？税込ですか？",
    kana: "これ は いくら ですか？ぜいこみ ですか？",
    romaji: "Kore wa ikura desu ka? Zeikomi desu ka?",
    tip: "税込 (zeikomi)＝含稅價；税抜 (zeinuki)＝未稅價（退稅門檻為未稅滿 ¥5,000）。"
  },
  {
    id: "sh-02", cat: "shopping", hot: true,
    zh: "我在找這個商品，請問還有貨嗎？（出示圖片）",
    jp: "これを探しています。在庫はありますか？",
    kana: "これ を さがしています。ざいこ は ありますか？",
    romaji: "Kore o sagashite imasu. Zaiko wa arimasu ka?",
    tip: "買藥妝、POLÈNE、Dior 新唇蜜、track 護髮油、3COINS 時，搭配「必買」分頁圖片出示超省時！"
  },
  {
    id: "sh-03", cat: "shopping", hot: false,
    zh: "請問有全新未拆封的嗎？",
    jp: "新しいものはありますか？",
    kana: "あたらしい もの は ありますか？",
    romaji: "Atarashii mono wa arimasu ka?",
    tip: "買包包（POLÈNE）、鞋子（Alpen）、美妝或伴手禮時避免拿到展示品。"
  },
  {
    id: "sh-04", cat: "shopping", hot: false,
    zh: "請問有其他顏色／其他尺寸嗎？",
    jp: "他の色／他のサイズはありますか？",
    kana: "ほかの いろ／ほかの サイズ は ありますか？",
    romaji: "Hoka no iro / Hoka no saizu wa arimasu ka?",
    tip: "想問大一號說「もう少し大きいサイズ (Mō sukoshi ōkii saizu)」，小一號說「小さいサイズ (chiisai saizu)」。"
  },
  {
    id: "sh-05", cat: "shopping", hot: false,
    zh: "請問可以試穿嗎？",
    jp: "試着してもいいですか？",
    kana: "しちゃく しても いいですか？",
    romaji: "Shichaku shite mo ii desu ka?",
    tip: "日本試穿間通常要先脫鞋才能進去，女生穿套頭衣時店員會提供臉罩（フェイスカバー）。"
  },
  {
    id: "sh-06", cat: "shopping", hot: true,
    zh: "請問這間店可以辦理免稅（退稅）嗎？",
    jp: "免税はできますか？",
    kana: "めんぜい は できますか？",
    romaji: "Menzei wa dekimasu ka?",
    tip: "2027 年適用日本退稅新制（先付含稅價、機場出境退稅），結帳前務必主動出示護照登記！"
  },
  {
    id: "sh-07", cat: "shopping", hot: true,
    zh: "我要辦理退稅，請問免稅櫃台在哪裡？",
    jp: "免税の手続きをしたいです。免税カウンターはどこですか？",
    kana: "めんぜい の てつづき を したいです。めんぜい カウンター は どこですか？",
    romaji: "Menzei no tetsuzuki o shitai desu. Menzei kauntā wa doko desu ka?",
    tip: "阪急梅田、大丸心齋橋、心齋橋 PARCO、LUCUA 皆需前往指定樓層免稅櫃台辦理。"
  },
  {
    id: "sh-08", cat: "shopping", hot: true,
    zh: "我們想分開結帳（各自付款）。",
    jp: "別々にお会計をお願いします。",
    kana: "べつべつ に おかいけい を おねがいします。",
    romaji: "Betsubetsu ni okaikei o onegaishimasu.",
    tip: "三人同行一起逛藥妝、超商或選物店，要分開刷卡或各自計算退稅時超實用！"
  },
  {
    id: "sh-09", cat: "shopping", hot: false,
    zh: "麻煩給我袋子。（／不用袋子，謝謝。）",
    jp: "袋をお願いします。（／袋は大丈夫です。）",
    kana: "ふくろ を おねがいします。（／ふくろ は だいじょうぶ です。）",
    romaji: "Fukuro o onegaishimasu. (/ Fukuro wa daijōbu desu.)",
    tip: "日本店員結帳幾乎都會問「袋はご利用ですか？」，要袋子說前半句，自備環保袋說後半句！"
  },
  {
    id: "sh-10", cat: "shopping", hot: false,
    zh: "這是要送人的，可以幫忙禮物包裝嗎？",
    jp: "プレゼント用なので、ラッピングをお願いできますか？",
    kana: "プレゼント よう なので、ラッピング を おねがい できますか？",
    romaji: "Purezento-yō na node, rappingu o onegai dekimasu ka?",
    tip: "百貨專櫃買香水（SHIRO）、護髮油（track）或伴手禮時很常用，部分店家免費包裝。"
  },
  {
    id: "sh-11", cat: "shopping", hot: false,
    zh: "請給我收據（發票）。",
    jp: "レシートをいただけますか？",
    kana: "レシート を いただけますか？",
    romaji: "Reshīto o itadakemasu ka?",
    tip: "退稅與三人分帳記帳都需要保留收據，主動索取最保險。"
  },
  {
    id: "sh-12", cat: "shopping", hot: false,
    zh: "我只是先看看，謝謝！（禮貌婉拒推銷）",
    jp: "見ているだけです。ありがとうございます。",
    kana: "みている だけ です。ありがとうございます。",
    romaji: "Mite iru dake desu. Arigatō gozaimasu.",
    tip: "逛服飾店或專櫃時，店員熱情上前招呼但想自己逛時，微笑說這句最有禮貌。"
  },

  // 💄 美妝香氛 (10)
  {
    id: "bt-01", cat: "beauty", hot: true,
    zh: "請問這個可以試色／試用嗎？",
    jp: "こちら、試してもいいですか？",
    kana: "こちら、ためしても いいですか？",
    romaji: "Kochira, tameshite mo ii desu ka?",
    tip: "試唇蜜（Dior 2027 新唇蜜）、香水（SHIRO／FRAG.）、護髮油（track）皆適用；問有沒有試用品可說「テスターはありますか？(Tesutā wa arimasu ka?)」。"
  },
  {
    id: "bt-02", cat: "beauty", hot: true,
    zh: "請問最受歡迎的色號／香味是哪一款？",
    jp: "一番人気の色／香りはどれですか？",
    kana: "いちばん にんき の いろ／かおり は どれですか？",
    romaji: "Ichiban ninki no iro / kaori wa dore desu ka?",
    tip: "買 SHIRO 香水、track 護髮油（No.1 / No.2 / No.3）、Dior 唇蜜不知道選哪一款時超實用！"
  },
  {
    id: "bt-03", cat: "beauty", hot: true,
    zh: "請問這個色號還有貨嗎？（指著試用品或照片）",
    jp: "この色の在庫はありますか？",
    kana: "この いろ の ざいこ は ありますか？",
    romaji: "Kono iro no zaiko wa arimasu ka?",
    tip: "熱門色號或季節限定常缺貨，直接指著手機截圖或試用品色號問櫃姐最準確。"
  },
  {
    id: "bt-04", cat: "beauty", hot: false,
    zh: "可以幫我試在手上嗎？",
    jp: "手に試してもらえますか？",
    kana: "て に ためして もらえますか？",
    romaji: "Te ni tameshite moraemasu ka?",
    tip: "逛阪急梅田或大丸心齋橋專櫃時不想卸妝試臉上，請櫃姐試在手背上最方便！"
  },
  {
    id: "bt-05", cat: "beauty", hot: false,
    zh: "請問有比較自然／顯白的色號嗎？",
    jp: "もう少し自然な色／明るい色はありますか？",
    kana: "もう すこし しぜん な いろ／あかるい いろ は ありますか？",
    romaji: "Mō sukoshi shizen na iro / akarui iro wa arimasu ka?",
    tip: "想看偏粉嫩可說「ピンク系 (pinku-kei)」，偏珊瑚橘可說「コーラル系 (kōraru-kei)」。"
  },
  {
    id: "bt-06", cat: "beauty", hot: false,
    zh: "我是乾肌／油肌／敏感肌，請問推薦哪一款？",
    jp: "乾燥肌／脂性肌／敏感肌なのですが、おすすめはありますか？",
    kana: "かんそうはだ／しせいはだ／びんかんはだ なのですが、おすすめ は ありますか？",
    romaji: "Kansōhada / Shiseihada / Binkanhada na no desu ga, osusume wa arimasu ka?",
    tip: "1 月日本冬天非常乾燥！逛藥妝店或專櫃挑選保濕精華、面霜或面膜時超好用。"
  },
  {
    id: "bt-07", cat: "beauty", hot: false,
    zh: "請問這瓶香水可以給我試香紙嗎？",
    jp: "ムエット（試香紙）をいただけますか？",
    kana: "ムエット（しこうし） を いただけますか？",
    romaji: "Muetto (shikōshi) o itadakemasu ka?",
    tip: "在 SHIRO（LUCUA 1100）或 PLAZA 試聞多種香水／香氛油時，拿試香紙慢慢感受中後調最準！"
  },
  {
    id: "bt-08", cat: "beauty", hot: true,
    zh: "請問這是日本限定／期間限定款嗎？",
    jp: "これは日本限定／期間限定ですか？",
    kana: "これ は にほん げんてい／きかん げんてい ですか？",
    romaji: "Kore wa Nihon gentei / kikan gentei desu ka?",
    tip: "確認是不是日本限定色或冬季限量包裝，看到限定款就不用猶豫啦！"
  },
  {
    id: "bt-09", cat: "beauty", hot: false,
    zh: "請問有提供試用包／小樣嗎？",
    jp: "サンプルはありますか？",
    kana: "サンプル は ありますか？",
    romaji: "Sanpuru wa arimasu ka?",
    tip: "猶豫粉底液色號或保養品會不會過敏時，可以禮貌詢問日本專櫃有沒有小樣可試用。"
  },
  {
    id: "bt-10", cat: "beauty", hot: false,
    zh: "請問有賣補充裝／替換芯嗎？",
    jp: "詰め替え用（レフィル）はありますか？",
    kana: "つめかえよう（レフィル） は ありますか？",
    romaji: "Tsumekaeyō (refiru) wa arimasu ka?",
    tip: "買專櫃粉餅、氣墊、洗護髮品或保養品時，買補充裝更便宜也更省行李重量！"
  },

  // 📸 拍照打卡 (8)
  {
    id: "ph-01", cat: "photo", hot: true,
    zh: "不好意思，可以幫我們三個人拍張合照嗎？",
    jp: "すみません、3人の写真を撮っていただけますか？",
    kana: "すみません、さんにん の しゃしん を とって いただけますか？",
    romaji: "Sumimasen, sannin no shashin o totte itadakemasu ka?",
    tip: "清水寺、嵐山、勝尾寺、難波公園燈飾三人合照必備！拍完記得微笑說「ありがとうございます！」。"
  },
  {
    id: "ph-02", cat: "photo", hot: true,
    zh: "請問這裡可以拍照嗎？",
    jp: "ここで写真を撮ってもいいですか？",
    kana: "ここで しゃしん を とっても いいですか？",
    romaji: "Koko de shashin o totte mo ii desu ka?",
    tip: "在京都寺社、Omakase 壽司吧台（熟成鮨 利他）、燒鳥（吾一）或選物店拍照前先問一聲最有禮貌。"
  },
  {
    id: "ph-03", cat: "photo", hot: true,
    zh: "按這個按鈕就可以拍了！（遞手機時）",
    jp: "このボタンを押してください。",
    kana: "この ボタン を おして ください。",
    romaji: "Kono botan o oshite kudasai.",
    tip: "先開好相機調好焦段再遞手機，並指著快門鍵說這句，對方立刻就能幫你們拍美照！"
  },
  {
    id: "ph-04", cat: "photo", hot: false,
    zh: "可以麻煩幫我們直著拍／橫著拍嗎？",
    jp: "縦で／横で撮っていただけますか？",
    kana: "たて で／よこ で とって いただけますか？",
    romaji: "Tate de / Yoko de totte itadakemasu ka?",
    tip: "拍 IG 限動／全身照說「縦で (tate de)」，拍大景合照（如清水寺舞台、難波公園燈海）說「横で (yoko de)」。"
  },
  {
    id: "ph-05", cat: "photo", hot: true,
    zh: "可以麻煩把後面的建築／燈飾也拍進去嗎？",
    jp: "後ろの建物／イルミネーションも入れていただけますか？",
    kana: "うしろ の たてもの／イルミネーション も いれて いただけますか？",
    romaji: "Ushiro no tatemono / iruminēshon mo irete itadakemasu ka?",
    tip: "在清水寺、勝尾寺達摩牆、USJ 地球儀或難波公園冬日燈飾超實用！"
  },
  {
    id: "ph-06", cat: "photo", hot: false,
    zh: "不好意思，可以幫我們多拍幾張嗎？",
    jp: "すみません、何枚か撮っていただけますか？",
    kana: "すみません、なんまい か とって いただけますか？",
    romaji: "Sumimasen, nanmai ka totte itadakemasu ka?",
    tip: "三人合照最怕有人眨眼或沒看鏡頭，先禮貌請對方多按 2–3 張最安心！"
  },
  {
    id: "ph-07", cat: "photo", hot: false,
    zh: "如果不介意的話，需要我也幫你們拍一張嗎？",
    jp: "よかったら、お写真撮りましょうか？",
    kana: "よかったら、おしゃしん とりましょうか？",
    romaji: "Yokattara, oshashin torimashō ka?",
    tip: "路人幫忙拍完後若對方也是情侶或朋友同行，禮尚往來問這句超親切！"
  },
  {
    id: "ph-08", cat: "photo", hot: false,
    zh: "請問可以一起拍張照嗎？（與角色／店員合照）",
    jp: "一緒に写真を撮ってもいいですか？",
    kana: "いっしょ に しゃしん を とっても いいですか？",
    romaji: "Issho ni shashin o totte mo ii desu ka?",
    tip: "在 USJ 遇到任天堂／小小兵／史努比角色，或想跟親切的主廚合照時必用！"
  },

  // 🏨 飯店＆萬用 (8)
  {
    id: "gn-01", cat: "general", hot: true,
    zh: "不好意思！（呼叫店員／借過／問路萬用句）",
    jp: "すみません。",
    kana: "すみません。",
    romaji: "Sumimasen.",
    tip: "日本旅遊第一神句！問路、點餐、搭車借過、不小心碰到人全部適用。"
  },
  {
    id: "gn-02", cat: "general", hot: true,
    zh: "非常感謝！",
    jp: "ありがとうございます。",
    kana: "ありがとうございます。",
    romaji: "Arigatō gozaimasu.",
    tip: "受人幫助、結帳完成、司機停車時微笑說這句，好感度滿分。"
  },
  {
    id: "gn-03", cat: "general", hot: false,
    zh: "沒關係／不用了（委婉拒絕）。",
    jp: "大丈夫です。",
    kana: "だいじょうぶ です。",
    romaji: "Daijōbu desu.",
    tip: "不需要袋子、不需要免洗筷、不需要微波加熱時，微笑搖搖手說這句就對了。"
  },
  {
    id: "gn-04", cat: "general", hot: true,
    zh: "我要辦理入住（Check-in），預約名字是 〇〇。",
    jp: "チェックインをお願いします。名前は（〇〇）です。",
    kana: "チェックイン を おねがいします。なまえ は （〇〇） です。",
    romaji: "Chekkuin o onegaishimasu. Namae wa (__) desu.",
    tip: "Day 1 梅小路皇家公園、Day 2 花傳抄、Day 3 住一心齋橋入住時，同時遞上三人護照。"
  },
  {
    id: "gn-05", cat: "general", hot: true,
    zh: "入住前／退房後，可以先寄放行李嗎？",
    jp: "チェックイン前（チェックアウト後）に荷物を預かってもらえますか？",
    kana: "チェックイン まえ（チェックアウト ご）に にもつ を あずかって もらえますか？",
    romaji: "Chekkuin-mae (Chekkuauto-go) ni nimotsu o azukatte moraemasu ka?",
    tip: "Day 1 下午先放行李再去京都站、Day 2/3 換飯店、Day 9 退房後吃拉麵前超必備！"
  },
  {
    id: "gn-08", cat: "general", hot: true,
    zh: "請問洗手間（廁所）在哪裡？",
    jp: "トイレはどこですか？",
    kana: "トイレ は どこですか？",
    romaji: "Toire wa doko desu ka?",
    tip: "百貨公司、車站、餐廳皆通用；更禮貌說法為「お手洗いはどこですか？(Otearai wa doko desu ka?)」。"
  },
  {
    id: "gn-09", cat: "general", hot: false,
    zh: "不好意思我不會說日文，可以說慢一點嗎？",
    jp: "すみません、日本語がわかりません。もう少しゆっくり話していただけますか？",
    kana: "すみません、にほんご が わかりません。もう すこし ゆっくり はなして いただけますか？",
    romaji: "Sumimasen, nihongo ga wakarimasen. Mō sukoshi yukkuri hanashite itadakemasu ka?",
    tip: "聽不懂店員講解預約規則或商品細節時，直接秀出這句對方就會放慢語速或拿翻譯機。"
  },
  {
    id: "gn-10", cat: "general", hot: false,
    zh: "請問有免費 Wi-Fi 嗎？",
    jp: "無料Wi-Fiはありますか？",
    kana: "むりょう ワイファイ は ありますか？",
    romaji: "Muryō Wai-Fai wa arimasu ka?",
    tip: "在飯店、咖啡廳或百貨地下街訊號弱時可詢問密碼。"
  },
];

const JP_PHRASE_MAP = Object.fromEntries(JP_PHRASES.map((p) => [p.id, p]));

function getFilteredJpPhrases() {
  const q = (uiState.japanese.q || "").trim().toLowerCase();
  return JP_PHRASES.filter((p) => {
    if (uiState.japanese.cat !== "all" && p.cat !== uiState.japanese.cat) return false;
    if (!q) return true;
    return (
      p.zh.toLowerCase().includes(q) ||
      p.jp.toLowerCase().includes(q) ||
      p.romaji.toLowerCase().includes(q) ||
      (p.tip && p.tip.toLowerCase().includes(q))
    );
  });
}

function renderJapaneseTab() {
  const chipWrap = document.getElementById("filter-jp-cat");
  const listEl = document.getElementById("list-japanese");
  const countEl = document.getElementById("count-jp-phrases");
  const toggleBtn = document.getElementById("btn-toggle-all-jp");
  if (!chipWrap || !listEl) return;

  chipWrap.innerHTML = JP_CATEGORIES.map((c) => {
    const cnt = c.id === "all" ? JP_PHRASES.length : JP_PHRASES.filter((p) => p.cat === c.id).length;
    const isActive = uiState.japanese.cat === c.id;
    return `<button type="button" class="chip ${isActive ? "active" : ""}" data-jp-cat="${esc(c.id)}">${c.icon} ${esc(c.label)} (${cnt})</button>`;
  }).join("");

  const filtered = getFilteredJpPhrases();
  if (countEl) countEl.textContent = `共 ${filtered.length} 句`;

  if (toggleBtn) {
    const allOpen = filtered.length > 0 && filtered.every((p) => uiState.openJpCards.has(p.id));
    toggleBtn.textContent = allOpen ? "全部收合" : "展開全部";
  }

  if (!filtered.length) {
    listEl.innerHTML = `<div class="empty-state">找不到符合「${esc(uiState.japanese.q)}」的旅行日文，試試其他關鍵字吧～</div>`;
    return;
  }

  listEl.innerHTML = filtered
    .map((p) => {
      const meta = JP_CAT_META[p.cat] || JP_CAT_META.general;
      const isOpen = uiState.openJpCards.has(p.id);
      return `
        <article class="jp-phrase-card ${meta.cardClass} ${isOpen ? "is-open" : ""}" data-jp-id="${esc(p.id)}">
          <button
            type="button"
            class="stop-acc-head"
            data-toggle-jp-card="${esc(p.id)}"
            aria-expanded="${isOpen ? "true" : "false"}"
          >
            <div class="stop-acc-main">
              <div class="stop-acc-meta">
                <span class="badge ${meta.badgeClass}">${meta.badge}</span>
                ${p.hot ? `<span class="badge badge-vote-mini">⭐ 常用</span>` : ""}
              </div>
              <h3 class="stop-card-title">${esc(p.zh)}</h3>
            </div>
            <span class="stop-acc-chevron" aria-hidden="true">⌄</span>
          </button>

          <div class="stop-acc-body-wrap">
            <div class="stop-acc-body-inner">
              <div class="stop-acc-body">
                <div class="jp-sentence-box">
                  <div class="jp-box-label">🇯🇵 日文原句（可直接給店員看）</div>
                  <div class="jp-original-text">${esc(p.jp)}</div>
                  <div class="jp-kana-text">${esc(p.kana)}</div>
                </div>

                <div class="jp-romaji-box">
                  <div class="jp-box-label">🔤 羅馬拼音（跟著唸）</div>
                  <div class="jp-romaji-text">${esc(p.romaji)}</div>
                </div>

                ${p.tip ? `<div class="jp-tip-box">💡 ${esc(p.tip)}</div>` : ""}

                <div class="jp-action-row">
                  <button type="button" class="btn-jp-show" data-jp-action="show" data-jp-id="${esc(p.id)}">🗣️ 放大給店員看</button>
                  <button type="button" class="btn-jp-speak" data-jp-action="speak" data-jp-id="${esc(p.id)}">🔊 聽發音</button>
                  <button type="button" class="btn-jp-copy" data-jp-action="copy" data-jp-id="${esc(p.id)}">📋 複製</button>
                </div>
              </div>
            </div>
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

  // Speak & Copy JP text in Staff Modal
  document.getElementById("btn-speak-jp")?.addEventListener("click", () => {
    const txt = document.getElementById("staff-jp-text").textContent;
    speakJapanese(txt);
  });

  document.getElementById("btn-copy-jp").addEventListener("click", async () => {
    const txt = document.getElementById("staff-jp-text").textContent;
    try {
      await navigator.clipboard.writeText(txt);
      showToast("📋 已複製日文內容！");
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
  document.getElementById("search-japanese")?.addEventListener("input", (e) => {
    uiState.japanese.q = e.target.value;
    renderJapaneseTab();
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

    // Nested mall shopping sub-card accordion toggle
    const mallSubBtn = t.closest("[data-toggle-mall-sub]");
    if (mallSubBtn) {
      const key = mallSubBtn.dataset.toggleMallSub;
      if (uiState.openMallSubCards.has(key)) uiState.openMallSubCards.delete(key);
      else uiState.openMallSubCards.add(key);
      const nowOpen = uiState.openMallSubCards.has(key);
      const subCard = mallSubBtn.closest(".mall-sub-card");
      if (subCard) subCard.classList.toggle("is-open", nowOpen);
      mallSubBtn.setAttribute("aria-expanded", String(nowOpen));
      return;
    }

    // Per-mall shopping filter pills (全部 / 未買 / Kelly / Tiffany / Yoyo)
    const mallFilterBtn = t.closest("[data-mall-filter-stop]");
    if (mallFilterBtn) {
      const stopKey = mallFilterBtn.dataset.mallFilterStop;
      const val = mallFilterBtn.dataset.mallFilterVal;
      uiState.mallFilterByStop[stopKey] = val;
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

    // Japanese phrasebook category filter
    const jpCatBtn = t.closest("[data-jp-cat]");
    if (jpCatBtn) {
      uiState.japanese.cat = jpCatBtn.dataset.jpCat;
      renderJapaneseTab();
      return;
    }

    // Japanese phrasebook collapsible card toggle (in-place smooth transition)
    const jpToggleBtn = t.closest("[data-toggle-jp-card]");
    if (jpToggleBtn) {
      const id = jpToggleBtn.dataset.toggleJpCard;
      if (uiState.openJpCards.has(id)) uiState.openJpCards.delete(id);
      else uiState.openJpCards.add(id);
      const nowOpen = uiState.openJpCards.has(id);
      const card = jpToggleBtn.closest(".jp-phrase-card");
      if (card) card.classList.toggle("is-open", nowOpen);
      jpToggleBtn.setAttribute("aria-expanded", String(nowOpen));
      const allBtn = document.getElementById("btn-toggle-all-jp");
      if (allBtn) {
        const filtered = getFilteredJpPhrases();
        allBtn.textContent = filtered.length && filtered.every((p) => uiState.openJpCards.has(p.id)) ? "全部收合" : "展開全部";
      }
      return;
    }

    // Japanese phrasebook expand / collapse all visible cards
    if (t.closest("#btn-toggle-all-jp")) {
      const filtered = getFilteredJpPhrases();
      const allOpen = filtered.length > 0 && filtered.every((p) => uiState.openJpCards.has(p.id));
      filtered.forEach((p) => {
        if (allOpen) uiState.openJpCards.delete(p.id);
        else uiState.openJpCards.add(p.id);
      });
      renderJapaneseTab();
      return;
    }

    // Japanese phrasebook card actions (Show to staff / Speak / Copy)
    const jpActionBtn = t.closest("[data-jp-action]");
    if (jpActionBtn) {
      const phrase = JP_PHRASE_MAP[jpActionBtn.dataset.jpId];
      if (!phrase) return;
      const action = jpActionBtn.dataset.jpAction;
      if (action === "show") {
        openStaffModal(phrase.jp, phrase.zh, phrase.romaji);
      } else if (action === "speak") {
        speakJapanese(phrase.jp);
      } else if (action === "copy") {
        try {
          await navigator.clipboard.writeText(phrase.jp);
          showToast("📋 已複製日文原句！");
        } catch {
          showToast("請點「放大給店員看」長按複製");
        }
      }
      return;
    }
  });

  // Tax-free prep checklist & Item done (已去/已食/已買) checkbox change
  document.addEventListener("change", (e) => {
    const chk = e.target.closest("[data-toggle-tax-check]");
    if (chk) {
      const id = chk.dataset.toggleTaxCheck;
      SyncStore.state.taxChecklist[id] = chk.checked;
      SyncStore.saveLocal();
      renderTaxFreeGuide();
      showToast(chk.checked ? "已完成退稅準備步驟 ✓" : "已取消勾選");
      SyncStore.sendCloudOp({ op: "setTaxCheck", stepId: id, checked: chk.checked });
      return;
    }

    const doneChk = e.target.closest("[data-toggle-item-done]");
    if (doneChk) {
      const itemId = doneChk.dataset.toggleItemDone;
      const label = doneChk.dataset.doneLabel || "已完成";
      const key = `done:${itemId}`;
      SyncStore.state.taxChecklist[key] = doneChk.checked;
      SyncStore.saveLocal();
      renderItinerary();
      renderCategoryViews();
      showToast(doneChk.checked ? `✅ 已標記為「${label}」` : `已取消「${label}」`);
      SyncStore.sendCloudOp({ op: "setTaxCheck", stepId: key, checked: doneChk.checked });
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
  renderJapaneseTab();
  if (SyncStore.importedFromLink) {
    showToast("✅ 已自動合併旅伴的最新投票與訂位進度！");
  }
}

boot();
