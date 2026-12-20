// サロンボード自動反映の受け口（職場PCのプログラムから）。ヘッダー X-Inbound-Secret：設定＞HPB連携の合言葉（店舗ごと）。
import { HttpError } from "@/lib/inbound/server";
import { sbPlan, sbReport } from "@/lib/sb/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(e: unknown) {
  if (e instanceof HttpError) return Response.json({ ok: false, reason: e.message }, { status: e.status });
  console.error("sb/sync", String((e as Error)?.message || e).slice(0, 200));
  return Response.json({ ok: false, reason: "server_error" }, { status: 500 });
}
export async function GET(request: Request) {
  try { return Response.json(await sbPlan(request.headers.get("x-inbound-secret"))); } catch (e) { return fail(e); }
}
export async function POST(request: Request) {
  if (Number(request.headers.get("content-length") || 0) > 100_000) return Response.json({ ok: false, reason: "too_large" }, { status: 413 });
  let body: unknown;
  try { body = await request.json(); } catch { return Response.json({ ok: false, reason: "bad_json" }, { status: 400 }); }
  try { return Response.json(await sbReport(request.headers.get("x-inbound-secret"), body)); } catch (e) { return fail(e); }
}
