"use client";

// History tab: lists past scans (GET /api/history) with color-coded score
// badges; clicking a row opens a dialog that loads the full stored report
// (GET /api/scans/[id]) rendered with the shared ReportResults components.

import { useCallback, useEffect, useState } from "react";
import { format } from "date-fns";
import { History, Loader2, RefreshCw, ScanSearch } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { aiTone, apiFetch, pctText, plagiarismTone } from "./api";
import { ReportResults } from "./results";
import { useVeritas } from "./store";
import type { HistoryItem, VeritasReport } from "@/lib/veritas-types";

export default function HistoryTab() {
  const setTab = useVeritas((s) => s.setTab);

  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailReport, setDetailReport] = useState<VeritasReport | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    setItems(null);
    try {
      const data = await apiFetch<{ scans: HistoryItem[] }>("/api/history", {
        cache: "no-store",
      });
      setItems(data.scans);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not load history.";
      setError(msg);
      toast.error(msg);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openDetail = async (id: string) => {
    setDetailId(id);
    setDetailReport(null);
    setDetailError(null);
    setDetailLoading(true);
    try {
      const data = await apiFetch<VeritasReport>(`/api/scans/${id}`, {
        cache: "no-store",
      });
      setDetailReport(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not load the report.";
      setDetailError(msg);
      toast.error(msg);
    } finally {
      setDetailLoading(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Scan history</CardTitle>
        <CardDescription>
          Your recent scans — anonymous scans are tracked in this browser, signed-in scans
          follow your account.
        </CardDescription>
        <CardAction>
          <Button
            variant="ghost"
            size="icon"
            className="size-11"
            aria-label="Refresh history"
            onClick={() => void load()}
          >
            <RefreshCw aria-hidden="true" />
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {items === null && !error ? (
          <div className="space-y-2">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-[72px] w-full rounded-lg" />
            ))}
          </div>
        ) : error && items === null ? (
          <Alert variant="destructive">
            <AlertDescription>
              {error}
              <Button variant="outline" size="sm" className="mt-2 h-11" onClick={() => void load()}>
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        ) : items && items.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-12 text-center">
            <span className="mb-2 flex size-14 items-center justify-center rounded-full bg-blue-50 text-blue-500 ring-1 ring-blue-100 dark:bg-blue-950/50 dark:text-blue-400 dark:ring-blue-900">
              <History className="size-6" aria-hidden="true" />
            </span>
            <p className="font-medium">No scans yet</p>
            <p className="text-muted-foreground max-w-sm text-sm">
              Every scan you run is saved here so you can revisit the full report later.
            </p>
            <Button className="mt-2 h-11" onClick={() => setTab("analyze")}>
              <ScanSearch aria-hidden="true" />
              Run your first scan
            </Button>
          </div>
        ) : items ? (
          <ul className="scroll-slim max-h-[560px] space-y-2.5 overflow-y-auto pr-1">
            {items.map((it) => (
              <li key={it.id}>
                <button
                  type="button"
                  onClick={() => void openDetail(it.id)}
                  className="group hover:border-blue-300/70 hover:bg-accent/40 hover:shadow-sm flex min-h-11 w-full flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border p-4 text-left transition-all focus-visible:ring-ring/50 focus-visible:ring-[3px] focus-visible:outline-none"
                  aria-label={`Open report for ${it.title || "Untitled scan"}`}
                >
                  <span className="bg-muted text-muted-foreground group-hover:bg-blue-50 group-hover:text-blue-700 dark:group-hover:bg-blue-950/60 dark:group-hover:text-blue-300 flex size-10 shrink-0 items-center justify-center rounded-lg transition-colors">
                    <ScanSearch className="size-4" aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1 basis-56">
                    <span className="block truncate text-sm font-medium">
                      {it.title || "Untitled scan"}
                    </span>
                    <span className="text-muted-foreground block text-xs">
                      {format(new Date(it.createdAt), "MMM d, yyyy · HH:mm")} ·{" "}
                      {it.wordCount} words
                    </span>
                  </span>
                  <Badge
                    variant="outline"
                    className={`rounded-full ${aiTone(it.aiFinalScore).badge}`}
                    title="AI final score"
                  >
                    AI {pctText(it.aiFinalScore)}
                  </Badge>
                  <Badge
                    variant="outline"
                    className={`rounded-full ${plagiarismTone(it.plagiarismIndex).badge}`}
                    title="Plagiarism index"
                  >
                    {pctText(it.plagiarismIndex)} match
                  </Badge>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </CardContent>

      <Dialog
        open={detailId !== null}
        onOpenChange={(o) => {
          if (!o) setDetailId(null);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="text-left">
              {detailReport?.title || "Scan report"}
            </DialogTitle>
            <DialogDescription className="text-left">
              Full report — AI detection, LLM review and plagiarism matches.
            </DialogDescription>
          </DialogHeader>

          {detailLoading ? (
            <div className="flex flex-col items-center gap-3 py-10">
              <Loader2 className="text-muted-foreground size-8 animate-spin" aria-hidden="true" />
              <p className="text-muted-foreground text-sm">Loading report...</p>
            </div>
          ) : detailError ? (
            <Alert variant="destructive">
              <AlertDescription>{detailError}</AlertDescription>
            </Alert>
          ) : detailReport ? (
            <ReportResults report={detailReport} />
          ) : null}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
