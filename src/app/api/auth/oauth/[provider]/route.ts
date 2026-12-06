// GET /api/auth/oauth/[provider] — start the OAuth flow: 302 to the IdP
// authorize endpoint with a one-time state + PKCE challenge. The matching
// secrets are stored in short-lived httpOnly cookies and validated in the
// callback to prevent CSRF / code injection.

import { NextResponse } from "next/server";
import {
  codeChallengeS256,
  createFlowSecrets,
  getProvider,
  isOAuthProviderId,
  isProviderConfigured,
} from "@/lib/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OAUTH_STATE_COOKIE = "vs_oauth_state";
const OAUTH_VERIFIER_COOKIE = "vs_oauth_verifier";
const FLOW_COOKIE_MAX_AGE = 600; // 10 minutes

export async function GET(
  req: Request,
  { params }: { params: Promise<{ provider: string }> },
) {
  const { provider } = await params;
  const origin = new URL(req.url).origin;

  if (!isOAuthProviderId(provider)) {
    return NextResponse.redirect(
      new URL("/?auth_error=Unknown+sign-in+provider", origin),
    );
  }
  if (!isProviderConfigured(provider)) {
    return NextResponse.redirect(
      new URL(
        "/?auth_error=Sign-in+with+" +
          getProvider(provider).label +
          "+is+not+configured+on+this+server",
        origin,
      ),
    );
  }

  const cfg = getProvider(provider);
  const { state, codeVerifier } = createFlowSecrets();
  const redirectUri = `${origin}/api/auth/oauth/${provider}/callback`;
  const authorizeUrl = cfg.authorizeUrl(
    redirectUri,
    state,
    codeChallengeS256(codeVerifier),
  );

  const res = NextResponse.redirect(authorizeUrl);
  const cookieBase = {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    maxAge: FLOW_COOKIE_MAX_AGE,
    secure: false, // flip to true when serving over HTTPS
  };
  res.cookies.set(OAUTH_STATE_COOKIE, state, cookieBase);
  res.cookies.set(OAUTH_VERIFIER_COOKIE, codeVerifier, cookieBase);
  return res;
}
