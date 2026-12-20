// サロンボード（HPB）への枠ふさぎの計画。台帳の予約 → サロンボードに入れておくべき「予定」→ いま入っている控えとの差。
// 方針：HPBから取り込んだ予約（channel='hpb'）は書き戻さない（往復させない）。お客様の名前・電話は外に出さない（担当・日・時間だけ）。
import type { Booking } from "@/lib/db/types";

export interface SbBlock { booking_id: string; sb_staff: string; date: string; start_hm: string; end_hm: string }
export interface SbWritten extends SbBlock { id: string }
export interface SbStaffMap { staff_id?: string | null; pattern: string; kind: string; active: boolean }

const pad = (n: number) => String(n).padStart(2, "0");
/** JST の日付と時刻（分） */
function jst(iso: string) { const d = new Date(new Date(iso).getTime() + 9 * 3600_000); return { date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, min: d.getUTCHours() * 60 + d.getUTCMinutes() }; }
const hm = (min: number) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;

/**
 * サロンボードに入れておくべき予定。
 * ・これからの予約（終わっていない）・status=booked・arrived・担当あり・HPB以外の経路・ブロックでない
 * ・サロンボードの予定は開始が30分単位・終了が5分単位 → 開始は切り下げ、終了は切り上げ（広めにふさぐ）
 * ・担当にサロンボードの名前（HPB対応表のスタッフ）が無い予約は入れられない → skipped に返す
 */
export function desiredBlocks(bookings: Booking[], maps: SbStaffMap[], nowIso: string): { blocks: SbBlock[]; skipped: { booking_id: string; reason: string }[] } {
  const name = new Map<string, string>();
  for (const m of maps) if (m.kind === "staff" && m.active && m.staff_id && !name.has(m.staff_id)) name.set(m.staff_id, m.pattern);
  const blocks: SbBlock[] = [], skipped: { booking_id: string; reason: string }[] = [];
  for (const b of bookings) {
    if ((b.status !== "booked" && b.status !== "arrived") || b.channel === "hpb" || b.block_kind || b.end_at <= nowIso) continue;
    if (!b.staff_id) { skipped.push({ booking_id: b.id, reason: "no_staff" }); continue; }
    const sb = name.get(b.staff_id);
    if (!sb) { skipped.push({ booking_id: b.id, reason: "no_sb_staff_name" }); continue; }
    const s = jst(b.start_at), e = jst(b.end_at);
    if (s.date !== e.date) { skipped.push({ booking_id: b.id, reason: "over_midnight" }); continue; }
    const st = Math.floor(s.min / 30) * 30, en = Math.min(24 * 60 - 5, Math.ceil(e.min / 5) * 5);
    if (en <= st) { skipped.push({ booking_id: b.id, reason: "bad_time" }); continue; }
    blocks.push({ booking_id: b.id, sb_staff: sb, date: s.date, start_hm: hm(st), end_hm: hm(en) });
  }
  return { blocks, skipped };
}

const same = (a: SbBlock, b: SbBlock) => a.sb_staff === b.sb_staff && a.date === b.date && a.start_hm === b.start_hm && a.end_hm === b.end_hm;
/** 入れるもの・消すもの。時間や担当が変わった予約は「消す→入れる」。消すのを先に実行すること */
export function diffBlocks(desired: SbBlock[], written: SbWritten[]): { toRemove: SbWritten[]; toWrite: SbBlock[] } {
  const want = new Map(desired.map(d => [d.booking_id, d]));
  const toRemove = written.filter(w => { const d = want.get(w.booking_id); return !d || !same(d, w); });
  const keep = new Set(written.filter(w => !toRemove.includes(w)).map(w => w.booking_id));
  return { toRemove, toWrite: desired.filter(d => !keep.has(d.booking_id)) };
}
