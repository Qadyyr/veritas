import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { SESSION_COOKIE, clearSessionCookie } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  try {
    const c = await cookies();
    const token = c.get(SESSION_COOKIE)?.value;
    if (token) {
      await db.session.deleteMany({ where: { token } }).catch(() => undefined);
    }
    await clearSessionCookie();
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[auth/logout] error:", e);
    return NextResponse.json({ error: "Logout failed." }, { status: 500 });
  }
}
