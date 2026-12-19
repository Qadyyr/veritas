import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import { getSessionUser, getUserKeysInfo } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type KeyType = "groq" | "search";

interface KeysBody {
  groqKey?: string;
  searchKey?: string;
  searchProvider?: string;
}

/** PUT /api/settings/keys — upsert (encrypt + store) the caller's API keys. */
export async function PUT(req: Request) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json(
        { error: "Sign in to save API keys." },
        { status: 401 }
      );
    }

    const body = (await req.json().catch(() => null)) as KeysBody | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    const warnings: string[] = [];
    const groqKey = typeof body.groqKey === "string" ? body.groqKey.trim() : undefined;
    const searchKey = typeof body.searchKey === "string" ? body.searchKey.trim() : undefined;
    const searchProvider =
      body.searchProvider === "serpapi" ? "serpapi" : body.searchProvider === "tavily" ? "tavily" : undefined;

    if (groqKey === "" || searchKey === "") {
      return NextResponse.json(
        { error: "API keys cannot be empty; use DELETE to remove a key." },
        { status: 400 }
      );
    }

    if (groqKey && !groqKey.startsWith("gsk_")) {
      warnings.push("Groq API keys usually start with 'gsk_'. Saved anyway — verify it works.");
    }
    if (searchKey && searchProvider === "tavily" && !searchKey.startsWith("tvly-")) {
      warnings.push("Tavily API keys usually start with 'tvly-'. Saved anyway — verify it works.");
    }

    if (groqKey) {
      const data = {
        encrypted: encryptSecret(groqKey),
        last4: groqKey.slice(-4),
        updatedAt: new Date(),
      };
      await db.apiKey.upsert({
        where: { userId_type: { userId: user.id, type: "groq" } },
        create: { userId: user.id, type: "groq" as KeyType, ...data },
        update: data,
      });
    }

    if (searchKey || (searchProvider && !searchKey)) {
      const existing = await db.apiKey.findUnique({
        where: { userId_type: { userId: user.id, type: "search" } },
      });
      const provider = searchProvider ?? (existing?.provider === "serpapi" ? "serpapi" : "tavily");
      if (existing) {
        await db.apiKey.update({
          where: { id: existing.id },
          data: {
            provider,
            updatedAt: new Date(),
            ...(searchKey
              ? { encrypted: encryptSecret(searchKey), last4: searchKey.slice(-4) }
              : {}),
          },
        });
      } else if (searchKey) {
        await db.apiKey.create({
          data: {
            userId: user.id,
            type: "search" as KeyType,
            provider,
            encrypted: encryptSecret(searchKey),
            last4: searchKey.slice(-4),
          },
        });
      }
    }

    const keys = await getUserKeysInfo(user.id);
    return NextResponse.json({ ok: true, keys, warnings });
  } catch (e) {
    console.error("[settings/keys] PUT error:", e);
    return NextResponse.json(
      { error: "Failed to save API keys." },
      { status: 500 }
    );
  }
}

/** DELETE /api/settings/keys — remove a stored key by type. */
export async function DELETE(req: Request) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "Sign in to manage API keys." }, { status: 401 });
    }

    const body = (await req.json().catch(() => null)) as { type?: string } | null;
    const type = body?.type;
    if (type !== "groq" && type !== "search") {
      return NextResponse.json(
        { error: "type must be 'groq' or 'search'." },
        { status: 400 }
      );
    }

    await db.apiKey.deleteMany({ where: { userId: user.id, type } });
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[settings/keys] DELETE error:", e);
    return NextResponse.json({ error: "Failed to delete API key." }, { status: 500 });
  }
}
