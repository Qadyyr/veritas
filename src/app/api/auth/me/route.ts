import { NextResponse } from "next/server";
import { getSessionUser, getUserKeysInfo } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await getSessionUser();
    const keys = await getUserKeysInfo(user?.id ?? null);
    return NextResponse.json({ user, keys });
  } catch (e) {
    console.error("[auth/me] error:", e);
    return NextResponse.json({ error: "Failed to load session." }, { status: 500 });
  }
}
