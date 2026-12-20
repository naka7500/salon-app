import { describe, expect, it } from "vitest";
import { desiredBlocks, diffBlocks, type SbWritten } from "../plan";
import type { Booking } from "@/lib/db/types";

const NOW = "2027-01-08T03:00:00.000Z";   // 1/8 12:00 JST
const bk = (p: Partial<Booking>): Booking => ({ id: "b1", store_id: "s", staff_id: "st1", start_at: "2027-01-09T01:00:00.000Z", end_at: "2027-01-09T02:30:00.000Z", status: "booked", channel: "line", menu_ids: [], nominated: false, created_at: NOW, updated_at: NOW, ...p } as Booking);
const maps = [{ kind: "staff", staff_id: "st1", pattern: "ISHINISHI", active: true }, { kind: "menu", staff_id: null, pattern: "x", active: true }];

describe("サロンボードの枠ふさぎの計画", () => {
  it("LINEの予約 → 担当のサロンボード名・JSTの日付と時間でふさぐ", () => {
    expect(desiredBlocks([bk({})], maps, NOW).blocks).toEqual([{ booking_id: "b1", sb_staff: "ISHINISHI", date: "2027-01-09", start_hm: "10:00", end_hm: "11:30" }]);
  });
  it("開始は30分単位に切り下げ、終了は5分単位に切り上げ（広めにふさぐ）", () => {
    const r = desiredBlocks([bk({ start_at: "2027-01-09T01:15:00.000Z", end_at: "2027-01-09T02:22:00.000Z" })], maps, NOW).blocks[0];
    expect([r.start_hm, r.end_hm]).toEqual(["10:00", "11:25"]);
  });
  it("HPBから来た予約・キャンセル・終わった予約・ブロックは入れない", () => {
    const r = desiredBlocks([bk({ channel: "hpb" }), bk({ id: "b2", status: "cancelled" as Booking["status"] }), bk({ id: "b3", start_at: "2027-01-07T01:00:00.000Z", end_at: "2027-01-07T02:00:00.000Z" }), bk({ id: "b4", block_kind: "break" as Booking["block_kind"] })], maps, NOW);
    expect(r.blocks).toEqual([]); expect(r.skipped).toEqual([]);
  });
  it("担当なし・サロンボード名の無い担当は skipped（人に知らせる）", () => {
    const r = desiredBlocks([bk({ staff_id: null }), bk({ id: "b2", staff_id: "other" })], maps, NOW);
    expect(r.blocks).toEqual([]); expect(r.skipped.map(x => x.reason)).toEqual(["no_staff", "no_sb_staff_name"]);
  });
  it("差：新しい予約は入れる・キャンセルは消す・時間変更は消して入れ直す・同じなら何もしない", () => {
    const d = desiredBlocks([bk({}), bk({ id: "b2", start_at: "2027-01-09T04:00:00.000Z", end_at: "2027-01-09T05:00:00.000Z" }), bk({ id: "b5", start_at: "2027-01-10T01:00:00.000Z", end_at: "2027-01-10T02:00:00.000Z" })], maps, NOW).blocks;
    const w: SbWritten[] = [
      { id: "w1", booking_id: "b1", sb_staff: "ISHINISHI", date: "2027-01-09", start_hm: "10:00", end_hm: "11:30" },   // 同じ
      { id: "w2", booking_id: "b2", sb_staff: "ISHINISHI", date: "2027-01-09", start_hm: "12:00", end_hm: "13:00" },   // 時間が変わった
      { id: "w3", booking_id: "b3", sb_staff: "ISHINISHI", date: "2027-01-09", start_hm: "15:00", end_hm: "16:00" },   // キャンセルされた
    ];
    const r = diffBlocks(d, w);
    expect(r.toRemove.map(x => x.id)).toEqual(["w2", "w3"]);
    expect(r.toWrite.map(x => x.booking_id)).toEqual(["b2", "b5"]);
  });
});
