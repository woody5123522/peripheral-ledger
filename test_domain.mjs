import assert from "node:assert/strict";
import {
  categoryGroup,
  matchesCategory,
  displayConfiguration,
  parseLegacyConfiguration,
  formatBuildForBilibili,
  formatBuildsText,
  dayDiff,
  eta,
  money,
  cardFacts,
  keyboardCosts,
  isValidIsoDate,
  isValidVideoUrl,
  isValidReferenceUrl,
  isValidDriveImageUrl,
  safeExternalUrl,
  validateRecord,
  buildSavedRecord,
  prepareImportRecords,
  keyboardProductKey,
  colorwayLabel,
  groupVisibleRecords,
  detectKeyboardMergeSuggestions,
  inferColorwayFinish,
} from "./domain.js";

// 1. Date / Status / Amount checks (matching original test_dates.cjs)
assert.equal(dayDiff("2026-11-02", "2026-11-01"), 1);
assert.equal(dayDiff("2028-03-01", "2028-02-28"), 2);
assert.equal(dayDiff("2026-11-02", "2026-11-02"), 0);
assert.equal(eta({ status: "preorder", current_eta: "2000-01-01", original_eta: "1999-12-01" }).late, true);
assert.equal(eta({ status: "preorder", current_eta: "2999-01-01" }).late, false);
assert.equal(eta({ status: "preorder" }).text, "尚未提供預計出貨日");
assert.equal(
  eta({ status: "shipped", shipped_date: "2026-11-02", original_eta: "2026-11-01" }).sub,
  "實際較原始預計晚 1 天"
);
assert.equal(eta({ status: "cancelled", current_eta: "2000-01-01" }).late, false);
assert.equal(money(null, "TWD"), "未填寫");
assert.equal(money(0, "UNK"), "幣別待確認 0");

// 2. Missing-field / zero-value checks
assert.equal(cardFacts({}).length, 0);
assert.equal(cardFacts({ price: null, paid: null, purchase_date: "" }).length, 0);
assert.equal(cardFacts({ price: 100, currency: "TWD" }).length, 1);
assert.equal(cardFacts({ paid: 0, currency: "TWD" })[0][1], "TWD 0");
assert.equal(
  cardFacts({ price: 100, paid: 100, currency: "TWD" }).find((f) => f[0] === "待付")[1],
  "TWD 0"
);
assert.equal(
  cardFacts({ price: 100, paid: null, currency: "TWD" }).some((f) => f[0] === "待付"),
  false
);

// 3. Whole keyboard cost breakdown / no-double-counting checks
const kaze = {
  category: "鍵盤套件",
  price: 23399.97,
  price_breakdown: {
    套件本體價格: 23400,
    PCB價格: 1300,
    軸體價格: 540,
    鍵帽價格: 5000,
    衛星軸價格: 380,
    個性鍵帽價格: 1300,
    額外配件價格: 4300,
  },
};
assert.equal(keyboardCosts(kaze).total, 36219.97);
assert.equal(kaze.price_breakdown["套件本體價格"], 23400);

const wraith = {
  category: "鍵盤套件",
  price: 12500,
  price_breakdown: {
    套件本體價格: 12500,
    PCB價格: 0,
    軸體價格: 1200,
    鍵帽價格: 2500,
    衛星軸價格: 380,
    個性鍵帽價格: 2700,
  },
};
assert.equal(keyboardCosts(wraith).total, 19280);
assert.equal(keyboardCosts(wraith).rows.find(([key]) => key === "PCB價格")[1], 0);
assert.equal(keyboardCosts({ category: "借用鍵盤", price_breakdown: { PCB價格: 100 } }), null);
assert.equal(keyboardCosts({ category: "滑鼠", price_breakdown: { PCB價格: 100 } }), null);
assert.equal(keyboardCosts({ category: "鍵盤套件" }), null);
assert.equal(keyboardCosts({ ...kaze, price: null }).total, 12820);
assert.equal(keyboardCosts({ ...kaze, price: null, price_breakdown: { 套件本體價格: 100 } }), null);

// 4. Category grouping & subcategory matching
assert.equal(categoryGroup("鍵盤套件"), "keyboard");
assert.equal(categoryGroup("借用鍵盤"), "keyboard");
assert.equal(categoryGroup("個性鍵帽庫存"), "keycap");
assert.equal(categoryGroup("軸體庫存"), "switch");
assert.equal(categoryGroup("滑鼠"), "mouse");
assert.equal(categoryGroup("滑鼠墊"), "mousepad");
assert.equal(categoryGroup("線材"), "other");
assert.equal(matchesCategory({ category: "借用鍵盤" }, "keyboard", "borrowed"), true);
assert.equal(matchesCategory({ category: "借用鍵盤" }, "keyboard", "regular"), false);
assert.equal(matchesCategory({ category: "個性鍵帽庫存" }, "keycap", "artisan"), true);
assert.equal(matchesCategory({ category: "鍵帽庫存" }, "keycap", "artisan"), false);

// 5. Borrowed keyboard D -> PCB, E -> 定位板 mapping
const borrowedCfg = displayConfiguration({
  category: "借用鍵盤",
  configuration: "C 欄（未命名）：銅配重\nD 欄（未命名）：熱插拔\nE 欄（未命名）：鋁定",
});
assert.equal(borrowedCfg, "配重：銅配重\nPCB：熱插拔\n定位板：鋁定");

// 6. Strict URL & Date validation (XSS / protocol whitelist)
assert.equal(isValidIsoDate("2026-02-28"), true);
assert.equal(isValidIsoDate("2026-02-30"), false);
assert.equal(isValidVideoUrl("https://www.bilibili.com/video/BV1xx411c7mD"), true);
assert.equal(isValidVideoUrl("https://b23.tv/abcdef"), true);
assert.equal(isValidVideoUrl("javascript:alert(1)"), false);
assert.equal(isValidVideoUrl("https://evil.example.com/video"), false);
assert.equal(isValidReferenceUrl("https://example.com/post?id=1"), true);
assert.equal(isValidReferenceUrl("http://example.com/post"), false);
assert.equal(isValidReferenceUrl("javascript:alert(1)"), false);
assert.equal(isValidDriveImageUrl("https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQr"), true);
assert.equal(isValidDriveImageUrl("https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQr/view"), true);
assert.equal(isValidDriveImageUrl("https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQr"), true);
assert.equal(isValidDriveImageUrl("https://evil.com/file/d/1AbCdEfGhIjKlMnOpQr/view"), false);
assert.equal(safeExternalUrl("javascript:alert(1)", "reference"), null);

// 7. Record validation, optimistic lock revision, eta_history, and import prep
const valid = validateRecord({
  name: "Neo80",
  category: "鍵盤套件",
  status: "preorder",
  currency: "TWD",
  price: 5500,
  paid: 1500,
  quantity: 1,
  original_eta: "2026-12-20",
  current_eta: "2026-12-20",
});
const created = buildSavedRecord(valid, null, "rec001", "2026-12-01T00:00:00.000Z");
created.source_cells = { A: "Neo80" };
created.price_breakdown = { 套件本體價格: 5500, PCB價格: 0 };
assert.equal(created.revision, 1);
assert.equal(created.eta_history.length, 0);

const updatedInput = validateRecord({ ...created, current_eta: "2027-01-15" });
const updated = buildSavedRecord(updatedInput, created, "rec001", "2026-12-05T00:00:00.000Z");
assert.equal(updated.revision, 2);
assert.equal(updated.eta_history.length, 1);
assert.equal(updated.eta_history[0].field, "current_eta");
assert.equal(updated.eta_history[0].from, "2026-12-20");
assert.equal(updated.eta_history[0].to, "2027-01-15");
assert.deepEqual(updated.source_cells, { A: "Neo80" });
assert.deepEqual(updated.price_breakdown, { 套件本體價格: 5500, PCB價格: 0 });

assert.throws(
  () => validateRecord({ name: "Bad", status: "owned", currency: "TWD", price: 100, paid: 200 }),
  /已付款不可大於總價/
);

let seq = 0;
const imported = prepareImportRecords(
  {
    version: 1,
    records: [
      {
        name: "Test Pad",
        category: "滑鼠墊",
        status: "owned",
        currency: "TWD",
        price: 990,
        paid: 990,
        revision: 7,
      },
    ],
  },
  () => `imp_${++seq}`,
  "2026-12-05T00:00:00.000Z"
);
assert.equal(imported.length, 1);
assert.equal(imported[0].id, "imp_1");
assert.equal(imported[0].revision, 1);
assert.equal(imported[0].image_url, "");

// 8. Multi-build parsing, Bilibili formatting, and per-build video validation
const legacyMulti = parseLegacyConfiguration({
  category: "借用鍵盤",
  name: "TGR Jane",
  video_url: "https://www.bilibili.com/video/BV1111111111",
  configuration:
    "套件：TGR Jane 銀\n鍵帽：GMK WoB\n軸體：HG黑\n定位板：PC定\nPCB：熱插拔\n\n套件：TGR Jane 銀\n鍵帽：GMK WoB\n軸體：HG黑\n定位板：鋁定\nPCB：焊接",
});
assert.equal(legacyMulti.length, 2);
assert.equal(legacyMulti[0].plate, "PC定");
assert.equal(legacyMulti[0].video_url, "https://www.bilibili.com/video/BV1111111111");
assert.equal(legacyMulti[1].plate, "鋁定");
assert.equal(legacyMulti[1].pcb, "焊接");
assert.equal(
  formatBuildForBilibili(legacyMulti[1]),
  "套件：TGR Jane 銀\n鍵帽：GMK WoB\n軸體：HG黑\n定位板：鋁定\nPCB：焊接"
);

const validatedMulti = validateRecord({
  name: "OF1-60",
  category: "鍵盤套件",
  status: "owned",
  currency: "TWD",
  builds: [
    {
      label: "內膽 1",
      kit: "OF1-60",
      keycap: "GMK Ishtar",
      switch: "HG 黑",
      plate: "鋁定",
      pcb: "焊接",
      video_url: "https://www.bilibili.com/video/BV1aaaa11111",
    },
    {
      label: "內膽 2",
      kit: "OF1-60",
      keycap: "DCS Red Alert",
      switch: "TTblue",
      plate: "PC 定",
      pcb: "熱插拔",
      video_url: "https://b23.tv/xyz123",
    },
  ],
});
assert.equal(validatedMulti.builds.length, 2);
assert.equal(validatedMulti.video_url, "https://www.bilibili.com/video/BV1aaaa11111");
assert.ok(validatedMulti.configuration.includes("內膽 1") && validatedMulti.configuration.includes("內膽 2"));
assert.ok(formatBuildsText(validatedMulti.builds).includes("DCS Red Alert"));

assert.throws(
  () =>
    validateRecord({
      name: "Bad Build Video",
      category: "鍵盤套件",
      status: "owned",
      currency: "TWD",
      builds: [{ kit: "Test", video_url: "javascript:alert(1)" }],
    }),
  /內膽影片連結/
);

// 9. Keyboard product grouping & smart same-model merge suggestions
const groupedSample = [
  { id: "k1", name: "F1-88", category: "鍵盤套件", color: "原廠陽極黑", status: "owned" },
  { id: "k2", name: "f1-88", category: "鍵盤套件", color: "bzb重陽黑", status: "owned" },
  { id: "s1", name: "MX2A 橘", category: "軸體", color: "", status: "owned" },
  { id: "b1", name: "豪皮管", category: "借用鍵盤", color: "陽極黑", status: "borrowed" },
  { id: "b2", name: "豪皮管", category: "借用鍵盤", color: "銀色", status: "borrowed" },
  { id: "k3", name: "豪皮管", category: "鍵盤套件", color: "紅", status: "owned" },
];
const grouped = groupVisibleRecords(groupedSample);
assert.equal(grouped.length, 4); // F1-88 (2), MX2A 橘 (1), 借用豪皮管 (2), 自有豪皮管 (1)
assert.equal(grouped[0].type, "keyboard_group");
assert.equal(grouped[0].items.length, 2);
assert.equal(grouped[1].type, "single");
assert.equal(grouped[2].type, "keyboard_group");
assert.equal(grouped[2].section, "borrowed");
assert.equal(grouped[2].items.length, 2);
assert.equal(grouped[3].type, "single"); // regular & borrowed stay cleanly separated
assert.notEqual(keyboardProductKey(groupedSample[3]), keyboardProductKey(groupedSample[5]));
assert.equal(colorwayLabel({ color: "" }, 1, 2), "配色 2");
assert.equal(colorwayLabel({ color: "陽極黑" }, 0, 2), "陽極黑");

const mergeInput = [
  { id: "m1", name: "豪皮管黑色", category: "借用鍵盤", color: "陽極黑" },
  { id: "m2", name: "豪皮管", category: "借用鍵盤", color: "" },
  { id: "m3", name: "f188 原廠陽極黑", category: "鍵盤套件", color: "" },
  { id: "m4", name: "f188 bzb重陽黑", category: "鍵盤套件", color: "" },
  { id: "m5", name: "Keycult No. 1", category: "鍵盤套件", color: "銀" },
  { id: "m6", name: "Keycult No. 2", category: "鍵盤套件", color: "黑" },
  { id: "m7", name: "Neo65", category: "鍵盤套件", color: "白" },
  { id: "m8", name: "Neo80", category: "鍵盤套件", color: "銀" },
  { id: "m9", name: "Already Merged", category: "鍵盤套件", color: "黑" },
  { id: "m10", name: "Already Merged", category: "鍵盤套件", color: "白" },
];
const mergeSuggestions = detectKeyboardMergeSuggestions(mergeInput);
assert.equal(mergeSuggestions.length, 2);

const f188Sug = mergeSuggestions.find((s) => s.suggestedName.toLowerCase() === "f188");
assert.ok(f188Sug, "Expected f188 merge suggestion");
assert.equal(f188Sug.members.length, 2);
assert.equal(f188Sug.members.find((m) => m.record.id === "m3").suggestedColor, "原廠陽極黑");
assert.equal(f188Sug.members.find((m) => m.record.id === "m4").suggestedColor, "bzb重陽黑");

const haoSug = mergeSuggestions.find((s) => s.suggestedName === "豪皮管");
assert.ok(haoSug, "Expected 豪皮管 merge suggestion");
assert.equal(haoSug.section, "borrowed");
assert.equal(haoSug.members.length, 2);
assert.equal(haoSug.members.find((m) => m.record.id === "m1").suggestedColor, "陽極黑");
assert.equal(haoSug.members.find((m) => m.record.id === "m2").suggestedColor, "");

// 10. Google Store hardware finish mapping
assert.equal(inferColorwayFinish("原廠陽極黑"), "obsidian");
assert.equal(inferColorwayFinish("bzb重陽黑"), "obsidian");
assert.equal(inferColorwayFinish("冰霜紫"), "frost");
assert.equal(inferColorwayFinish("重陽銀"), "silver");
assert.equal(inferColorwayFinish("電泳奶白"), "porcelain");
assert.equal(inferColorwayFinish("木槿桃紅"), "coral");
assert.equal(inferColorwayFinish("開心果綠"), "sage");
assert.equal(inferColorwayFinish("海軍藍"), "navy");
assert.equal(inferColorwayFinish("香檳金銅底"), "champagne");
assert.equal(inferColorwayFinish("", 0), "frost");
assert.equal(inferColorwayFinish("", 1), "obsidian");

console.log("All domain, validation, cost, URL, revision, import, multi-build, colorway grouping, and finish tests passed!");
