/**
 * ============================================================================
 * 藏鍵 Peripheral Ledger — 前端主程式 (app.js)
 * ============================================================================
 * - 原生 ES Module + Firebase Web SDK v10.12.2 CDN（免打包）
 * - 單一擁有者鎖定：
 *     1. 僅提供 Email + 密碼登入（無註冊），使用 browserSessionPersistence（關閉分頁即登出）
 *     2. 前端二次核對 `user.uid === OWNER_UID`，非本人立即 `signOut` 並清空資料
 *     3. 雲端 `firestore.rules` 強制鎖定唯一 UID 讀寫 `peripheral_records`
 * - 零 innerHTML / outerHTML / insertAdjacentHTML，全面採用安全 DOM API
 * - 支援精簡動態表單、鍵盤多內膽結構化框架、各內膽獨立 B 站影片、一鍵複製／自由框選
 *   B 站資訊欄文字、以及一鍵新增「同款異色（計為獨立鍵盤）」
 */

import {
  firebaseConfig,
  OWNER_UID,
  APP_CHECK_PROVIDER,
  RECAPTCHA_SITE_KEY,
  isFirebaseConfigured,
  isOwnerConfigured,
  isAppCheckConfigured,
} from "./firebase-config.js";

import {
  STATUS_LABELS,
  GROUP_LABELS,
  COST_PART_NAMES,
  BUILD_FIELDS,
  categoryGroup,
  matchesCategory,
  displayConfiguration,
  createEmptyBuild,
  isBuildEmpty,
  getRecordBuilds,
  formatBuildForBilibili,
  formatBuildsText,
  todayTaipei,
  eta,
  money,
  cardFacts,
  keyboardCosts,
  safeExternalUrl,
  validateRecord,
  buildSavedRecord,
  prepareImportRecords,
  keyboardSectionKey,
  normalizeModelName,
  keyboardProductKey,
  colorwayLabel,
  groupVisibleRecords,
  detectKeyboardMergeSuggestions,
} from "./domain.js";

const FIREBASE_SDK_VERSION = "10.12.2";
const FIREBASE_CDN_BASE = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;
const COLLECTION_NAME = "peripheral_records";
const MAX_IMPORT_BYTES = 2_000_000;
const BATCH_CHUNK_SIZE = 400;

const $ = (selector) => document.querySelector(selector);

let fb = null; // { auth, db, authMod, fsMod }
let records = [];
let editing = null;
let editingBuilds = [];
let editorDirty = false;
let toastTimer = null;
let activeGroup = "all";
let keyboardSection = "regular";
let keycapSection = "regular";
const cardBuildSelection = new Map();
const cardColorwaySelection = new Map();
let organizerDraftGroups = [];

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function generateRecordId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function showError(selector, message) {
  const target = $(selector);
  if (!message) {
    target.textContent = "";
    target.hidden = true;
    return;
  }
  target.textContent = message;
  target.hidden = false;
}

function toast(text) {
  const node = $("#toast");
  node.textContent = text;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    node.hidden = true;
  }, 4500);
}

async function copyText(text, successMsg = "已複製，可直接貼至 B 站資訊欄", triggerBtn = null) {
  if (!text) {
    toast("目前沒有可複製的內容");
    return;
  }
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      if (triggerBtn && triggerBtn.isConnected) {
        const originalText = triggerBtn.dataset.origLabel || triggerBtn.textContent;
        triggerBtn.dataset.origLabel = originalText;
        triggerBtn.textContent = "✓ 已複製";
        triggerBtn.classList.add("is-copied");
        clearTimeout(Number(triggerBtn.dataset.copyTimer || 0));
        triggerBtn.dataset.copyTimer = String(
          setTimeout(() => {
            triggerBtn.textContent = originalText;
            triggerBtn.classList.remove("is-copied");
          }, 1600)
        );
      }
      toast(successMsg);
      return;
    }
  } catch {
    // 退回至手動框選提示
  }
  toast("瀏覽器未授權剪貼簿，請直接用滑鼠框選文字複製");
}

function clearPrivateState() {
  records = [];
  editing = null;
  editingBuilds = [];
  editorDirty = false;
  organizerDraftGroups = [];
  cardBuildSelection.clear();
  cardColorwaySelection.clear();
  const container = $("#records");
  if (container) container.replaceChildren();
  const dialog = $("#editor");
  if (dialog && dialog.open) dialog.close();
  const organizer = $("#organizer");
  if (organizer && organizer.open) organizer.close();
}

function downloadBackupJson(prefix = "藏鍵備份") {
  const payload = {
    version: 1,
    exported_at: new Date().toISOString(),
    records,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = el("a");
  a.href = url;
  a.download = `${prefix}-${todayTaipei()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function showAuthView(errorMessage = "") {
  clearPrivateState();
  $("#app").hidden = true;
  $("#auth").hidden = false;
  showError("#auth-error", errorMessage);
}

function showAppView(user) {
  $("#auth").hidden = true;
  $("#app").hidden = false;
  showError("#auth-error", "");
  const badge = $("#owner-badge");
  if (badge) {
    badge.textContent = "Private";
    badge.title = user?.email ? `已登入擁有者：${user.email}` : "唯一擁有者工作階段";
  }
}

// ============================================================================
// 1. Firebase 初始化（動態載入官方 v10.12.2 ESM CDN）
// ============================================================================
async function initFirebase() {
  if (fb) return fb;

  const [appMod, authMod, fsMod] = await Promise.all([
    import(`${FIREBASE_CDN_BASE}/firebase-app.js`),
    import(`${FIREBASE_CDN_BASE}/firebase-auth.js`),
    import(`${FIREBASE_CDN_BASE}/firebase-firestore.js`),
  ]);

  const app = appMod.initializeApp(firebaseConfig);

  if (isAppCheckConfigured()) {
    try {
      const appCheckMod = await import(`${FIREBASE_CDN_BASE}/firebase-app-check.js`);
      const provider =
        APP_CHECK_PROVIDER === "recaptcha_v3"
          ? new appCheckMod.ReCaptchaV3Provider(RECAPTCHA_SITE_KEY)
          : new appCheckMod.ReCaptchaEnterpriseProvider(RECAPTCHA_SITE_KEY);
      appCheckMod.initializeAppCheck(app, {
        provider,
        isTokenAutoRefreshEnabled: true,
      });
    } catch {
      // App Check 為選用防線；若初始化失敗仍依賴 Auth + Firestore Rules 單一擁有者鎖定
    }
  }

  const auth = authMod.getAuth(app);
  await authMod.setPersistence(auth, authMod.browserSessionPersistence);
  const db = fsMod.getFirestore(app);

  fb = { auth, db, authMod, fsMod };
  return fb;
}

function assertOwnerSession() {
  if (!fb || !fb.auth.currentUser || fb.auth.currentUser.uid !== OWNER_UID) {
    throw new Error("未通過擁有者身分驗證，請重新登入");
  }
}

function formatFirestoreError(err, fallback) {
  if (err?.code === "permission-denied") {
    return "Firestore 權限被拒：請確認已將最新版 firestore.rules 貼入 Firebase Console 發佈。";
  }
  return err?.message || fallback;
}

// ============================================================================
// 2. Cloud Firestore 資料存取層（樂觀鎖交易 + 批次匯入）
// ============================================================================
async function loadRecords() {
  assertOwnerSession();
  const container = $("#records");
  if (container && records.length === 0) {
    const loading = el("div", undefined, "empty");
    loading.append(
      el("strong", "正在同步收藏紀錄…"),
      el("p", "從 Cloud Firestore 載入你的私人外設資料。", "empty-desc")
    );
    container.replaceChildren(loading);
  }
  const { db, fsMod } = fb;
  const snapshot = await fsMod.getDocs(fsMod.collection(db, COLLECTION_NAME));
  const list = [];
  snapshot.forEach((docSnap) => {
    const data = docSnap.data();
    if (data && typeof data === "object") {
      list.push({ ...data, id: data.id || docSnap.id });
    }
  });
  records = list;
  render();
}

async function saveRecordToFirestore(formPayload) {
  assertOwnerSession();
  const validated = validateRecord(formPayload);
  const { db, fsMod } = fb;
  const isEdit = Boolean(editing);
  const recordId = isEdit ? editing.id : generateRecordId();
  const expectedRevision = isEdit ? editing.revision : null;
  const docRef = fsMod.doc(db, COLLECTION_NAME, recordId);

  const saved = await fsMod.runTransaction(db, async (tx) => {
    const snap = await tx.get(docRef);
    const old = snap.exists() ? snap.data() : null;

    if (isEdit) {
      if (!old || old.revision !== expectedRevision) {
        throw new Error("資料已在另一視窗修改，請重新整理後再編輯");
      }
    } else if (old) {
      throw new Error("資料編號衝突，請重新儲存");
    }

    const next = buildSavedRecord(validated, old, recordId, new Date().toISOString());
    tx.set(docRef, next);
    return next;
  });

  return saved;
}

async function deleteRecordFromFirestore(target) {
  assertOwnerSession();
  const { db, fsMod } = fb;
  const docRef = fsMod.doc(db, COLLECTION_NAME, target.id);

  await fsMod.runTransaction(db, async (tx) => {
    const snap = await tx.get(docRef);
    if (!snap.exists() || snap.data().revision !== target.revision) {
      throw new Error("資料已變動，請重新整理");
    }
    tx.delete(docRef);
  });
}

async function importRecordsToFirestore(payload) {
  assertOwnerSession();
  const prepared = prepareImportRecords(payload, generateRecordId, new Date().toISOString());
  const { db, fsMod } = fb;

  for (let i = 0; i < prepared.length; i += BATCH_CHUNK_SIZE) {
    const chunk = prepared.slice(i, i + BATCH_CHUNK_SIZE);
    const batch = fsMod.writeBatch(db);
    for (const rec of chunk) {
      const ref = fsMod.doc(db, COLLECTION_NAME, rec.id);
      batch.set(ref, rec);
    }
    await batch.commit();
  }
  return prepared.length;
}

async function updateRecordModelAndColorInFirestore(target, nextName, nextColor) {
  assertOwnerSession();
  const { db, fsMod } = fb;
  const docRef = fsMod.doc(db, COLLECTION_NAME, target.id);

  return fsMod.runTransaction(db, async (tx) => {
    const snap = await tx.get(docRef);
    const old = snap.exists() ? snap.data() : null;
    if (!old || old.revision !== target.revision) {
      throw new Error(`「${target.name}」已在另一視窗修改，請重新整理後再執行整理`);
    }
    const candidate = {
      ...old,
      name: nextName,
      color: nextColor,
    };
    const validated = validateRecord(candidate);
    const next = buildSavedRecord(validated, old, target.id, new Date().toISOString());
    tx.set(docRef, next);
    return next;
  });
}

// ============================================================================
// 3. UI 渲染邏輯（零 innerHTML，完整保留 PROJECT.md 顯示規格）
// ============================================================================
function renderCategoryNav() {
  for (const button of document.querySelectorAll("[data-group]")) {
    const group = button.dataset.group;
    const count = records.filter(
      (r) => group === "all" || categoryGroup(r.category) === group
    ).length;
    const countEl = button.querySelector(".category-count");
    if (countEl) countEl.textContent = String(count);
    const isActive = group === activeGroup;
    button.setAttribute("aria-pressed", String(isActive));
    if (isActive) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
    button.hidden = group === "other" && count === 0;
  }

  $("#keyboard-nav").hidden = activeGroup !== "keyboard";
  for (const button of document.querySelectorAll("[data-keyboard]")) {
    const section = button.dataset.keyboard;
    button.setAttribute("aria-pressed", String(section === keyboardSection));
    const countEl = button.querySelector(".category-count");
    if (countEl) {
      countEl.textContent = String(
        records.filter((r) => matchesCategory(r, "keyboard", section)).length
      );
    }
  }

  $("#keycap-nav").hidden = activeGroup !== "keycap";
  for (const button of document.querySelectorAll("[data-keycap]")) {
    const section = button.dataset.keycap;
    button.setAttribute("aria-pressed", String(section === keycapSection));
    const countEl = button.querySelector(".category-count");
    if (countEl) {
      countEl.textContent = String(
        records.filter((r) => matchesCategory(r, "keycap", section)).length
      );
    }
  }

  $("#collection-title").textContent =
    activeGroup === "keyboard" && keyboardSection === "borrowed"
      ? "借用鍵盤"
      : activeGroup === "keycap" && keycapSection === "artisan"
        ? "個性"
        : GROUP_LABELS[activeGroup];
}

function createKeyboardCostsSection(record) {
  const costs = keyboardCosts(record);
  if (!costs) return null;

  const section = el("section", undefined, "keyboard-costs");
  section.setAttribute("aria-label", "鍵盤配置價格明細");
  section.append(el("h4", "整把鍵盤花費"));

  const details = el("dl", undefined, "cost-details");
  for (const [name, value] of costs.rows) {
    const row = el("div");
    row.append(
      el("dt", COST_PART_NAMES[name] || name),
      el("dd", Number(value).toLocaleString("zh-TW", { maximumFractionDigits: 2 }))
    );
    details.append(row);
  }

  const total = el("div", undefined, "cost-total");
  total.append(el("span", "已填項目合計"), el("strong", money(costs.total, record.currency)));
  section.append(details, total);
  return section;
}

/**
 * 渲染鍵盤卡片上的「可框選／可一鍵複製」多內膽區塊與各內膽獨立 B 站影片
 */
function createKeyboardBuildsBlock(record) {
  const rawBuilds = getRecordBuilds(record).filter((b) => !isBuildEmpty(b));
  if (!rawBuilds.length) return { node: null, singleVideoUrl: safeExternalUrl(record.video_url, "video") };

  const wrapper = el("div", undefined, "card-builds");

  if (rawBuilds.length === 1) {
    const b = rawBuilds[0];
    const text = formatBuildForBilibili(b);
    const bar = el("div", undefined, "build-single-bar");
    bar.append(el("span", b.label || "配置", "build-caption"));

    const copyBtn = el("button", "複製配置", "btn-mini");
    copyBtn.type = "button";
    copyBtn.addEventListener("click", () =>
      copyText(text, `已複製「${record.name}」配置，可直接貼到 B 站`, copyBtn)
    );
    bar.append(copyBtn);

    const textBox = el("div", text, "config build-text");
    wrapper.append(bar, textBox);

    const videoUrl = safeExternalUrl(b.video_url || record.video_url, "video");
    return { node: wrapper, singleVideoUrl: videoUrl };
  }

  // 多組內膽：提供「全部 / 內膽 1 / 內膽 2」切換列，各內膽各自附獨立 B 站影片與複製按鈕
  let selected = cardBuildSelection.get(record.id) ?? "all";
  if (selected !== "all" && (typeof selected !== "number" || selected >= rawBuilds.length)) {
    selected = "all";
  }

  const tabsBar = el("div", undefined, "build-tabs-bar");
  const tabsGroup = el("div", undefined, "build-tabs");
  const itemsHost = el("div", undefined, "build-items");

  const renderVisibleBuilds = () => {
    itemsHost.replaceChildren();
    const indices = selected === "all" ? rawBuilds.map((_, i) => i) : [selected];
    for (const idx of indices) {
      const b = rawBuilds[idx];
      const title = b.label || `內膽 ${idx + 1}`;
      const text = formatBuildForBilibili(b);
      const vid = safeExternalUrl(b.video_url, "video");

      const item = el("div", undefined, "build-item");
      const head = el("div", undefined, "build-item-head");
      head.append(el("span", title, "build-item-title"));

      const right = el("div", undefined, "build-item-tools");
      if (vid) {
        const link = el("a", "↗ B 站影片", "build-video-link");
        link.href = vid;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        right.append(link);
      }

      const copyOne = el("button", "複製", "btn-mini");
      copyOne.type = "button";
      copyOne.addEventListener("click", () =>
        copyText(text, `已複製「${record.name} · ${title}」配置`, copyOne)
      );
      right.append(copyOne);

      head.append(right);
      item.append(head, el("div", text, "config build-text"));
      itemsHost.append(item);
    }
  };

  const tabEntries = [
    { key: "all", label: `全部 (${rawBuilds.length})` },
    ...rawBuilds.map((b, idx) => ({ key: idx, label: b.label || `內膽 ${idx + 1}` })),
  ];

  const tabButtons = [];
  for (const entry of tabEntries) {
    const btn = el("button", entry.label, "build-tab");
    btn.type = "button";
    btn.setAttribute("aria-pressed", String(entry.key === selected));
    btn.addEventListener("click", () => {
      selected = entry.key;
      cardBuildSelection.set(record.id, selected);
      for (const pair of tabButtons) {
        pair.btn.setAttribute("aria-pressed", String(pair.key === selected));
      }
      renderVisibleBuilds();
    });
    tabButtons.push({ key: entry.key, btn });
    tabsGroup.append(btn);
  }

  const copyAllBtn = el("button", "複製全部", "btn-mini");
  copyAllBtn.type = "button";
  copyAllBtn.addEventListener("click", () =>
    copyText(
      formatBuildsText(rawBuilds),
      `已複製「${record.name}」全部 ${rawBuilds.length} 組內膽配置`,
      copyAllBtn
    )
  );

  tabsBar.append(tabsGroup, copyAllBtn);
  renderVisibleBuilds();
  wrapper.append(tabsBar, itemsHost);

  const hasPerBuildVideo = rawBuilds.some((b) => Boolean(safeExternalUrl(b.video_url, "video")));
  const fallbackVideo = hasPerBuildVideo ? null : safeExternalUrl(record.video_url, "video");
  return { node: wrapper, singleVideoUrl: fallbackVideo };
}

function syncModelDatalistAndOrganizeBadge() {
  const datalist = $("#keyboard-models");
  if (datalist) {
    datalist.replaceChildren();
    const seen = new Set();
    for (const r of records) {
      if (categoryGroup(r.category) !== "keyboard") continue;
      const name = (r.name || "").trim();
      const key = normalizeModelName(name);
      if (!name || seen.has(key)) continue;
      seen.add(key);
      const opt = document.createElement("option");
      opt.value = name;
      datalist.append(opt);
    }
  }

  const suggestionCount = detectKeyboardMergeSuggestions(records).length;
  const organizeBtn = $("#organize");
  if (organizeBtn) {
    organizeBtn.textContent = suggestionCount > 0 ? `整理同款 (${suggestionCount})` : "整理同款";
    organizeBtn.classList.toggle("has-suggestions", suggestionCount > 0);
  }
  const mobileOrganize = document.querySelector('[data-menu-action="organize"]');
  if (mobileOrganize) {
    mobileOrganize.textContent =
      suggestionCount > 0 ? `整理同款鍵盤 (${suggestionCount})` : "整理同款鍵盤";
  }
}

function populateProductCard(card, entry, allModelCount) {
  const items = entry.items;
  const isGrouped = items.length > 1;
  let activeId = cardColorwaySelection.get(entry.key);
  let activeIndex = items.findIndex((item) => item.id === activeId);
  if (activeIndex < 0) {
    activeIndex = 0;
    activeId = items[0].id;
  }

  const r = items[activeIndex];
  const borrowedKeyboard = r.category === "借用鍵盤";
  const group = categoryGroup(r.category);
  const isKeyboard = group === "keyboard";

  card.className = `card${borrowedKeyboard ? " borrowed-keyboard" : ""}`;
  card.replaceChildren();

  const top = el("div", undefined, "card-top");
  const topLeft = el("div", undefined, "card-top-left");
  topLeft.append(el("span", r.category || "外設", "category"));

  if (isKeyboard && (isGrouped || allModelCount > 1)) {
    const countNum = Math.max(items.length, allModelCount);
    const modelBtn = el("button", `共 ${countNum} 把`, "model-group-pill");
    modelBtn.type = "button";
    modelBtn.title = "此款鍵盤包含多把不同配色（各自獨立計算內膽與總數），點擊檢視編輯";
    modelBtn.addEventListener("click", () => openEditor(r));
    topLeft.append(modelBtn);
  }

  top.append(topLeft);
  if (STATUS_LABELS[r.status]) {
    top.append(el("span", STATUS_LABELS[r.status], `badge ${r.status}`));
  }

  card.append(top, el("h3", entry.name || r.name));

  // 同款不同配色：單一產品卡內直接切換配色，各把鍵盤的內膽、價格與資訊完全分開
  if (isGrouped) {
    const colorwayBar = el("div", undefined, "card-colorway-bar");
    colorwayBar.setAttribute("role", "tablist");
    colorwayBar.setAttribute("aria-label", `${entry.name || r.name} 配色切換`);

    items.forEach((item, idx) => {
      const tab = el("button", colorwayLabel(item, idx, items.length), "colorway-tab");
      tab.type = "button";
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", String(idx === activeIndex));
      tab.addEventListener("click", () => {
        cardColorwaySelection.set(entry.key, item.id);
        populateProductCard(card, entry, allModelCount);
      });
      colorwayBar.append(tab);
    });
    card.append(colorwayBar);
  }

  const colorLine = [
    isGrouped ? "" : r.color,
    r.quantity != null ? `${r.quantity} 個` : "",
    r.inventory_status,
  ]
    .filter(Boolean)
    .join(" · ");
  if (colorLine) card.append(el("div", colorLine, "color"));

  const body = el("div", undefined, "card-body");

  let actionVideoUrl = safeExternalUrl(r.video_url, "video");
  if (isKeyboard) {
    const built = createKeyboardBuildsBlock(r);
    if (built.node) body.append(built.node);
    actionVideoUrl = built.singleVideoUrl;
  } else {
    const configuration = displayConfiguration(r);
    if (configuration) body.append(el("div", configuration, "config"));
  }

  if (!borrowedKeyboard) {
    const factList = cardFacts(r);
    if (factList.length) {
      const facts = el("dl", undefined, "facts");
      for (const [label, value] of factList) {
        const item = el("div");
        item.append(el("dt", label), el("dd", value));
        facts.append(item);
      }
      body.append(facts);
    }

    if ((r.status === "preorder" && (r.current_eta || r.original_eta)) || r.shipped_date) {
      const timing = eta(r);
      const box = el("div", timing.text, `eta${timing.late ? " late" : ""}`);
      box.append(el("small", timing.sub));
      body.append(box);
    }
  }

  const costs = createKeyboardCostsSection(r);
  if (costs) body.append(costs);

  card.append(body);

  const actions = el("div", undefined, "card-actions");
  const links = el("div", undefined, "record-links");

  const linkCandidates = [
    [actionVideoUrl, "↗ B 站開箱影片"],
    [safeExternalUrl(r.reference_url, "reference"), "↗ 其他連結"],
    [
      ["keyboard", "mouse"].includes(group) ? safeExternalUrl(r.image_url, "image") : null,
      "↗ 圖片／相簿",
    ],
  ];

  for (const [url, title] of linkCandidates) {
    if (!url) continue;
    const anchor = el("a", title);
    anchor.href = url;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    links.append(anchor);
  }

  if (links.childElementCount) actions.append(links);

  const btnGroup = el("div", undefined, "card-btn-group");
  if (isKeyboard) {
    const colorwayBtn = el("button", "＋ 同款配色", "card-sub-btn");
    colorwayBtn.type = "button";
    colorwayBtn.title = "新增同款不同顏色與配置（獨立計為另一把鍵盤）";
    colorwayBtn.addEventListener("click", () => openNewColorway(r));
    btnGroup.append(colorwayBtn);
  }

  const editBtn = el("button", "檢視／編輯", "card-edit-btn");
  editBtn.type = "button";
  editBtn.addEventListener("click", () => openEditor(r));
  btnGroup.append(editBtn);

  actions.append(btnGroup);
  card.append(actions);
}

function render() {
  renderCategoryNav();
  syncModelDatalistAndOrganizeBadge();

  const lateCount = records.filter((r) => r.status === "preorder" && eta(r).late).length;
  $("#owned-count").textContent = String(records.filter((r) => r.status === "owned").length);
  $("#pending-count").textContent = String(records.filter((r) => r.status === "preorder").length);
  $("#late-count").textContent = String(lateCount);
  const lateMetric = $("#late-metric");
  if (lateMetric) lateMetric.classList.toggle("has-alert", lateCount > 0);

  // 計算全部紀錄中各型號鍵盤的總把數（每把配色各自計數）
  const modelCounts = new Map();
  for (const r of records) {
    if (categoryGroup(r.category) !== "keyboard") continue;
    const key = keyboardProductKey(r);
    modelCounts.set(key, (modelCounts.get(key) || 0) + 1);
  }

  const query = $("#search").value.trim().toLowerCase();
  const status = $("#status-filter").value;
  const activeSection = activeGroup === "keycap" ? keycapSection : keyboardSection;

  const visible = records.filter((r) => {
    if (status && r.status !== status) return false;
    if (!matchesCategory(r, activeGroup, activeSection)) return false;
    if (!query) return true;
    const buildSearch = Array.isArray(r.builds)
      ? r.builds.map((b) => Object.values(b || {}).join(" ")).join(" ")
      : "";
    return [r.name, r.category, r.color, r.configuration, buildSearch, r.notes, r.inventory_status]
      .join(" ")
      .toLowerCase()
      .includes(query);
  });

  const sort = $("#sort").value;
  visible.sort((a, b) => {
    if (sort === "name") return (a.name || "").localeCompare(b.name || "", "zh-TW");
    if (sort === "eta") {
      return (a.current_eta || a.original_eta || "9999").localeCompare(
        b.current_eta || b.original_eta || "9999"
      );
    }
    return (b.updated_at || "").localeCompare(a.updated_at || "");
  });

  const groupedEntries = groupVisibleRecords(visible);
  $("#record-count").textContent =
    groupedEntries.length < visible.length
      ? `${visible.length} / ${records.length} 筆 · ${groupedEntries.length} 款`
      : `${visible.length} / ${records.length} 筆`;

  const container = $("#records");
  container.replaceChildren();

  if (!visible.length) {
    const empty = el("div", undefined, "empty");
    const hasFilters = Boolean(query || status || activeGroup !== "all");
    empty.append(
      el("strong", records.length ? "沒有符合條件的外設" : "讓收藏從第一筆開始"),
      el(
        "p",
        records.length
          ? "目前搜尋或分類條件下尚無紀錄，可清除條件或直接新增外設。"
          : "點擊「新增外設」建立第一筆紀錄，或匯入既有 JSON 備份檔。",
        "empty-desc"
      )
    );
    const actionsRow = el("div", undefined, "empty-actions");
    if (records.length && hasFilters) {
      const resetBtn = el("button", "清除篩選條件", "btn btn--tinted btn--compact");
      resetBtn.type = "button";
      resetBtn.addEventListener("click", () => {
        activeGroup = "all";
        $("#search").value = "";
        $("#status-filter").value = "";
        render();
      });
      actionsRow.append(resetBtn);
    }
    const addBtn = el("button", records.length ? "＋ 新增外設" : "＋ 新增第一筆外設", "btn btn--prominent btn--compact");
    addBtn.type = "button";
    addBtn.addEventListener("click", () => openEditor());
    actionsRow.append(addBtn);
    if (!records.length) {
      const importBtn = el("button", "匯入 JSON", "btn btn--tinted btn--compact");
      importBtn.type = "button";
      importBtn.addEventListener("click", () => $("#import-file").click());
      actionsRow.append(importBtn);
    }
    empty.append(actionsRow);
    container.append(empty);
    return;
  }

  for (const entry of groupedEntries) {
    const card = el("article", undefined, "card");
    const allModelCount = entry.section ? modelCounts.get(entry.key) || entry.items.length : 1;
    populateProductCard(card, entry, allModelCount);
    container.append(card);
  }
}

// ============================================================================
// 4. 動態精簡編輯對話框 + 鍵盤多內膽編輯器
// ============================================================================
function defaultKitLabel() {
  const form = $("#record-form");
  const name = form.elements.name.value.trim();
  const color = form.elements.color.value.trim();
  if (!name) return "";
  if (color && !name.toLowerCase().includes(color.toLowerCase())) {
    return `${name} ${color}`;
  }
  return name;
}

function renderBuildsEditor() {
  const host = $("#builds-list");
  host.replaceChildren();

  editingBuilds.forEach((build, index) => {
    const card = el("div", undefined, "build-editor-card");

    const head = el("div", undefined, "build-editor-head");
    const labelInput = el("input", undefined, "build-label-input");
    labelInput.type = "text";
    labelInput.maxLength = 40;
    labelInput.value = build.label || "";
    labelInput.placeholder = editingBuilds.length > 1 ? `內膽 ${index + 1}` : "內膽名稱（單內膽可留空）";
    labelInput.setAttribute("aria-label", `內膽 ${index + 1} 名稱`);
    labelInput.addEventListener("input", () => {
      build.label = labelInput.value;
    });

    const tools = el("div", undefined, "build-editor-tools");
    const dupBtn = el("button", "複製此內膽", "btn-mini");
    dupBtn.type = "button";
    dupBtn.title = "複製這組配置新增另一組內膽（適合僅更換定位板／軸體／PCB）";
    dupBtn.addEventListener("click", () => {
      if (editingBuilds.length >= 20) {
        toast("單把鍵盤最多支援 20 組內膽");
        return;
      }
      const copy = {
        ...build,
        label: `內膽 ${editingBuilds.length + 1}`,
        video_url: "",
      };
      editingBuilds.splice(index + 1, 0, copy);
      editorDirty = true;
      renderBuildsEditor();
    });
    tools.append(dupBtn);

    if (editingBuilds.length > 1) {
      const rmBtn = el("button", "移除", "btn-mini btn-mini-danger");
      rmBtn.type = "button";
      rmBtn.addEventListener("click", () => {
        editingBuilds.splice(index, 1);
        editorDirty = true;
        renderBuildsEditor();
      });
      tools.append(rmBtn);
    }

    head.append(labelInput, tools);
    card.append(head);

    const grid = el("div", undefined, "build-fields-grid");
    const previewPre = el("pre", formatBuildForBilibili(build) || "（填寫上方欄位後即時產生 B 站資訊欄文字）", "bilibili-preview");

    const refreshPreview = () => {
      previewPre.textContent =
        formatBuildForBilibili(build) || "（填寫上方欄位後即時產生 B 站資訊欄文字）";
    };

    for (const def of BUILD_FIELDS) {
      const labelEl = el("label");
      labelEl.append(el("span", def.label));
      const input = el("input");
      input.type = "text";
      input.maxLength = def.key === "extra" ? 500 : 200;
      input.placeholder = def.placeholder;
      input.value = build[def.key] || "";
      input.addEventListener("input", () => {
        build[def.key] = input.value;
        refreshPreview();
      });
      labelEl.append(input);
      grid.append(labelEl);
    }

    const videoLabel = el("label", undefined, "wide");
    videoLabel.append(el("span", "此內膽對應的 B 站影片連結"));
    const videoInput = el("input");
    videoInput.type = "url";
    videoInput.maxLength = 1000;
    videoInput.placeholder = "https://www.bilibili.com/video/… 或 https://b23.tv/…";
    videoInput.value = build.video_url || "";
    videoInput.addEventListener("input", () => {
      build.video_url = videoInput.value;
    });
    videoLabel.append(videoInput);
    grid.append(videoLabel);

    card.append(grid);

    const previewBox = el("div", undefined, "bilibili-preview-box");
    const previewHead = el("div", undefined, "bilibili-preview-head");
    previewHead.append(el("span", "B 站資訊欄預覽（可直接框選或複製）"));
    const copyBuildBtn = el("button", "複製此內膽", "btn-mini");
    copyBuildBtn.type = "button";
    copyBuildBtn.addEventListener("click", () =>
      copyText(
        formatBuildForBilibili(build),
        "已複製此內膽配置，可直接貼至 B 站資訊欄",
        copyBuildBtn
      )
    );
    previewHead.append(copyBuildBtn);
    previewBox.append(previewHead, previewPre);
    card.append(previewBox);

    host.append(card);
  });
}

function findModelSiblings(name, category) {
  if (categoryGroup(category) !== "keyboard") return [];
  const norm = normalizeModelName(name);
  if (!norm) return [];
  const section = keyboardSectionKey(category);
  return records.filter(
    (r) =>
      categoryGroup(r.category) === "keyboard" &&
      keyboardSectionKey(r.category) === section &&
      normalizeModelName(r.name) === norm
  );
}

function confirmDiscardIfDirty() {
  if (!editorDirty) return true;
  return confirm("目前這個配色尚有未儲存的修改，確定捨棄並切換？");
}

function renderEditorColorways() {
  const host = $("#editor-colorways");
  const tabs = $("#editor-colorway-tabs");
  const countEl = $("#editor-colorway-count");
  if (!host || !tabs || !countEl) return;

  const form = $("#record-form");
  const name = form.elements.name.value.trim();
  const category = form.elements.category.value.trim();
  const isKeyboard = categoryGroup(category) === "keyboard";
  const siblings = isKeyboard ? findModelSiblings(name, category) : [];

  if (!isKeyboard || siblings.length === 0) {
    host.hidden = true;
    tabs.replaceChildren();
    return;
  }

  host.hidden = false;
  tabs.replaceChildren();
  const isCreatingSibling = !editing;
  countEl.textContent = String(siblings.length);

  siblings.forEach((sib, idx) => {
    const buildCount = getRecordBuilds(sib).filter((b) => !isBuildEmpty(b)).length;
    const label = colorwayLabel(sib, idx, siblings.length);
    const caption = buildCount > 0 ? `${label} · ${buildCount} 內膽` : label;
    const btn = el("button", caption, "editor-colorway-tab");
    btn.type = "button";
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", String(Boolean(editing && editing.id === sib.id)));
    btn.addEventListener("click", () => {
      if (editing && editing.id === sib.id) return;
      if (!confirmDiscardIfDirty()) return;
      openEditor(sib, { focusField: "color" });
    });
    tabs.append(btn);
  });

  const addBtn = el("button", isCreatingSibling ? "＋ 新配色（編輯中）" : "＋ 新增同款配色", "editor-colorway-add");
  addBtn.type = "button";
  if (isCreatingSibling) {
    addBtn.className = "editor-colorway-tab";
    addBtn.setAttribute("aria-selected", "true");
  }
  addBtn.addEventListener("click", () => {
    if (isCreatingSibling) return;
    if (!confirmDiscardIfDirty()) return;
    openNewColorway(editing || siblings[0]);
  });
  tabs.append(addBtn);
}

function syncEditorLayout() {
  const form = $("#record-form");
  const category = form.elements.category.value.trim();
  const group = categoryGroup(category);
  const isKeyboard = group === "keyboard";
  const isBorrowed = category === "借用鍵盤";
  const isSwitch = group === "switch";
  const isMouse = group === "mouse";

  // 切換為借用鍵盤時自動保護內部 borrowed 狀態
  let borrowedOpt = form.elements.status.querySelector('option[value="borrowed"]');
  if (isBorrowed || editing?.status === "borrowed") {
    if (!borrowedOpt) {
      borrowedOpt = new Option("", "borrowed");
      borrowedOpt.hidden = true;
      form.elements.status.add(borrowedOpt);
    }
    if (isBorrowed && !editing) {
      form.elements.status.value = "borrowed";
    }
  } else if (borrowedOpt && form.elements.status.value !== "borrowed") {
    borrowedOpt.remove();
  }

  const hideStatus = isBorrowed || form.elements.status.value === "borrowed";
  $("#status-field").hidden = hideStatus;

  // 借用鍵盤隱藏價格、幣別、購買與預購日期，版面零冗餘
  $("#price-field").hidden = isBorrowed;
  $("#currency-field").hidden = isBorrowed;
  $("#price-label").textContent = isKeyboard ? "套件價格" : "商品總價";

  // 軸體常用「數量」，非鍵盤常用「使用／借用狀況」直接放主區
  $("#quantity-main-field").hidden = !isSwitch;
  $("#inventory-main-field").hidden = isKeyboard;

  // 鍵盤使用多內膽框架；非鍵盤使用單一配置框與單一影片欄
  $("#builds-section").hidden = !isKeyboard;
  $("#plain-config-field").hidden = isKeyboard;
  $("#single-video-field").hidden = isKeyboard;
  $("#image-field").hidden = !(isKeyboard || isMouse);

  // 借用鍵盤連備註都可簡潔收合或保留；主備註框對所有項目保留為緊湊 2 行
  $("#inventory-extra-field").hidden = !isKeyboard;
  $("#quantity-extra-field").hidden = isBorrowed || isSwitch;
  $("#purchase-date-field").hidden = isBorrowed;
  $("#paid-field").hidden = isBorrowed;
  $("#original-eta-field").hidden = isBorrowed;
  $("#current-eta-field").hidden = isBorrowed;
  $("#shipped-date-field").hidden = isBorrowed;
  $("#received-date-field").hidden = isBorrowed;

  $("#more-fields-summary").textContent = isBorrowed
    ? "更多選填（借用狀況／其他參考連結）"
    : "更多選填（購買日／已付款／預購出貨排程／其他連結）";

  $("#clone-colorway").hidden = !(editing && isKeyboard);

  if (isKeyboard && editingBuilds.length === 0) {
    editingBuilds = [createEmptyBuild(defaultKitLabel())];
    renderBuildsEditor();
  }

  renderEditorColorways();
}

function openEditor(record = null, options = {}) {
  const { preset = null, titleOverride = "", focusField = "name" } = options;
  editing = record;
  editorDirty = false;
  const form = $("#record-form");
  form.reset();
  showError("#form-error", "");
  $("#editor-title").textContent =
    titleOverride ||
    (record
      ? `${record.name}${record.color ? ` · ${record.color}` : ""}`
      : "新增外設");
  $("#save").textContent = record ? "儲存變更" : "新增紀錄";
  $("#delete").hidden = !record;

  const defaultCategory =
    preset?.category ||
    {
      keyboard: keyboardSection === "borrowed" ? "借用鍵盤" : "鍵盤套件",
      keycap: keycapSection === "artisan" ? "個性鍵帽" : "鍵帽",
      switch: "軸體",
      mouse: "滑鼠",
      mousepad: "滑鼠墊",
      other: "其他",
    }[activeGroup] ||
    "鍵盤套件";

  const needsBorrowedOption = record?.status === "borrowed" || defaultCategory === "借用鍵盤";
  let borrowedOpt = form.elements.status.querySelector('option[value="borrowed"]');
  if (needsBorrowedOption && !borrowedOpt) {
    borrowedOpt = new Option("", "borrowed");
    borrowedOpt.hidden = true;
    form.elements.status.add(borrowedOpt);
  } else if (!needsBorrowedOption && borrowedOpt) {
    borrowedOpt.remove();
  }

  const formFields = [
    "name",
    "category",
    "status",
    "purchase_date",
    "color",
    "price",
    "paid",
    "quantity",
    "inventory_status",
    "reference_url",
    "image_url",
    "currency",
    "original_eta",
    "current_eta",
    "shipped_date",
    "received_date",
    "configuration",
    "video_url",
    "notes",
  ];

  const defaults = {
    name: preset?.name || "",
    currency: preset?.currency || "UNK",
    status: preset?.status || (defaultCategory === "借用鍵盤" ? "borrowed" : "owned"),
    category: defaultCategory,
  };

  for (const name of formFields) {
    form.elements[name].value = record ? (record[name] ?? "") : (defaults[name] || "");
  }

  // 同步主區快捷輸入框（數量 / 使用狀況）
  $("#quantity-main").value = form.elements.quantity.value;
  $("#inventory-main").value = form.elements.inventory_status.value;

  const currentCat = form.elements.category.value;
  if (categoryGroup(currentCat) === "keyboard") {
    editingBuilds = record
      ? getRecordBuilds(record)
      : [createEmptyBuild(preset?.name || "")];
    renderBuildsEditor();
  } else {
    editingBuilds = [];
    if (record) {
      form.elements.configuration.value = displayConfiguration(record);
    }
  }

  syncEditorLayout();

  // 若為預購／已出貨，或折疊區內已有資料，自動展開更多選填區
  const isBorrowed = currentCat === "借用鍵盤";
  const hasExtraData = Boolean(
    record &&
      (record.reference_url ||
        (categoryGroup(currentCat) === "keyboard" && record.inventory_status) ||
        (!isBorrowed &&
          (record.purchase_date ||
            record.paid != null ||
            (categoryGroup(currentCat) !== "switch" && record.quantity != null) ||
            record.original_eta ||
            record.current_eta ||
            record.shipped_date ||
            record.received_date)))
  );
  const statusVal = form.elements.status.value;
  $("#more-fields").open = hasExtraData || statusVal === "preorder" || statusVal === "shipped";

  const historyEl = $("#history");
  historyEl.replaceChildren();

  if (record?.import_warnings?.length) {
    for (const warning of record.import_warnings) {
      historyEl.append(el("p", `匯入提醒：${warning}`));
    }
  }

  if (record?.source_cells && typeof record.source_cells === "object") {
    const details = el("details");
    details.append(el("summary", "Excel 原始欄位（保留來源，不隨編輯覆寫）"));
    for (const [key, value] of Object.entries(record.source_cells)) {
      details.append(el("p", `${key}：${value}`));
    }
    historyEl.append(details);
  }

  if (record?.eta_history?.length) {
    historyEl.append(el("strong", "預計出貨日修改歷程"));
    for (const item of record.eta_history) {
      const ts = new Date(item.at).toLocaleString("zh-TW", { timeZone: "Asia/Taipei" });
      const kind = item.field === "original_eta" ? "原始日更正" : "最新預計日";
      historyEl.append(el("p", `${ts} ${kind}：${item.from || "未定"} → ${item.to || "未定"}`));
    }
  }

  const dlg = $("#editor");
  if (!dlg.open) dlg.showModal();
  const focusTarget = form.elements[focusField] || form.elements.name;
  focusTarget.focus();
}

/**
 * 一鍵新增「同款鍵盤不同顏色／不同配置」，獨立建檔並計為另一把鍵盤
 */
function openNewColorway(sourceRecord) {
  openEditor(null, {
    preset: {
      name: sourceRecord.name,
      category: sourceRecord.category,
      status: sourceRecord.category === "借用鍵盤" ? "borrowed" : "owned",
      currency: sourceRecord.currency || "UNK",
    },
    titleOverride: `新增同款配色：${sourceRecord.name}`,
    focusField: "color",
  });
}

// ============================================================================
// 4b. 資料庫整理工作表（一鍵預覽並合併同款不同配色鍵盤，不影響鍵盤總數）
// ============================================================================
function renderOrganizerGroups() {
  const host = $("#organizer-groups");
  if (!host) return;
  host.replaceChildren();

  if (!organizerDraftGroups.length) {
    const empty = el("div", undefined, "organizer-empty");
    empty.append(
      el("p", "目前沒有自動偵測到尚未歸併的同款鍵盤。你仍可在下方「手動挑選」勾選任意同款鍵盤加入合併清單。", "t-footnote")
    );
    host.append(empty);
    return;
  }

  organizerDraftGroups.forEach((group, groupIdx) => {
    const card = el("div", undefined, "organizer-group-card");

    const head = el("div", undefined, "organizer-group-head");
    const toggleLabel = el("label", undefined, "organizer-group-toggle");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = group.enabled;
    cb.addEventListener("change", () => {
      group.enabled = cb.checked;
    });
    toggleLabel.append(
      cb,
      el(
        "span",
        `${group.section === "borrowed" ? "借用鍵盤" : "自有鍵盤"} · 共 ${group.members.length} 把`,
        "t-subhead"
      )
    );
    head.append(toggleLabel);

    if (group.manual) {
      const rmBtn = el("button", "移除此組", "btn-mini btn-mini-danger");
      rmBtn.type = "button";
      rmBtn.addEventListener("click", () => {
        organizerDraftGroups.splice(groupIdx, 1);
        renderOrganizerGroups();
        renderManualCandidates();
      });
      head.append(rmBtn);
    }
    card.append(head);

    const nameField = el("label", undefined, "field-group");
    nameField.append(el("span", "合併後的統一型號名稱（同款鍵盤將顯示於同一產品卡）", "t-caption-1 t-secondary"));
    const nameInput = el("input", undefined, "field");
    nameInput.type = "text";
    nameInput.maxLength = 150;
    nameInput.value = group.suggestedName;
    nameInput.placeholder = "例如：豪皮管 / F1-88";
    nameInput.addEventListener("input", () => {
      group.suggestedName = nameInput.value;
    });
    nameField.append(nameInput);
    card.append(nameField);

    const membersBox = el("div", undefined, "organizer-members");
    for (const member of group.members) {
      const row = el("div", undefined, "organizer-member-row");
      const info = el("div", undefined, "organizer-member-info");
      const buildCount = getRecordBuilds(member.record).filter((b) => !isBuildEmpty(b)).length;
      info.append(
        el("span", member.currentName, "organizer-member-orig"),
        el(
          "span",
          `原配色：${member.currentColor || "未填"} · ${buildCount} 組獨立內膽`,
          "organizer-member-meta"
        )
      );

      const colorInput = el("input", undefined, "organizer-member-color");
      colorInput.type = "text";
      colorInput.maxLength = 100;
      colorInput.value = member.suggestedColor;
      colorInput.placeholder = "輸入此把配色（如：陽極黑）";
      colorInput.setAttribute("aria-label", `${member.currentName} 的配色名稱`);
      colorInput.addEventListener("input", () => {
        member.suggestedColor = colorInput.value;
      });

      row.append(info, colorInput);
      membersBox.append(row);
    }
    card.append(membersBox);
    host.append(card);
  });
}

function renderManualCandidates() {
  const host = $("#manual-candidates");
  const sectionSel = $("#manual-section");
  if (!host || !sectionSel) return;
  host.replaceChildren();

  const section = sectionSel.value;
  const usedIds = new Set();
  for (const g of organizerDraftGroups) {
    for (const m of g.members) usedIds.add(m.record.id);
  }

  const candidates = records
    .filter(
      (r) =>
        categoryGroup(r.category) === "keyboard" &&
        keyboardSectionKey(r.category) === section &&
        !usedIds.has(r.id)
    )
    .sort((a, b) => (a.name || "").localeCompare(b.name || "", "zh-TW"));

  if (!candidates.length) {
    host.append(el("p", "此分區沒有可額外加入的鍵盤。", "t-caption-1 t-secondary"));
    return;
  }

  for (const r of candidates) {
    const label = el("label", undefined, "manual-candidate-item");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = r.id;
    const text = el("span", undefined, "manual-candidate-text");
    const buildCount = getRecordBuilds(r).filter((b) => !isBuildEmpty(b)).length;
    text.append(
      el("strong", r.name),
      el("span", `${r.color || "未填配色"} · ${buildCount} 內膽`)
    );
    label.append(cb, text);
    host.append(label);
  }
}

function openOrganizer() {
  showError("#organizer-error", "");
  const autoSuggestions = detectKeyboardMergeSuggestions(records);
  organizerDraftGroups = autoSuggestions.map((s) => ({
    id: s.id,
    section: s.section,
    suggestedName: s.suggestedName,
    enabled: true,
    manual: false,
    members: s.members.map((m) => ({ ...m })),
  }));
  $("#manual-model-name").value = "";
  renderOrganizerGroups();
  renderManualCandidates();
  $("#organizer").showModal();
}

async function applyOrganizerPlan() {
  showError("#organizer-error", "");
  const activeGroups = organizerDraftGroups.filter((g) => g.enabled);
  if (!activeGroups.length) {
    showError("#organizer-error", "請至少勾選一組待合併的同款鍵盤，或在下方手動加入一組。");
    return;
  }

  const updates = [];
  for (const g of activeGroups) {
    const unifiedName = g.suggestedName.trim();
    if (!unifiedName) {
      showError("#organizer-error", "每個勾選群組的統一型號名稱皆不可留空。");
      return;
    }
    for (const m of g.members) {
      const nextColor = m.suggestedColor.trim();
      const origName = String(m.record.name || "").trim();
      const origColor = String(m.record.color || "").trim();
      if (unifiedName !== origName || nextColor !== origColor) {
        updates.push({
          record: m.record,
          nextName: unifiedName,
          nextColor,
        });
      }
    }
  }

  if (!updates.length) {
    toast("所選群組的名稱與配色均無變更");
    $("#organizer").close();
    return;
  }

  const applyBtn = $("#organizer-apply");
  applyBtn.disabled = true;
  applyBtn.textContent = "整理中…";

  try {
    if ($("#organizer-auto-backup")?.checked) {
      downloadBackupJson("藏鍵備份-整理前");
    }

    for (const item of updates) {
      await updateRecordModelAndColorInFirestore(item.record, item.nextName, item.nextColor);
    }

    $("#organizer").close();
    await loadRecords();
    toast(
      `已完成整理：更新 ${updates.length} 把鍵盤並歸併為 ${activeGroups.length} 款產品，鍵盤總數維持不變`
    );
  } catch (err) {
    showError("#organizer-error", formatFirestoreError(err, "套用整理失敗，請重新整理後再試。"));
  } finally {
    applyBtn.disabled = false;
    applyBtn.textContent = "套用整理";
  }
}

// ============================================================================
// 5. 事件監聽綁定
// ============================================================================
$("#auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!isFirebaseConfigured() || !isOwnerConfigured()) {
    showError("#auth-error", "尚未完成 firebase-config.js 設定，無法登入。");
    return;
  }

  const email = $("#email").value.trim();
  const password = $("#password").value;
  if (!email || !password) {
    showError("#auth-error", "請輸入電子郵件與密碼。");
    return;
  }

  const submitBtn = $("#auth-submit");
  submitBtn.disabled = true;
  showError("#auth-error", "");

  try {
    const { auth, authMod } = await initFirebase();
    await authMod.setPersistence(auth, authMod.browserSessionPersistence);
    const cred = await authMod.signInWithEmailAndPassword(auth, email, password);
    $("#password").value = "";

    if (!cred.user || cred.user.uid !== OWNER_UID) {
      await authMod.signOut(auth);
      showAuthView("此帳號不具備本收藏庫存取權限，已自動登出。");
      return;
    }
  } catch (err) {
    $("#password").value = "";
    const code = err?.code || "";
    if (code === "auth/too-many-requests") {
      showError("#auth-error", "登入嘗試次數過多，請稍後再試。");
    } else if (code === "auth/network-request-failed") {
      showError("#auth-error", "無法連線至驗證伺服器，請確認網路連線。");
    } else {
      showError("#auth-error", "電子郵件或密碼不正確，或此帳號無存取權限。");
    }
  } finally {
    submitBtn.disabled = false;
  }
});

// 雙向同步主區與折疊區的「數量」與「使用／借用狀況」欄位
$("#quantity-main").addEventListener("input", (e) => {
  $("#record-form").elements.quantity.value = e.target.value;
});
$("#record-form").elements.quantity.addEventListener("input", (e) => {
  $("#quantity-main").value = e.target.value;
});
$("#inventory-main").addEventListener("input", (e) => {
  $("#record-form").elements.inventory_status.value = e.target.value;
});
$("#record-form").elements.inventory_status.addEventListener("input", (e) => {
  $("#inventory-main").value = e.target.value;
});

$("#add-build").addEventListener("click", () => {
  if (editingBuilds.length >= 20) {
    toast("單把鍵盤最多支援 20 組內膽");
    return;
  }
  const label = editingBuilds.length > 0 ? `內膽 ${editingBuilds.length + 1}` : "";
  editingBuilds.push(createEmptyBuild(defaultKitLabel(), label));
  editorDirty = true;
  renderBuildsEditor();
});

$("#clone-colorway").addEventListener("click", () => {
  if (!editing) return;
  if (!confirmDiscardIfDirty()) return;
  openNewColorway(editing);
});

$("#record-form").addEventListener("input", () => {
  editorDirty = true;
});
$("#record-form").addEventListener("change", () => {
  editorDirty = true;
});

$("#record-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  showError("#form-error", "");

  const form = event.target;
  const data = Object.fromEntries(new FormData(form));
  for (const key of ["price", "paid", "quantity"]) {
    data[key] = data[key] === "" ? null : Number(data[key]);
  }

  if (categoryGroup(data.category) === "keyboard") {
    data.builds = editingBuilds.map((b) => ({ ...b }));
  }

  const saveBtn = $("#save");
  saveBtn.disabled = true;
  try {
    const saved = await saveRecordToFirestore(data);
    editorDirty = false;
    if (saved && categoryGroup(saved.category) === "keyboard") {
      cardColorwaySelection.set(keyboardProductKey(saved), saved.id);
    }
    $("#editor").close();
    await loadRecords();
    toast("紀錄已儲存至 Cloud Firestore");
  } catch (err) {
    showError("#form-error", formatFirestoreError(err, "儲存失敗，請確認輸入內容或權限設定。"));
  } finally {
    saveBtn.disabled = false;
  }
});

$("#delete").addEventListener("click", async () => {
  if (!editing) return;
  const displayTitle = editing.color ? `${editing.name}（${editing.color}）` : editing.name;
  if (!confirm(`確定刪除「${displayTitle}」？此操作無法復原，建議先匯出 JSON 備份。`)) {
    return;
  }

  const delBtn = $("#delete");
  delBtn.disabled = true;
  try {
    await deleteRecordFromFirestore(editing);
    editorDirty = false;
    $("#editor").close();
    await loadRecords();
    toast("已刪除紀錄");
  } catch (err) {
    showError("#form-error", formatFirestoreError(err, "刪除失敗，請重新整理後再試。"));
  } finally {
    delBtn.disabled = false;
  }
});

const editorDialog = $("#editor");
let backdropPressStarted = false;
editorDialog.addEventListener("pointerdown", (event) => {
  backdropPressStarted = event.target === editorDialog;
});
editorDialog.addEventListener("click", (event) => {
  if (backdropPressStarted && event.target === editorDialog) {
    editorDialog.close();
  }
  backdropPressStarted = false;
});
$("#close").addEventListener("click", () => editorDialog.close());
$("#add").addEventListener("click", () => openEditor());
$("#record-form").elements.name.addEventListener("input", renderEditorColorways);
$("#record-form").elements.category.addEventListener("input", syncEditorLayout);
$("#record-form").elements.status.addEventListener("change", () => {
  const statusVal = $("#record-form").elements.status.value;
  if (statusVal === "preorder" || statusVal === "shipped") {
    $("#more-fields").open = true;
  }
  syncEditorLayout();
});

const organizerDialog = $("#organizer");
if (organizerDialog) {
  let orgBackdropStart = false;
  organizerDialog.addEventListener("pointerdown", (event) => {
    orgBackdropStart = event.target === organizerDialog;
  });
  organizerDialog.addEventListener("click", (event) => {
    if (orgBackdropStart && event.target === organizerDialog) {
      organizerDialog.close();
    }
    orgBackdropStart = false;
  });
  $("#organizer-close").addEventListener("click", () => organizerDialog.close());
  $("#organizer-apply").addEventListener("click", applyOrganizerPlan);
  $("#manual-section").addEventListener("change", renderManualCandidates);
  $("#manual-add-group").addEventListener("click", () => {
    showError("#organizer-error", "");
    const checked = Array.from(
      $("#manual-candidates").querySelectorAll('input[type="checkbox"]:checked')
    ).map((cb) => cb.value);
    if (checked.length < 2) {
      showError("#organizer-error", "請至少勾選 2 把同款鍵盤再加入待合併清單。");
      return;
    }
    const selectedRecords = checked
      .map((id) => records.find((r) => r.id === id))
      .filter(Boolean);
    const customName =
      $("#manual-model-name").value.trim() ||
      selectedRecords
        .map((r) => (r.name || "").trim())
        .sort((a, b) => a.length - b.length)[0];
    const section = $("#manual-section").value;
    organizerDraftGroups.push({
      id: `manual::${Date.now()}`,
      section,
      suggestedName: customName,
      enabled: true,
      manual: true,
      members: selectedRecords.map((r) => {
        const existingColor = String(r.color || "").trim();
        const raw = String(r.name || "").trim();
        const derived =
          !existingColor && raw.toLowerCase().startsWith(customName.toLowerCase())
            ? raw.slice(customName.length).trim()
            : "";
        return {
          record: r,
          currentName: raw,
          currentColor: existingColor,
          extractedVariant: derived,
          suggestedColor: existingColor || derived,
        };
      }),
    });
    $("#manual-model-name").value = "";
    renderOrganizerGroups();
    renderManualCandidates();
  });
}

$("#organize")?.addEventListener("click", openOrganizer);

for (const id of ["search", "status-filter", "sort"]) {
  $(`#${id}`).addEventListener("input", render);
}

for (const button of document.querySelectorAll("[data-group], [data-keyboard], [data-keycap]")) {
  button.addEventListener("click", () => {
    if (button.dataset.group) activeGroup = button.dataset.group;
    else if (button.dataset.keyboard) keyboardSection = button.dataset.keyboard;
    else keycapSection = button.dataset.keycap;

    // 切換分類清除搜尋與狀態條件，排序保持不變
    $("#search").value = "";
    $("#status-filter").value = "";
    render();
  });
}

const toggleSidebarBtn = $("#toggle-sidebar");
const splitShell = $("#split-shell");
if (toggleSidebarBtn && splitShell) {
  toggleSidebarBtn.addEventListener("click", () => {
    const collapsed = splitShell.classList.toggle("is-sidebar-collapsed");
    toggleSidebarBtn.setAttribute("aria-expanded", String(!collapsed));
  });
}

const moreMenu = $("#more-menu");
if (moreMenu) {
  for (const item of moreMenu.querySelectorAll("[data-menu-action]")) {
    item.addEventListener("click", () => {
      const action = item.dataset.menuAction;
      moreMenu.open = false;
      if (action === "organize") openOrganizer();
      else if (action === "export") $("#export")?.click();
      else if (action === "import") $("#import")?.click();
      else if (action === "logout") $("#logout")?.click();
    });
  }
  document.addEventListener("click", (event) => {
    if (moreMenu.open && !moreMenu.contains(event.target)) {
      moreMenu.open = false;
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && moreMenu.open) {
      moreMenu.open = false;
    }
  });
}

$("#logout").addEventListener("click", async () => {
  try {
    if (fb) {
      await fb.authMod.signOut(fb.auth);
    }
    showAuthView("");
    toast("已安全登出");
  } catch (err) {
    toast(err?.message || "登出時發生錯誤");
  }
});

$("#export").addEventListener("click", async () => {
  try {
    assertOwnerSession();
    downloadBackupJson("藏鍵備份");
    toast(`已匯出 ${records.length} 筆紀錄，請另存至安全位置`);
  } catch (err) {
    toast(err?.message || "匯出失敗");
  }
});

$("#import").addEventListener("click", () => $("#import-file").click());

$("#import-file").addEventListener("change", async (event) => {
  const input = event.target;
  try {
    assertOwnerSession();
    const file = input.files?.[0];
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      throw new Error("檔案上限 2 MB");
    }
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data?.records)) {
      throw new Error("備份格式不正確");
    }
    if (
      !confirm(
        `將新增 ${data.records.length} 筆紀錄至 Cloud Firestore，現有資料保留。重複匯入會產生重複紀錄，確定繼續？`
      )
    ) {
      return;
    }
    const importedCount = await importRecordsToFirestore(data);
    await loadRecords();
    toast(`已成功匯入 ${importedCount} 筆紀錄至雲端`);
  } catch (err) {
    toast(formatFirestoreError(err, "匯入失敗，請確認檔案格式與 Firestore 規則"));
  } finally {
    input.value = "";
  }
});

// 僅在瀏覽器端按日曆重算倒數，不輪詢 Firestore
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !$("#app").hidden) render();
});
setInterval(() => {
  if (!$("#app").hidden) render();
}, 60000);

// ============================================================================
// 6. 啟動流程（檢查設定 → 監聽驗證狀態 → UID 雙重核對）
// ============================================================================
async function boot() {
  const configured = isFirebaseConfigured() && isOwnerConfigured();
  $("#config-notice").hidden = configured;
  $("#auth-submit").disabled = !configured;

  if (!configured) {
    showAuthView("");
    return;
  }

  try {
    const { auth, authMod } = await initFirebase();
    authMod.onAuthStateChanged(auth, async (user) => {
      if (!user) {
        showAuthView("");
        return;
      }
      if (user.uid !== OWNER_UID) {
        await authMod.signOut(auth);
        showAuthView("此帳號不具備本收藏庫存取權限，已自動登出。");
        return;
      }
      showAppView(user);
      try {
        await loadRecords();
      } catch (err) {
        toast(formatFirestoreError(err, "讀取雲端資料失敗，請確認已發佈 firestore.rules"));
      }
    });
  } catch (err) {
    showAuthView(err?.message || "Firebase 初始化失敗，請檢查 firebase-config.js 設定。");
  }
}

boot();
