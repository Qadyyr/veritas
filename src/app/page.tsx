"use client";

// VeritasScan — single-page app. Tabs: Analyze | History | Corpus Library | Settings.

import { useEffect } from "react";
import { toast } from "sonner";
import {
  Fingerprint,
  History,
  KeyRound,
  Library,
  ScanSearch,
  Settings,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import AnalyzeTab from "@/components/veritas/analyze-tab";
import AuthDialog from "@/components/veritas/auth-dialog";
import CorpusTab from "@/components/veritas/corpus-tab";
import Header from "@/components/veritas/header";
import HistoryTab from "@/components/veritas/history-tab";
import SettingsTab from "@/components/veritas/settings-tab";
import { useVeritas, type VeritasTab } from "@/components/veritas/store";
import { LogoMark } from "@/components/veritas/logo-mark";

const TABS: { value: VeritasTab; label: string; short: string; icon: LucideIcon }[] = [
  { value: "analyze", label: "Analyze", short: "Analyze", icon: ScanSearch },
  { value: "history", label: "History", short: "History", icon: History },
  { value: "corpus", label: "Corpus Library", short: "Corpus", icon: Library },
  { value: "settings", label: "Settings", short: "Settings", icon: Settings },
];

const FEATURES: { icon: LucideIcon; text: string }[] = [
  { icon: ScanSearch, text: "TF-IDF similarity engine" },
  { icon: Fingerprint, text: "Stylometry AI signals" },
  { icon: KeyRound, text: "BYOK — web + LLM extras" },
];

export default function Page() {
  const tab = useVeritas((s) => s.tab);
  const setTab = useVeritas((s) => s.setTab);
  const refreshMe = useVeritas((s) => s.refreshMe);
  const openAuth = useVeritas((s) => s.openAuth);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  // Surface OAuth redirect outcomes (set by /api/auth/oauth/*/callback),
  // then strip the query string so a refresh doesn't replay the toast.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const authError = params.get("auth_error");
    const provider = params.get("provider");
    const oauth = params.get("oauth");
    if (!authError && !oauth) return;
    window.history.replaceState(null, "", window.location.pathname);
    // Defer past the initial effects flush: the <Toaster /> subscribes after
    // this component's effects, and toasts fired during mount are dropped.
    const timer = setTimeout(() => {
      if (authError) {
        toast.error(authError);
        openAuth("signin");
      } else {
        const label = provider
          ? provider.charAt(0).toUpperCase() + provider.slice(1)
          : "SSO";
        toast.success(`Signed in with ${label}.`);
      }
    }, 80);
    return () => clearTimeout(timer);
  }, [openAuth]);

  return (
    <div className="relative flex min-h-screen flex-col bg-background text-foreground">
      {/* Ambient background washes (fixed, non-interactive). */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 -z-10 overflow-hidden"
      >
        <div className="absolute -top-48 left-1/2 h-[420px] w-[min(720px,90vw)] -translate-x-1/2 rounded-full bg-blue-400/15 blur-[120px] dark:bg-blue-500/10" />
        <div className="absolute top-1/2 -left-48 h-[380px] w-[380px] rounded-full bg-amber-300/15 blur-[110px] dark:bg-amber-400/10" />
        <div className="absolute right-[-140px] bottom-[-60px] h-[320px] w-[320px] rounded-full bg-blue-300/10 blur-[100px] dark:bg-blue-400/8" />
        <div className="dot-grid absolute inset-0 [mask-image:radial-gradient(ellipse_at_top,black_15%,transparent_65%)]" />
      </div>

      <Header />

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-14 sm:px-6">
        <h1 className="sr-only">VeritasScan — Plagiarism &amp; AI Detector</h1>

        {/* Hero band */}
        <section className="relative py-10 text-center sm:py-14" aria-label="Introduction">
          <LogoMark className="mx-auto h-16 w-auto drop-shadow-sm sm:h-20" />
          <span className="mt-6 inline-flex items-center gap-2 rounded-full border border-blue-200/80 bg-blue-50/80 px-3.5 py-1.5 text-[11px] font-semibold tracking-[0.14em] text-blue-800 uppercase shadow-sm dark:border-blue-800/80 dark:bg-blue-950/50 dark:text-blue-300">
            <Fingerprint className="size-3.5" aria-hidden="true" />
            Forensic document scanner
          </span>
          <p className="mx-auto mt-5 max-w-3xl text-4xl font-bold tracking-tight text-balance sm:text-5xl">
            Plagiarism &amp; <span className="text-gradient">AI detection</span>
          </p>
          <p className="text-muted-foreground mx-auto mt-4 max-w-2xl text-pretty sm:text-lg">
            A free Python engine checks similarity against your corpus and profiles
            AI-writing signals. Sign in to unlock web-wide search and LLM forensic review
            with your own keys.
          </p>
          <ul className="mt-7 flex flex-wrap items-center justify-center gap-2.5">
            {FEATURES.map((f) => (
              <li
                key={f.text}
                className="inline-flex items-center gap-2 rounded-full border bg-card/80 px-3.5 py-2 text-xs font-medium shadow-sm backdrop-blur"
              >
                <f.icon
                  className="size-3.5 text-blue-600 dark:text-blue-400"
                  aria-hidden="true"
                />
                {f.text}
              </li>
            ))}
          </ul>
        </section>

        {/* Centered segmented control */}
        <Tabs value={tab} onValueChange={(v) => setTab(v as VeritasTab)} className="gap-8">
          <div className="flex justify-center pb-2">
            <TabsList className="h-12 rounded-full border bg-card/80 p-1 shadow-sm backdrop-blur">
              {TABS.map((t) => (
                <TabsTrigger key={t.value} value={t.value} className="tab-pill">
                  <t.icon className="hidden sm:block" aria-hidden="true" />
                  <span className="hidden sm:inline" aria-hidden="true">
                    {t.label}
                  </span>
                  <span className="sm:hidden" aria-hidden="true">
                    {t.short}
                  </span>
                  <span className="sr-only">{t.label}</span>
                </TabsTrigger>
              ))}
            </TabsList>
          </div>

          <TabsContent value="analyze">
            <AnalyzeTab />
          </TabsContent>
          <TabsContent value="history">
            <HistoryTab />
          </TabsContent>
          <TabsContent value="corpus">
            <CorpusTab />
          </TabsContent>
          <TabsContent value="settings">
            <SettingsTab />
          </TabsContent>
        </Tabs>
      </main>

      <footer className="mt-auto border-t border-border/70 bg-card/70 pb-[env(safe-area-inset-bottom)] backdrop-blur">
        <div className="mx-auto flex w-full max-w-6xl flex-col items-center justify-between gap-3 px-4 py-5 sm:flex-row sm:px-6">
          <p className="flex items-center gap-2 text-sm">
            <LogoMark className="h-7 w-auto" />
            <span className="font-semibold tracking-tight">VeritasScan</span>
          </p>
          <p className="text-muted-foreground text-center text-xs sm:text-right">
            Free Python scan engine for everyone — sign in to unlock Web + LLM forensic
            scans.
            <span className="block sm:inline"> For educational use.</span>
          </p>
        </div>
      </footer>

      <AuthDialog />
    </div>
  );
}
