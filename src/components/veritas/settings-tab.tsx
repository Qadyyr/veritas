"use client";

// Settings tab (BYOK): signed-in users manage their own Groq + web-search API
// keys (PUT /api/settings/keys) and can remove them (DELETE /api/settings/keys).

import { useEffect, useState } from "react";
import { KeyRound, Loader2, Lock, Mail, Trash2, User } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch, jsonInit } from "./api";
import { useVeritas } from "./store";
import type { KeysInfo } from "@/lib/veritas-types";

export default function SettingsTab() {
  const user = useVeritas((s) => s.user);
  const meLoaded = useVeritas((s) => s.meLoaded);
  const keys = useVeritas((s) => s.keys);
  const openAuth = useVeritas((s) => s.openAuth);
  const setKeys = useVeritas((s) => s.setKeys);
  const refreshMe = useVeritas((s) => s.refreshMe);

  const [groqKey, setGroqKey] = useState("");
  const [searchKey, setSearchKey] = useState("");
  const [provider, setProvider] = useState<"tavily" | "serpapi">(
    keys?.searchProvider ?? "tavily",
  );
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<"groq" | "search" | null>(null);

  // Keep the provider select in sync with the server state.
  useEffect(() => {
    if (keys?.searchProvider) setProvider(keys.searchProvider);
  }, [keys?.searchProvider]);

  if (!meLoaded) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-64 w-full rounded-xl" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    );
  }

  if (!user) {
    return (
      <Card className="border-dashed">
        <CardContent className="flex flex-col items-center gap-3 py-14 text-center">
          <span className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-full">
            <Lock className="size-5" aria-hidden="true" />
          </span>
          <p className="font-medium">Settings are locked</p>
          <p className="text-muted-foreground max-w-md text-sm">
            Settings are available to signed-in users. Create a free account to bring your own
            API keys.
          </p>
          <Button className="mt-2 h-11" onClick={() => openAuth("register")}>
            Create free account
          </Button>
        </CardContent>
      </Card>
    );
  }

  const save = async () => {
    const body: { groqKey?: string; searchKey?: string; searchProvider?: "tavily" | "serpapi" } =
      {};
    if (groqKey.trim()) body.groqKey = groqKey.trim();
    if (searchKey.trim()) body.searchKey = searchKey.trim();
    body.searchProvider = provider;
    const nothingChanged =
      !body.groqKey && !body.searchKey && provider === (keys?.searchProvider ?? "tavily");
    if (nothingChanged) {
      toast.info("Nothing to update — enter a key or change the provider.");
      return;
    }
    setSaving(true);
    try {
      const res = await apiFetch<{ ok: boolean; keys: KeysInfo }>(
        "/api/settings/keys",
        jsonInit("PUT", body),
      );
      setKeys(res.keys);
      setGroqKey("");
      setSearchKey("");
      toast.success("API keys saved.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save keys.");
    } finally {
      setSaving(false);
    }
  };

  const removeKey = async (type: "groq" | "search") => {
    setRemoving(type);
    try {
      await apiFetch<{ ok: boolean }>(
        "/api/settings/keys",
        jsonInit("DELETE", { type }),
      );
      toast.success(type === "groq" ? "Groq key removed." : "Search key removed.");
      await refreshMe();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove the key.");
    } finally {
      setRemoving(null);
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2.5">
            <span className="icon-tile">
              <KeyRound className="size-4" aria-hidden="true" />
            </span>
            Your API keys (BYOK)
          </CardTitle>
          <CardDescription>
            VeritasScan lets every account use its OWN keys for web search and LLM forensic
            review — you stay in control and the platform pays nothing. Keys are AES-256-GCM
            encrypted at rest and never shown in plaintext again.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="groq-key">Groq API key (LLM review)</Label>
              {keys?.hasGroqKey && keys.groqKeyMasked && (
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  Current key:{" "}
                  <code className="bg-muted rounded px-1.5 py-0.5 font-mono">
                    {keys.groqKeyMasked}
                  </code>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:text-destructive h-8 px-2"
                    onClick={() => void removeKey("groq")}
                    disabled={removing !== null}
                    aria-label="Remove Groq API key"
                  >
                    {removing === "groq" ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    )}
                    Remove
                  </Button>
                </span>
              )}
            </div>
            <Input
              id="groq-key"
              type="password"
              placeholder="gsk_..."
              value={groqKey}
              onChange={(e) => setGroqKey(e.target.value)}
              disabled={saving}
              autoComplete="off"
            />
            <p className="text-muted-foreground text-xs">
              Create a free key at{" "}
              <a
                href="https://console.groq.com"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
              >
                console.groq.com
              </a>{" "}
              — used for LLM AI review (model llama-3.3-70b-versatile).
            </p>
          </div>

          <Separator />

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="search-key">Web search API key</Label>
              {keys?.hasSearchKey && keys.searchKeyMasked && (
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  Current key:{" "}
                  <code className="bg-muted rounded px-1.5 py-0.5 font-mono">
                    {keys.searchKeyMasked}
                  </code>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:text-destructive h-8 px-2"
                    onClick={() => void removeKey("search")}
                    disabled={removing !== null}
                    aria-label="Remove web search API key"
                  >
                    {removing === "search" ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    )}
                    Remove
                  </Button>
                </span>
              )}
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id="search-key"
                type="password"
                placeholder="tvly-..."
                value={searchKey}
                onChange={(e) => setSearchKey(e.target.value)}
                disabled={saving}
                autoComplete="off"
                className="sm:flex-1"
              />
              <Select
                value={provider}
                onValueChange={(v) => setProvider(v as "tavily" | "serpapi")}
                disabled={saving}
              >
                <SelectTrigger
                  className="h-9 w-full sm:w-40"
                  aria-label="Search provider"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="tavily">tavily</SelectItem>
                  <SelectItem value="serpapi">serpapi</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <p className="text-muted-foreground text-xs">
              Free tier:{" "}
              <a
                href="https://tavily.com"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
              >
                tavily.com
              </a>{" "}
              (1000 searches/month). Used for web-wide plagiarism scan.
            </p>
          </div>

          <Button className="h-11" onClick={() => void save()} disabled={saving}>
            {saving && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            Save keys
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2.5">
            <span className="icon-tile">
              <User className="size-4" aria-hidden="true" />
            </span>
            Account
          </CardTitle>
          <CardDescription>Your VeritasScan identity.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <p className="flex items-center gap-2">
            <Mail className="text-muted-foreground size-4" aria-hidden="true" />
            {user.email}
          </p>
          {user.name && (
            <p className="flex items-center gap-2">
              <User className="text-muted-foreground size-4" aria-hidden="true" />
              {user.name}
            </p>
          )}
          <p className="text-muted-foreground flex items-center gap-2 text-xs">
            <KeyRound className="size-4" aria-hidden="true" />
            User ID: <code className="bg-muted rounded px-1.5 py-0.5 font-mono">{user.id}</code>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
