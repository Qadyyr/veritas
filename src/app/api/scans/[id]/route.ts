import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { getSessionUser, ANON_COOKIE } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/scans/[id] — full stored VeritasReport for the owner (session or anon). */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const scan = await db.scan.findUnique({ where: { id } });
    if (!scan) {
      return NextResponse.json({ error: "Scan not found." }, { status: 404 });
    }

    // Authorize: session user owns it, or it belongs to this anonymous visitor.
    if (scan.userId) {
      const session = await getSessionUser();
      if (!session || session.id !== scan.userId) {
        return NextResponse.json({ error: "Scan not found." }, { status: 404 });
      }
    } else if (scan.anonId) {
      const c = await cookies();
      const anonId = c.get(ANON_COOKIE)?.value;
      if (!anonId || anonId !== scan.anonId) {
        return NextResponse.json({ error: "Scan not found." }, { status: 404 });
      }
    }

    let report: unknown;
    try {
      report = JSON.parse(scan.resultJson);
    } catch {
      return NextResponse.json({ error: "Stored scan is corrupted." }, { status: 500 });
    }

    return NextResponse.json(report);
  } catch (e) {
    console.error("[scans/[id]] error:", e);
    return NextResponse.json({ error: "Failed to load scan." }, { status: 500 });
  }
}
