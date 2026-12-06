"use client";

// Corpus Library tab: browse reference documents (GET /api/corpus), add new
// ones (POST /api/corpus, >= 200 words) and delete with confirmation.

import { useCallback, useEffect, useState } from "react";
import { ExternalLink, FilePlus2, FileText, Library, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, countWords, jsonInit } from "./api";
import type { CorpusDocInfo } from "@/lib/veritas-types";

const MIN_WORDS = 200;

export default function CorpusTab() {
  const [docs, setDocs] = useState<CorpusDocInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [formTitle, setFormTitle] = useState("");
  const [formText, setFormText] = useState("");
  const [formUrl, setFormUrl] = useState("");
  const [adding, setAdding] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<CorpusDocInfo | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    setDocs(null);
    try {
      const data = await apiFetch<{ docs: CorpusDocInfo[] }>("/api/corpus", {
        cache: "no-store",
      });
      setDocs(data.docs);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not load the corpus library.";
      setError(msg);
      toast.error(msg);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const addWords = countWords(formText);
  const canAdd =
    !adding && formTitle.trim().length > 0 && addWords >= MIN_WORDS;

  const submitAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAdd) return;
    setAdding(true);
    try {
      await apiFetch<{ ok: boolean }>("/api/corpus", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: formTitle.trim(),
          text: formText.trim(),
          url: formUrl.trim() || undefined,
        }),
      });
      toast.success("Document added to the corpus library.");
      setAddOpen(false);
      setFormTitle("");
      setFormText("");
      setFormUrl("");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not add the document.");
    } finally {
      setAdding(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiFetch<{ ok: boolean }>(
        "/api/corpus",
        jsonInit("DELETE", { id: deleteTarget.id }),
      );
      toast.success(`Deleted "${deleteTarget.title}".`);
      setDeleteTarget(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete the document.");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Corpus library</CardTitle>
        <CardDescription>
          Reference documents the free Python plagiarism engine checks against. Longer, more
          diverse corpora mean sharper matches.
        </CardDescription>
        <CardAction>
          <Button className="h-11" onClick={() => setAddOpen(true)}>
            <FilePlus2 aria-hidden="true" />
            Add document
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {docs === null && !error ? (
          <div className="space-y-2">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-[68px] w-full rounded-lg" />
            ))}
          </div>
        ) : error && docs === null ? (
          <Alert variant="destructive">
            <AlertDescription>
              {error}
              <Button variant="outline" size="sm" className="mt-2 h-11" onClick={() => void load()}>
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        ) : docs && docs.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-12 text-center">
            <span className="mb-2 flex size-14 items-center justify-center rounded-full bg-blue-50 text-blue-500 ring-1 ring-blue-100 dark:bg-blue-950/50 dark:text-blue-400 dark:ring-blue-900">
              <Library className="size-6" aria-hidden="true" />
            </span>
            <p className="font-medium">The corpus is empty</p>
            <p className="text-muted-foreground max-w-sm text-sm">
              Add a reference document (200 words or more) so the plagiarism engine has
              something to compare against.
            </p>
            <Button className="mt-2 h-11" onClick={() => setAddOpen(true)}>
              <FilePlus2 aria-hidden="true" />
              Add document
            </Button>
          </div>
        ) : docs ? (
          <ul className="scroll-slim max-h-[560px] space-y-2.5 overflow-y-auto pr-1">
            {docs.map((doc) => (
              <li
                key={doc.id}
                className="hover:bg-accent/40 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border p-4 transition-colors"
              >
                <span className="bg-muted text-muted-foreground flex size-10 shrink-0 items-center justify-center rounded-lg">
                  <FileText className="size-4" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1 basis-56">
                  <p className="truncate text-sm font-medium">{doc.title}</p>
                  <p className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    <Badge variant={doc.source === "web" ? "outline" : "secondary"}>
                      {doc.source}
                    </Badge>
                    <span>{doc.words} words</span>
                    {doc.url && (
                      <a
                        href={doc.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Open source for ${doc.title}`}
                        title={doc.url}
                        className="inline-flex items-center gap-1 hover:underline"
                      >
                        <ExternalLink className="size-3" aria-hidden="true" />
                        source
                      </a>
                    )}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-muted-foreground hover:text-destructive size-11"
                  aria-label={`Delete document ${doc.title}`}
                  onClick={() => setDeleteTarget(doc)}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </CardContent>

      {/* Add document */}
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Add a corpus document</DialogTitle>
            <DialogDescription>
              Paste at least {MIN_WORDS} words. The engine hot-reloads the corpus, so the new
              document is used by the very next scan.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submitAdd} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="corpus-title">Title</Label>
              <Input
                id="corpus-title"
                placeholder="e.g. Wikipedia — Plagiarism"
                value={formTitle}
                onChange={(e) => setFormTitle(e.target.value)}
                disabled={adding}
                required
              />
            </div>
            <div className="relative space-y-2">
              <Label htmlFor="corpus-text">Text</Label>
              <Textarea
                id="corpus-text"
                className="min-h-[220px] pb-10"
                placeholder={`Paste the full text (${MIN_WORDS}+ words)...`}
                value={formText}
                onChange={(e) => setFormText(e.target.value)}
                disabled={adding}
                required
              />
              <Badge
                variant={addWords >= MIN_WORDS ? "secondary" : "destructive"}
                className="pointer-events-none absolute right-3 bottom-3"
              >
                {addWords} / {MIN_WORDS} words
              </Badge>
            </div>
            <div className="space-y-2">
              <Label htmlFor="corpus-url">
                Source URL <span className="text-muted-foreground font-normal">(optional)</span>
              </Label>
              <Input
                id="corpus-url"
                type="url"
                inputMode="url"
                placeholder="https://example.com/article"
                value={formUrl}
                onChange={(e) => setFormUrl(e.target.value)}
                disabled={adding}
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                className="h-11"
                onClick={() => setAddOpen(false)}
                disabled={adding}
              >
                Cancel
              </Button>
              <Button type="submit" className="h-11" disabled={!canAdd}>
                {adding && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                Add document
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation */}
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(o) => {
          if (!o) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete document?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes {deleteTarget ? `"${deleteTarget.title}"` : "the document"}{" "}
              from the corpus library. Existing scan reports are not affected.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="h-11 bg-red-600 text-white hover:bg-red-700"
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault();
                void confirmDelete();
              }}
            >
              {deleting && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
