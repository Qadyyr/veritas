"use client";

// Sticky app header: brand mark, engine health badge (probed via GET
// /api/corpus every 60s), light/dark toggle and the auth area (sign-in button
// or account dropdown).

import { useEffect } from "react";
import {
  ChevronDown,
  LogIn,
  LogOut,
  Moon,
  Settings,
  Sun,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { LogoMark } from "./logo-mark";
import { useVeritas } from "./store";

const THEME_KEY = "vs-theme";

function ThemeToggle() {
  // Theme state lives in the DOM (html.dark) and localStorage — the inline
  // script in layout.tsx restores it before first paint, and the icons swap
  // via CSS, so no React state is needed here.
  const toggle = () => {
    const next = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem(THEME_KEY, next ? "dark" : "light");
    } catch {
      // localStorage unavailable — theme simply won't persist.
    }
  };

  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-10 rounded-full"
      onClick={toggle}
      aria-label="Toggle light or dark mode"
      title="Toggle theme"
    >
      <Sun className="size-4.5 dark:hidden" aria-hidden="true" />
      <Moon className="hidden size-4.5 dark:block" aria-hidden="true" />
    </Button>
  );
}

export default function Header() {
  const user = useVeritas((s) => s.user);
  const meLoaded = useVeritas((s) => s.meLoaded);
  const engineOnline = useVeritas((s) => s.engineOnline);
  const engineChecked = useVeritas((s) => s.engineChecked);
  const openAuth = useVeritas((s) => s.openAuth);
  const setTab = useVeritas((s) => s.setTab);
  const logout = useVeritas((s) => s.logout);
  const checkEngine = useVeritas((s) => s.checkEngine);

  // Engine liveness: probe GET /api/corpus now and every 60 seconds.
  useEffect(() => {
    checkEngine();
    const timer = setInterval(checkEngine, 60_000);
    return () => clearInterval(timer);
  }, [checkEngine]);

  const handleLogout = async () => {
    try {
      await logout();
      toast.success("Signed out.");
    } catch {
      toast.error("Sign out failed — try again.");
    }
  };

  const displayName = user?.name || user?.email || "";

  return (
    <header className="sticky top-0 z-40 border-b border-border/70 bg-background/80 backdrop-blur-md supports-[backdrop-filter]:bg-background/65">
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <LogoMark className="h-9 w-auto shrink-0" />
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-lg font-bold tracking-tight">VeritasScan</span>
            <Badge
              variant="secondary"
              className="hidden rounded-full text-xs font-normal md:inline-flex"
            >
              Plagiarism &amp; AI Detection
            </Badge>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
          <div
            aria-live="polite"
            className={cn(
              "flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium",
              engineOnline
                ? "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                : "border-border bg-muted/60 text-muted-foreground",
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-2 rounded-full",
                engineOnline
                  ? "bg-blue-500 shadow-[0_0_6px] shadow-blue-500/60"
                  : engineChecked
                    ? "bg-red-500"
                    : "animate-pulse bg-zinc-400",
              )}
            />
            <span className="max-sm:hidden" aria-hidden="true">
              {engineOnline ? "Engine online" : engineChecked ? "Engine offline" : "Checking engine"}
            </span>
            <span className="sr-only">
              {engineOnline ? "Engine online" : engineChecked ? "Engine offline" : "Checking engine"}
            </span>
          </div>

          <ThemeToggle />

          {meLoaded && user ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  className="h-10 gap-2 rounded-full pr-3 pl-1.5"
                  aria-label={`Account menu for ${displayName}`}
                >
                  <span className="flex size-7 items-center justify-center rounded-full bg-gradient-to-br from-blue-600 to-blue-500 text-sm font-semibold text-white">
                    {displayName.charAt(0).toUpperCase()}
                  </span>
                  <span className="hidden max-w-[140px] truncate md:inline">
                    {displayName}
                  </span>
                  <ChevronDown className="size-4 text-muted-foreground" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel className="flex flex-col">
                  <span className="truncate">{user.name || "Signed in"}</span>
                  <span className="text-muted-foreground truncate text-xs font-normal">
                    {user.email}
                  </span>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setTab("settings")}>
                  <Settings aria-hidden="true" />
                  Settings
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={(e) => {
                    e.preventDefault();
                    void handleLogout();
                  }}
                >
                  <LogOut aria-hidden="true" />
                  Log out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : meLoaded ? (
            <Button className="h-10 rounded-full px-5" onClick={() => openAuth("signin")}>
              <LogIn aria-hidden="true" />
              Sign in
            </Button>
          ) : (
            <Skeleton className="h-10 w-28 rounded-full" />
          )}
        </div>
      </div>
    </header>
  );
}
