// 佇列 44（2026-11-30）記帳軟體正式站 Playwright 實測；12/1 改成個人版（只有一本帳、沒有共享／邀請／持卡人）後重寫。
// 帳號與密碼只從環境變數讀（FIN_E2E_EMAIL、FIN_E2E_PASS），本腳本不印出、不寫檔。
// 測試帳號必須是專用的，且帳本要先由 SQL 建好（013 之後 App 不能新建帳本），見 README。
"use strict";
let chromium; // 環境變數檢查通過後才載入 Playwright
const fs = require("fs");
const os = require("os");
const path = require("path");

const BASE = process.env.FIN_E2E_BASE || "https://stanleyshen7916-creator.github.io/finance-pwa/";
const A = process.env.FIN_E2E_EMAIL;
const PASS = process.env.FIN_E2E_PASS;
const OUT = process.argv[2] || path.join(__dirname, "out");
const LEDGER = "E2E 測試帳";   // README 的 SQL 建立的帳本名稱
const DAY = "2026-11-15";

// 虛構發票（取自 dev/invoice-import.test.mjs）：6 張、合計 1,372 元
const CSV = "\ufeff" + [
  "載具自訂名稱,發票日期,發票號碼,發票金額,發票狀態,折讓,賣方統一編號,賣方名稱,賣方地址,買方統編,消費明細_數量,消費明細_單價,消費明細_金額,消費明細_品名",
  "手機條碼,20261101,AA00000001,60,開立已確認,否,00000001,測試統一超商股份有限公司某分公司,某市某醫院一樓,,2,30,60,測試茶飲",
  "手機條碼,20261101,AA00000001,-15,開立已確認,否,00000001,測試統一超商股份有限公司某分公司,某市某醫院一樓,,1,-15,-15,兩件折扣",
  "手機條碼,20261102,AA00000002,112,開立已確認,否,00000002,台灣中油股份有限公司某站,某地址,,3.41,32.7,112,95無鉛汽油",
  "手機條碼,20261102,AA00000002,-3,開立已確認,否,00000002,台灣中油股份有限公司某站,某地址,,3,-1,-3,汽油折抵額",
  "手機條碼,20261103,AA00000003,849,開立已確認,否,00000003,測試電子商務股份有限公司,某地址,,1,849,849,黑芝麻粉,買3送1,限時",
  "手機條碼,20261104,AA00000004,230,開立已確認,否,00000004, 測試鍋物企業社,某地址,,1,230,230,昆布鍋",
  "手機條碼,20261105,AA00000005,40,開立已確認,否,00000005,測試停車公司,某地址,,1,40,40,停車費",
  "手機條碼,20261106,AA00000006,99,開立已確認,否,00000006,無名小店,某地址,,1,99,99,雜貨",
  ""].join("\r\n");

let passed = 0, failed = 0;
const check = (name, ok, got) => {
  ok ? passed++ : failed++;
  console.log((ok ? "PASS " : "FAIL ") + name + (ok || got === undefined ? "" : "  實際：" + got));
};
const tab = (page, t) => page.click(`nav button[data-tab="${t}"]`);
const text = async (page, sel) => ((await page.locator(sel).textContent()) || "").trim();
const toast = (page, t) => page.waitForFunction((s) => document.getElementById("msg").textContent.includes(s), t, { timeout: 20000 });

(async () => {
  if (!A || !PASS) { console.log("缺少環境變數 FIN_E2E_EMAIL 或 FIN_E2E_PASS（見 README）"); process.exit(2); }
  ({ chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright"));
  fs.mkdirSync(OUT, { recursive: true });
  const csvPath = path.join(os.tmpdir(), "fin-e2e-invoices.csv");
  fs.writeFileSync(csvPath, CSV, "utf8");
  const browser = await chromium.launch();
  const errors = [];
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } });
  const pa = await ctx.newPage();
  pa.on("pageerror", (e) => errors.push(String(e))); pa.on("dialog", (d) => d.accept());
  try {
    // 1. 登入：個人版畫面（沒有註冊、邀請、切換帳本、建立帳本）
    await pa.goto(BASE);
    await pa.waitForSelector("#auth:not(.hidden)", { timeout: 20000 });
    check("登入頁標題是「我的記帳」", (await text(pa, "#auth h1")) === "我的記帳", await text(pa, "#auth h1"));
    check("登入頁沒有「註冊」按鈕", (await pa.locator("#btnSignup").count()) === 0);
    await pa.fill("#email", A);
    await pa.fill("#pw", PASS);
    await pa.click("#btnLogin");
    await pa.waitForSelector("#detail:not(.hidden)", { timeout: 20000 });
    await pa.waitForFunction(() => document.getElementById("mLabel").textContent.trim() !== "");
    check("登入成功並直接開啟唯一的帳本", (await text(pa, "#who")) === A, await text(pa, "#who"));
    check("沒有切換帳本、邀請、成員、建立帳本的元件", await pa.evaluate(() => ["ledgerPick", "inviteBox", "members", "btnCreate", "btnInvite", "btnDelete", "btnLeave", "holderSeg", "viewerNote"].every(id => !document.getElementById(id))));
    await tab(pa, "tabBook");
    check("「我的」分頁顯示帳本名稱", (await text(pa, "#dName")) === LEDGER, await text(pa, "#dName"));
    check("底部分頁是「我的」", (await text(pa, 'nav button[data-tab="tabBook"]')).includes("我的"));
    await pa.screenshot({ path: path.join(OUT, "01-我的.png"), fullPage: true });

    // 2. 用「一句話記帳」記支出、用「詳細輸入」記收入，月報數字正確
    await tab(pa, "tabHome");
    await pa.fill("#nlInput", "11/15 E2E午餐 120");
    await pa.waitForSelector("#nlPreview .pv");
    check("一句話記帳：預覽 1 筆、金額 120、分類餐飲", (await pa.locator("#nlPreview .pv").count()) === 1 && (await text(pa, "#nlPreview .amt")) === "120"
      && (await pa.locator("#nlPreview select option:checked").textContent()).includes("餐飲"), await text(pa, "#nlPreview"));
    await pa.click("#nlSave");
    await toast(pa, "已儲存");
    await pa.waitForFunction(() => document.getElementById("txList").textContent.includes("E2E午餐"));
    // v3：表單輸入改成底部視窗（分類格＋日期）
    await pa.click("#btnManual");
    await pa.waitForSelector("#editDlg[open]");
    check("預設分類含老婆零用錢、兒子餐費、兒子零用錢", await pa.evaluate(() => ["老婆零用錢", "兒子餐費", "兒子零用錢"].every(n => [...document.querySelectorAll("#edCats button")].some(o => o.textContent.includes(n)))));
    await pa.click("#edInc");
    await pa.fill("#edAmt", "50000");
    await pa.fill("#edDate", DAY); await pa.dispatchEvent("#edDate", "change");
    await pa.locator("#edCats button", { hasText: "薪資" }).click();
    await pa.fill("#edText", "E2E 薪資");
    await pa.click("#edSave");
    await toast(pa, "已記下");
    await pa.waitForFunction(() => document.getElementById("txList").textContent.includes("E2E 薪資"));
    // 修改：點剛記的午餐，金額 120 → 125 再改回 120（驗證修改流程，不影響後面的數字）
    await pa.locator('#recent li.tx', { hasText: "E2E午餐" }).click();
    await pa.waitForSelector("#editDlg[open]");
    await pa.fill("#edAmt", "125"); await pa.click("#edSave"); await toast(pa, "已修改");
    await pa.waitForFunction(() => document.getElementById("recent").textContent.includes("125"));
    await pa.locator('#recent li.tx', { hasText: "E2E午餐" }).click();
    await pa.waitForSelector("#editDlg[open]");
    check("修改視窗帶入改過的金額 125", (await pa.inputValue("#edAmt")) === "125", await pa.inputValue("#edAmt"));
    await pa.fill("#edAmt", "120"); await pa.click("#edSave"); await toast(pa, "已修改");
    await pa.waitForFunction(() => !document.getElementById("recent").textContent.includes("125"));
    check("月報月份為 2026 年 11 月", (await text(pa, "#mLabel")) === "2026 年 11 月", await text(pa, "#mLabel"));
    check("月報支出 120", (await text(pa, "#sumExp")) === "120", await text(pa, "#sumExp"));
    check("月報收入 50,000", (await text(pa, "#sumInc")) === "50,000", await text(pa, "#sumInc"));
    check("月報結餘 49,880", (await text(pa, "#sumNet")) === "49,880", await text(pa, "#sumNet"));
    await pa.screenshot({ path: path.join(OUT, "03-月報.png"), fullPage: true });

    // 3. 匯入虛構發票 CSV：預覽 6 張；第一次新增 6 筆；第二次全部「已存在略過」
    await tab(pa, "tabImport");
    await pa.click("#importBox summary");
    await pa.setInputFiles("#csvFile", csvPath);
    await pa.waitForFunction(() => document.getElementById("importInfo").textContent.includes("張發票"));
    check("發票預覽 6 張、合計 1,372 元", /共 6 張發票、合計 1,372 元/.test(await text(pa, "#importInfo")), await text(pa, "#importInfo"));
    await pa.click("#btnImport");
    await pa.waitForFunction(() => document.getElementById("importInfo").textContent.startsWith("完成"));
    check("第一次匯入新增 6 筆", /新增 6 筆、已存在略過 0 筆/.test(await text(pa, "#importInfo")), await text(pa, "#importInfo"));
    await pa.setInputFiles("#csvFile", csvPath);
    await pa.waitForFunction(() => document.getElementById("importInfo").textContent.includes("張發票"));
    await pa.click("#btnImport");
    await pa.waitForFunction(() => document.getElementById("importInfo").textContent.startsWith("完成"));
    check("第二次匯入全部已存在略過", /新增 0 筆、已存在略過 6 筆/.test(await text(pa, "#importInfo")), await text(pa, "#importInfo"));
    await pa.waitForFunction(() => document.getElementById("sumExp").textContent.trim() === "1,492", null, { timeout: 20000 }).catch(() => {});
    check("匯入後支出 1,492（120＋1,372）", (await text(pa, "#sumExp")) === "1,492", await text(pa, "#sumExp"));
    await pa.waitForFunction(() => document.getElementById("importRuns").textContent.includes("手動匯入電子發票"), null, { timeout: 20000 }).catch(() => {});
    check("匯入頁出現匯入紀錄", (await text(pa, "#importRuns")).includes("手動匯入電子發票"), await text(pa, "#importRuns"));
    await pa.screenshot({ path: path.join(OUT, "04-匯入.png"), fullPage: true });
    // 4. 圖表：支出分類圓餅＋近 6 個月長條
    await tab(pa, "tabChart");
    await pa.waitForFunction(() => document.querySelectorAll("#trend svg text").length === 6, null, { timeout: 20000 }).catch(() => {});
    check("分析頁：近 6 個月長條 6 個月份", (await pa.locator("#trend svg text").count()) === 6);
    check("分析頁：圓餅中央支出 1,492", (await text(pa, "#donut")).includes("1,492"), await text(pa, "#donut"));
    // 12/1 Stanley 要求：圖例加金額、拿掉「分類明細」卡片、點分類展開該分類每一筆
    const food = pa.locator('#legend li:has-text("餐飲")');
    check("分析頁：圖例「餐飲」顯示金額 395", ((await food.locator(".lamt").textContent()) || "").trim() === "395", await food.textContent());
    check("分析頁：已移除「分類明細」卡片", (await pa.locator("#report").count()) === 0);
    await food.click();
    await pa.waitForSelector("#catDetail:not(.hidden)", { timeout: 10000 });
    check("分析頁：點「餐飲」展開 3 筆明細", (await pa.locator("#catDetail li.tx").count()) === 3, await text(pa, "#catDetail"));
    await pa.screenshot({ path: path.join(OUT, "04c-分類明細.png"), fullPage: true });
    await food.click();
    check("分析頁：再點一次收合", await pa.locator("#catDetail").isHidden());
    await pa.screenshot({ path: path.join(OUT, "04b-分析.png"), fullPage: true });

    // 5. 信用卡改依銀行統計、上傳區沒有持卡人選擇
    check("分析頁：信用卡卡片改成「依銀行」", (await text(pa, "#tabChart")).includes("信用卡（依銀行）"));
    await tab(pa, "tabImport");
    check("上傳區沒有持卡人選擇", (await pa.locator("#uploadBox .seg").count()) === 0);
    check("頁面沒有 JS 錯誤", errors.length === 0, errors.join(" | "));
  } catch (e) {
    failed++;
    console.log("FAIL 中斷：" + String(e.message || e).split("\n")[0]);
    await pa.screenshot({ path: path.join(OUT, "99-中斷.png"), fullPage: true }).catch(() => {});
  } finally {
    fs.rmSync(csvPath, { force: true });
    await browser.close();
    console.log(`\n${passed} pass / ${failed} fail（截圖：${OUT}）`);
    process.exitCode = failed ? 1 : 0;
  }
})();
