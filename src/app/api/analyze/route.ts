import crypto from "crypto";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { getSessionUser, getOrCreateAnonId, setAnonCookie, ANON_COOKIE } from "@/lib/session";
import {
  orchestrateScan,
  extractPdfText,
  extractDocxText,
  countWords,
} from "@/lib/veritas-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Serverless platforms (e.g. Vercel) read this to allow the full pipeline.
export const maxDuration = 60;

const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10MB
const MAX_TEXT_CHARS = 500_000;

interface AnalyzeFlags {
  text: string;
  title?: string;
  useWebScan: boolean;
  useLlmReview: boolean;
}

function parseBoolFlag(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value === "true" || value === "1" || value === "on";
  return false;
}

/** Extract the submitted text (multipart file or JSON body) + flags. */
async function parseRequest(req: Request): Promise<AnalyzeFlags> {
  const contentType = req.headers.get("content-type") ?? "";

  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    const textField = form.get("text");
    const titleField = form.get("title");

    let text = "";
    let title = typeof titleField === "string" && titleField.trim() ? titleField.trim() : undefined;

    if (file && typeof file === "object" && "arrayBuffer" in file) {
      const blob = file as File;
      if (blob.size > MAX_FILE_BYTES) {
        throw new AnalyzeError("File too large (max 10MB).");
      }
      const buffer = Buffer.from(await blob.arrayBuffer());
      const lowerName = (blob.name ?? "").toLowerCase();
      const isPdf =
        blob.type === "application/pdf" || lowerName.endsWith(".pdf");
      const isDocx =
        blob.type ===
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
        lowerName.endsWith(".docx");
      if (isPdf) {
        // Surface extraction failures (scanned PDF, encrypted, empty) as 400s.
        try {
          text = await extractPdfText(buffer);
        } catch (e) {
          throw new AnalyzeError(
            e instanceof Error ? e.message : "PDF text extraction failed."
          );
        }
      } else if (isDocx) {
        try {
          text = extractDocxText(buffer);
        } catch (e) {
          throw new AnalyzeError(
            e instanceof Error ? e.message : "DOCX text extraction failed."
          );
        }
      } else {
        text = buffer.toString("utf8");
      }
      if (!title && blob.name) {
        title = blob.name.replace(/\.[^.]+$/, "");
      }
    } else if (typeof textField === "string" && textField.trim()) {
      text = textField;
    }

    return {
      text,
      title,
      useWebScan: parseBoolFlag(form.get("useWebScan")),
      useLlmReview: parseBoolFlag(form.get("useLlmReview")),
    };
  }

  const body = (await req.json().catch(() => null)) as {
    text?: string;
    title?: string;
    useWebScan?: unknown;
    useLlmReview?: unknown;
  } | null;
  if (!body) throw new AnalyzeError("Invalid JSON body.");

  return {
    text: typeof body.text === "string" ? body.text : "",
    title: typeof body.title === "string" && body.title.trim() ? body.title.trim() : undefined,
    useWebScan: parseBoolFlag(body.useWebScan),
    useLlmReview: parseBoolFlag(body.useLlmReview),
  };
}

class AnalyzeError extends Error {}

export async function POST(req: Request) {
  try {
    // --- parse input -------------------------------------------------------
    let flags: AnalyzeFlags;
    try {
      flags = await parseRequest(req);
    } catch (e) {
      if (e instanceof AnalyzeError) {
        return NextResponse.json({ error: e.message }, { status: 400 });
      }
      return NextResponse.json(
        { error: "Could not read the upload. PDF text extraction may have failed." },
        { status: 400 }
      );
    }

    const text = flags.text;
    if (!text || !text.trim()) {
      return NextResponse.json(
        { error: "No text provided. Send JSON {text} or multipart with a file/`text` field." },
        { status: 400 }
      );
    }
    if (text.length > MAX_TEXT_CHARS) {
      return NextResponse.json(
        { error: `Text too long (max ${MAX_TEXT_CHARS.toLocaleString()} characters).` },
        { status: 400 }
      );
    }

    // --- session + gating --------------------------------------------------
    const session = await getSessionUser();
    // Gating: forensic features require an authenticated session.
    const useWebScan = Boolean(session) && flags.useWebScan;
    const useLlmReview = Boolean(session) && flags.useLlmReview;

    // Anonymous tracking id (cookie set on the response if newly generated).
    const c = await cookies();
    const isNewAnon = !c.get(ANON_COOKIE)?.value;
    const anonId = await getOrCreateAnonId();

    console.log(
      `[analyze] words=${countWords(text)} chars=${text.length} ` +
        `session=${session ? session.email : "anonymous"} useWebScan=${useWebScan} useLlmReview=${useLlmReview}`
    );

    // --- run pipeline ------------------------------------------------------
    const report = await orchestrateScan({
      text,
      title: flags.title,
      useWebScan,
      useLlmReview,
      user: session,
    });

    // Surface gating in the report when forensic flags were requested anonymously.
    if (!session && (flags.useWebScan || flags.useLlmReview)) {
      report.warnings.unshift(
        "forensic_disabled_anonymous: Web Plagiarism Scan and LLM AI Review require an account — sign in (and optionally add API keys) to unlock them."
      );
    }

    // --- persist -----------------------------------------------------------
    try {
      await db.scan.create({
        data: {
          id: report.id,
          userId: session?.id ?? null,
          anonId: session ? null : anonId,
          title: report.title,
          wordCount: report.wordCount,
          textExcerpt: text.slice(0, 500),
          resultJson: JSON.stringify(report),
        },
      });
    } catch (e) {
      // Persistence failure should not lose the report for the caller.
      console.error("[analyze] failed to persist scan:", e);
    }

    if (isNewAnon) await setAnonCookie(anonId);

    console.log(
      `[analyze] done id=${report.id} ai.finalScore=${report.ai.finalScore} ` +
        `plagiarism=${report.plagiarism.similarityIndex} llmProvider=${report.ai.llmProvider} ` +
        `searchProvider=${report.plagiarism.searchProvider} warnings=${report.warnings.length}`
    );

    return NextResponse.json(report);
  } catch (e) {
    console.error("[analyze] pipeline error:", e);
    return NextResponse.json(
      {
        error: `Analysis failed: ${e instanceof Error ? e.message : "unknown error"}`,
      },
      { status: 502 }
    );
  }
}
