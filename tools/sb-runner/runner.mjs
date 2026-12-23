// サロンボード自動反映（職場PCで動かす）
//   自社POSの「入れる予定・消す予定」を受け取り、サロンボードの「予定」に反映して、結果をPOSに報告する。
//   ・10分ごとにサロンボードを操作する（操作が続くのでログインが切れにくい）
//   ・ログインが切れていたら、このPCに保存したID・パスワードで入り直す（setup.ps1 で保存。チャットやリポジトリには置かない）
//   ・画像認証などで入れないときは通さず、POSに「ログインが要る」と報告する（POS側が20分でネット予約をメンテナンス中にする）
//   ・「つながっています（ok）」を報告できるのは、ログインできて、店舗が合っていて、今回の反映が全部終わったときだけ
//   ・お客様の名前・電話は扱わない（POSから来るのは担当名・日・時間だけ）
// 使い方： node runner.mjs            …ずっと動かす
//          node runner.mjs --once     …1回だけ
//          node runner.mjs --once --dry …1回だけ・サロンボードには書かない（予定の内容をログに出すだけ）
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ARGS = new Set(process.argv.slice(2));
const cfgPath = path.join(HERE, "config.json");
if (!fs.existsSync(cfgPath)) { console.error("config.json がありません。config.example.json をコピーして config.json を作ってください。"); process.exit(1); }
const CFG = { title: "POS予約", intervalMinutes: 10, dryRun: true, headless: false, maxOpsPerCycle: 6, ...JSON.parse(fs.readFileSync(cfgPath, "utf8")) };
const DRY = ARGS.has("--dry") || CFG.dryRun === true;
const SB = "https://salonboard.com";
const DATA = path.join(process.env.LOCALAPPDATA || HERE, "sb-runner");
fs.mkdirSync(DATA, { recursive: true });
const LOG = path.join(DATA, "runner.log");

function log(...a) {
  const line = `[${new Date().toLocaleString("ja-JP")}] ` + a.join(" ");
  console.log(line);
  try { fs.appendFileSync(LOG, line + "\n"); if (fs.statSync(LOG).size > 2_000_000) fs.renameSync(LOG, LOG + ".old"); } catch { /* ログが書けなくても止めない */ }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const pause = (a = 1500, b = 3500) => sleep(a + Math.random() * (b - a));   // 急がない

/** このPC・このユーザーだけが読める保存場所（DPAPI）から読む。値はログに出さない */
function creds() {
  const f = path.join(DATA, "cred.json");
  if (!fs.existsSync(f)) throw new Error("cred.json がありません。setup.ps1 を実行してください。");
  const ps = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; $o = Get-Content -Raw -Encoding UTF8 '${f.replace(/'/g, "''")}' | ConvertFrom-Json; ` +
    `$r = @{}; foreach ($k in 'id','pw','secret') { $s = ConvertTo-SecureString $o.$k; $r[$k] = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)) }; $r | ConvertTo-Json -Compress`;
  const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", windowsHide: true });
  const c = JSON.parse(out);
  if (!c.id || !c.pw || !c.secret) throw new Error("cred.json の中身が足りません。setup.ps1 をやり直してください。");
  return c;
}

async function api(method, secret, body) {
  const r = await fetch(CFG.apiBase.replace(/\/$/, "") + "/api/sb/sync", {
    method, headers: { "x-inbound-secret": secret, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(`POS ${method} ${r.status} ${j.reason || ""}`);
  return j;
}

const ymd = (d) => d.replaceAll("-", "");
const hm = (s) => ({ h: s.slice(0, 2), m: s.slice(3, 5) });
const todayYmd = () => { const d = new Date(Date.now() + 9 * 3600_000); return d.toISOString().slice(0, 10).replaceAll("-", ""); };

class NeedLogin extends Error {}
class Captcha extends Error {}

async function isLoggedOut(page) {
  const t = await page.title();
  if (/ログイン：SALON BOARD/.test(t) || /\/login\/?/.test(page.url())) return true;
  if (/エラー/.test(t)) { const b = await page.locator("body").innerText().catch(() => ""); if (/ログイン/.test(b)) return true; }
  return false;
}

async function login(page, c) {
  log("ログインし直します");
  await page.goto(SB + "/login/", { waitUntil: "domcontentloaded" });
  await pause();
  const html = await page.content();
  if (/recaptcha|hcaptcha|turnstile|captcha/i.test(html)) throw new Captcha("ログイン画面に画像認証があります");
  await page.locator('#idPasswordInputForm input[name="userId"]').fill(c.id);
  await pause(600, 1400);
  await page.locator('#idPasswordInputForm input[name="password"]').fill(c.pw);
  await pause(600, 1400);
  // 押したあとの画面の切り替わりは click には待たせない（読み込みが長いと click が時間切れになるため）。自分で待って、着いた先を見る
  await page.locator("#idPasswordInputForm a.loginBtnSize, a.common-CNCcommon__primaryBtn.loginBtnSize").first().click({ noWaitAfter: true });
  await page.waitForURL(u => !/\/login\/?$/.test(new URL(u).pathname), { timeout: 45_000, waitUntil: "commit" }).catch(() => {});
  await page.waitForLoadState("domcontentloaded", { timeout: 30_000 }).catch(() => {});
  await pause(3000, 5000);
  // 着いた先（アドレスの道筋とタイトルだけ。お客様の情報やID・パスワードは出さない）
  const where = (() => { try { return new URL(page.url()).pathname; } catch { return "?"; } })();
  log("ログイン後の画面", where, "／", (await page.title().catch(() => "")).slice(0, 40));
  if (await isLoggedOut(page)) {
    const msg = (await page.locator('[class*="error" i], [class*="err" i], .mod_color_red').allInnerTexts().catch(() => [])).join(" ").replace(/\s+/g, " ").trim().slice(0, 120);
    if (msg) log("ログイン画面の表示", msg);
  }
  if (/recaptcha|hcaptcha|turnstile|captcha/i.test(await page.content())) throw new Captcha("ログイン後に画像認証が出ました");
  if (await isLoggedOut(page)) throw new NeedLogin("ログインできませんでした（ID・パスワードの変更や、追加の確認の可能性）");
  log("ログインできました");
}

/** スケジュール画面を開く（＝操作を続けてログインを保つ）。切れていたら入り直す。店舗が合っているかも確かめる */
async function openSchedule(page, c, dateYmd) {
  await page.goto(`${SB}/KLP/schedule/salonSchedule/?date=${dateYmd}`, { waitUntil: "domcontentloaded" });
  await pause();
  if (await isLoggedOut(page)) {
    await login(page, c);
    await page.goto(`${SB}/KLP/schedule/salonSchedule/?date=${dateYmd}`, { waitUntil: "domcontentloaded" });
    await pause();
    if (await isLoggedOut(page)) throw new NeedLogin("ログイン後もスケジュールが開けません");
  }
  const body = await page.locator("body").innerText();
  if (!body.includes(CFG.storeCode)) throw new Error(`店舗が違います（画面に ${CFG.storeCode} がありません）。別の店舗でログインしていないか確かめてください。`);
}

/** その担当・日・開始時刻に「自分が入れた予定」があるか。予定変更の画面を開いてタイトルで確かめる */
async function findOwn(page, b) {
  const staffId = CFG.staffMap[b.sb_staff];
  const { h, m } = hm(b.start_hm);
  await page.goto(`${SB}/KLP/set/scheduleChange/?date=${ymd(b.date)}&hour=${h}&minute=${m}&staffId=${staffId}`, { waitUntil: "domcontentloaded" });
  await pause();
  if (await isLoggedOut(page)) throw new NeedLogin("操作の途中でログインが切れました");
  if (!/予定変更/.test(await page.title())) return { exists: false };
  const title = await page.locator('input[name="schTitle"]').inputValue().catch(() => "");
  return { exists: true, own: title.startsWith(CFG.title), title };
}

async function removeBlock(page, b) {
  const f = await findOwn(page, b);
  if (!f.exists) { log("消す予定がサロンボードにありません（もう消えています）", b.date, b.start_hm); return true; }
  if (!f.own) throw new Error(`その時間の予定は自動反映が入れたものではありません（タイトル「${f.title}」）。消しません。`);
  page.once("dialog", d => d.accept());
  await Promise.all([page.waitForLoadState("domcontentloaded").catch(() => {}), page.getByText("削除する", { exact: true }).first().click()]);
  await pause(2500, 4000);
  const again = await findOwn(page, b);
  if (again.exists && again.own) throw new Error("削除したはずの予定がまだ残っています");
  return true;
}

async function writeBlock(page, b) {
  const staffId = CFG.staffMap[b.sb_staff];
  const s = hm(b.start_hm), e = hm(b.end_hm);
  const pre = await findOwn(page, b);
  if (pre.exists && pre.own) { log("もう入っています（二重に入れません）", b.date, b.start_hm); return true; }
  if (pre.exists) throw new Error(`その時間には別の予定が入っています（タイトル「${pre.title}」）。手で確かめてください。`);
  await page.goto(`${SB}/KLP/reserve/ext/extReserveRegist/?staffId=${staffId}&date=${ymd(b.date)}&rsvHour=${s.h}&rsvMinute=${s.m}`, { waitUntil: "domcontentloaded" });
  await pause();
  if (await isLoggedOut(page)) throw new NeedLogin("操作の途中でログインが切れました");
  await Promise.all([page.waitForLoadState("domcontentloaded").catch(() => {}), page.getByText("予定を登録する", { exact: true }).first().click()]);
  await pause();
  const form = page.locator("#jsiScheduleRegist");
  await form.waitFor({ timeout: 15_000 });
  const dateVal = await form.locator('input[name="date"]').inputValue();
  if (dateVal !== ymd(b.date)) throw new Error(`登録画面の日付が違います（${dateVal}）`);
  await form.locator('select[name="staffId"]').selectOption(staffId);
  await form.locator('select[name="rsvHour"]').selectOption(s.h);
  await form.locator('select[name="rsvMinute"]').selectOption(s.m);
  await form.locator('select[name="schEndHour"]').selectOption(e.h);
  await form.locator('select[name="schEndMinute"]').selectOption(e.m);
  await form.locator('input[name="schTitle"]').fill(CFG.title);
  await pause(800, 1600);
  page.once("dialog", d => d.accept());
  await Promise.all([page.waitForLoadState("domcontentloaded").catch(() => {}), page.getByText("登録する", { exact: true }).first().click()]);
  await pause(2500, 4000);
  const post = await findOwn(page, b);   // 書いたあと、読み直して確かめる
  if (!(post.exists && post.own)) throw new Error("登録したはずの予定が見つかりません（ほかの予約と重なっている可能性）");
  return true;
}

async function cycle(ctx) {
  const c = creds();
  const plan = await api("GET", c.secret);
  if (!plan.enabled && !DRY) { log("POS側で自動反映がオフです（何もしません）"); return; }
  const page = ctx.pages()[0] || await ctx.newPage();
  const written = [], removed = [], fails = [];
  let status = "ok", error = "";
  try {
    await openSchedule(page, c, todayYmd());
    const ops = [...plan.toRemove.map(b => ({ kind: "remove", b })), ...plan.toWrite.map(b => ({ kind: "write", b }))];
    log(`消す ${plan.toRemove.length} 件・入れる ${plan.toWrite.length} 件・入れられない予約 ${plan.skipped?.length || 0} 件${DRY ? "（DRY＝書きません）" : ""}`);
    for (const { kind, b } of ops.slice(0, CFG.maxOpsPerCycle)) {
      const tag = `${kind === "remove" ? "消す" : "入れる"} ${b.sb_staff} ${b.date} ${b.start_hm}-${b.end_hm}`;
      if (!CFG.staffMap[b.sb_staff]) { fails.push(`${tag}：担当のサロンボードIDが config.json にありません`); continue; }
      if (DRY) { log("DRY", tag); continue; }
      try {
        if (kind === "remove") { await removeBlock(page, b); removed.push(b.id); }
        else { await writeBlock(page, b); written.push({ booking_id: b.booking_id, sb_staff: b.sb_staff, date: b.date, start_hm: b.start_hm, end_hm: b.end_hm }); }
        log("OK", tag);
      } catch (e) {
        if (e instanceof NeedLogin || e instanceof Captcha) throw e;
        fails.push(`${tag}：${e.message}`); log("失敗", tag, e.message);
      }
      await pause(3000, 6000);
    }
    if (ops.length > CFG.maxOpsPerCycle) log(`残り ${ops.length - CFG.maxOpsPerCycle} 件は次の回に回します`);
    if (plan.skipped?.length) fails.push(`担当なし等で入れられない予約 ${plan.skipped.length} 件（手で閉じてください）`);
  } catch (e) {
    status = e instanceof Captcha ? "captcha" : e instanceof NeedLogin ? "login_required" : "error";
    error = e.message; log("中断", status, e.message);
  }
  if (DRY) { log("DRY のため、POSには報告しません"); return; }
  if (status === "ok" && fails.length) error = fails.join(" / ");
  await api("POST", c.secret, { status, error, written, removed });
  log("POSに報告", status, error ? `（${error.slice(0, 120)}）` : "");
}

async function main() {
  log(`起動 ${DRY ? "DRY（書きません）" : "本番"}・${CFG.intervalMinutes}分ごと・店舗 ${CFG.storeCode}`);
  const ctx = await chromium.launchPersistentContext(path.join(DATA, "profile"), {
    channel: "chrome", headless: CFG.headless === true, viewport: { width: 1366, height: 820 }, locale: "ja-JP", timezoneId: "Asia/Tokyo",
  });
  ctx.setDefaultTimeout(30_000);
  try {
    for (;;) {
      try { await cycle(ctx); } catch (e) { log("この回は失敗", e.message); }
      if (ARGS.has("--once")) break;
      await sleep((CFG.intervalMinutes * 60 + Math.random() * 90) * 1000);
    }
  } finally { await ctx.close().catch(() => {}); }
}
main().catch(e => { log("止まりました", e.message); process.exit(1); });
