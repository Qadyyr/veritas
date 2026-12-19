"use client";

// Sign in / Create account dialog. OAuth providers first (Google, GitHub,
// Cloudflare — buttons reflect server configuration via GET /api/auth/providers),
// then the classic email + password form. Posts to /api/auth/login or
// /api/auth/register, shows contract errors inline, refreshes session on success.

import { useEffect, useState } from "react";
import { Eye, EyeOff, Info, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { apiFetch, jsonInit } from "./api";
import { LogoMark } from "./logo-mark";
import { useVeritas, type AuthMode } from "./store";
import type { OAuthProviderId, SessionUser } from "@/lib/veritas-types";

/* Monochrome brand marks (filled SVGs keep all three visually consistent). */

function GoogleMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .307 5.387.307 12s5.56 12 12.173 12c3.573 0 6.267-1.173 8.373-3.36 2.16-2.16 2.84-5.213 2.84-7.667 0-.76-.053-1.467-.173-2.053H12.48z" />
    </svg>
  );
}

function GithubMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  );
}

function CloudflareMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z" />
    </svg>
  );
}

function ProviderMark({ id, className }: { id: OAuthProviderId; className?: string }) {
  if (id === "google") return <GoogleMark className={className} />;
  if (id === "github") return <GithubMark className={className} />;
  return <CloudflareMark className={className} />;
}

function providerHint(id: OAuthProviderId): string {
  if (id === "google") return "Requires GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET";
  if (id === "github") return "Requires GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET";
  return "Requires CLOUDFLARE_AUTH_DOMAIN, CLOUDFLARE_CLIENT_ID and CLOUDFLARE_CLIENT_SECRET";
}

/* Subtle brand-tinted hover accent per provider (kept light-touch). */
const PROVIDER_HOVER: Record<OAuthProviderId, string> = {
  google:
    "hover:border-red-300/80 hover:bg-red-50/60 dark:hover:border-red-900 dark:hover:bg-red-950/30",
  github:
    "hover:border-zinc-400/80 hover:bg-zinc-100/60 dark:hover:border-zinc-700 dark:hover:bg-zinc-900/60",
  cloudflare:
    "hover:border-amber-300/80 hover:bg-amber-50/60 dark:hover:border-amber-900 dark:hover:bg-amber-950/30",
};

/* ---------------------------------------------------------------- */
/* Password strength meter (register form)                          */
/* ---------------------------------------------------------------- */

const STRENGTH_BAR_COLORS = [
  "bg-red-500",
  "bg-amber-500",
  "bg-blue-500",
  "bg-emerald-500",
] as const;

function strengthOf(pw: string): { score: number; label: string } {
  if (!pw) return { score: 0, label: "" };
  if (pw.length < 8) return { score: 1, label: "Too short — use at least 8 characters" };
  let score = 1;
  if (pw.length >= 12) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw) || /[^A-Za-z0-9]/.test(pw)) score++;
  const labels: Record<number, string> = {
    1: "Weak password",
    2: "Fair password",
    3: "Good password",
    4: "Strong password",
  };
  return { score, label: labels[score] };
}

function PasswordStrength({ password }: { password: string }) {
  const { score, label } = strengthOf(password);
  if (score === 0) return null;
  return (
    <div className="space-y-1.5 pt-0.5">
      <div aria-hidden="true" className="flex gap-1">
        {STRENGTH_BAR_COLORS.map((color, i) => (
          <span
            key={color}
            className={cn(
              "h-1 flex-1 rounded-full transition-colors duration-200",
              i < score ? color : "bg-muted",
            )}
          />
        ))}
      </div>
      <p className="text-muted-foreground text-xs">{label}</p>
      <span className="sr-only" aria-live="polite">
        Password strength: {label}
      </span>
    </div>
  );
}

export default function AuthDialog() {
  const open = useVeritas((s) => s.authOpen);
  const mode = useVeritas((s) => s.authMode);
  const setAuthOpen = useVeritas((s) => s.setAuthOpen);
  const refreshMe = useVeritas((s) => s.refreshMe);

  const [tab, setTab] = useState<AuthMode>(mode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [providers, setProviders] = useState<
    { id: OAuthProviderId; label: string; configured: boolean }[] | null
  >(null);

  // Reset the form each time the dialog opens (and honor requested mode).
  useEffect(() => {
    if (open) {
      setTab(mode);
      setEmail("");
      setPassword("");
      setName("");
      setShowPassword(false);
      setError(null);
      setBusy(false);
      // Provider availability is cheap and may change with server config.
      apiFetch<{ providers: { id: OAuthProviderId; label: string; configured: boolean }[] }>(
        "/api/auth/providers",
        { cache: "no-store" },
      )
        .then((d) => setProviders(d.providers))
        .catch(() => setProviders([]));
    }
  }, [open, mode]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const emailTrim = email.trim();
    if (!emailTrim.includes("@") || emailTrim.length < 5) {
      setError("Please enter a valid email address.");
      return;
    }
    if (tab === "register" && password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let user: SessionUser;
      if (tab === "register") {
        const res = await apiFetch<{ user: SessionUser }>(
          "/api/auth/register",
          jsonInit("POST", {
            email: emailTrim,
            password,
            name: name.trim() || undefined,
          }),
        );
        user = res.user;
        toast.success(`Welcome, ${user.name || emailTrim}`);
      } else {
        const res = await apiFetch<{ user: SessionUser }>(
          "/api/auth/login",
          jsonInit("POST", { email: emailTrim, password }),
        );
        user = res.user;
        toast.success(`Welcome back, ${user.name || emailTrim}`);
      }
      await refreshMe();
      setAuthOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setAuthOpen}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader className="items-start text-left">
          <div className="flex items-center gap-3">
            <LogoMark className="h-11 w-auto shrink-0" />
            <div className="min-w-0">
              <DialogTitle className="text-left">
                {tab === "register" ? "Create your account" : "Welcome back"}
              </DialogTitle>
              <DialogDescription className="text-left">
                Unlock web-wide plagiarism scans and LLM forensic review.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {/* OAuth providers */}
        <div className="space-y-2" aria-label="External sign-in providers">
          {(providers ?? []).map((p) => (
            <Button
              key={p.id}
              type="button"
              variant="outline"
              className={cn(
                "h-11 w-full justify-start gap-2.5 rounded-xl",
                PROVIDER_HOVER[p.id],
              )}
              disabled={!p.configured || busy}
              title={p.configured ? undefined : providerHint(p.id)}
              onClick={() => {
                setBusy(true);
                // Full navigation — the server redirects to the provider.
                window.location.href = `/api/auth/oauth/${p.id}`;
              }}
            >
              <ProviderMark id={p.id} className="size-4 shrink-0" />
              <span className="font-medium">Continue with {p.label}</span>
              {!p.configured && (
                <span className="text-muted-foreground ml-auto text-[10px] font-medium tracking-wide uppercase">
                  Setup required
                </span>
              )}
            </Button>
          ))}
          {providers === null && (
            <>
              <div className="h-11 w-full animate-pulse rounded-xl bg-muted" />
              <div className="h-11 w-full animate-pulse rounded-xl bg-muted" />
              <div className="h-11 w-full animate-pulse rounded-xl bg-muted" />
            </>
          )}
          {providers !== null && providers.some((p) => !p.configured) && (
            <p className="text-muted-foreground flex items-start gap-1.5 px-1 text-[11px] leading-relaxed">
              <Info className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
              Self-hosting? Add the provider env keys (Google, GitHub or Cloudflare
              Access) to enable that button for everyone.
            </p>
          )}
        </div>

        {/* Divider */}
        <div className="flex items-center gap-3">
          <Separator className="flex-1" />
          <span className="text-muted-foreground text-[11px] font-medium tracking-wider uppercase">
            or with email
          </span>
          <Separator className="flex-1" />
        </div>

        <Tabs
          value={tab}
          onValueChange={(v) => {
            setTab(v as AuthMode);
            setError(null);
          }}
        >
          <TabsList className="h-10 w-full rounded-xl">
            <TabsTrigger value="signin" className="h-full flex-1 rounded-lg">
              Sign in
            </TabsTrigger>
            <TabsTrigger value="register" className="h-full flex-1 rounded-lg">
              Create account
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <form onSubmit={submit} className="space-y-4" noValidate>
          {tab === "register" && (
            <div className="space-y-2">
              <Label htmlFor="auth-name">Full name</Label>
              <Input
                id="auth-name"
                name="name"
                autoComplete="name"
                placeholder="Ada Lovelace"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={busy}
              />
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="auth-email">Email</Label>
            <Input
              id="auth-email"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={busy}
              autoFocus
              required
            />
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="auth-password">Password</Label>
              {tab === "register" && (
                <span className="text-muted-foreground text-xs">
                  Min. 8 characters
                </span>
              )}
            </div>
            <div className="relative">
              <Input
                id="auth-password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete={tab === "register" ? "new-password" : "current-password"}
                placeholder={tab === "register" ? "Create a strong password" : "Your password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy}
                className="pr-11"
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
                className="text-muted-foreground hover:text-foreground absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-md"
              >
                {showPassword ? (
                  <EyeOff className="size-4" aria-hidden="true" />
                ) : (
                  <Eye className="size-4" aria-hidden="true" />
                )}
              </button>
            </div>
            {tab === "register" && <PasswordStrength password={password} />}
          </div>

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <Button type="submit" className="h-11 w-full" disabled={busy}>
            {busy && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            {tab === "register" ? "Create account" : "Sign in"}
          </Button>

          <p className="text-muted-foreground text-center text-xs">
            First time here? Your free account also works with Google, GitHub or
            Cloudflare — no password needed.
          </p>
        </form>
      </DialogContent>
    </Dialog>
  );
}
