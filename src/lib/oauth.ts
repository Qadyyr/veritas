// Server-side OAuth (OIDC where available) helpers for VeritasScan.
// Providers: Google, GitHub, Cloudflare (Access SaaS OIDC / any generic OIDC).
//
// Configuration is entirely env-driven — a provider is "configured" only
// when its env keys exist, so the app runs fine without any of them.
//
//   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET
//   GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET
//   CLOUDFLARE_AUTH_DOMAIN / CLOUDFLARE_CLIENT_ID / CLOUDFLARE_CLIENT_SECRET
//     (Cloudflare Access -> SaaS Application -> OIDC; AUTH_DOMAIN like
//      "https://<team>.cloudflareaccess.com")

import crypto from "crypto";

export type OAuthProviderId = "google" | "github" | "cloudflare";

export interface OAuthProfile {
  /** Stable IdP subject identifier. */
  sub: string;
  email: string | null;
  name: string | null;
}

interface ProviderConfig {
  id: OAuthProviderId;
  label: string;
  /** Build the authorize endpoint URL. */
  authorizeUrl(redirectUri: string, state: string, codeChallenge: string): string;
  /** Exchange the authorization code for tokens. */
  exchangeCode(
    code: string,
    redirectUri: string,
    codeVerifier: string,
  ): Promise<string>; // access token
  /** Fetch the normalized user profile with the access token. */
  fetchProfile(accessToken: string): Promise<OAuthProfile>;
}

function requireEnv(...names: string[]): string[] {
  const values = names.map((n) => process.env[n]?.trim() ?? "");
  return values;
}

/* ------------------------------------------------------------------ */
/* Provider definitions                                                */
/* ------------------------------------------------------------------ */

const googleProvider: ProviderConfig = {
  id: "google",
  label: "Google",
  authorizeUrl(redirectUri, state, codeChallenge) {
    const [clientId] = requireEnv("GOOGLE_CLIENT_ID");
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "openid email profile");
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("prompt", "select_account");
    return url.toString();
  },
  async exchangeCode(code, redirectUri, codeVerifier) {
    const [clientId, clientSecret] = requireEnv(
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
    );
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
        code_verifier: codeVerifier,
      }),
    });
    if (!res.ok) throw new Error(`Google token exchange failed (${res.status})`);
    const data = (await res.json()) as { access_token?: string };
    if (!data.access_token) throw new Error("Google token exchange returned no token");
    return data.access_token;
  },
  async fetchProfile(accessToken) {
    const res = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) throw new Error(`Google userinfo failed (${res.status})`);
    const data = (await res.json()) as {
      sub?: string;
      email?: string | null;
      email_verified?: boolean;
      name?: string | null;
    };
    if (!data.sub) throw new Error("Google profile has no subject id");
    return {
      sub: data.sub,
      email: data.email_verified && data.email ? data.email : null,
      name: data.name ?? null,
    };
  },
};

const githubProvider: ProviderConfig = {
  id: "github",
  label: "GitHub",
  authorizeUrl(redirectUri, state) {
    const [clientId] = requireEnv("GITHUB_CLIENT_ID");
    const url = new URL("https://github.com/login/oauth/authorize");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("scope", "read:user user:email");
    url.searchParams.set("state", state);
    return url.toString();
  },
  async exchangeCode(code, redirectUri) {
    const [clientId, clientSecret] = requireEnv(
      "GITHUB_CLIENT_ID",
      "GITHUB_CLIENT_SECRET",
    );
    const res = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
      }),
    });
    if (!res.ok) throw new Error(`GitHub token exchange failed (${res.status})`);
    const data = (await res.json()) as { access_token?: string };
    if (!data.access_token) throw new Error("GitHub token exchange returned no token");
    return data.access_token;
  },
  async fetchProfile(accessToken) {
    const headers = {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "VeritasScan",
    };
    const res = await fetch("https://api.github.com/user", { headers });
    if (!res.ok) throw new Error(`GitHub user fetch failed (${res.status})`);
    const user = (await res.json()) as {
      id?: number;
      login?: string;
      name?: string | null;
      email?: string | null;
    };
    if (typeof user.id !== "number") throw new Error("GitHub profile has no id");

    let email = user.email ?? null;
    if (!email) {
      // Fall back to the account's verified primary email.
      const emailsRes = await fetch("https://api.github.com/user/emails", { headers });
      if (emailsRes.ok) {
        const emails = (await emailsRes.json()) as {
          email: string;
          primary: boolean;
          verified: boolean;
        }[];
        const primary = emails.find((e) => e.primary && e.verified);
        email = primary?.email ?? null;
      }
    }
    return {
      sub: String(user.id),
      email,
      name: user.name ?? user.login ?? null,
    };
  },
};

const cloudflareProvider: ProviderConfig = {
  id: "cloudflare",
  label: "Cloudflare",
  authorizeUrl(redirectUri, state, codeChallenge) {
    const [authDomain, clientId] = requireEnv(
      "CLOUDFLARE_AUTH_DOMAIN",
      "CLOUDFLARE_CLIENT_ID",
    );
    const base = authDomain.replace(/\/+$/, "");
    const url = new URL(`${base}/cdn-cgi/access/sso/oidc/authorization`);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "openid email profile");
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    return url.toString();
  },
  async exchangeCode(code, redirectUri, codeVerifier) {
    const [authDomain, clientId, clientSecret] = requireEnv(
      "CLOUDFLARE_AUTH_DOMAIN",
      "CLOUDFLARE_CLIENT_ID",
      "CLOUDFLARE_CLIENT_SECRET",
    );
    const base = authDomain.replace(/\/+$/, "");
    const res = await fetch(`${base}/cdn-cgi/access/sso/oidc/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
        code_verifier: codeVerifier,
      }),
    });
    if (!res.ok) throw new Error(`Cloudflare token exchange failed (${res.status})`);
    const data = (await res.json()) as { access_token?: string };
    if (!data.access_token) throw new Error("Cloudflare token exchange returned no token");
    return data.access_token;
  },
  async fetchProfile(accessToken) {
    const [authDomain] = requireEnv("CLOUDFLARE_AUTH_DOMAIN");
    const base = authDomain.replace(/\/+$/, "");
    const res = await fetch(`${base}/cdn-cgi/access/sso/oidc/userinfo`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) throw new Error(`Cloudflare userinfo failed (${res.status})`);
    const data = (await res.json()) as {
      sub?: string;
      email?: string | null;
      name?: string | null;
    };
    if (!data.sub) throw new Error("Cloudflare profile has no subject id");
    return {
      sub: data.sub,
      email: data.email ?? null,
      name: data.name ?? null,
    };
  },
};

const PROVIDERS: Record<OAuthProviderId, ProviderConfig> = {
  google: googleProvider,
  github: githubProvider,
  cloudflare: cloudflareProvider,
};

export const OAUTH_PROVIDER_IDS = ["google", "github", "cloudflare"] as const;

export function isOAuthProviderId(v: string): v is OAuthProviderId {
  return (OAUTH_PROVIDER_IDS as readonly string[]).includes(v);
}

/** True when the required env vars for the provider are present. */
export function isProviderConfigured(id: OAuthProviderId): boolean {
  const [gId, gSecret] = requireEnv("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET");
  const [ghId, ghSecret] = requireEnv("GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET");
  const [cfDomain, cfId, cfSecret] = requireEnv(
    "CLOUDFLARE_AUTH_DOMAIN",
    "CLOUDFLARE_CLIENT_ID",
    "CLOUDFLARE_CLIENT_SECRET",
  );
  switch (id) {
    case "google":
      return Boolean(gId && gSecret);
    case "github":
      return Boolean(ghId && ghSecret);
    case "cloudflare":
      return Boolean(cfDomain && cfId && cfSecret);
  }
}

export function getProvider(id: OAuthProviderId): ProviderConfig {
  return PROVIDERS[id];
}

/* ------------------------------------------------------------------ */
/* State / PKCE helpers                                                */
/* ------------------------------------------------------------------ */

export interface OAuthFlowSecrets {
  state: string;
  codeVerifier: string;
}

/** Generate a one-time state + PKCE verifier pair (S256 challenge). */
export function createFlowSecrets(): OAuthFlowSecrets {
  const state = crypto.randomBytes(24).toString("base64url");
  const codeVerifier = crypto.randomBytes(48).toString("base64url");
  return { state, codeVerifier };
}

export function codeChallengeS256(verifier: string): string {
  return crypto.createHash("sha256").update(verifier).digest("base64url");
}

/** Constant-time string comparison for callback state validation. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}
