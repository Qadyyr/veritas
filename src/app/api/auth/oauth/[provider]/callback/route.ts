// GET /api/auth/oauth/[provider]/callback — validate state, exchange the code,
// normalize the IdP profile, then sign the visitor in (or auto-register):
//   1. existing OAuthAccount link  -> that user
//   2. verified email matches an existing account -> link and sign in
//   3. otherwise -> create the account (OAuth-only, no password)
// Ends by creating our own DB session and redirecting to "/".

import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import {
  getProvider,
  isOAuthProviderId,
  isProviderConfigured,
  safeEqual,
  type OAuthProfile,
} from "@/lib/oauth";
import {
  cleanupExpiredSessions,
  createSession,
  setSessionCookie,
} from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OAUTH_STATE_COOKIE = "vs_oauth_state";
const OAUTH_VERIFIER_COOKIE = "vs_oauth_verifier";

function fail(origin: string, message: string): NextResponse {
  const res = NextResponse.redirect(
    new URL(`/?auth_error=${encodeURIComponent(message)}`, origin),
  );
  res.cookies.set(OAUTH_STATE_COOKIE, "", { path: "/", maxAge: 0 });
  res.cookies.set(OAUTH_VERIFIER_COOKIE, "", { path: "/", maxAge: 0 });
  return res;
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ provider: string }> },
) {
  const { provider } = await params;
  const origin = new URL(req.url).origin;

  try {
    if (!isOAuthProviderId(provider)) {
      return fail(origin, "Unknown sign-in provider");
    }
    if (!isProviderConfigured(provider)) {
      return fail(origin, `Sign-in with ${provider} is not configured`);
    }

    const url = new URL(req.url);
    const code = url.searchParams.get("code") ?? "";
    const state = url.searchParams.get("state") ?? "";
    const providerError = url.searchParams.get("error");
    if (providerError) {
      return fail(origin, `The provider rejected the sign-in (${providerError})`);
    }
    if (!code) {
      return fail(origin, "Missing authorization code");
    }

    const cookiesHdr = await cookies();
    const expectedState = cookiesHdr.get(OAUTH_STATE_COOKIE)?.value ?? "";
    const codeVerifier = cookiesHdr.get(OAUTH_VERIFIER_COOKIE)?.value ?? "";
    if (!expectedState || !codeVerifier || !safeEqual(state, expectedState)) {
      return fail(origin, "Sign-in could not be verified — please try again");
    }

    const cfg = getProvider(provider);
    const redirectUri = `${origin}/api/auth/oauth/${provider}/callback`;
    const accessToken = await cfg.exchangeCode(code, redirectUri, codeVerifier);
    const profile: OAuthProfile = await cfg.fetchProfile(accessToken);

    if (!profile.email) {
      return fail(
        origin,
        `Your ${cfg.label} account did not share a verified email — required to sign in`,
      );
    }

    const email = profile.email.toLowerCase();

    // 1. Existing OAuth link wins.
    let user = await db.user.findFirst({
      where: { oauthAccounts: { some: { provider, providerAccountId: profile.sub } } },
    });

    if (!user) {
      // 2. Link by verified email when the account already exists.
      const byEmail = await db.user.findUnique({ where: { email } });
      if (byEmail) {
        user = byEmail;
      } else {
        // 3. Auto-register an OAuth-only account.
        user = await db.user.create({
          data: { email, name: profile.name, passwordHash: null },
        });
      }
      await db.oAuthAccount.upsert({
        where: {
          provider_providerAccountId: {
            provider,
            providerAccountId: profile.sub,
          },
        },
        create: { userId: user.id, provider, providerAccountId: profile.sub },
        update: {},
      });
    }

    await cleanupExpiredSessions(user.id);
    const token = await createSession(user.id);
    await setSessionCookie(token);

    // One-time flow cookies are no longer needed.
    const res = NextResponse.redirect(
      new URL(`/?oauth=signedin&provider=${provider}`, origin),
    );
    res.cookies.set(OAUTH_STATE_COOKIE, "", { path: "/", maxAge: 0 });
    res.cookies.set(OAUTH_VERIFIER_COOKIE, "", { path: "/", maxAge: 0 });
    return res;
  } catch (e) {
    console.error("[auth/oauth/callback] error:", e);
    return fail(origin, "OAuth sign-in failed — please try again");
  }
}
