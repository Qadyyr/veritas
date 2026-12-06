import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { getSessionUser, ANON_COOKIE } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface StoredReport {
  ai?: { finalScore?: number };
  plagiarism?: { similarityIndex?: number };
}

export interface HistoryItem {
  id: string;
  title: string;
  createdAt: string;
  wordCount: number;
  aiFinalScore: number;
  plagiarismIndex: number;
}

function toHistoryItem(scan: {
  id: string;
  title: string;
  createdAt: Date;
  wordCount: number;
  resultJson: string;
}): HistoryItem {
  let aiFinalScore = 0;
  let plagiarismIndex = 0;
  try {
    const parsed = JSON.parse(scan.resultJson) as StoredReport;
    aiFinalScore = typeof parsed.ai?.finalScore === "number" ? parsed.ai.finalScore : 0;
    plagiarismIndex =
      typeof parsed.plagiarism?.similarityIndex === "number" ? parsed.plagiarism.similarityIndex : 0;
  } catch {
    // Corrupt row — keep zeros.
  }
  return {
    id: scan.id,
    title: scan.title,
    createdAt: scan.createdAt.toISOString(),
    wordCount: scan.wordCount,
    aiFinalScore,
    plagiarismIndex,
  };
}

/** GET /api/history — 50 latest scans for the session user or the vs_anon cookie. */
export async function GET() {
  try {
    const session = await getSessionUser();

    if (session) {
      const scans = await db.scan.findMany({
        where: { userId: session.id },
        orderBy: { createdAt: "desc" },
        take: 50,
      });
      return NextResponse.json({ scans: scans.map(toHistoryItem) });
    }

    const c = await cookies();
    const anonId = c.get(ANON_COOKIE)?.value;
    if (!anonId) return NextResponse.json({ scans: [] });

    const scans = await db.scan.findMany({
      where: { anonId },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return NextResponse.json({ scans: scans.map(toHistoryItem) });
  } catch (e) {
    console.error("[history] error:", e);
    return NextResponse.json({ error: "Failed to load history." }, { status: 500 });
  }
}
