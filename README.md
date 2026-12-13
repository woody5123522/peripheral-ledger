# 藏鍵 · Peripheral Ledger

私人專屬客製化鍵盤與外設收藏紀錄系統，採用 **GitHub Pages 純靜態原生 ES Module + Firebase Web SDK v10.12.2 CDN（免打包）+ Cloud Firestore** 架構，介面依 **Apple Human Interface Guidelines（HIG）** 建置（自動跟隨系統淺／深色外觀、Liquid Glass 浮動導覽層 × 實色內容層、寬螢幕 Split Sidebar 與窄螢幕懸浮 Tab Bar）。

## 架構與安全設計

- **單一擁有者鎖定（Zero Public Access）**：
  - 僅提供 Email + 密碼登入，前端完全移除註冊與第三方登入入口。
  - 強制使用 `browserSessionPersistence`（關閉分頁即登出，不在 `localStorage` 保留長期登入憑證）。
  - 前端登入與工作階段恢復皆雙重核對 `user.uid === OWNER_UID`，非本人立即 `signOut` 並清除記憶體狀態。
  - `firestore.rules` 鎖定僅允許唯一 `OWNER_UID` 讀寫 `peripheral_records` 集合，驗證所有欄位白名單、長度、日期、金額與 `revision` 樂觀鎖遞增，結尾預設拒絕所有其他路徑。
- **隱私與瀏覽器安全防護**：
  - 全站加入 `noindex, nofollow, noarchive, nosnippet` 與 `robots.txt`（`Disallow: /`）。
  - 嚴格 `Content-Security-Policy`（`script-src` 禁止 `'unsafe-inline'` 與 `'unsafe-eval'`）。
  - 零 `innerHTML`、零外部 Google Fonts CDN、零追蹤 Cookie、零分析服務。
  - 所有外部連結（B 站影片、Google 硬碟相簿、其他參考連結）皆經協定與網域白名單驗證並以 `rel="noopener noreferrer"` 另開分頁，不自動抓取或預覽第三方檔案。
- **完整保留原系統功能與顯示規則**：
  - 分類導覽：全部、鍵盤（鍵盤／借用鍵盤）、鍵帽（鍵帽／個性）、軸體、滑鼠、滑鼠墊、其他（無資料時自動隱藏）。
  - 借用鍵盤卡片精簡顯示（D 欄顯示為 PCB、E 欄顯示為定位板、完整展開配置、隱藏購買資訊與倒數）。
  - 自有鍵盤卡片最下方顯示「整把鍵盤花費」與「已填項目合計」（套件本體以最新可編輯 `price` 為準，不重複加總）。
  - 台北時區（`Asia/Taipei`）日曆日出貨倒數、`revision` 交易樂觀鎖、`eta_history` 修改歷程、JSON 備份匯出與一鍵批次匯入。

---

## 上線部署步驟（獨立新 Firebase 專案 + GitHub Pages）

### 1. 建立獨立新 Firebase 專案

1. 前往 [Firebase Console](https://console.firebase.google.com/) 建立新的獨立專案（建議關閉 Google Analytics）。
2. 新增一個 **Web App**，複製公開的 `firebaseConfig` 物件（不要包含 `measurementId`）。
3. 啟用 **Authentication**：
   - 於 `Sign-in method` **僅啟用「電子郵件／密碼」**（勿開啟其他提供者）。
   - 於 `Users` 手動新增你唯一的個人帳號（Email + 強密碼），複製該使用者的 **User UID**。
   - 建議於 `Authentication → Settings → User actions` 取消勾選「Enable create (sign-up)」以從後端直接關閉自助註冊。
4. 啟用 **Cloud Firestore**（建議區域選擇 `asia-east1` 台灣）。

### 2. 填入設定與發佈安全規則

1. 編輯 `firebase-config.js`：
   - 填入你的 `firebaseConfig` 與 `OWNER_UID`。
2. 編輯 `firestore.rules`：
   - 將 `PASTE_YOUR_FIREBASE_USER_UID` 替換為你的唯一 User UID。
   - 將完整內容貼入 Firebase Console → Firestore Database → **Rules** 並點擊 **發佈（Publish）**。
3. 推送修改至 `main` 分支，並於 GitHub 倉庫 **Settings → Pages** 啟用 `Deploy from a branch`（`main` / `/ (root)`）。

### 3. Google Cloud Console 金鑰與費用鎖定（強烈建議）

1. 前往 Google Cloud Console → **API 和服務 → 憑證**，點選該專案的 Browser Web API Key：
   - **應用程式限制**：選擇「網站（HTTP 參照網址）」，僅允許 `https://woody5123522.github.io/*`。
   - **API 限制**：僅勾選 `Identity Toolkit API`、`Token Service API`、`Cloud Firestore API`（若有啟用 App Check 另勾選 `Firebase App Check API`）。
2. 於 Google Cloud Console → **帳單 → 預算和快訊** 設定低額度預算警報，防止異常流量消耗額度。
3. （選用）若需更強防爬蟲／刷額度保護，可於 Firebase Console 啟用 **App Check**（reCAPTCHA Enterprise / v3）並將 Site Key 填入 `firebase-config.js` 的 `RECAPTCHA_SITE_KEY`。

### 4. 匯入既有收藏資料

1. 開啟你的 GitHub Pages 網址並使用個人 Email 與密碼登入。
2. 點擊頁首 **「匯入 JSON」**，選擇倉庫外另外保存的純淨遷移 JSON 檔案（已移除舊本機密碼與 salt），確認後即自動批次寫入 Cloud Firestore。

---

## 本機驗證測試

```bash
node test_domain.mjs
```
