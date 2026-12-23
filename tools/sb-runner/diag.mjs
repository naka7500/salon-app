// 調査用：プログラムの Chrome で「ログイン画面を開くだけ」。ID・パスワードは入れない・送らない・何も書かない。
// 何が止まっているのか（どの通信が返ってこないのか・どんな番号で返ってくるのか）を diag_log.txt に書き出す。
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(process.env.LOCALAPPDATA || HERE, "sb-runner");
const OUT = path.join(HERE, "diag_log.txt");
fs.writeFileSync(OUT, "");
const t0 = Date.now();
const log = (...a) => { const line = `[+${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(6)}s] ` + a.join(" "); console.log(line); fs.appendFileSync(OUT, line + "\n"); };
const short = (u) => { try { const x = new URL(u); return x.host + x.pathname.slice(0, 60); } catch { return String(u).slice(0, 80); } };

async function probe(page, name, url) {
  log(`==== ${name} を開く：${short(url)}`);
  const pending = new Map(); const done = [];
  const onReq = (r) => pending.set(r, Date.now());
  const onFin = async (r) => { const s = pending.get(r); pending.delete(r); const res = await r.response().catch(() => null); done.push(`${res ? res.status() : "?"} ${r.resourceType()} ${short(r.url())} ${s ? Date.now() - s : "?"}ms`); };
  const onFail = (r) => { pending.delete(r); done.push(`失敗(${r.failure()?.errorText || "?"}) ${r.resourceType()} ${short(r.url())}`); };
  const onDialog = (d) => { log("ダイアログ：", d.type(), d.message().slice(0, 100)); d.dismiss().catch(() => {}); };
  page.on("request", onReq); page.on("requestfinished", onFin); page.on("requestfailed", onFail); page.on("dialog", onDialog);
  let result = "ok";
  try { const res = await page.goto(url, { waitUntil: "commit", timeout: 45_000 }); log("最初の返事：", res ? res.status() : "なし"); }
  catch (e) { result = "開けず：" + String(e.message).split("\n")[0]; }
  if (result === "ok") { try { await page.waitForLoadState("domcontentloaded", { timeout: 30_000 }); log("画面の骨組みの読み込み：完了"); } catch { log("画面の骨組みの読み込み：30秒で終わらず"); } }
  await new Promise(r => setTimeout(r, 8000));
  log("結果：", result);
  log("タイトル：", (await page.title().catch(() => "?")).slice(0, 50), "／状態：", await page.evaluate(() => document.readyState).catch(() => "?"));
  for (const d of done.slice(0, 40)) log("  通信", d);
  if (done.length > 40) log(`  …ほか ${done.length - 40} 件`);
  for (const [r, s] of [...pending].slice(0, 15)) log("  返事待ちのまま", r.resourceType(), short(r.url()), `${Date.now() - s}ms`);
  page.off("request", onReq); page.off("requestfinished", onFin); page.off("requestfailed", onFail); page.off("dialog", onDialog);
}

const ctx = await chromium.launchPersistentContext(path.join(DATA, "profile"), { channel: "chrome", headless: false, viewport: { width: 1366, height: 820 }, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
try {
  const page = ctx.pages()[0] || await ctx.newPage();
  log("Chrome：", ctx.browser()?.version() || "?", "／開いているタブ：", ctx.pages().length);
  await probe(page, "比較用（関係のないサイト）", "https://example.com/");
  await probe(page, "比較用（自社POS）", "https://salon-app-alpha-seven.vercel.app/r/laciel-hakozaki");
  await probe(page, "サロンボードのログイン画面（開くだけ）", "https://salonboard.com/login/");
  log("自動操作の目印（navigator.webdriver）：", String(await page.evaluate(() => navigator.webdriver).catch(() => "?")));
  await page.screenshot({ path: path.join(HERE, "diag_login.png") }).then(() => log("画面の写し：diag_login.png")).catch(e => log("画面の写しは取れず：", String(e.message).split("\n")[0]));
} finally { await ctx.close().catch(() => {}); }
log("==== 終わり");
