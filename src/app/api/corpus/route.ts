import fs from "fs/promises";
import path from "path";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CORPUS_PATH = path.join(process.cwd(), "db", "corpus.json");
const MIN_DOC_WORDS = 200;

interface CorpusDoc {
  id: string;
  title: string;
  source: string;
  url: string | null;
  text: string;
}

async function readCorpus(): Promise<CorpusDoc[]> {
  try {
    const raw = await fs.readFile(CORPUS_PATH, "utf8");
    const parsed = JSON.parse(raw) as CorpusDoc[];
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    console.error("[corpus] failed to read corpus.json:", e);
    return [];
  }
}

async function writeCorpus(docs: CorpusDoc[]): Promise<void> {
  await fs.writeFile(CORPUS_PATH, `${JSON.stringify(docs, null, 2)}\n`, "utf8");
}

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Detect a read-only filesystem (serverless hosts like Vercel). */
function isReadOnlyFsError(e: unknown): boolean {
  const code = (e as { code?: string } | null)?.code;
  return code === "EROFS" || code === "EACCES" || code === "EPERM";
}
const READONLY_MESSAGE =
  "Corpus editing needs a persistent filesystem, which is not available on this deployment. " +
  "The built-in corpus still powers plagiarism screening; self-host the app to edit the corpus.";

/** GET /api/corpus — corpus docs with word counts (no full text). */
export async function GET() {
  try {
    const docs = await readCorpus();
    return NextResponse.json({
      docs: docs.map((d) => ({
        id: d.id,
        title: d.title,
        source: d.source,
        url: d.url,
        words: countWords(d.text ?? ""),
      })),
    });
  } catch (e) {
    console.error("[corpus] GET error:", e);
    return NextResponse.json({ error: "Failed to read corpus." }, { status: 500 });
  }
}

/** POST /api/corpus — append a new corpus document (>= 200 words required). */
export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => null)) as {
      title?: string;
      text?: string;
      url?: string;
    } | null;

    const title = (body?.title ?? "").trim();
    const text = (body?.text ?? "").trim();
    const url = (body?.url ?? "").trim() || null;

    if (!title) {
      return NextResponse.json({ error: "A title is required." }, { status: 400 });
    }
    if (countWords(text) < MIN_DOC_WORDS) {
      return NextResponse.json(
        { error: `Corpus documents must contain at least ${MIN_DOC_WORDS} words.` },
        { status: 400 }
      );
    }

    const docs = await readCorpus();
    docs.push({
      id: `user-${Date.now()}`,
      title,
      source: "corpus",
      url,
      text,
    });
    try {
      await writeCorpus(docs);
    } catch (e) {
      if (isReadOnlyFsError(e)) {
        return NextResponse.json({ error: READONLY_MESSAGE }, { status: 500 });
      }
      throw e;
    }

    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[corpus] POST error:", e);
    return NextResponse.json({ error: "Failed to add corpus document." }, { status: 500 });
  }
}

/** DELETE /api/corpus — remove a corpus document by id. */
export async function DELETE(req: Request) {
  try {
    const body = (await req.json().catch(() => null)) as { id?: string } | null;
    const id = (body?.id ?? "").trim();
    if (!id) {
      return NextResponse.json({ error: "A document id is required." }, { status: 400 });
    }

    const docs = await readCorpus();
    const next = docs.filter((d) => d.id !== id);
    if (next.length === docs.length) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    try {
      await writeCorpus(next);
    } catch (e) {
      if (isReadOnlyFsError(e)) {
        return NextResponse.json({ error: READONLY_MESSAGE }, { status: 500 });
      }
      throw e;
    }

    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[corpus] DELETE error:", e);
    return NextResponse.json({ error: "Failed to delete corpus document." }, { status: 500 });
  }
}
