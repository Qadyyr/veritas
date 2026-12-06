"use client";

// Analyze tab: document input + forensic scan toggles on the left, live report
// (AI detection, LLM review, plagiarism) on the right. Reuses ReportResults.
//
// Document input UX: an explicit "Paste text / Upload file" mode switch, an
// editor footer with live word + character counts and sample/clear actions,
// whole-card drag & drop with a drop overlay, and a compact file card with
// replace/remove once a file is chosen.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Check,
  ClipboardPaste,
  FileSearch,
  FileText,
  FileUp,
  Fingerprint,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  ScanSearch,
  Sparkles,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { apiFetch, countWords, formatBytes } from "./api";
import { ReportResults } from "./results";
import { useVeritas } from "./store";
import type { VeritasReport } from "@/lib/veritas-types";

const MAX_FILE_BYTES = 10 * 1024 * 1024;

const SAMPLE_TITLE = "The Changing Role of Campus Libraries";

const SAMPLE_TEXT =
  "Libraries have long served as quiet anchors of academic life, yet their role is " +
  "shifting as digital collections expand. Recent observations suggest that students " +
  "increasingly arrive with laptops rather than stacks of printed notes, and that " +
  "group study rooms are booked more often than silent reading halls. This transition " +
  "raises practical questions about how physical space should be allocated. If most " +
  "resources are now accessed online, should floor space favor collaborative areas, " +
  "or does serendipitous browsing among shelves still deliver intellectual value that " +
  "search engines cannot replicate? This document argues that hybrid designs, part " +
  "archive and part workshop, offer the strongest model. It outlines three design " +
  "principles gathered from campus library renovations conducted between 2019 and " +
  "2024, and closes with a checklist for facilities teams planning their next project.";

type InputMode = "paste" | "file";

export default function AnalyzeTab() {
  const user = useVeritas((s) => s.user);
  const keys = useVeritas((s) => s.keys);
  const openAuth = useVeritas((s) => s.openAuth);

  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [inputMode, setInputMode] = useState<InputMode>("paste");
  const [useWebScan, setUseWebScan] = useState(false);
  const [useLlmReview, setUseLlmReview] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [stageIndex, setStageIndex] = useState(0);
  const [report, setReport] = useState<VeritasReport | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  const signedIn = Boolean(user);
  const words = countWords(text);
  const canRun =
    !scanning && (inputMode === "file" ? file !== null : words > 0);

  const stages = useMemo(() => {
    const s = ["Analyzing text with Python engine..."];
    if (signedIn && useWebScan) s.push("Searching the web for matching sources...");
    if (signedIn && useLlmReview) s.push("LLM forensic review...");
    return s;
  }, [signedIn, useWebScan, useLlmReview]);

  // Cycle stage copy while the scan runs (no progress events in the contract).
  useEffect(() => {
    if (!scanning) {
      setStageIndex(0);
      return;
    }
    setStageIndex(0);
    const timer = setInterval(
      () => setStageIndex((i) => (i + 1) % stages.length),
      2200,
    );
    return () => clearInterval(timer);
  }, [scanning, stages.length]);

  const acceptFile = (f: File | null) => {
    if (!f) return;
    if (f.size > MAX_FILE_BYTES) {
      toast.error("File is larger than the 10 MB limit.");
      return;
    }
    const ext = f.name.split(".").pop()?.toLowerCase();
    if (ext !== "pdf" && ext !== "docx" && ext !== "txt") {
      toast.error("Only PDF, DOCX and TXT files are supported.");
      return;
    }
    setFile(f);
    setInputMode("file");
    if (!title.trim()) setTitle(f.name.replace(/\.[^.]+$/, ""));
  };

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] ?? null;
    e.target.value = ""; // allow re-selecting the same file
    acceptFile(f);
  };

  /* Drag & drop on the whole Document input card (works in both modes). */
  const onCardDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (scanning) return;
    if (!dragActive) setDragActive(true);
  };
  const onCardDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragActive(false);
  };
  const onCardDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (scanning) return;
    acceptFile(e.dataTransfer.files?.[0] ?? null);
  };

  const loadSample = () => {
    setText(SAMPLE_TEXT);
    if (!title.trim()) setTitle(SAMPLE_TITLE);
  };

  const runScan = async () => {
    if (scanning) return;
    if (inputMode === "file") {
      if (!file) {
        toast.error("Upload a PDF, DOCX or TXT file first.");
        return;
      }
    } else if (!text.trim()) {
      toast.error("Paste some text to scan first.");
      return;
    }
    setScanning(true);
    setReport(null);
    try {
      let res: VeritasReport;
      if (inputMode === "file" && file) {
        const fd = new FormData();
        fd.append("file", file);
        fd.append("title", title.trim() || file.name);
        fd.append("useWebScan", String(signedIn && useWebScan));
        fd.append("useLlmReview", String(signedIn && useLlmReview));
        res = await apiFetch<VeritasReport>("/api/analyze", {
          method: "POST",
          body: fd,
        });
      } else {
        res = await apiFetch<VeritasReport>("/api/analyze", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: text.trim(),
            title: title.trim() || undefined,
            useWebScan: signedIn && useWebScan,
            useLlmReview: signedIn && useLlmReview,
          }),
        });
      }
      setReport(res);
      if (typeof window !== "undefined" && window.innerWidth < 1024) {
        resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Scan failed.");
    } finally {
      setScanning(false);
    }
  };

  return (
    <div className="grid w-full min-w-0 gap-6 lg:grid-cols-5">
      <div className="w-full min-w-0 space-y-6 lg:col-span-3">
        <Card
          className="relative overflow-hidden"
          onDragOver={onCardDragOver}
          onDragLeave={onCardDragLeave}
          onDrop={onCardDrop}
        >
          {/* Drop overlay — visible while a file hovers over the card. */}
          {dragActive && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[inherit] border-2 border-dashed border-blue-400 bg-blue-50/90 backdrop-blur-sm dark:bg-blue-950/85">
              <div className="flex flex-col items-center gap-2 text-center">
                <span className="flex size-12 items-center justify-center rounded-full bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-200">
                  <FileUp className="size-6" aria-hidden="true" />
                </span>
                <p className="text-sm font-semibold text-blue-800 dark:text-blue-100">
                  Drop your file to upload
                </p>
                <p className="text-xs text-blue-700/90 dark:text-blue-300/90">
                  PDF, DOCX or TXT — up to 10 MB
                </p>
              </div>
            </div>
          )}

          <CardHeader>
            <CardTitle className="flex items-center gap-2.5">
              <span className="icon-tile">
                <FileText className="size-4" aria-hidden="true" />
              </span>
              Document input
            </CardTitle>
            <CardDescription>
              Paste text or upload a PDF, DOCX or TXT file, then run the scan.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <InputModeSwitch
              mode={inputMode}
              onChange={setInputMode}
              disabled={scanning}
            />

            <div className="space-y-2">
              <Label htmlFor="doc-title">
                Title <span className="text-muted-foreground font-normal">(optional)</span>
              </Label>
              <Input
                id="doc-title"
                placeholder="Document title (e.g. Assignment-01.pdf)"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                disabled={scanning}
                className="h-10"
              />
            </div>

            {inputMode === "paste" ? (
              /* ---------- Paste-text editor with footer bar ---------- */
              <div className="border-border/90 focus-within:border-ring overflow-hidden rounded-lg border transition-colors">
                <Textarea
                  aria-label="Document text to scan"
                  placeholder="Paste or type the text you want to scan…"
                  className="min-h-[300px] resize-none rounded-none border-0 pb-12 shadow-none focus-visible:ring-0"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  disabled={scanning}
                />
                <div className="bg-muted/40 flex items-center justify-between gap-2 border-t px-2 py-1.5">
                  <p className="text-muted-foreground px-1.5 text-xs tabular-nums">
                    <span className="font-medium text-foreground">
                      {words.toLocaleString()}
                    </span>{" "}
                    words ·{" "}
                    <span className="font-medium text-foreground">
                      {text.length.toLocaleString()}
                    </span>{" "}
                    characters
                  </p>
                  <div className="flex items-center gap-1">
                    {words === 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={loadSample}
                        disabled={scanning}
                      >
                        <Sparkles className="size-3.5" aria-hidden="true" />
                        Try a sample
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => setText("")}
                        disabled={scanning}
                      >
                        <X className="size-3.5" aria-hidden="true" />
                        Clear
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            ) : file ? (
              /* ---------- Chosen-file card ---------- */
              <div className="rounded-xl border border-blue-200/80 bg-blue-50/50 p-3.5 dark:border-blue-800/60 dark:bg-blue-950/30">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="icon-tile shrink-0">
                    <FileText className="size-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{file.name}</p>
                    <p className="text-muted-foreground text-xs">
                      {formatBytes(file.size)} ·{" "}
                      {(file.name.split(".").pop() ?? "doc").toUpperCase()} document
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 text-xs"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={scanning}
                    >
                      Replace
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-8 rounded-full"
                      aria-label={`Remove file ${file.name}`}
                      onClick={() => setFile(null)}
                      disabled={scanning}
                    >
                      <X aria-hidden="true" />
                    </Button>
                  </div>
                </div>
                <p className="text-muted-foreground mt-2 flex items-center gap-1.5 text-xs">
                  <Check
                    className="size-3.5 shrink-0 text-blue-600 dark:text-blue-400"
                    aria-hidden="true"
                  />
                  Ready to scan — the text will be extracted automatically.
                </p>
              </div>
            ) : (
              /* ---------- Empty dropzone ---------- */
              <div
                role="button"
                tabIndex={0}
                aria-label="Upload a file: drag and drop or browse. PDF, DOCX or TXT up to 10 MB."
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                className="hover:border-blue-300 hover:bg-accent/40 flex cursor-pointer flex-col items-center gap-3 rounded-xl border-2 border-dashed border-border/90 px-6 py-8 text-center transition-all"
              >
                <span className="flex size-12 items-center justify-center rounded-full bg-blue-50 text-blue-600 ring-1 ring-blue-100 transition-transform duration-200 hover:scale-105 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900">
                  <FileUp className="size-5" aria-hidden="true" />
                </span>
                <div>
                  <p className="text-sm font-medium">
                    Drag &amp; drop, or{" "}
                    <span className="text-primary underline underline-offset-2">browse</span>
                  </p>
                  <p className="text-muted-foreground mt-1 text-xs">
                    PDF, DOCX or TXT — up to 10 MB
                  </p>
                </div>
                <div className="flex flex-wrap justify-center gap-1.5">
                  {["PDF", "DOCX", "TXT"].map((t) => (
                    <span
                      key={t}
                      className="text-muted-foreground rounded-md bg-muted px-2 py-0.5 text-[10px] font-semibold tracking-wide"
                    >
                      {t}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.docx,.txt"
              className="hidden"
              aria-hidden="true"
              tabIndex={-1}
              onChange={onFileChange}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2.5">
              <span className="icon-tile bg-amber-50 text-amber-700 ring-amber-100 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900">
                <Fingerprint className="size-4" aria-hidden="true" />
              </span>
              Forensic scan{" "}
              <span className="text-muted-foreground text-sm font-normal">(sign-in)</span>
            </CardTitle>
            <CardDescription>
              Optional extras that run on top of the free Python engine.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <SwitchRow
              icon={Globe}
              title="Web plagiarism scan"
              description="Search the live web for matching sources"
              checked={useWebScan}
              disabled={!signedIn || scanning}
              onToggle={setUseWebScan}
            />
            <SwitchRow
              icon={Bot}
              title="LLM AI review"
              description="Forensic language-model examination"
              checked={useLlmReview}
              disabled={!signedIn || scanning}
              onToggle={setUseLlmReview}
            />

            {signedIn ? (
              <div className="text-muted-foreground space-y-1.5 rounded-xl bg-muted/60 p-3.5 text-xs">
                <p className="flex items-center gap-1.5">
                  <KeyRound className="size-3.5 shrink-0" aria-hidden="true" />
                  LLM review:{" "}
                  {keys?.hasGroqKey
                    ? "will use YOUR Groq key"
                    : "no key saved — built-in fallback provider will be used"}
                </p>
                <p className="flex items-center gap-1.5">
                  <Globe className="size-3.5 shrink-0" aria-hidden="true" />
                  Web scan:{" "}
                  {keys?.hasSearchKey
                    ? `will use YOUR ${keys.searchProvider ?? "search"} key`
                    : "no key saved — built-in fallback provider will be used"}
                </p>
              </div>
            ) : (
              <Alert className="border-amber-300/70 bg-amber-50/70 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200 [&>svg]:text-amber-600 dark:[&>svg]:text-amber-400">
                <Lock aria-hidden="true" />
                <AlertTitle>Forensic scans are a signed-in feature</AlertTitle>
                <AlertDescription>
                  <p>
                    Create a free account and add your own Groq + Tavily API keys to unlock
                    web-wide plagiarism and LLM forensic review. The free Python engine below
                    always works without an account.
                  </p>
                  <Button
                    size="sm"
                    className="mt-2.5 h-11 px-5"
                    onClick={() => openAuth("register")}
                  >
                    Create account
                  </Button>
                </AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>

        <div className="space-y-2">
          <Button
            className="h-12 w-full bg-gradient-to-r from-blue-600 to-blue-500 text-base font-semibold text-white shadow-lg shadow-blue-600/25 hover:from-blue-700 hover:to-blue-600 dark:from-blue-500 dark:to-blue-400 dark:text-blue-950 dark:hover:from-blue-600 dark:hover:to-blue-500"
            onClick={() => void runScan()}
            disabled={!canRun}
          >
            {scanning ? (
              <>
                <Loader2 className="size-5 animate-spin" aria-hidden="true" />
                {stages[stageIndex]}
              </>
            ) : (
              <>
                <ScanSearch aria-hidden="true" />
                Run Scan
              </>
            )}
          </Button>
          {scanning && (
            <p className="text-muted-foreground text-center text-xs">
              Large documents with web + LLM enabled can take up to a minute.
            </p>
          )}
        </div>
      </div>

      <div ref={resultsRef} className="w-full min-w-0 scroll-mt-24 lg:col-span-2">
        {report ? (
          <ReportResults report={report} />
        ) : scanning ? (
          <Card className="border-dashed">
            <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
              <Loader2 className="text-muted-foreground size-8 animate-spin" aria-hidden="true" />
              <p className="text-sm font-medium">{stages[stageIndex]}</p>
              <p className="text-muted-foreground max-w-xs text-xs">
                The Python engine is profiling your document. Keep this tab open.
              </p>
            </CardContent>
          </Card>
        ) : (
          <ResultsEmpty />
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Paste / upload mode switch                                          */
/* ------------------------------------------------------------------ */

function InputModeSwitch({
  mode,
  onChange,
  disabled,
}: {
  mode: InputMode;
  onChange: (m: InputMode) => void;
  disabled: boolean;
}) {
  const options: { id: InputMode; label: string; icon: LucideIcon }[] = [
    { id: "paste", label: "Paste text", icon: ClipboardPaste },
    { id: "file", label: "Upload file", icon: FileUp },
  ];
  return (
    <div
      role="group"
      aria-label="Choose how to add your document"
      className="bg-muted inline-flex items-center gap-1 self-start rounded-lg p-1"
    >
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={mode === o.id}
          disabled={disabled}
          onClick={() => onChange(o.id)}
          className={cn(
            "flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-all disabled:opacity-60",
            mode === o.id
              ? "bg-background text-foreground shadow-sm ring-1 ring-black/5 dark:ring-white/10"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <o.icon className="size-3.5" aria-hidden="true" />
          {o.label}
        </button>
      ))}
    </div>
  );
}

function SwitchRow({
  icon: Icon,
  title,
  description,
  checked,
  disabled,
  onToggle,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onToggle: (v: boolean) => void;
}) {
  return (
    <div
      className={cn(
        "flex items-start justify-between gap-4 rounded-xl border p-3.5 transition-all",
        disabled ? "opacity-60" : "hover:bg-accent/40 hover:shadow-sm cursor-pointer",
      )}
      onClick={() => {
        if (!disabled) onToggle(!checked);
      }}
    >
      <div className="flex items-start gap-3">
        <span className="icon-tile size-9">
          <Icon className="size-4" aria-hidden="true" />
        </span>
        <div>
          <p className="text-sm font-medium">{title}</p>
          <p className="text-muted-foreground text-xs">{description}</p>
        </div>
      </div>
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onToggle}
        onClick={(e) => e.stopPropagation()}
        aria-label={title}
        className="mt-0.5"
      />
    </div>
  );
}

function ResultsEmpty() {
  return (
    <Card className="border-dashed">
      <CardContent className="flex flex-col items-center gap-2 py-10 text-center">
        <span className="mb-2 flex size-14 items-center justify-center rounded-full bg-blue-50 text-blue-500 ring-1 ring-blue-100 dark:bg-blue-950/50 dark:text-blue-400 dark:ring-blue-900">
          <FileSearch className="size-6" aria-hidden="true" />
        </span>
        <p className="font-medium">No report yet</p>
        <p className="text-muted-foreground max-w-xs text-sm">
          Run a scan to see AI-writing probability and plagiarism matches here
        </p>
        <div className="mt-4 w-full space-y-3 text-left">
          <div className="rounded-xl bg-muted/50 p-3.5">
            <p className="flex items-center gap-2 text-sm font-medium">
              <ScanSearch
                className="size-4 shrink-0 text-blue-600 dark:text-blue-400"
                aria-hidden="true"
              />
              Plagiarism engine
            </p>
            <p className="text-muted-foreground mt-1 text-xs">
              A free Python engine compares your text with the corpus library and reports
              similarity, matched sources and passages.
            </p>
          </div>
          <div className="rounded-xl bg-muted/50 p-3.5">
            <p className="flex items-center gap-2 text-sm font-medium">
              <Bot
                className="size-4 shrink-0 text-blue-600 dark:text-blue-400"
                aria-hidden="true"
              />
              AI detector
            </p>
            <p className="text-muted-foreground mt-1 text-xs">
              Stylometry heuristics estimate the chance the text was AI-generated; signed-in
              users get an extra LLM forensic review.
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
