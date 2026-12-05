/**
 * ============================================================================
 * 藏鍵 Peripheral Ledger — Firebase 公開前端連線與單一擁有者設定 (firebase-config.js)
 * ============================================================================
 *
 * 【部署前請完成以下設定】
 * 1. 於 Firebase Console 建立獨立新專案（與 keypulse-hub 分離）並新增 Web App。
 * 2. 將 Web App 的公開設定填入下方 `firebaseConfig`（請勿填入 measurementId，停用 Analytics）。
 * 3. 於 Firebase Console → Authentication → Sign-in method 僅啟用「電子郵件／密碼」，
 *    手動於 Users 頁籤新增你唯一的個人帳號，複製其 User UID 填入下方 `OWNER_UID`
 *    以及 `firestore.rules` 中的 `OWNER_UID`，並將 `firestore.rules` 發佈到 Firestore。
 * 4. 強烈建議於 Google Cloud Console → API 和服務 → 憑證，對該 Web API Key 設定：
 *    - 應用程式限制（HTTP 參照網址）：僅允許 `https://woody5123522.github.io/*`
 *    - API 限制：僅勾選「Identity Toolkit API」、「Token Service API」、「Cloud Firestore API」
 *      （若啟用 App Check 另加勾選「Firebase App Check API」）
 */

export const firebaseConfig = {
  apiKey: "PASTE_YOUR_FIREBASE_API_KEY",
  authDomain: "PASTE_YOUR_PROJECT_ID.firebaseapp.com",
  projectId: "PASTE_YOUR_PROJECT_ID",
  storageBucket: "PASTE_YOUR_PROJECT_ID.firebasestorage.app",
  messagingSenderId: "PASTE_YOUR_MESSAGING_SENDER_ID",
  appId: "PASTE_YOUR_FIREBASE_APP_ID",
};

/**
 * 唯一允許存取本收藏庫的 Firebase Authentication User UID
 * - 前端會於登入成功與工作階段恢復時二次核對 `user.uid === OWNER_UID`，非本人立即強制登出。
 * - 真正授權邊界由 `firestore.rules` 在雲端強制執行，請務必同步填入相同的 UID 並發佈規則。
 */
export const OWNER_UID = "PASTE_YOUR_FIREBASE_USER_UID";

/**
 * （選用）Firebase App Check 防機器人設定
 * - 若有設定 reCAPTCHA Enterprise / v3 網站金鑰，請填入公開的 Site Key；留佔位符則不啟用。
 */
export const APP_CHECK_PROVIDER = "recaptcha_enterprise"; // "recaptcha_v3" | "recaptcha_enterprise"
export const RECAPTCHA_SITE_KEY = "PASTE_OPTIONAL_RECAPTCHA_SITE_KEY";

/**
 * 檢查是否已填入有效的 Firebase Web 設定值
 * @returns {boolean}
 */
export function isFirebaseConfigured() {
  const requiredFields = ["apiKey", "authDomain", "projectId", "appId"];
  return requiredFields.every((key) => {
    const val = firebaseConfig[key];
    return typeof val === "string" && val.trim().length > 0 && !val.includes("PASTE_");
  });
}

/**
 * 檢查是否已填入有效的單一擁有者 UID
 * @returns {boolean}
 */
export function isOwnerConfigured() {
  return (
    typeof OWNER_UID === "string" &&
    OWNER_UID.trim().length > 0 &&
    !OWNER_UID.includes("PASTE_")
  );
}

/**
 * 檢查是否已填入 reCAPTCHA Site Key 以啟用 Firebase App Check
 * @returns {boolean}
 */
export function isAppCheckConfigured() {
  return (
    typeof RECAPTCHA_SITE_KEY === "string" &&
    RECAPTCHA_SITE_KEY.trim().length > 0 &&
    !RECAPTCHA_SITE_KEY.includes("PASTE_")
  );
}
