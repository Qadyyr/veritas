// Global VeritasScan client state (zustand): auth/session, BYOK keys,
// engine health, active tab and auth-dialog control.

import { create } from "zustand";
import type { KeysInfo, SessionUser } from "@/lib/veritas-types";
import { apiFetch, jsonInit } from "./api";

export type VeritasTab = "analyze" | "history" | "corpus" | "settings";
export type AuthMode = "signin" | "register";

interface VeritasState {
  user: SessionUser | null;
  keys: KeysInfo | null;
  meLoaded: boolean;
  engineOnline: boolean;
  engineChecked: boolean;
  authOpen: boolean;
  authMode: AuthMode;
  tab: VeritasTab;
  setTab: (tab: VeritasTab) => void;
  openAuth: (mode?: AuthMode) => void;
  setAuthOpen: (open: boolean) => void;
  setKeys: (keys: KeysInfo | null) => void;
  refreshMe: () => Promise<void>;
  logout: () => Promise<void>;
  checkEngine: () => Promise<void>;
}

export const useVeritas = create<VeritasState>()((set) => ({
  user: null,
  keys: null,
  meLoaded: false,
  engineOnline: false,
  engineChecked: false,
  authOpen: false,
  authMode: "signin",
  tab: "analyze",

  setTab: (tab) => set({ tab }),
  openAuth: (mode = "signin") => set({ authOpen: true, authMode: mode }),
  setAuthOpen: (authOpen) => set({ authOpen }),
  setKeys: (keys) => set({ keys }),

  /** GET /api/auth/me — silent: session cookie may legitimately be absent. */
  refreshMe: async () => {
    try {
      const data = await apiFetch<{ user: SessionUser | null; keys: KeysInfo }>(
        "/api/auth/me",
        { cache: "no-store" },
      );
      set({ user: data.user, keys: data.keys ?? null, meLoaded: true });
    } catch {
      // Backend not reachable yet — stay anonymous, do not toast on page load.
      set({ user: null, keys: null, meLoaded: true });
    }
  },

  /** POST /api/auth/logout — clears local state even if the request fails. */
  logout: async () => {
    try {
      await apiFetch<{ ok: boolean }>("/api/auth/logout", jsonInit("POST", {}));
    } finally {
      set({ user: null, keys: null });
    }
  },

  /**
   * Lightweight engine liveness probe: the backend serves GET /api/corpus,
   * so a successful response means the app engine is up. Polled every 60s.
   */
  checkEngine: async () => {
    try {
      await apiFetch<{ docs: unknown[] }>("/api/corpus", { cache: "no-store" });
      set({ engineOnline: true, engineChecked: true });
    } catch {
      set({ engineOnline: false, engineChecked: true });
    }
  },
}));
