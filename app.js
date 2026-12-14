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
  inferColorwayFinish,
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
let activeShowcase = null; // { entry, activeRecord }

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
  activeShowcase = null;
  cardBuildSelection.clear();
  cardColorwaySelection.clear();
  const container = $("#records");
  if (container) container.replaceChildren();
  const showcase = $("#showcase");
  if (showcase && showcase.open) showcase.close();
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
// 3. UI 渲染邏輯（Google Store 風格產品陳列 + Pixel 介紹彈窗，零 innerHTML）
// ============================================================================
const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

/**
 * 依據外設類別與塗裝色票產生 Google Store 棚拍風格幾何硬體剪影（純安全 SVG DOM，零外部圖床）
 */
function createHardwareVisual(record, finishKey, size = "card") {
  const group = categoryGroup(record?.category);
  const svg = svgEl("svg", {
    viewBox: "0 0 280 156",
    class: `hw-svg hw-svg--${size} finish-${finishKey}`,
    role: "img",
    "aria-label": `${record?.name || "外設"} 硬體外觀示意`,
  });

  if (group === "keyboard") {
    // 客製機械鍵盤俯視棚拍幾何：陽極斜切外殼 + 標誌性頂部裝飾配重條 + 65%/75% 鍵帽陣列
    svg.append(
      svgEl("rect", { x: 18, y: 20, width: 244, height: 118, rx: 18, class: "hw-shadow" }),
      svgEl("rect", { x: 18, y: 16, width: 244, height: 118, rx: 18, class: "hw-case" }),
      svgEl("rect", { x: 24, y: 22, width: 232, height: 106, rx: 13, class: "hw-bevel" }),
      svgEl("rect", { x: 30, y: 31, width: 220, height: 90, rx: 9, class: "hw-plate" }),
      // 頂部精密裝飾條（呼應 Pixel 相機條／客製鍵盤銘牌）
      svgEl("rect", { x: 112, y: 24.5, width: 56, height: 3.5, rx: 1.75, class: "hw-badge-bar" })
    );

    // Row 1: Esc (accent) + 數字列 + Backspace
    svg.append(svgEl("rect", { x: 35, y: 36, width: 14, height: 13, rx: 3.2, class: "hw-key-accent" }));
    for (let i = 0; i < 11; i++) {
      svg.append(
        svgEl("rect", {
          x: 52 + i * 15.5,
          y: 36,
          width: 13,
          height: 13,
          rx: 3.2,
          class: "hw-key",
        })
      );
    }
    svg.append(svgEl("rect", { x: 223, y: 36, width: 22, height: 13, rx: 3.2, class: "hw-key-mod" }));

    // Row 2: Tab + QWERTY
    svg.append(svgEl("rect", { x: 35, y: 52.5, width: 21, height: 13, rx: 3.2, class: "hw-key-mod" }));
    for (let i = 0; i < 11; i++) {
      svg.append(
        svgEl("rect", {
          x: 59 + i * 15.5,
          y: 52.5,
          width: 13,
          height: 13,
          rx: 3.2,
          class: "hw-key",
        })
      );
    }
    svg.append(svgEl("rect", { x: 230, y: 52.5, width: 15, height: 13, rx: 3.2, class: "hw-key-mod" }));

    // Row 3: Caps + ASDF + Accent Enter
    svg.append(svgEl("rect", { x: 35, y: 69, width: 26, height: 13, rx: 3.2, class: "hw-key-mod" }));
    for (let i = 0; i < 10; i++) {
      svg.append(
        svgEl("rect", {
          x: 64 + i * 15.5,
          y: 69,
          width: 13,
          height: 13,
          rx: 3.2,
          class: "hw-key",
        })
      );
    }
    svg.append(svgEl("rect", { x: 219, y: 69, width: 26, height: 13, rx: 3.2, class: "hw-key-accent" }));

    // Row 4: Shift + ZXCV + Shift + Up
    svg.append(svgEl("rect", { x: 35, y: 85.5, width: 34, height: 13, rx: 3.2, class: "hw-key-mod" }));
    for (let i = 0; i < 9; i++) {
      svg.append(
        svgEl("rect", {
          x: 72 + i * 15.5,
          y: 85.5,
          width: 13,
          height: 13,
          rx: 3.2,
          class: "hw-key",
        })
      );
    }
    svg.append(
      svgEl("rect", { x: 212, y: 85.5, width: 16, height: 13, rx: 3.2, class: "hw-key-mod" }),
      svgEl("rect", { x: 231, y: 85.5, width: 14, height: 13, rx: 3.2, class: "hw-key-mod" })
    );

    // Row 5: Modifiers + 7u Spacebar + Arrows
    svg.append(
      svgEl("rect", { x: 35, y: 102, width: 18, height: 13, rx: 3.2, class: "hw-key-mod" }),
      svgEl("rect", { x: 56, y: 102, width: 18, height: 13, rx: 3.2, class: "hw-key-mod" }),
      svgEl("rect", { x: 78, y: 102, width: 100, height: 13, rx: 3.5, class: "hw-key" }),
      svgEl("rect", { x: 182, y: 102, width: 16, height: 13, rx: 3.2, class: "hw-key-mod" }),
      svgEl("rect", { x: 201, y: 102, width: 13, height: 13, rx: 3.2, class: "hw-key-mod" }),
      svgEl("rect", { x: 216.5, y: 102, width: 13, height: 13, rx: 3.2, class: "hw-key-mod" }),
      svgEl("rect", { x: 232, y: 102, width: 13, height: 13, rx: 3.2, class: "hw-key-mod" })
    );
    return svg;
  }

  if (group === "keycap") {
    // 鍵帽三連組棚拍示意（原廠高度階梯頂面）
    svg.append(
      svgEl("rect", { x: 46, y: 40, width: 58, height: 76, rx: 14, class: "hw-case" }),
      svgEl("rect", { x: 56, y: 48, width: 38, height: 48, rx: 9, class: "hw-key" }),
      svgEl("rect", { x: 111, y: 28, width: 58, height: 96, rx: 15, class: "hw-case" }),
      svgEl("rect", { x: 121, y: 37, width: 38, height: 64, rx: 10, class: "hw-key-accent" }),
      svgEl("rect", { x: 176, y: 40, width: 58, height: 76, rx: 14, class: "hw-case" }),
      svgEl("rect", { x: 186, y: 48, width: 38, height: 48, rx: 9, class: "hw-key-mod" })
    );
    return svg;
  }

  if (group === "switch") {
    // 機械軸體十字軸心特寫剪影
    svg.append(
      svgEl("rect", { x: 86, y: 28, width: 108, height: 100, rx: 22, class: "hw-case" }),
      svgEl("rect", { x: 100, y: 42, width: 80, height: 72, rx: 15, class: "hw-plate" }),
      svgEl("rect", { x: 118, y: 55, width: 44, height: 44, rx: 10, class: "hw-key-accent" }),
      svgEl("rect", { x: 136, y: 63, width: 8, height: 28, rx: 2, class: "hw-key" }),
      svgEl("rect", { x: 126, y: 73, width: 28, height: 8, rx: 2, class: "hw-key" })
    );
    return svg;
  }

  if (group === "mouse") {
    // 極簡對稱無線滑鼠俯視棚拍剪影
    svg.append(
      svgEl("rect", { x: 104, y: 22, width: 72, height: 116, rx: 36, class: "hw-shadow" }),
      svgEl("rect", { x: 104, y: 18, width: 72, height: 116, rx: 36, class: "hw-case" }),
      svgEl("path", { d: "M140 18 V62", class: "hw-seam" }),
      svgEl("path", { d: "M104 62 Q140 67 176 62", class: "hw-seam" }),
      svgEl("rect", { x: 135, y: 34, width: 10, height: 20, rx: 5, class: "hw-key-accent" }),
      svgEl("circle", { cx: 140, cy: 98, r: 4, class: "hw-badge-bar" })
    );
    return svg;
  }

  if (group === "mousepad") {
    // 桌墊／滑鼠墊立體包邊剪影
    svg.append(
      svgEl("rect", { x: 28, y: 34, width: 224, height: 96, rx: 18, class: "hw-shadow" }),
      svgEl("rect", { x: 28, y: 30, width: 224, height: 96, rx: 18, class: "hw-case" }),
      svgEl("rect", { x: 36, y: 38, width: 208, height: 80, rx: 12, class: "hw-bevel" }),
      svgEl("rect", { x: 186, y: 98, width: 44, height: 10, rx: 5, class: "hw-key-accent" })
    );
    return svg;
  }

  // 其他外設配件
  svg.append(
    svgEl("rect", { x: 76, y: 32, width: 128, height: 92, rx: 24, class: "hw-case" }),
    svgEl("circle", { cx: 114, cy: 78, r: 16, class: "hw-key-accent" }),
    svgEl("rect", { x: 142, y: 66, width: 42, height: 10, rx: 5, class: "hw-key" }),
    svgEl("rect", { x: 142, y: 82, width: 28, height: 8, rx: 4, class: "hw-key-mod" })
  );
  return svg;
}

const HERO_TITLES = Object.freeze({
  all: "探索全系列外設",
  keyboard: "客製化鍵盤系列",
  keyboard_borrowed: "借用鍵盤展間",
  keycap: "鍵帽收藏系列",
  keycap_artisan: "個性鍵帽展品",
  switch: "機械軸體庫存",
  mouse: "無線滑鼠系列",
  mousepad: "滑鼠墊收藏",
  other: "其他外設配件",
});

const LINEUP_HEADINGS = Object.freeze({
  all: "探索全系列藏品",
  keyboard: "哪款鍵盤最適合今天上手？",
  keyboard_borrowed: "借用鍵盤與內膽記錄",
  keycap: "探索鍵帽配色與高度",
  keycap_artisan: "個性鍵帽一覽",
  switch: "軸體庫存與手感明細",
  mouse: "滑鼠配置一覽",
  mousepad: "滑鼠墊材質與尺寸",
  other: "其他精選配件",
});

function renderCategoryNav() {
  for (const button of document.querySelectorAll("[data-group]")) {
    const group = button.dataset.group;
    const count = records.filter(
      (r) => group === "all" || categoryGroup(r.category) === group
    ).length;
    const countEl = button.querySelector(".category-count");
    if (countEl) countEl.textContent = String(count);
    const isActive = group === activeGroup;
    if (!button.classList.contains("brand-home-btn")) {
      button.setAttribute("aria-pressed", String(isActive));
      if (isActive) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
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

  const titleKey =
    activeGroup === "keyboard" && keyboardSection === "borrowed"
      ? "keyboard_borrowed"
      : activeGroup === "keycap" && keycapSection === "artisan"
        ? "keycap_artisan"
        : activeGroup;

  $("#collection-title").textContent = HERO_TITLES[titleKey] || GROUP_LABELS[activeGroup] || "我的外設";
  const lineupHeading = $("#lineup-heading");
  if (lineupHeading) {
    lineupHeading.textContent = LINEUP_HEADINGS[titleKey] || "探索全系列藏品";
  }

  const subtitle = $("#hero-subtitle");
  if (subtitle) {
    const kbTotal = records.filter((r) => categoryGroup(r.category) === "keyboard").length;
    subtitle.textContent = records.length
      ? `已收錄 ${records.length} 筆私人外設，包含 ${kbTotal} 把鍵盤。點選任意藏品即可開啟 Pixel 風格規格介紹、配色切換與 B 站內膽複製。`
      : "點選右上角「新增外設」或匯入 JSON 備份，打造專屬你的 Google Store 風格外設展間。";
  }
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
    bar.append(el("span", b.label || "內膽配置", "build-caption"));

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

function productHeadlinePrice(record) {
  const borrowed = record.category === "借用鍵盤";
  if (borrowed) {
    const buildCount = getRecordBuilds(record).filter((b) => !isBuildEmpty(b)).length;
    return buildCount > 0 ? `${buildCount} 組獨立內膽 · 借用展示` : "借用展示紀錄";
  }
  const costs = keyboardCosts(record);
  if (costs) return `整把合計 ${money(costs.total, record.currency)}`;
  if (record.price != null) return money(record.price, record.currency);
  if (record.quantity != null) return `數量 ${record.quantity} 個`;
  return record.inventory_status || STATUS_LABELS[record.status] || "私人收藏";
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
  const finishKey = inferColorwayFinish(r.color || r.name, activeIndex);
  const activeBuilds = isKeyboard ? getRecordBuilds(r).filter((b) => !isBuildEmpty(b)) : [];

  card.className = `card${borrowedKeyboard ? " borrowed-keyboard" : ""}`;
  card.replaceChildren();

  // 1. 棚拍視覺展台（參考 Google Store Pixel 卡片上方大圓角展品區，含左上角膠囊徽章）
  const stageBtn = el("button", undefined, `product-stage wash-${finishKey}`);
  stageBtn.type = "button";
  stageBtn.setAttribute("aria-label", `開啟「${entry.name || r.name}」Pixel 風格產品介紹`);
  stageBtn.addEventListener("click", () => openShowcase(entry, r.id));

  const stageBadges = el("div", undefined, "stage-badges");
  stageBadges.append(el("span", r.category || "外設", "pill-tag pill-tag--surface"));
  if (isKeyboard && (isGrouped || allModelCount > 1)) {
    const countNum = Math.max(items.length, allModelCount);
    stageBadges.append(el("span", `共 ${countNum} 把配色`, "pill-tag pill-tag--sky"));
  }
  if (STATUS_LABELS[r.status]) {
    stageBadges.append(el("span", STATUS_LABELS[r.status], `badge ${r.status}`));
  }

  stageBtn.append(stageBadges, createHardwareVisual(r, finishKey, "card"));
  card.append(stageBtn);

  // 2. 產品標題與價格摘要（對齊「Pixel 11 Pro & Pro XL / $33,291 起」結構）
  const headerBlock = el("div", undefined, "product-identity");
  const titleBtn = el("button", entry.name || r.name, "product-title-btn");
  titleBtn.type = "button";
  titleBtn.addEventListener("click", () => openShowcase(entry, r.id));
  const heading = el("h3", undefined, "product-title");
  heading.append(titleBtn);

  const priceLine = el("div", undefined, "product-price-line");
  priceLine.append(el("span", productHeadlinePrice(r), "product-price mono"));
  if (isKeyboard && activeBuilds.length > 0 && !borrowedKeyboard) {
    priceLine.append(el("span", `${activeBuilds.length} 組內膽`, "pill-tag pill-tag--mint"));
  }

  headerBlock.append(heading, priceLine);

  // 3. Google Store 標誌性圓形配色 Swatches（點擊即時切換棚拍塗裝、內膽與價格）
  if (isGrouped) {
    const swatchWrap = el("div", undefined, "swatch-wrap");
    const swatchRow = el("div", undefined, "swatch-row");
    swatchRow.setAttribute("role", "tablist");
    swatchRow.setAttribute("aria-label", `${entry.name || r.name} 配色切換`);

    items.forEach((item, idx) => {
      const itemFinish = inferColorwayFinish(item.color || item.name, idx);
      const label = colorwayLabel(item, idx, items.length);
      const swatch = el("button", undefined, `color-swatch finish-${itemFinish}`);
      swatch.type = "button";
      swatch.setAttribute("role", "tab");
      swatch.setAttribute("aria-selected", String(idx === activeIndex));
      swatch.setAttribute("aria-label", label);
      swatch.title = label;
      swatch.addEventListener("click", () => {
        cardColorwaySelection.set(entry.key, item.id);
        populateProductCard(card, entry, allModelCount);
      });
      swatchRow.append(swatch);
    });

    const activeColorText = [
      colorwayLabel(r, activeIndex, items.length),
      r.quantity != null ? `${r.quantity} 個` : "",
      r.inventory_status,
    ]
      .filter(Boolean)
      .join(" · ");
    swatchWrap.append(swatchRow, el("span", activeColorText, "swatch-caption"));
    headerBlock.append(swatchWrap);
  } else {
    const swatchWrap = el("div", undefined, "swatch-wrap");
    const swatchRow = el("div", undefined, "swatch-row");
    const singleDot = el("span", undefined, `color-swatch color-swatch--static finish-${finishKey}`);
    singleDot.setAttribute("aria-hidden", "true");
    swatchRow.append(singleDot);

    const metaParts = [
      r.color || "預設外觀",
      r.quantity != null ? `${r.quantity} 個` : "",
      r.inventory_status,
    ].filter(Boolean);
    swatchWrap.append(swatchRow, el("span", metaParts.join(" · "), "swatch-caption"));
    headerBlock.append(swatchWrap);
  }

  // 4. Google Store 雙主動作列：「探索介紹」曜石黑膠囊按鈕 + 「編輯 ❯」文字連結
  const ctaRow = el("div", undefined, "product-cta-row");
  const exploreBtn = el("button", "探索介紹", "btn btn--obsidian btn--sm");
  exploreBtn.type = "button";
  exploreBtn.addEventListener("click", () => openShowcase(entry, r.id));

  const editLink = el("button", "編輯 ❯", "text-link-btn");
  editLink.type = "button";
  editLink.addEventListener("click", () => openEditor(r));

  ctaRow.append(exploreBtn, editLink);
  if (isKeyboard) {
    const addColorBtn = el("button", "＋ 同款配色", "text-link-btn text-link-btn--blue");
    addColorBtn.type = "button";
    addColorBtn.title = "新增同款不同顏色與配置（獨立計為另一把鍵盤）";
    addColorBtn.addEventListener("click", () => openNewColorway(r));
    ctaRow.append(addColorBtn);
  }

  headerBlock.append(ctaRow);
  card.append(headerBlock);

  // 5. 規格分隔線與內嵌配置卡（呼應 Pixel 比較卡下方「設計」細線與圓角摘要區）
  const divider = el("div", undefined, "card-spec-divider");
  divider.append(el("span", isKeyboard ? "內膽與規格" : "規格與紀錄"));
  card.append(divider);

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

  const linkCandidates = [
    [actionVideoUrl, "↗ B 站影片"],
    [safeExternalUrl(r.reference_url, "reference"), "↗ 參考連結"],
    [
      ["keyboard", "mouse"].includes(group) ? safeExternalUrl(r.image_url, "image") : null,
      "↗ 硬碟相簿",
    ],
  ].filter(([url]) => Boolean(url));

  if (linkCandidates.length) {
    const links = el("div", undefined, "record-links");
    for (const [url, title] of linkCandidates) {
      const anchor = el("a", title);
      anchor.href = url;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      links.append(anchor);
    }
    body.append(links);
  }

  card.append(body);
}

// ============================================================================
// 3b. Pixel 11 風格產品介紹彈窗（懸浮磨砂膠囊列 + 配色畫廊 + 內膽亮點 + 技術規格）
// ============================================================================
function renderShowcaseContent() {
  if (!activeShowcase) return;
  const { entry } = activeShowcase;
  const items = entry.items;
  let activeIndex = items.findIndex((it) => it.id === activeShowcase.activeRecord.id);
  if (activeIndex < 0) activeIndex = 0;
  const r = items[activeIndex];
  activeShowcase.activeRecord = r;

  const isGrouped = items.length > 1;
  const group = categoryGroup(r.category);
  const isKeyboard = group === "keyboard";
  const borrowedKeyboard = r.category === "借用鍵盤";
  const finishKey = inferColorwayFinish(r.color || r.name, activeIndex);
  const rawBuilds = isKeyboard ? getRecordBuilds(r).filter((b) => !isBuildEmpty(b)) : [];

  // 更新頂部懸浮磨砂膠囊產品列（參考 Pixel 11 官網截圖）
  $("#showcase-bar-title").textContent = entry.name || r.name;
  $("#showcase-bar-price").textContent = productHeadlinePrice(r);
  $("#showcase-bar-sub").textContent = isGrouped
    ? `${colorwayLabel(r, activeIndex, items.length)} · 共 ${items.length} 款配色`
    : r.color || r.category || "個人收藏";

  const host = $("#showcase-body");
  host.replaceChildren();

  // ---- Band 1: Pixel 11 配色與硬體主視覺區（每款顏色都有型，選你最愛就型） ----
  const heroBand = el("section", undefined, `showcase-hero wash-${finishKey}`);
  const heroLeft = el("div", undefined, "showcase-hero-left");

  const eyebrowRow = el("div", undefined, "showcase-eyebrow-row");
  eyebrowRow.append(el("span", r.category || "外設", "pill-tag pill-tag--surface"));
  if (STATUS_LABELS[r.status]) {
    eyebrowRow.append(el("span", STATUS_LABELS[r.status], `badge ${r.status}`));
  }
  if (isGrouped) {
    eyebrowRow.append(el("span", `共 ${items.length} 把不同配色`, "pill-tag pill-tag--sky"));
  }
  heroLeft.append(eyebrowRow);

  heroLeft.append(el("h2", entry.name || r.name, "showcase-hero-title"));

  const heroLeadParts = [
    r.color ? `外觀版本：${r.color}` : "",
    isKeyboard && rawBuilds.length ? `收錄 ${rawBuilds.length} 組獨立內膽配置` : "",
    r.inventory_status ? `目前狀態：${r.inventory_status}` : "",
  ].filter(Boolean);
  heroLeft.append(
    el(
      "p",
      heroLeadParts.join(" · ") || "私人外設藏品專屬規格與配置總覽。",
      "showcase-hero-lead"
    )
  );

  // 圓形配色切換列（點擊即時切換整頁 Pixel 風格主題色與內膽資訊）
  if (isGrouped) {
    const swatchPanel = el("div", undefined, "showcase-swatches");
    swatchPanel.append(el("span", "選擇配色版本（內膽與花費各自獨立計算）", "showcase-swatch-label"));
    const swatchList = el("div", undefined, "swatch-row swatch-row--lg");
    swatchList.setAttribute("role", "tablist");

    items.forEach((item, idx) => {
      const itemFinish = inferColorwayFinish(item.color || item.name, idx);
      const label = colorwayLabel(item, idx, items.length);
      const btn = el("button", undefined, `color-swatch color-swatch--lg finish-${itemFinish}`);
      btn.type = "button";
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(idx === activeIndex));
      btn.setAttribute("aria-label", label);
      btn.title = label;
      btn.addEventListener("click", () => {
        cardColorwaySelection.set(entry.key, item.id);
        activeShowcase.activeRecord = item;
        renderShowcaseContent();
        render();
      });
      swatchList.append(btn);
    });

    swatchPanel.append(
      swatchList,
      el("strong", colorwayLabel(r, activeIndex, items.length), "showcase-active-color")
    );
    heroLeft.append(swatchPanel);
  }

  // Hero 快捷操作列
  const heroActions = el("div", undefined, "showcase-hero-actions");
  if (isKeyboard) {
    const addColorBtn = el("button", "＋ 新增同款配色", "btn btn--outlined btn--sm");
    addColorBtn.type = "button";
    addColorBtn.addEventListener("click", () => {
      $("#showcase").close();
      openNewColorway(r);
    });
    heroActions.append(addColorBtn);
  }

  const singleVid = safeExternalUrl(
    (rawBuilds.length === 1 ? rawBuilds[0].video_url : "") || r.video_url,
    "video"
  );
  const driveImg = ["keyboard", "mouse"].includes(group) ? safeExternalUrl(r.image_url, "image") : null;
  const refUrl = safeExternalUrl(r.reference_url, "reference");

  for (const [url, text] of [
    [singleVid, "↗ 觀看 B 站影片"],
    [driveImg, "↗ 開啟硬碟相簿"],
    [refUrl, "↗ 開啟參考連結"],
  ]) {
    if (!url) continue;
    const link = el("a", text, "btn btn--surface btn--sm");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    heroActions.append(link);
  }
  if (heroActions.childElementCount) heroLeft.append(heroActions);

  const heroRight = el("div", undefined, "showcase-hero-stage");
  heroRight.append(createHardwareVisual(r, finishKey, "hero"));
  if (r.color) {
    heroRight.append(el("span", r.color, "showcase-stage-caption"));
  }

  heroBand.append(heroLeft, heroRight);
  host.append(heroBand);

  // ---- Band 2: 內膽配置亮點卡片區（暖奶油色底 × 大圓角特色卡片，參考 Pixel Tensor G6 雙欄卡） ----
  if (isKeyboard && rawBuilds.length > 0) {
    const buildsBand = el("section", undefined, "showcase-builds-band");
    const bandHead = el("div", undefined, "showcase-band-head");
    const headCopy = el("div");
    headCopy.append(
      el("span", "ACOUSTICS & BUILDS", "showcase-band-eyebrow mono"),
      el(
        "h3",
        rawBuilds.length > 1 ? `共 ${rawBuilds.length} 組獨立內膽配置` : "專屬內膽配置",
        "showcase-band-title"
      )
    );
    bandHead.append(headCopy);

    if (rawBuilds.length > 1) {
      const copyAll = el("button", "複製全部內膽（B 站格式）", "btn btn--obsidian btn--sm");
      copyAll.type = "button";
      copyAll.addEventListener("click", () =>
        copyText(
          formatBuildsText(rawBuilds),
          `已複製「${r.name}」全部 ${rawBuilds.length} 組內膽配置`,
          copyAll
        )
      );
      bandHead.append(copyAll);
    }
    buildsBand.append(bandHead);

    const grid = el("div", undefined, `showcase-builds-grid${rawBuilds.length === 1 ? " is-single" : ""}`);
    rawBuilds.forEach((b, idx) => {
      const bCard = el("article", undefined, "showcase-build-card");
      const title = b.label || (rawBuilds.length > 1 ? `內膽 ${idx + 1}` : "標準內膽配置");
      const text = formatBuildForBilibili(b);
      const vid = safeExternalUrl(b.video_url, "video");

      const top = el("div", undefined, "showcase-build-top");
      top.append(el("h4", title, "showcase-build-title"));
      const tools = el("div", undefined, "showcase-build-tools");
      if (vid) {
        const a = el("a", "↗ B 站影片", "btn btn--outlined btn--xs");
        a.href = vid;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        tools.append(a);
      }
      const copyBtn = el("button", "複製 B 站資訊欄", "btn btn--tonal btn--xs");
      copyBtn.type = "button";
      copyBtn.addEventListener("click", () =>
        copyText(text, `已複製「${r.name} · ${title}」配置`, copyBtn)
      );
      tools.append(copyBtn);
      top.append(tools);
      bCard.append(top);

      // 結構化規格膠囊列表
      const specGrid = el("dl", undefined, "showcase-build-specs");
      for (const def of BUILD_FIELDS) {
        const val = String(b[def.key] || "").trim();
        if (!val) continue;
        const row = el("div", undefined, "showcase-spec-chip");
        row.append(el("dt", def.label), el("dd", val));
        specGrid.append(row);
      }
      if (specGrid.childElementCount) bCard.append(specGrid);

      // 可直接框選的純文字預覽
      bCard.append(el("pre", text, "showcase-bili-pre"));
      grid.append(bCard);
    });

    buildsBand.append(grid);
    host.append(buildsBand);
  } else {
    const plainCfg = displayConfiguration(r);
    if (plainCfg) {
      const cfgBand = el("section", undefined, "showcase-builds-band");
      cfgBand.append(
        el("span", "CONFIGURATION", "showcase-band-eyebrow mono"),
        el("h3", "配置與規格說明", "showcase-band-title"),
        el("div", plainCfg, "showcase-plain-config")
      );
      host.append(cfgBand);
    }
  }

  // ---- Band 3: Google Store 官方兩欄式「技術規格」清單（純白底 × 1px #dadce0 分隔線） ----
  const specsBand = el("section", undefined, "showcase-specs-band");
  specsBand.append(el("h3", "詳細技術規格與紀錄", "showcase-specs-heading"));

  const addSpecRow = (headingText, contentNodes) => {
    const row = el("div", undefined, "spec-table-row");
    row.append(el("h4", headingText, "spec-table-key"));
    const valCol = el("div", undefined, "spec-table-val");
    for (const node of contentNodes) valCol.append(node);
    row.append(valCol);
    specsBand.append(row);
  };

  // Row A: 外觀與基本資訊
  const basicLines = [
    ["型號名稱", r.name],
    ["外設類別", r.category || "外設"],
    ["顏色／外觀版本", r.color || "未填寫"],
    ["收藏狀態", STATUS_LABELS[r.status] || (borrowedKeyboard ? "借用中" : "未設定")],
    r.quantity != null ? ["數量", `${r.quantity} 個`] : null,
    r.inventory_status ? ["使用／借用狀況", r.inventory_status] : null,
  ].filter(Boolean);

  addSpecRow(
    "外觀與狀態",
    basicLines.map(([k, v]) => {
      const p = el("p", undefined, "spec-line");
      p.append(el("span", `${k}：`, "spec-line-k"), el("span", v, "spec-line-v"));
      return p;
    })
  );

  // Row B: 價格與花費明細
  if (!borrowedKeyboard) {
    const factList = cardFacts(r);
    const costs = keyboardCosts(r);
    if (factList.length || costs) {
      const nodes = [];
      for (const [k, v] of factList) {
        const p = el("p", undefined, "spec-line");
        p.append(el("span", `${k}：`, "spec-line-k"), el("span", v, "spec-line-v mono"));
        nodes.push(p);
      }
      if (costs) {
        const subCost = createKeyboardCostsSection(r);
        if (subCost) nodes.push(subCost);
      }
      addSpecRow("價格與花費明細", nodes);
    }

    // Row C: 預購與出貨排程
    if (r.original_eta || r.current_eta || r.shipped_date || r.received_date) {
      const etaNodes = [];
      if ((r.status === "preorder" && (r.current_eta || r.original_eta)) || r.shipped_date) {
        const timing = eta(r);
        const box = el("div", timing.text, `eta${timing.late ? " late" : ""}`);
        box.append(el("small", timing.sub));
        etaNodes.push(box);
      }
      for (const [k, v] of [
        ["原始預計出貨日", r.original_eta],
        ["最新預計出貨日", r.current_eta],
        ["實際出貨日", r.shipped_date],
        ["實際到貨日", r.received_date],
      ]) {
        if (!v) continue;
        const p = el("p", undefined, "spec-line");
        p.append(el("span", `${k}：`, "spec-line-k"), el("span", v, "spec-line-v mono"));
        etaNodes.push(p);
      }
      addSpecRow("預購與出貨排程", etaNodes);
    }
  }

  // Row D: 備註
  if (r.notes) {
    addSpecRow("備註", [el("p", r.notes, "spec-notes")]);
  }

  host.append(specsBand);
}

function openShowcase(entry, activeId = null) {
  const items = entry?.items || [];
  if (!items.length) return;
  const activeRecord = items.find((it) => it.id === activeId) || items[0];
  activeShowcase = { entry, activeRecord };
  renderShowcaseContent();
  const dlg = $("#showcase");
  if (!dlg.open) dlg.showModal();
  const body = $("#showcase-body");
  if (body) body.scrollTop = 0;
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
      el("strong", records.length ? "沒有符合條件的外設" : "讓展間從第一筆藏品開始"),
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
      const resetBtn = el("button", "清除篩選條件", "btn btn--outlined btn--sm");
      resetBtn.type = "button";
      resetBtn.addEventListener("click", () => {
        activeGroup = "all";
        $("#search").value = "";
        $("#status-filter").value = "";
        render();
      });
      actionsRow.append(resetBtn);
    }
    const addBtn = el("button", records.length ? "＋ 新增外設" : "＋ 新增第一筆外設", "btn btn--obsidian btn--sm");
    addBtn.type = "button";
    addBtn.addEventListener("click", () => openEditor());
    actionsRow.append(addBtn);
    if (!records.length) {
      const importBtn = el("button", "匯入 JSON", "btn btn--tonal btn--sm");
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

const showcaseDialog = $("#showcase");
if (showcaseDialog) {
  let showcaseBackdropStart = false;
  showcaseDialog.addEventListener("pointerdown", (event) => {
    showcaseBackdropStart = event.target === showcaseDialog;
  });
  showcaseDialog.addEventListener("click", (event) => {
    if (showcaseBackdropStart && event.target === showcaseDialog) {
      showcaseDialog.close();
    }
    showcaseBackdropStart = false;
  });
  $("#showcase-close")?.addEventListener("click", () => showcaseDialog.close());
  $("#showcase-edit")?.addEventListener("click", () => {
    const rec = activeShowcase?.activeRecord;
    showcaseDialog.close();
    if (rec) openEditor(rec);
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
