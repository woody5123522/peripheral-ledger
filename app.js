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
 * - 保留原 PROJECT.md 全部分類、借用鍵盤、Google 硬碟連結、B 站連結、
 *   整把鍵盤花費明細、台北日曆日倒數、revision 樂觀鎖與 eta_history 規則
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
  categoryGroup,
  matchesCategory,
  displayConfiguration,
  todayTaipei,
  eta,
  money,
  cardFacts,
  keyboardCosts,
  safeExternalUrl,
  validateRecord,
  buildSavedRecord,
  prepareImportRecords,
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
let toastTimer = null;
let activeGroup = "all";
let keyboardSection = "regular";
let keycapSection = "regular";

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

function clearPrivateState() {
  records = [];
  editing = null;
  const container = $("#records");
  if (container) container.replaceChildren();
  const dialog = $("#editor");
  if (dialog && dialog.open) dialog.close();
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

// ============================================================================
// 2. Cloud Firestore 資料存取層（樂觀鎖交易 + 批次匯入）
// ============================================================================
async function loadRecords() {
  assertOwnerSession();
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

// ============================================================================
// 3. UI 渲染邏輯（零 innerHTML，完整保留 PROJECT.md 顯示規格）
// ============================================================================
function renderCategoryNav() {
  for (const button of document.querySelectorAll("[data-group]")) {
    const group = button.dataset.group;
    const count = records.filter(
      (r) => group === "all" || categoryGroup(r.category) === group
    ).length;
    button.querySelector(".category-count").textContent = String(count);
    button.setAttribute("aria-pressed", String(group === activeGroup));
    button.hidden = group === "other" && count === 0;
  }

  $("#keyboard-nav").hidden = activeGroup !== "keyboard";
  for (const button of document.querySelectorAll("[data-keyboard]")) {
    const section = button.dataset.keyboard;
    button.setAttribute("aria-pressed", String(section === keyboardSection));
    button.querySelector(".category-count").textContent = String(
      records.filter((r) => matchesCategory(r, "keyboard", section)).length
    );
  }

  $("#keycap-nav").hidden = activeGroup !== "keycap";
  for (const button of document.querySelectorAll("[data-keycap]")) {
    const section = button.dataset.keycap;
    button.setAttribute("aria-pressed", String(section === keycapSection));
    button.querySelector(".category-count").textContent = String(
      records.filter((r) => matchesCategory(r, "keycap", section)).length
    );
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

function render() {
  renderCategoryNav();

  $("#owned-count").textContent = String(records.filter((r) => r.status === "owned").length);
  $("#pending-count").textContent = String(records.filter((r) => r.status === "preorder").length);
  $("#late-count").textContent = String(
    records.filter((r) => r.status === "preorder" && eta(r).late).length
  );

  const query = $("#search").value.trim().toLowerCase();
  const status = $("#status-filter").value;
  const activeSection = activeGroup === "keycap" ? keycapSection : keyboardSection;

  const visible = records.filter(
    (r) =>
      (!status || r.status === status) &&
      matchesCategory(r, activeGroup, activeSection) &&
      [r.name, r.category, r.color, r.configuration, r.notes, r.inventory_status]
        .join(" ")
        .toLowerCase()
        .includes(query)
  );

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

  $("#record-count").textContent = `${visible.length} / ${records.length} 筆`;

  const container = $("#records");
  container.replaceChildren();

  if (!visible.length) {
    const empty = el("div", undefined, "empty");
    empty.append(
      el("strong", records.length ? "沒有符合的紀錄" : "讓收藏從第一筆開始"),
      el(
        "span",
        records.length
          ? "調整搜尋或篩選條件。"
          : "按右上角「新增外設」或使用「匯入 JSON」載入既有收藏。"
      )
    );
    container.append(empty);
    return;
  }

  for (const r of visible) {
    const borrowedKeyboard = r.category === "借用鍵盤";
    const group = categoryGroup(r.category);
    const card = el("article", undefined, `card${borrowedKeyboard ? " borrowed-keyboard" : ""}`);

    const top = el("div", undefined, "card-top");
    const catClass =
      group === "keyboard"
        ? "category cat-keyboard"
        : group === "keycap"
          ? "category cat-keycap"
          : "category";
    top.append(el("span", r.category || "外設", catClass));

    if (STATUS_LABELS[r.status]) {
      top.append(el("span", STATUS_LABELS[r.status], `badge ${r.status}`));
    }

    card.append(top, el("h3", r.name));

    const colorLine = [
      r.color,
      r.quantity != null ? `${r.quantity} 個` : "",
      r.inventory_status,
    ]
      .filter(Boolean)
      .join(" · ");
    if (colorLine) card.append(el("div", colorLine, "color"));

    const configuration = displayConfiguration(r);
    if (configuration) card.append(el("div", configuration, "config"));

    if (!borrowedKeyboard) {
      const factList = cardFacts(r);
      if (factList.length) {
        const facts = el("dl", undefined, "facts");
        for (const [label, value] of factList) {
          const item = el("div");
          item.append(el("dt", label), el("dd", value));
          facts.append(item);
        }
        card.append(facts);
      }

      if ((r.status === "preorder" && (r.current_eta || r.original_eta)) || r.shipped_date) {
        const timing = eta(r);
        const box = el("div", timing.text, `eta${timing.late ? " late" : ""}`);
        box.append(el("small", timing.sub));
        card.append(box);
      }
    }

    const actions = el("div", undefined, "card-actions");
    const links = el("div", undefined, "record-links");

    const linkCandidates = [
      [safeExternalUrl(r.video_url, "video"), "↗ B 站開箱影片"],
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

    const editBtn = el("button", "檢視／編輯", "card-edit-btn");
    editBtn.type = "button";
    editBtn.addEventListener("click", () => openEditor(r));
    actions.append(editBtn);

    card.append(actions);

    const costs = createKeyboardCostsSection(r);
    if (costs) card.append(costs);

    container.append(card);
  }
}

// ============================================================================
// 4. 編輯對話框邏輯
// ============================================================================
function updateImageFieldVisibility() {
  const category = $("#record-form").elements.category.value;
  $("#image-field").hidden = !["keyboard", "mouse"].includes(categoryGroup(category));
}

function openEditor(record = null) {
  editing = record;
  const form = $("#record-form");
  form.reset();
  showError("#form-error", "");
  $("#editor-title").textContent = record ? "編輯外設" : "新增外設";
  $("#delete").hidden = !record;

  const defaultCategory =
    {
      keyboard: keyboardSection === "borrowed" ? "借用鍵盤" : "鍵盤套件",
      keycap: keycapSection === "artisan" ? "個性鍵帽" : "鍵帽",
      switch: "軸體",
      mouse: "滑鼠",
      mousepad: "滑鼠墊",
      other: "其他",
    }[activeGroup] || "鍵盤套件";

  // 內部保留舊有 borrowed 狀態，避免編輯借用鍵盤時擅自變更所有權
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
    currency: "UNK",
    status: defaultCategory === "借用鍵盤" ? "borrowed" : "owned",
    category: defaultCategory,
  };

  for (const name of formFields) {
    form.elements[name].value = record ? (record[name] ?? "") : (defaults[name] || "");
  }

  updateImageFieldVisibility();
  form.elements.status.closest("label").hidden = form.elements.status.value === "borrowed";

  if (record) {
    form.elements.configuration.value = displayConfiguration(record);
  }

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

  $("#editor").showModal();
  form.elements.name.focus();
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
    // 後續由 onAuthStateChanged 統一載入資料與切換介面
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

$("#record-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  showError("#form-error", "");

  const data = Object.fromEntries(new FormData(event.target));
  for (const key of ["price", "paid", "quantity"]) {
    data[key] = data[key] === "" ? null : Number(data[key]);
  }

  const saveBtn = $("#save");
  saveBtn.disabled = true;
  try {
    await saveRecordToFirestore(data);
    $("#editor").close();
    await loadRecords();
    toast("紀錄已儲存至 Cloud Firestore");
  } catch (err) {
    showError("#form-error", err?.message || "儲存失敗，請確認輸入內容或權限設定。");
  } finally {
    saveBtn.disabled = false;
  }
});

$("#delete").addEventListener("click", async () => {
  if (!editing) return;
  if (!confirm(`確定刪除「${editing.name}」？此操作無法復原，建議先匯出 JSON 備份。`)) {
    return;
  }

  const delBtn = $("#delete");
  delBtn.disabled = true;
  try {
    await deleteRecordFromFirestore(editing);
    $("#editor").close();
    await loadRecords();
    toast("已刪除紀錄");
  } catch (err) {
    showError("#form-error", err?.message || "刪除失敗，請重新整理後再試。");
  } finally {
    delBtn.disabled = false;
  }
});

$("#close").addEventListener("click", () => $("#editor").close());
$("#add").addEventListener("click", () => openEditor());
$("#record-form").elements.category.addEventListener("input", updateImageFieldVisibility);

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
    a.download = `藏鍵備份-${todayTaipei()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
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
    toast(err?.message || "匯入失敗，請確認檔案格式與 Firestore 規則");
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
        toast(err?.message || "讀取雲端資料失敗，請確認已發佈 firestore.rules");
      }
    });
  } catch (err) {
    showAuthView(err?.message || "Firebase 初始化失敗，請檢查 firebase-config.js 設定。");
  }
}

boot();
