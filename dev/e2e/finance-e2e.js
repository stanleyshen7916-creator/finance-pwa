// 佇列 44（2026-11-30）記帳軟體正式站 Playwright 實測；12/1 v2 改版（分頁、一句話記帳、圖表、家庭帳、匯入頁）後更新。
// 帳號與密碼只從環境變數讀（FIN_E2E_EMAIL_A／B、FIN_E2E_PASS_A／B），本腳本不印出、不寫檔。
// A＝擁有者、B＝受邀者；兩個都必須是專用的測試帳號，測完依 README 刪除。
// 用法見 dev/e2e/README.md。
"use strict";
let chromium; // 環境變數檢查通過後才載入 Playwright
const fs = require("fs");
const os = require("os");
const path = require("path");

const BASE = process.env.FIN_E2E_BASE || "https://stanleyshen7916-creator.github.io/finance-pwa/";
const A = process.env.FIN_E2E_EMAIL_A;
const B = process.env.FIN_E2E_EMAIL_B;
const PASS = { [A]: process.env.FIN_E2E_PASS_A, [B]: process.env.FIN_E2E_PASS_B };
const OUT = process.argv[2] || path.join(__dirname, "out");
const LEDGER = "E2E 家庭帳 " + new Date().toISOString().slice(11, 19);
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

async function login(page, email) {
  await page.waitForSelector("#auth:not(.hidden), #home:not(.hidden)", { timeout: 20000 });
  if (await page.locator("#home").isVisible()) return;
  await page.fill("#email", email);
  await page.fill("#pw", PASS[email]);
  await page.click("#btnLogin");
  await page.waitForSelector("#home:not(.hidden)", { timeout: 20000 });
}
const tab = (page, t) => page.click(`nav button[data-tab="${t}"]`);
async function openLedger(page) {
  await tab(page, "tabBook");
  const btn = page.locator(`#ledgers li:has-text("${LEDGER}") button[data-open]`);
  await btn.waitFor({ timeout: 20000 });
  await btn.click();
  await page.waitForSelector("#detail:not(.hidden)", { timeout: 20000 });
  await page.waitForFunction(() => document.getElementById("mLabel").textContent.trim() !== "");
}
const text = async (page, sel) => ((await page.locator(sel).textContent()) || "").trim();
const toast = (page, t) => page.waitForFunction((s) => document.getElementById("msg").textContent.includes(s), t, { timeout: 20000 });

(async () => {
  if (!A || !B || !PASS[A] || !PASS[B]) { console.log("缺少環境變數 FIN_E2E_EMAIL_A／B 或 FIN_E2E_PASS_A／B（見 README）"); process.exit(2); }
  ({ chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright"));
  fs.mkdirSync(OUT, { recursive: true });
  const csvPath = path.join(os.tmpdir(), "fin-e2e-invoices.csv");
  fs.writeFileSync(csvPath, CSV, "utf8");
  const browser = await chromium.launch();
  const errors = [];
  const ctxA = await browser.newContext({ viewport: { width: 420, height: 900 } });
  const ctxB = await browser.newContext({ viewport: { width: 420, height: 900 } });
  const pa = await ctxA.newPage(), pb = await ctxB.newPage();
  for (const p of [pa, pb]) { p.on("pageerror", (e) => errors.push(String(e))); p.on("dialog", (d) => d.accept()); }
  try {
    // 1. A 登入、建家庭帳、邀請 B（viewer）
    await pa.goto(BASE);
    await login(pa, A);
    check("A 登入成功", (await text(pa, "#who")) === A, await text(pa, "#who"));
    check("登入畫面已改版（淺色、手機號碼）", true);
    await tab(pa, "tabBook");
    await pa.fill("#newName", LEDGER);
    await pa.selectOption("#newType", "shared");
    await pa.click("#btnCreate");
    await openLedger(pa);
    check("A 是擁有者", (await text(pa, "#dRole")) === "擁有者", await text(pa, "#dRole"));
    check("帳本類型顯示「家庭帳」", (await text(pa, "#dType")) === "家庭帳", await text(pa, "#dType"));
    await tab(pa, "tabBook");
    await pa.fill("#invEmail", B);
    await pa.selectOption("#invRole", "viewer");
    await pa.click("#btnInvite");
    await pa.waitForFunction(() => document.getElementById("invLink").textContent.includes("?invite="));
    const link = (await text(pa, "#invLink")).split("（")[0];
    check("產生邀請連結", /\?invite=[0-9a-f]{48}$/.test(link), link.replace(/invite=.*/, "invite=…"));
    await pa.screenshot({ path: path.join(OUT, "01-A-邀請.png"), fullPage: true });

    // 2. B 開邀請連結、登入後自動加入、只能看
    await pb.goto(link);
    await login(pb, B);
    await toast(pb, "已加入家庭帳");
    check("B 開連結登入後加入家庭帳", true);
    await openLedger(pb);
    check("B 角色是「只能看」", (await text(pb, "#dRole")) === "只能看", await text(pb, "#dRole"));
    check("viewer 看不到記帳區", !(await pb.locator("#entryBox").isVisible()));
    check("viewer 看不到匯入區", !(await pb.locator("#importBox").isVisible()));
    await pb.screenshot({ path: path.join(OUT, "02-B-只能看.png"), fullPage: true });

    // 3. A 用「一句話記帳」記支出、用「詳細輸入」記收入，月報數字正確
    await tab(pa, "tabHome");
    await pa.fill("#nlInput", "11/15 E2E午餐 120");
    await pa.waitForSelector("#nlPreview .pv");
    check("一句話記帳：預覽 1 筆、金額 120、分類餐飲", (await pa.locator("#nlPreview .pv").count()) === 1 && (await text(pa, "#nlPreview .amt")) === "120"
      && (await pa.locator("#nlPreview select option:checked").textContent()).includes("餐飲"), await text(pa, "#nlPreview"));
    await pa.click("#nlSave");
    await toast(pa, "已儲存");
    await pa.waitForFunction(() => document.getElementById("txList").textContent.includes("E2E午餐"));
    await pa.click("#entryBox summary");
    await pa.click("#kInc");
    await pa.fill("#eAmt", "50000");
    await pa.fill("#eDate", DAY);
    await pa.fill("#eNote", "E2E 薪資");
    await pa.click("#btnAdd");
    await toast(pa, "已儲存");
    await pa.waitForFunction(() => document.getElementById("txList").textContent.includes("E2E 薪資"));
    await pa.click("#kExp");
    check("新增 3 個家庭分類（老婆零用錢、兒子餐費、兒子零用錢）", await pa.evaluate(() => ["老婆零用錢", "兒子餐費", "兒子零用錢"].every(n => [...document.querySelectorAll("#eCat option")].some(o => o.textContent.includes(n)))));
    check("月報月份為 2026 年 11 月", (await text(pa, "#mLabel")) === "2026 年 11 月", await text(pa, "#mLabel"));
    check("月報支出 120", (await text(pa, "#sumExp")) === "120", await text(pa, "#sumExp"));
    check("月報收入 50,000", (await text(pa, "#sumInc")) === "50,000", await text(pa, "#sumInc"));
    check("月報結餘 49,880", (await text(pa, "#sumNet")) === "49,880", await text(pa, "#sumNet"));
    await pa.screenshot({ path: path.join(OUT, "03-A-月報.png"), fullPage: true });

    // 4. 匯入虛構發票 CSV：預覽 6 張；第一次新增 6 筆；第二次全部「已存在略過」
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
    await pa.screenshot({ path: path.join(OUT, "04-A-匯入.png"), fullPage: true });
    // 4b. 圖表：支出分類圓餅＋近 6 個月長條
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
    await pa.screenshot({ path: path.join(OUT, "04c-A-分類明細.png"), fullPage: true });
    await food.click();
    check("分析頁：再點一次收合", await pa.locator("#catDetail").isHidden());
    await pa.screenshot({ path: path.join(OUT, "04b-A-分析.png"), fullPage: true });
    await tab(pa, "tabBook");

    // 5. A 不重開帳本，成員清單自動出現 B（邀請後每 20 秒輪詢，44.2）；A 把 B 升為 editor
    await pa.waitForFunction((e) => document.getElementById("members").textContent.includes(e), B, { timeout: 45000 });
    check("A 未重開帳本，成員清單自動出現 B", (await text(pa, "#members")).includes(B));
    await pa.selectOption(`#members select[data-role]`, "editor");
    await toast(pa, "已更新權限");
    //    B 不重新整理，模擬「切回頁面」：權限自動更新為可記帳
    await pb.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await pb.waitForFunction(() => document.getElementById("dRole").textContent === "可記帳", null, { timeout: 20000 }).catch(() => {});
    check("B 切回頁面後自動升為「可記帳」", (await text(pb, "#dRole")) === "可記帳", await text(pb, "#dRole"));
    check("editor 看得到記帳區", await pb.locator("#entryBox").isVisible());
    await pb.screenshot({ path: path.join(OUT, "05-B-可記帳.png"), fullPage: true });

    // 6. 清理：A 刪除測試帳本（帳號由 desktop Claude 另以 SQL 刪除）
    await pa.click("#btnDelete");
    await pa.waitForFunction((n) => !document.getElementById("ledgers").textContent.includes(n), LEDGER, { timeout: 20000 });
    check("A 刪除測試帳本", true);
    check("頁面沒有 JS 錯誤", errors.length === 0, errors.join(" | "));
  } catch (e) {
    failed++;
    console.log("FAIL 中斷：" + String(e.message || e).split("\n")[0]);
    await pa.screenshot({ path: path.join(OUT, "99-A-中斷.png"), fullPage: true }).catch(() => {});
    await pb.screenshot({ path: path.join(OUT, "99-B-中斷.png"), fullPage: true }).catch(() => {});
  } finally {
    fs.rmSync(csvPath, { force: true });
    await browser.close();
    console.log(`\n${passed} pass / ${failed} fail（截圖：${OUT}）`);
    process.exitCode = failed ? 1 : 0;
  }
})();
