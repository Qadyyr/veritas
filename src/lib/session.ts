import crypto from "crypto";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { decryptSecret, maskKey } from "@/lib/crypto";

export const SESSION_COOKIE = "vs_session";
export const ANON_COOKIE = "vs_anon";

// Secure cookies on production HTTPS hosts (e.g. Vercel); plain HTTP locally.
const COOKIE_SECURE = process.env.NODE_ENV === "production";

const SESSION_TTL_DAYS = 30;
const ANON_TTL_DAYS = 90;
const SESSION_MAX_AGE = SESSION_TTL_DAYS * 24 * 60 * 60; // seconds

export interface SessionUser {
  id: string;
  email: string;
  name: string | null;
}

/** Create a DB session row for a user; returns the raw token to store in a cookie. */
export async function createSession(userId: string): Promise<string> {
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
  await db.session.create({ data: { token, userId, expiresAt } });
  return token;
}

/**
 * Read the current session user from the `vs_session` cookie.
 * Expired sessions are treated as absent (and cleaned up lazily).
 */
export async function getSessionUser(): Promise<SessionUser | null> {
  try {
    const c = await cookies();
    const token = c.get(SESSION_COOKIE)?.value;
    if (!token) return null;

    const session = await db.session.findUnique({
      where: { token },
      include: { user: true },
    });
    if (!session) return null;
    if (session.expiresAt.getTime() <= Date.now()) {
      // Lazy cleanup of the stale session.
      await db.session.delete({ where: { id: session.id } }).catch(() => undefined);
      return null;
    }
    return { id: session.user.id, email: session.user.email, name: session.user.name };
  } catch (e) {
    console.error("[session] getSessionUser failed:", e);
    return null;
  }
}

/** Set the session cookie on the outgoing response. */
export async function setSessionCookie(token: string): Promise<void> {
  const c = await cookies();
  c.set({
    name: SESSION_COOKIE,
    value: token,
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE,
    secure: COOKIE_SECURE,
  });
}

/** Clear the session cookie. */
export async function clearSessionCookie(): Promise<void> {
  const c = await cookies();
  c.set({
    name: SESSION_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
    secure: COOKIE_SECURE,
  });
}

/**
 * Read the `vs_anon` cookie value, or generate a fresh uuid when absent.
 * The caller is responsible for setting the cookie on the response when
 * a new id was generated (compare against the existing cookie value).
 */
export async function getOrCreateAnonId(): Promise<string> {
  const { v4: uuidv4 } = await import("uuid");
  const c = await cookies();
  const existing = c.get(ANON_COOKIE)?.value;
  return existing ?? uuidv4();
}

/** Set (or refresh) the anonymous-tracking cookie. */
export async function setAnonCookie(anonId: string): Promise<void> {
  const c = await cookies();
  c.set({
    name: ANON_COOKIE,
    value: anonId,
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: ANON_TTL_DAYS * 24 * 60 * 60,
    secure: COOKIE_SECURE,
  });
}

/** Delete expired sessions for a user (called on login/register). */
export async function cleanupExpiredSessions(userId: string): Promise<void> {
  try {
    await db.session.deleteMany({
      where: { userId, expiresAt: { lte: new Date() } },
    });
  } catch (e) {
    console.error("[session] cleanupExpiredSessions failed:", e);
  }
}

/**
 * Helper for NextResponse cookie payloads (used where we build the response
 * manually instead of via `cookies().set`).
 */
export function sessionCookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    maxAge,
    secure: COOKIE_SECURE,
  };
}

/** Masked-shape keys info returned by /api/auth/me and /api/settings/keys. */
export interface KeysInfo {
  hasGroqKey: boolean;
  hasSearchKey: boolean;
  groqKeyMasked: string | null;
  searchKeyMasked: string | null;
  searchProvider: "tavily" | "serpapi" | null;
}

/** Build the masked BYOK keys info for a user (null userId -> empty info). */
export async function getUserKeysInfo(userId: string | null): Promise<KeysInfo> {
  const empty: KeysInfo = {
    hasGroqKey: false,
    hasSearchKey: false,
    groqKeyMasked: null,
    searchKeyMasked: null,
    searchProvider: null,
  };
  if (!userId) return empty;
  const rows = await db.apiKey.findMany({ where: { userId } });
  for (const row of rows) {
    try {
      const plain = decryptSecret(row.encrypted);
      if (row.type === "groq") {
        empty.hasGroqKey = true;
        empty.groqKeyMasked = maskKey(plain);
      } else if (row.type === "search") {
        empty.hasSearchKey = true;
        empty.searchKeyMasked = maskKey(plain);
        empty.searchProvider = row.provider === "serpapi" ? "serpapi" : "tavily";
      }
    } catch (e) {
      console.error(`[session] failed to decrypt key ${row.id} (${row.type}):`, e);
    }
  }
  return empty;
}
