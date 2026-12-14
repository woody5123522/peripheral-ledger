/**
 * ============================================================================
 * 藏鍵 Peripheral Ledger — 純網域邏輯、內膽配置解析與資料驗證模組 (domain.js)
 * ============================================================================
 * - 零 DOM / Firebase 依賴，同時供前端瀏覽器與 Node.js 自動化測試匯入
 * - 支援多內膽結構化框架（builds）、各內膽獨立 B 站影片、B 站資訊欄格式輸出，
 *   並 100% 向下相容舊版純文字 configuration（含借用鍵盤 D→PCB / E→定位板）
 */

export const STATUS_LABELS = Object.freeze({
  owned: "已入手",
  preorder: "預購／待到貨",
  shipped: "已出貨",
  cancelled: "已取消",
  sold: "已售出",
  borrowed: "",
  lent: "借出",
  unknown: "待確認",
});

export const ALLOWED_STATUSES = new Set(Object.keys(STATUS_LABELS));
export const ALLOWED_CURRENCIES = new Set(["UNK", "TWD", "CNY", "USD", "JPY", "HKD"]);

export const GROUP_LABELS = Object.freeze({
  all: "我的外設",
  keyboard: "鍵盤",
  keycap: "鍵帽",
  switch: "軸體",
  mouse: "滑鼠",
  mousepad: "滑鼠墊",
  other: "其他",
});

export const COST_PART_NAMES = Object.freeze({
  套件本體價格: "套件本體",
  PCB價格: "PCB",
  軸體價格: "軸體",
  鍵帽價格: "鍵帽",
  衛星軸價格: "衛星軸",
  個性鍵帽價格: "個性鍵帽",
  額外配件價格: "額外配件",
});

/**
 * 鍵盤內膽結構化欄位定義（順序對應 B 站資訊欄常用排版）
 */
export const BUILD_FIELDS = Object.freeze([
  { key: "kit", label: "套件", placeholder: "例如：OF1-60 / TGR Jane" },
  { key: "keycap", label: "鍵帽", placeholder: "例如：GMK WoB / DCS Red Alert" },
  { key: "switch", label: "軸體", placeholder: "例如：22 三腳 HG 黑" },
  { key: "plate", label: "定位板", placeholder: "例如：鋁定 / PC 定 / 半鋼" },
  { key: "stabilizer", label: "衛星軸", placeholder: "例如：Knight V4 / K4" },
  { key: "pcb", label: "PCB", placeholder: "例如：原廠熱插拔 / 焊接 PCB" },
  { key: "foam", label: "填充", placeholder: "例如：底棉 / 防靜電膜 / 無棉" },
  { key: "mount", label: "結構", placeholder: "例如：Top / O-ring / 矽膠粒" },
  { key: "switch_recipe", label: "軸體配方", placeholder: "選填，例如：3204 + 63.5g 彈簧" },
  { key: "extra", label: "配重／其他", placeholder: "選填，如配重、個性鍵帽或額外配件" },
]);

const BUILD_FIELD_LIMITS = Object.freeze({
  label: 40,
  kit: 150,
  keycap: 200,
  switch: 200,
  switch_recipe: 200,
  plate: 150,
  stabilizer: 150,
  pcb: 150,
  foam: 150,
  mount: 150,
  extra: 500,
  video_url: 1000,
});

const BORROWED_COLUMN_NAMES = Object.freeze({
  C: "配重",
  D: "PCB",
  E: "定位板",
  F: "衛星軸",
  G: "搭配軸體",
  H: "軸體配方",
  I: "搭配鍵帽",
  J: "額外配件",
});

const STRING_FIELD_LIMITS = Object.freeze({
  name: 150,
  category: 50,
  color: 100,
  configuration: 4000,
  notes: 4000,
  currency: 3,
  video_url: 1000,
  purchase_date: 10,
  original_eta: 10,
  current_eta: 10,
  shipped_date: 10,
  received_date: 10,
  status: 20,
  inventory_status: 200,
  reference_url: 1500,
  image_url: 1500,
});

const DATE_FIELDS = Object.freeze([
  "purchase_date",
  "original_eta",
  "current_eta",
  "shipped_date",
  "received_date",
]);

const BILIBILI_HOSTS = new Set(["www.bilibili.com", "bilibili.com", "b23.tv", "m.bilibili.com"]);
const DRIVE_HOSTS = new Set(["drive.google.com", "www.drive.google.com"]);
const DRIVE_PATH_RE = /^\/(?:file\/d|drive\/(?:u\/\d+\/)?folders)\/([A-Za-z0-9_-]+)(?:\/(?:view|preview))?\/?$/;
const DRIVE_ID_RE = /^[A-Za-z0-9_-]{5,200}$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function categoryGroup(category = "") {
  if (["鍵盤", "鍵盤套件", "成品鍵盤", "借用鍵盤"].includes(category)) return "keyboard";
  if (["鍵帽", "鍵帽庫存", "個性鍵帽", "個性鍵帽庫存", "個性"].includes(category)) return "keycap";
  if (["軸體", "軸體庫存"].includes(category)) return "switch";
  if (category === "滑鼠") return "mouse";
  if (category === "滑鼠墊") return "mousepad";
  return "other";
}

export function matchesCategory(record, group = "all", section = "regular") {
  if (group === "all") return true;
  if (categoryGroup(record.category) !== group) return false;
  if (group === "keyboard") {
    return section === "borrowed"
      ? record.category === "借用鍵盤"
      : record.category !== "借用鍵盤";
  }
  if (group === "keycap") {
    return ["個性鍵帽", "個性鍵帽庫存", "個性"].includes(record.category) === (section === "artisan");
  }
  return true;
}

export function displayConfiguration(record) {
  if (record.category !== "借用鍵盤") return record.configuration || "";
  return (record.configuration || "").replace(
    /^([C-J]) 欄（[^）]*）：/gm,
    (_, column) => `${BORROWED_COLUMN_NAMES[column] || column}：`
  );
}

// ============================================================================
// 多內膽結構化框架（Builds）解析、格式化與驗證
// ============================================================================
export function createEmptyBuild(kit = "", label = "") {
  return {
    label,
    kit,
    keycap: "",
    switch: "",
    switch_recipe: "",
    plate: "",
    stabilizer: "",
    pcb: "",
    foam: "",
    mount: "",
    extra: "",
    video_url: "",
  };
}

export function isBuildEmpty(build) {
  if (!build || typeof build !== "object") return true;
  return Object.keys(BUILD_FIELD_LIMITS).every((k) => {
    if (k === "label") return true;
    return !String(build[k] || "").trim();
  });
}

const LEGACY_KEY_MAP = Object.freeze({
  套件: "kit",
  鍵帽: "keycap",
  搭配鍵帽: "keycap",
  軸體: "switch",
  搭配軸體: "switch",
  軸體配方: "switch_recipe",
  定位板: "plate",
  衛星軸: "stabilizer",
  pcb: "pcb",
  填充: "foam",
  結構: "mount",
});

const BUILD_HEADER_RE = /^(?:[內内][膽胆]\s*\d*.*|第[一二三四五六七八九十\d]+[個个]?[內内][膽胆].*|build\s*\d+.*)$/i;

function hasBuildContent(build) {
  return BUILD_FIELDS.some((f) => Boolean(build[f.key]));
}

/**
 * 將舊版純文字 configuration 解析為結構化 builds 陣列（不遺失任何原始行）
 */
export function parseLegacyConfiguration(record) {
  const text = displayConfiguration(record || {}).trim();
  if (!text) {
    const initial = createEmptyBuild(record?.name || "");
    if (record?.video_url) initial.video_url = record.video_url;
    return [initial];
  }

  const lines = text.split(/\r?\n/);
  const builds = [];
  let current = createEmptyBuild();

  const pushCurrent = () => {
    if (hasBuildContent(current) || current.label) {
      builds.push(current);
      current = createEmptyBuild();
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // 偵測「內膽1 / 第二個內膽」等獨立標題行
    if (BUILD_HEADER_RE.test(line) && !line.includes("：") && !line.includes(":")) {
      pushCurrent();
      current.label = line;
      continue;
    }

    const sepMatch = /^([^：:]{1,20})[：:]\s*(.*)$/.exec(line);
    if (sepMatch) {
      const rawKey = sepMatch[1].trim();
      const val = sepMatch[2].trim();
      const mapped = LEGACY_KEY_MAP[rawKey.toLowerCase()] || LEGACY_KEY_MAP[rawKey];

      if (mapped) {
        // 若同一個內膽已經填過「套件」或已經填過重複的核心欄位（例如鍵帽/軸體且已有 PCB），自動切分新內膽
        if (
          (mapped === "kit" && hasBuildContent(current)) ||
          (current[mapped] && (mapped === "keycap" || mapped === "switch" || mapped === "pcb"))
        ) {
          pushCurrent();
        }
        current[mapped] = current[mapped] ? `${current[mapped]} / ${val}` : val;
        continue;
      }
    }

    // 保留無法映射之原始欄位（如配重、個性鍵帽、額外配件、備註行）於 extra，絕不遺失
    current.extra = current.extra ? `${current.extra}\n${line}` : line;
  }

  pushCurrent();

  if (!builds.length) {
    builds.push(createEmptyBuild(record?.name || ""));
  }

  if (record?.video_url && !builds[0].video_url) {
    builds[0].video_url = record.video_url;
  }
  return builds;
}

/**
 * 取得鍵盤的結構化內膽列表（優先讀取已儲存 builds，否則自動解析舊版 configuration）
 */
export function getRecordBuilds(record) {
  if (Array.isArray(record?.builds) && record.builds.length > 0) {
    return record.builds.map((b) => {
      const normalized = createEmptyBuild();
      for (const key of Object.keys(BUILD_FIELD_LIMITS)) {
        normalized[key] = typeof b?.[key] === "string" ? b[key].trim() : "";
      }
      return normalized;
    });
  }
  return parseLegacyConfiguration(record);
}

/**
 * 將單一內膽格式化為可直接貼至 B 站影片資訊欄的純淨文字
 */
export function formatBuildForBilibili(build) {
  if (!build || typeof build !== "object") return "";
  const lines = [];
  const ordered = [
    ["kit", "套件"],
    ["keycap", "鍵帽"],
    ["switch", "軸體"],
    ["switch_recipe", "軸體配方"],
    ["plate", "定位板"],
    ["stabilizer", "衛星軸"],
    ["pcb", "PCB"],
    ["foam", "填充"],
    ["mount", "結構"],
  ];
  for (const [key, label] of ordered) {
    const val = String(build[key] || "").trim();
    if (val) lines.push(`${label}：${val}`);
  }
  const extra = String(build.extra || "").trim();
  if (extra) {
    for (const rawLine of extra.split(/\r?\n/)) {
      const ln = rawLine.trim();
      if (!ln) continue;
      lines.push(ln.includes("：") || ln.includes(":") ? ln : `其他：${ln}`);
    }
  }
  return lines.join("\n");
}

/**
 * 將多組內膽合併為完整純文字（用於「複製全部」與同步儲存至 configuration 供搜尋）
 */
export function formatBuildsText(builds) {
  if (!Array.isArray(builds) || !builds.length) return "";
  const nonEmpty = builds.filter((b) => !isBuildEmpty(b));
  if (!nonEmpty.length) return "";
  if (nonEmpty.length === 1) {
    return formatBuildForBilibili(nonEmpty[0]);
  }
  return nonEmpty
    .map((b, idx) => {
      const title = (b.label || "").trim() || `內膽 ${idx + 1}`;
      const body = formatBuildForBilibili(b);
      return body ? `${title}\n${body}` : title;
    })
    .join("\n\n");
}

export function validateBuilds(rawBuilds) {
  if (rawBuilds === undefined || rawBuilds === null) return undefined;
  if (!Array.isArray(rawBuilds) || rawBuilds.length > 20) {
    throw new Error("內膽配置最多支援 20 組");
  }
  const clean = [];
  for (const item of rawBuilds) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("內膽配置格式不正確");
    }
    const build = createEmptyBuild();
    for (const [field, limit] of Object.entries(BUILD_FIELD_LIMITS)) {
      const val = item[field] === undefined ? "" : item[field];
      if (typeof val !== "string" || val.length > limit) {
        throw new Error(`內膽欄位 ${field} 格式或長度不正確`);
      }
      build[field] = val.trim();
    }
    if (build.video_url && !isValidVideoUrl(build.video_url)) {
      throw new Error("內膽影片連結須為 HTTPS 的 bilibili.com 或 b23.tv 網址");
    }
    if (!isBuildEmpty(build)) {
      clean.push(build);
    }
  }
  return clean;
}

// ============================================================================
// 日期、倒數、金額與整把鍵盤花費計算
// ============================================================================
export function todayTaipei(now = new Date()) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function dayDiff(a, b) {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);
}

export function eta(record, todayStr = todayTaipei()) {
  const target = record.current_eta || record.original_eta;
  if (record.status !== "preorder") {
    const endpoint = record.shipped_date;
    const delay = endpoint && record.original_eta ? dayDiff(endpoint, record.original_eta) : 0;
    return {
      text: (STATUS_LABELS[record.status] || "") + (endpoint ? ` · ${endpoint} 出貨` : ""),
      sub: delay > 0 ? `實際較原始預計晚 ${delay} 天` : "已停止出貨倒數",
      late: false,
    };
  }
  if (!target) {
    return { text: "尚未提供預計出貨日", sub: "有日期後即可計算等待天數", late: false };
  }
  const days = dayDiff(target, todayStr);
  const original = record.original_eta ? dayDiff(todayStr, record.original_eta) : 0;
  return {
    text:
      days < 0
        ? `已逾期 ${-days} 天`
        : days === 0
          ? "預計今天出貨"
          : `距預計出貨還有 ${days} 天`,
    sub:
      `預計 ${target}` +
      (original > 0 && record.original_eta !== target ? ` · 較原始承諾已過 ${original} 天` : ""),
    late: days < 0,
  };
}

export function money(value, currency) {
  if (value == null) return "未填寫";
  const prefix = currency === "UNK" ? "幣別待確認" : currency;
  return `${prefix} ${Number(value).toLocaleString("zh-TW", { maximumFractionDigits: 2 })}`;
}

export function cardFacts(record) {
  const facts = [];
  if (record.purchase_date) facts.push(["購買／下單", record.purchase_date]);
  if (record.price != null) {
    facts.push([
      record.price_breakdown && categoryGroup(record.category) === "keyboard" ? "套件價格" : "總價",
      money(record.price, record.currency),
    ]);
  }
  if (record.paid != null) facts.push(["已付款", money(record.paid, record.currency)]);
  if (record.price != null && record.paid != null) {
    facts.push([
      "待付",
      money(Math.round((record.price - record.paid) * 100) / 100, record.currency),
    ]);
  }
  return facts;
}

export function keyboardCosts(record) {
  if (
    categoryGroup(record.category) !== "keyboard" ||
    record.category === "借用鍵盤" ||
    !record.price_breakdown
  ) {
    return null;
  }
  const amounts = { ...record.price_breakdown };
  // The editable kit price is authoritative; imported source values remain intact.
  if (Object.prototype.hasOwnProperty.call(record, "price")) {
    amounts["套件本體價格"] = record.price;
  }
  const rows = Object.entries(amounts).filter(
    ([, value]) => typeof value === "number" && Number.isFinite(value) && value >= 0
  );
  if (!rows.length) return null;
  const total = rows.reduce((sum, [, value]) => sum + Math.round(value * 100), 0) / 100;
  return { rows, total };
}

// ============================================================================
// URL / 日期 / 紀錄整體驗證
// ============================================================================
export function isValidIsoDate(str) {
  if (typeof str !== "string") return false;
  const match = ISO_DATE_RE.exec(str);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() + 1 === month &&
    dt.getUTCDate() === day
  );
}

export function isValidVideoUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === "https:" &&
      BILIBILI_HOSTS.has(parsed.hostname) &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

export function isValidReferenceUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === "https:" &&
      Boolean(parsed.hostname) &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

export function isValidDriveImageUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol !== "https:" ||
      !DRIVE_HOSTS.has(parsed.hostname) ||
      parsed.username ||
      parsed.password ||
      (parsed.port !== "" && parsed.port !== "443")
    ) {
      return false;
    }
    const pathMatch = DRIVE_PATH_RE.exec(parsed.pathname);
    let fileId = "";
    if (pathMatch) {
      fileId = pathMatch[1];
    } else if (["/open", "/uc", "/thumbnail"].includes(parsed.pathname)) {
      fileId = parsed.searchParams.get("id") || "";
    }
    return DRIVE_ID_RE.test(fileId);
  } catch {
    return false;
  }
}

/**
 * 渲染連結前的縱深防禦檢查，確保絕不輸出 javascript:/data:/vbscript: 協定
 */
export function safeExternalUrl(rawUrl, kind = "reference") {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (kind === "video") return isValidVideoUrl(trimmed) ? trimmed : null;
  if (kind === "image") return isValidDriveImageUrl(trimmed) ? trimmed : null;
  return isValidReferenceUrl(trimmed) ? trimmed : null;
}

export function validateRecord(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("資料格式不正確");
  }
  const result = {};
  for (const [field, limit] of Object.entries(STRING_FIELD_LIMITS)) {
    const value = raw[field] === undefined ? "" : raw[field];
    if (typeof value !== "string" || value.length > limit) {
      throw new Error(`欄位 ${field} 格式或長度不正確`);
    }
    result[field] = value.trim();
  }
  if (!result.name) {
    throw new Error("請填寫名稱");
  }
  if (!ALLOWED_STATUSES.has(result.status)) {
    throw new Error("商品狀態不正確");
  }
  if (!ALLOWED_CURRENCIES.has(result.currency)) {
    throw new Error("請選擇支援的幣別");
  }
  for (const field of DATE_FIELDS) {
    if (result[field] && !isValidIsoDate(result[field])) {
      throw new Error("日期格式須為 YYYY-MM-DD");
    }
  }
  for (const field of ["price", "paid"]) {
    const amount = raw[field] === undefined ? null : raw[field];
    if (amount !== null) {
      if (
        typeof amount !== "number" ||
        !Number.isFinite(amount) ||
        amount < 0 ||
        amount > 1e10 ||
        Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6
      ) {
        throw new Error("金額須為非負數，最多兩位小數");
      }
      result[field] = Math.round(amount * 100) / 100;
    } else {
      result[field] = null;
    }
  }
  if (result.price !== null && result.paid !== null && result.paid > result.price) {
    throw new Error("已付款不可大於總價；退款或額外費用請記入備註");
  }
  if (result.video_url && !isValidVideoUrl(result.video_url)) {
    throw new Error("影片連結須為 HTTPS 的 bilibili.com 或 b23.tv 網址");
  }
  if (result.reference_url && !isValidReferenceUrl(result.reference_url)) {
    throw new Error("參考連結須為 HTTPS 網址");
  }
  if (result.image_url && !isValidDriveImageUrl(result.image_url)) {
    throw new Error("請貼上 HTTPS 的 Google 硬碟圖片或資料夾分享連結");
  }
  const quantity = raw.quantity === undefined ? null : raw.quantity;
  if (quantity !== null) {
    if (
      typeof quantity !== "number" ||
      !Number.isInteger(quantity) ||
      quantity < 0 ||
      quantity > 1000000
    ) {
      throw new Error("數量須為非負整數");
    }
    result.quantity = quantity;
  } else {
    result.quantity = null;
  }

  if (raw.builds !== undefined) {
    const cleanBuilds = validateBuilds(raw.builds);
    if (cleanBuilds && cleanBuilds.length > 0) {
      result.builds = cleanBuilds;
      const syncedText = formatBuildsText(cleanBuilds);
      if (syncedText.length > STRING_FIELD_LIMITS.configuration) {
        throw new Error("內膽配置總字數超過上限（4000 字）");
      }
      result.configuration = syncedText;
      const firstVideo = cleanBuilds.find((b) => b.video_url)?.video_url || "";
      result.video_url = firstVideo;
    } else {
      result.builds = [];
    }
  }

  return result;
}

export function buildSavedRecord(validated, oldRecord, recordId, nowIso = new Date().toISOString()) {
  if (typeof recordId !== "string" || recordId.length < 1 || recordId.length > 100) {
    throw new Error("資料 ID 不正確");
  }
  const next = { ...validated };
  if (oldRecord) {
    for (const key of ["source", "source_cells", "price_breakdown", "import_warnings"]) {
      if (Object.prototype.hasOwnProperty.call(oldRecord, key) && oldRecord[key] !== undefined) {
        next[key] = oldRecord[key];
      }
    }
  }
  if (Array.isArray(next.builds) && next.builds.length === 0) {
    delete next.builds;
  }
  next.id = recordId;
  next.revision = oldRecord ? oldRecord.revision + 1 : 1;
  next.created_at = oldRecord ? oldRecord.created_at : nowIso;
  next.updated_at = nowIso;

  const history = Array.isArray(oldRecord?.eta_history)
    ? oldRecord.eta_history.map((item) => ({ ...item }))
    : [];
  for (const field of ["original_eta", "current_eta"]) {
    if (oldRecord && (oldRecord[field] || "") !== next[field]) {
      history.push({
        field,
        from: oldRecord[field] || "",
        to: next[field],
        at: nowIso,
      });
    }
  }
  next.eta_history = history;
  return next;
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

function isValidIsoTimestamp(str) {
  return typeof str === "string" && str.length >= 10 && str.length <= 64 && !Number.isNaN(Date.parse(str));
}

export function prepareImportRecords(payload, idGenerator, nowIso = new Date().toISOString()) {
  if (
    !isPlainObject(payload) ||
    payload.version !== 1 ||
    !Array.isArray(payload.records) ||
    payload.records.length > 5000
  ) {
    throw new Error("請選擇本站匯出的 JSON 備份，最多 5000 筆");
  }
  const records = [];
  for (const item of payload.records) {
    const record = validateRecord(item);
    const history = item.eta_history === undefined ? [] : item.eta_history;
    if (!Array.isArray(history) || history.length > 1000) {
      throw new Error("延期歷程格式不正確");
    }
    const cleanHistory = [];
    for (const event of history) {
      if (
        !isPlainObject(event) ||
        typeof event.from !== "string" ||
        typeof event.to !== "string" ||
        typeof event.at !== "string"
      ) {
        throw new Error("延期歷程格式不正確");
      }
      if (event.from && !isValidIsoDate(event.from)) {
        throw new Error("延期歷程日期格式不正確");
      }
      if (event.to && !isValidIsoDate(event.to)) {
        throw new Error("延期歷程日期格式不正確");
      }
      if (!isValidIsoTimestamp(event.at)) {
        throw new Error("延期歷程時間格式不正確");
      }
      cleanHistory.push({
        field: typeof event.field === "string" ? event.field : "current_eta",
        from: event.from,
        to: event.to,
        at: event.at,
      });
    }
    if (Array.isArray(record.builds) && record.builds.length === 0) {
      delete record.builds;
    }
    record.id = idGenerator();
    record.revision = 1;
    record.created_at = isValidIsoTimestamp(item.created_at) ? item.created_at : nowIso;
    record.updated_at = isValidIsoTimestamp(item.updated_at) ? item.updated_at : nowIso;
    record.eta_history = cleanHistory;

    if (isPlainObject(item.source)) record.source = item.source;
    if (isPlainObject(item.source_cells)) record.source_cells = item.source_cells;
    if (isPlainObject(item.price_breakdown)) record.price_breakdown = item.price_breakdown;
    if (Array.isArray(item.import_warnings) && item.import_warnings.length <= 100) {
      record.import_warnings = item.import_warnings.filter((w) => typeof w === "string");
    }
    records.push(record);
  }
  return records;
}

// ============================================================================
// 同款鍵盤不同配色：產品聚合顯示 & 資料庫整理合併偵測（不影響鍵盤總數）
// ============================================================================
export function keyboardSectionKey(category = "") {
  return category === "借用鍵盤" ? "borrowed" : "regular";
}

export function normalizeModelName(name = "") {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function keyboardProductKey(record) {
  return `kb::${keyboardSectionKey(record?.category)}::${normalizeModelName(record?.name)}`;
}

export function colorwayLabel(record, index = 0, total = 1) {
  const color = String(record?.color || "").trim();
  if (color) return color;
  return total > 1 ? `配色 ${index + 1}` : "預設配色";
}

/**
 * 將已篩選排序的紀錄依「同款鍵盤（同分區 + 同正規化型號名）」聚合成單一產品卡；
 * 每把實體鍵盤仍維持獨立紀錄與獨立內膽，不影響鍵盤總數計算。
 */
export function groupVisibleRecords(visibleRecords = []) {
  const entries = [];
  const kbGroups = new Map();

  for (const record of visibleRecords) {
    if (categoryGroup(record.category) !== "keyboard" || !normalizeModelName(record.name)) {
      entries.push({
        type: "single",
        key: record.id || `rec-${entries.length}`,
        name: record.name || "",
        section: null,
        items: [record],
      });
      continue;
    }

    const key = keyboardProductKey(record);
    let group = kbGroups.get(key);
    if (!group) {
      group = {
        type: "single",
        key,
        name: record.name.trim(),
        section: keyboardSectionKey(record.category),
        items: [],
      };
      kbGroups.set(key, group);
      entries.push(group);
    }
    group.items.push(record);
    if (group.items.length > 1) {
      group.type = "keyboard_group";
    }
  }

  return entries;
}

const COLOR_FINISH_RE =
  /(?:陽極|阳极|重陽|重阳|電泳|电泳|噴塗|喷涂|噴粉|喷粉|霧面|雾面|亮面|拉絲|拉丝|原廠|原厂|氧化|塗層|涂层|雙色|双色|撞色|全黑|全白|純白|纯白|蒂芙尼|亞麻|亚麻|奶白|米白|香檳|香槟|酒紅|酒红|軍綠|军绿|墨綠|墨绿|深灰|淺灰|浅灰|暗灰|銀灰|银灰|太空灰|槍灰|枪灰|閃黑|闪黑|閃白|闪白|閃銀|闪银|碳纖|碳纤|透明|半透|黑透|磨砂|微弧|bzb|ano|anodized|e-?white|coat(?:ed|ing)?|raw|silver|black|white|red|blue|green|gr[ae]y|pink|purple|gold|brass|copper|bronze|navy|olive|beige|cream|champagne|burgundy|wine|teal|lilac|lavender|sand|mocha|coffee|titanium|graphite|charcoal|smoke|clear|poly|pc\b|黑色|白色|銀色|银色|灰色|紅色|红色|藍色|蓝色|綠色|绿色|粉色|紫色|黃色|黄色|金色|銅色|铜色|棕色|橘色|橙色|青色|[黑白銀灰紅藍綠粉紫黃銅橘橙]色?$)/i;

const TRAILING_COLOR_SUFFIX_RE =
  /[\s\-_/（(]*((?:原廠|原厂|bzb|陽極|阳极|重陽|重阳|電泳|电泳|噴塗|喷涂|噴粉|喷粉|霧面|雾面|亮面|拉絲|拉丝|微弧|全|純|纯|深|淺|浅|暗|閃|闪|黑|白|銀|银|灰|紅|红|藍|蓝|綠|绿|粉|紫|黃|黄|金|銅|铜|棕|橘|橙|青|米|奶|蒂芙尼|酒紅|酒红|軍綠|军绿|墨綠|墨绿|香檳|香槟|槍灰|枪灰|太空灰)+(?:色|底|款|版|塗層|涂层)?)[）)]*$/i;

function canonicalBaseKey(str) {
  return String(str || "")
    .trim()
    .toLowerCase()
    .replace(/[\s\-_]+/g, "");
}

function splitModelAndVariant(rawName) {
  const name = String(rawName || "").trim().replace(/\s+/g, " ");
  if (!name) return { base: "", variant: "" };

  // 1. 空白分隔（例如 "f188 原廠陽極黑"、"f188 bzb重陽黑"、"F1-88 陽極銀"）
  const parts = name.split(" ");
  if (parts.length >= 2) {
    for (let cut = parts.length - 1; cut >= 1; cut--) {
      const head = parts.slice(0, cut).join(" ").trim();
      const tail = parts.slice(cut).join(" ").trim();
      if (head.length >= 2 && COLOR_FINISH_RE.test(tail)) {
        return { base: head, variant: tail };
      }
    }
  }

  // 2. 無空白黏貼色彩／工藝後綴（例如 "豪皮管黑色"、"豪皮管陽極黑"）
  const suffixMatch = TRAILING_COLOR_SUFFIX_RE.exec(name);
  if (suffixMatch && suffixMatch.index >= 2) {
    const head = name.slice(0, suffixMatch.index).trim();
    const tail = suffixMatch[1].trim();
    if (head.length >= 2 && tail && COLOR_FINISH_RE.test(tail)) {
      return { base: head, variant: tail };
    }
  }

  return { base: name, variant: "" };
}

/**
 * 掃描所有鍵盤紀錄，自動偵測「疑似同款不同配色但型號名稱尚未統一」的候選合併組。
 * 僅回傳建議清單供使用者檢視、微調與確認，絕不自動修改資料。
 */
export function detectKeyboardMergeSuggestions(allRecords = []) {
  const suggestions = [];
  const bySection = { regular: [], borrowed: [] };

  for (const r of allRecords) {
    if (categoryGroup(r.category) !== "keyboard") continue;
    if (!String(r.name || "").trim()) continue;
    bySection[keyboardSectionKey(r.category)].push(r);
  }

  for (const section of ["regular", "borrowed"]) {
    const list = bySection[section];
    if (list.length < 2) continue;

    // 計算每筆紀錄的候選基礎型號與剝離出的配色片段
    const parsed = list.map((record) => {
      const rawName = record.name.trim().replace(/\s+/g, " ");
      const split = splitModelAndVariant(rawName);
      return {
        record,
        rawName,
        rawCanon: canonicalBaseKey(rawName),
        base: split.base,
        baseCanon: canonicalBaseKey(split.base),
        variant: split.variant,
      };
    });

    // 若某筆的完整名稱剛好是另一筆的基礎型號前綴（例如 "豪皮管" 與 "豪皮管黑色"），優先採用較短完整名稱作為基準
    const canonBuckets = new Map();
    for (const item of parsed) {
      const bucketKey = item.baseCanon || item.rawCanon;
      if (!bucketKey || bucketKey.length < 2) continue;
      if (!canonBuckets.has(bucketKey)) canonBuckets.set(bucketKey, []);
      canonBuckets.get(bucketKey).push(item);
    }

    for (const [canonKey, items] of canonBuckets.entries()) {
      if (items.length < 2) continue;

      // 若組內所有紀錄已經擁有完全相同的正規化名稱，代表早已歸在同一產品卡，不重複提醒
      const distinctNormalizedNames = new Set(items.map((it) => normalizeModelName(it.record.name)));
      if (distinctNormalizedNames.size <= 1) continue;

      // 挑選最乾淨的建議統一型號名稱（優先無變體後綴的原名，其次最常見的 base 寫法）
      const exactMatches = items.filter((it) => !it.variant);
      let suggestedName = exactMatches.length ? exactMatches[0].rawName : items[0].base;
      if (!exactMatches.length) {
        const freq = new Map();
        for (const it of items) {
          const candidate = it.base || it.rawName;
          freq.set(candidate, (freq.get(candidate) || 0) + 1);
        }
        let bestCount = -1;
        for (const [cand, count] of freq.entries()) {
          if (
            count > bestCount ||
            (count === bestCount && cand.includes("-") && !suggestedName.includes("-"))
          ) {
            bestCount = count;
            suggestedName = cand;
          }
        }
      }

      const members = items.map((it) => {
        const existingColor = String(it.record.color || "").trim();
        const extracted = it.variant.trim();
        let suggestedColor = existingColor;
        if (!suggestedColor && extracted) {
          suggestedColor = extracted;
        } else if (
          existingColor &&
          extracted &&
          extracted.length > existingColor.length &&
          extracted.toLowerCase().includes(existingColor.toLowerCase())
        ) {
          // 若原名稱後綴比 color 更完整（如「原廠陽極黑」包含「黑」），採用更完整描述
          suggestedColor = extracted;
        }
        return {
          record: it.record,
          currentName: it.rawName,
          currentColor: existingColor,
          extractedVariant: extracted,
          suggestedColor,
        };
      });

      suggestions.push({
        id: `${section}::${canonKey}`,
        section,
        suggestedName,
        members,
      });
    }
  }

  return suggestions;
}

// ============================================================================
// Google Store 硬體塗裝色票映射（純類別鍵值，零 inline style，符合嚴格 CSP）
// ============================================================================
const FINISH_MATCHERS = Object.freeze([
  { key: "obsidian", re: /(?:黑|曜石|墨|炭|碳纖|碳纤|深灰|暗灰|槍灰|枪灰|太空灰|black|obsidian|charcoal|graphite|smoke)/i },
  { key: "frost", re: /(?:紫|薰衣草|丁香|芋|冰霜|purple|violet|lavender|lilac|frost)/i },
  { key: "coral", re: /(?:紅|红|酒紅|酒红|珊瑚|橘|橙|粉|木槿|桃|玫瑰|red|coral|hibiscus|pink|rose|burgundy|wine|orange)/i },
  { key: "sage", re: /(?:綠|绿|開心果|开心果|軍綠|军绿|墨綠|墨绿|橄欖|橄榄|松|green|sage|pistachio|olive|forest)/i },
  { key: "teal", re: /(?:蒂芙尼|青|湖水|孔雀|藍綠|蓝绿|teal|cyan|mint|aqua|tiffany)/i },
  { key: "navy", re: /(?:藍|蓝|海軍|海军|鈷|钴|天藍|天蓝|湛藍|湛蓝|blue|navy|cobalt|slate|indigo)/i },
  { key: "champagne", re: /(?:金|銅|铜|香檳|香槟|黃|黄|琥珀|沙|卡其|棕|咖啡|摩卡|gold|brass|copper|bronze|champagne|sand|mocha|coffee|yellow|beige)/i },
  { key: "porcelain", re: /(?:白|米|奶|亞麻|亚麻|象牙|陶瓷|奶油|white|cream|ivory|porcelain|linen|e-?white)/i },
  { key: "silver", re: /(?:銀|银|灰|鈦|钛|鋁|铝|原色|拉絲|拉丝|透明|半透|clear|pc\b|poly|silver|gr[ae]y|titanium|raw)/i },
]);

/**
 * 依據鍵盤／外設的配色文字推斷最貼近的硬體外觀塗裝類別（對應 styles.css 的 .finish-* 色票）
 */
export function inferColorwayFinish(colorText = "", fallbackIndex = 0) {
  const text = String(colorText || "").trim();
  if (text) {
    for (const matcher of FINISH_MATCHERS) {
      if (matcher.re.test(text)) return matcher.key;
    }
  }
  const palette = ["frost", "obsidian", "silver", "sage", "coral", "navy", "champagne", "porcelain"];
  return palette[Math.abs(Number(fallbackIndex) || 0) % palette.length];
}


