// サロンボード自動反映の受け口（職場PCのプログラム ⇔ サーバ）。合言葉は HPB取り込みと同じ「店舗ID.ランダム」（X-Inbound-Secret）。
//  GET  ：いま入れるもの・消すもの（担当のサロンボード名・日・時間だけ。お客様の情報は返さない）
//  POST ：結果の報告（つながっています／ログインが要る など）＋入れた・消した控え
// 「つながっています（status=ok）」が stale_minutes 以上来ないと、DB（0027）がその店のネット予約をメンテナンス中にする。
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Booking } from "@/lib/db/types";
import { HttpError, inboundConfigured, secretMatches } from "@/lib/inbound/server";
import { desiredBlocks, diffBlocks, type SbBlock, type SbStaffMap, type SbWritten } from "./plan";

let admin: SupabaseClient | null = null;
function db() {
  if (!admin) admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  return admin;
}
function must<T>(r: { data: T | null; error: { message: string } | null }): T { if (r.error) throw new Error(r.error.message); return r.data as T; }
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HM_RE = /^[0-2][0-9]:[0-5][0-9]$/, DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const SB_STATUSES = ["ok", "login_required", "captcha", "error"] as const;
export type SbStatus = typeof SB_STATUSES[number];

async function auth(secretHeader: string | null) {
  if (!inboundConfigured()) throw new HttpError(501, "not_configured");
  const secret = (secretHeader || "").trim(), storeId = secret.split(".")[0];
  if (!secret || !UUID_RE.test(storeId) || secret.length < 50 || secret.length > 200) throw new HttpError(401, "unauthorized");
  const st = await db().from("hpb_settings").select("secret_hash").eq("store_id", storeId).maybeSingle();
  if (st.error || !secretMatches(secret, (st.data as { secret_hash?: string | null } | null)?.secret_hash ?? null)) throw new HttpError(401, "unauthorized");
  const sy = await db().from("sb_sync").select("*").eq("store_id", storeId).maybeSingle();
  if (sy.error) throw new HttpError(503, "DB更新 0027 がまだ流れていません（0027_sb_sync.sql を流してください）");
  return { storeId, sync: sy.data as { enabled: boolean; stale_minutes: number; last_ok_at: string | null } | null };
}

/** いま入れるもの・消すもの */
export async function sbPlan(secretHeader: string | null) {
  const { storeId, sync } = await auth(secretHeader);
  if (!sync?.enabled) return { ok: true, enabled: false, toRemove: [], toWrite: [], skipped: [] };
  const now = new Date().toISOString();
  const bookings = must(await db().from("bookings").select("id, store_id, staff_id, start_at, end_at, status, channel, block_kind").eq("store_id", storeId).gt("end_at", now).in("status", ["booked", "arrived"]).neq("channel", "hpb").order("start_at").limit(2000)) as Booking[];
  const maps = must(await db().from("hpb_mappings").select("kind, staff_id, pattern, active").eq("store_id", storeId).eq("kind", "staff").order("sort_order")) as SbStaffMap[];
  const written = must(await db().from("sb_blocks").select("id, booking_id, sb_staff, date, start_hm, end_hm").eq("store_id", storeId).is("removed_at", null)) as SbWritten[];
  const d = desiredBlocks(bookings, maps, now);
  // 過ぎた日の控えは、サロンボード側を触らずに片づける（消しに行かない）
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  const past = written.filter(w => w.date < today);
  if (past.length) must(await db().from("sb_blocks").update({ removed_at: now }).in("id", past.map(w => w.id)));
  const r = diffBlocks(d.blocks, written.filter(w => w.date >= today));
  return { ok: true, enabled: true, stale_minutes: sync.stale_minutes, toRemove: r.toRemove, toWrite: r.toWrite, skipped: d.skipped };
}

export interface SbReport { status: SbStatus; error?: string | null; written?: SbBlock[]; removed?: string[] }
/** 結果の報告。status=ok のときだけ「つながっています」の時刻を進める */
export async function sbReport(secretHeader: string | null, body: unknown) {
  const { storeId, sync } = await auth(secretHeader);
  const b = (body || {}) as SbReport;
  if (!SB_STATUSES.includes(b.status)) throw new HttpError(400, "bad_status");
  const written = Array.isArray(b.written) ? b.written.slice(0, 200) : [], removed = Array.isArray(b.removed) ? b.removed.slice(0, 200) : [];
  for (const w of written) if (!UUID_RE.test(String(w?.booking_id)) || !DATE_RE.test(String(w?.date)) || !HM_RE.test(String(w?.start_hm)) || !HM_RE.test(String(w?.end_hm)) || !w?.sb_staff || String(w.sb_staff).length > 60) throw new HttpError(400, "bad_written");
  if (removed.some(id => !UUID_RE.test(String(id)))) throw new HttpError(400, "bad_removed");
  const now = new Date().toISOString();
  if (removed.length) must(await db().from("sb_blocks").update({ removed_at: now }).eq("store_id", storeId).in("id", removed));
  for (const w of written) {
    // 同じ予約の古い控えが残っていたら片づけてから入れる（1予約に生きている控えは1つ）
    must(await db().from("sb_blocks").update({ removed_at: now }).eq("store_id", storeId).eq("booking_id", w.booking_id).is("removed_at", null));
    must(await db().from("sb_blocks").insert({ store_id: storeId, booking_id: w.booking_id, sb_staff: String(w.sb_staff), date: w.date, start_hm: w.start_hm, end_hm: w.end_hm }));
  }
  if (sync) must(await db().from("sb_sync").update({ last_seen_at: now, last_status: b.status, last_error: String(b.error ?? "").slice(0, 300) || null,   // ok でも「入れられなかった予約がある」などの注意を残せる ...(b.status === "ok" ? { last_ok_at: now } : {}), updated_at: now }).eq("store_id", storeId));
  return { ok: true, enabled: !!sync?.enabled };
}
