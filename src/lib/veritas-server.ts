import crypto from "crypto";
import { unzipSync } from "fflate";
import { db } from "@/lib/db";
import {
  runAiDetection,
  runPlagiarismDetection,
  type HeuristicAiResponse,
  type PlagiarismResponse,
} from "@/lib/detector";
import type { SessionUser } from "@/lib/session";
import type { VeritasReport } from "@/lib/veritas-types";

/**
 * VeritasScan server-side orchestration:
 *  - detector microservice calls (heuristic AI + plagiarism)
 *  - PDF/DOCX text extraction (pure JS: unpdf + fflate, no system binaries)
 *  - LLM AI review (Groq BYOK or built-in fallback provider)
 *  - Web plagiarism scan (Tavily / SerpAPI BYOK or built-in fallback search)
 *  - Full pipeline assembly into a VeritasReport
 */

/**
 * The built-in fallback provider is only available in the original
 * development environment. On other hosts (e.g. Vercel) the forensic
 * stages require BYOK keys.
 */
const BUILTIN_PROVIDER_AVAILABLE = !process.env.VERCEL;

// ---------------------------------------------------------------------------
// Shared shapes
// ---------------------------------------------------------------------------

export interface ExtraDoc {
  id: string;
  title: string;
  url: string | null;
  text: string;
}

export interface LlmReview {
  score: number;
  verdict: string;
  reasoning: string;
  evidence: string[];
}

export interface WebScanResult {
  extraDocs: ExtraDoc[];
  pagesFetched: number;
}

export interface UserKeys {
  groqKey: string | null;
  searchKey: string | null;
  searchProvider: "tavily" | "serpapi";
}

export interface OrchestrateInput {
  text: string;
  title?: string;
  useWebScan: boolean;
  useLlmReview: boolean;
  user: SessionUser | null;
}

// ---------------------------------------------------------------------------
// Detection engine (Python microservice, see mini-services/detector-service)
// ---------------------------------------------------------------------------

/** Heuristic AI-writing detection via the detector microservice. */
export async function runHeuristicAi(text: string): Promise<HeuristicAiResponse> {
  return runAiDetection(text);
}

/** Plagiarism detection against the corpus + optional web documents. */
export function runPlagiarism(
  text: string,
  extraDocs?: ExtraDoc[]
): Promise<PlagiarismResponse> {
  return runPlagiarismDetection(text, extraDocs);
}

// ---------------------------------------------------------------------------
// PDF extraction (unpdf - pdf.js compiled for serverless runtimes)
// ---------------------------------------------------------------------------

/** Extract text from a PDF buffer. Throws if fewer than 20 words were found. */
export async function extractPdfText(buffer: Buffer): Promise<string> {
  let raw: string;
  try {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const result = await extractText(pdf, { mergePages: true });
    raw = (Array.isArray(result.text) ? result.text.join("\n\n") : result.text) ?? "";
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`Could not read the PDF: ${msg.slice(0, 200)}`);
  }
  const text = raw.replace(/\f/g, "\n").trim();
  if (countWords(text) < 20) {
    throw new Error(
      "Could not extract enough text from the PDF (fewer than 20 words). Is it a scanned/image PDF?"
    );
  }
  return text;
}

// ---------------------------------------------------------------------------
// DOCX extraction (Office Open XML - reads word/document.xml from the zip)
// ---------------------------------------------------------------------------

const XML_ENTITY_RE = /&#x([0-9a-fA-F]+);|&#(\d+);|&lt;|&gt;|&quot;|&apos;|&amp;/g;

function decodeXmlEntities(s: string): string {
  return s.replace(XML_ENTITY_RE, (match, hex, dec) => {
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    if (dec) return String.fromCodePoint(parseInt(dec, 10));
    switch (match) {
      case "&lt;": return "<";
      case "&gt;": return ">";
      case "&quot;": return '"';
      case "&apos;": return "'";
      default: return "&";
    }
  });
}

/** Extract text from a .docx buffer. Paragraphs are joined with blank lines. Throws if < 20 words. */
export function extractDocxText(buffer: Buffer): string {
  const XML_FILE = "word/document.xml";
  let xml: string;
  try {
    const entries = unzipSync(new Uint8Array(buffer), {
      filter: (file) => file.name === XML_FILE,
    });
    const data = entries[XML_FILE];
    if (!data) throw new Error("not a valid .docx (missing word/document.xml)");
    xml = new TextDecoder("utf-8").decode(data);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`Could not read the DOCX: ${msg.slice(0, 200)}`);
  }

  // Iterate every paragraph (covers body text and table cells).
  const paragraphs: string[] = [];
  const paraRe = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p\s*>/g;
  let paraMatch: RegExpExecArray | null;
  while ((paraMatch = paraRe.exec(xml)) !== null) {
    const body = paraMatch[1];
    const textRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t\s*>/g;
    let para = "";
    let textMatch: RegExpExecArray | null;
    while ((textMatch = textRe.exec(body)) !== null) {
      para += decodeXmlEntities(textMatch[1]);
    }
    para = para.trim();
    if (para) paragraphs.push(para);
  }

  const text = paragraphs.join("\n\n");
  if (countWords(text) < 20) {
    throw new Error("Could not extract enough text from the DOCX (fewer than 20 words).");
  }
  return text;
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function clampScore(n: unknown): number {
  const v = typeof n === "number" && Number.isFinite(n) ? n : 0;
  return Math.max(0, Math.min(100, Math.round(v)));
}

const STOPWORDS = new Set(
  ("a an and are as at be been being but by can could did do does for from had has have how i if in into is it its may might " +
    "must no not of on or our shall should so some such than that the their them then there these they this those to was we " +
    "were what when where which while who whom will with would you your about above after again against all also am any " +
    "because before below between both during each few more most other over own same too under until up very what whom why")
    .split(" ")
);

function tokenizeContentWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 4 && !/^\d+$/.test(w) && !STOPWORDS.has(w));
}

/** Build the document-wide content-word frequency map (for rarity scoring). */
function buildDocWordFreq(text: string): Map<string, number> {
  const freq = new Map<string, number>();
  for (const w of tokenizeContentWords(text)) {
    freq.set(w, (freq.get(w) ?? 0) + 1);
  }
  return freq;
}

function splitSentences(text: string): string[] {
  try {
    const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
    return Array.from(segmenter.segment(text), (s) => s.segment.trim()).filter(Boolean);
  } catch {
    return text
      .replace(/\s+/g, " ")
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
}

/**
 * Pick up to 3 distinctive sentences for web search: 60-400 chars, >= 8 unique
 * content words, scored by rare-word density, spread across beginning/middle/end.
 */
export function pickSearchSentences(text: string, count = 3): string[] {
  const sentences = splitSentences(text);
  if (!sentences.length) return [];
  const docFreq = buildDocWordFreq(text);

  interface Candidate {
    sentence: string;
    ratio: number;
    score: number;
  }

  const candidates: Candidate[] = [];
  sentences.forEach((sentence, i) => {
    if (sentence.length < 60 || sentence.length > 400) return;
    const words = tokenizeContentWords(sentence);
    const uniqueWords = new Set(words);
    if (uniqueWords.size < 8) return;
    let rare = 0;
    for (const w of words) if ((docFreq.get(w) ?? 0) <= 1) rare++;
    candidates.push({
      sentence,
      ratio: sentences.length > 1 ? i / (sentences.length - 1) : 0,
      score: rare / Math.max(1, words.length),
    });
  });
  if (!candidates.length) return [];

  // One best sentence from each third of the document.
  const picked: Candidate[] = [];
  const thirds: Candidate[][] = [[], [], []];
  for (const c of candidates) {
    const idx = c.ratio < 1 / 3 ? 0 : c.ratio < 2 / 3 ? 1 : 2;
    thirds[idx].push(c);
  }
  for (const group of thirds) {
    if (picked.length >= count) break;
    const best = group.sort((a, b) => b.score - a.score)[0];
    if (best) picked.push(best);
  }
  // Fill any remaining slots from the global top scorer not yet picked.
  if (picked.length < count) {
    for (const c of [...candidates].sort((a, b) => b.score - a.score)) {
      if (picked.length >= count) break;
      if (!picked.some((p) => p.sentence === c.sentence)) picked.push(c);
    }
  }
  return picked.slice(0, count).map((c) => c.sentence);
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

// ---------------------------------------------------------------------------
// LLM AI review (BYOK Groq or built-in fallback provider)
// ---------------------------------------------------------------------------

const FORENSIC_PROMPT = `You are a forensic linguist and AI-content analyst working for a plagiarism/AI-detection service. Analyze the document given below and estimate the probability that it was generated, wholly or partially, by a large language model (LLM) such as ChatGPT, Claude, Gemini, or Llama.

Output a score from 0 to 100, where 0 = certainly human-written and 100 = certainly AI-generated.

CALIBRATION RULES (follow strictly):
- Formal, academic, well-organized prose is NOT automatically AI-generated. Many competent humans write formally. Never raise the score merely because the text is polished, neutral, exhaustive, or structured with headings.
- Look for GENUINE LLM fingerprints, for example: mechanical high-frequency use of formulaic connectives ("Moreover", "Furthermore", "In conclusion", "Additionally"); uniformly sized paragraphs and sentence-length monotony; generic hedged filler with no concrete referent ("plays a crucial role", "it is important to note that", "a testament to"); perfectly parallel bullet or numbered lists whose items share identical grammatical templates; long stretches with zero authorial voice, personal anecdote, or idiosyncratic phrasing; abstract noun stacks ("landscape", "paradigm", "holistic", "seamless") used without specificity; a conclusion that merely restates the introduction in summary form.
- Signals that indicate HUMAN authorship and must LOWER the score: concrete facts, dates, figures, citations, or local details a generic answer would not contain; grammatical imperfections or typos; uneven paragraph structure; personal perspective or first-person experience; idiosyncratic or regionally specific word choice; abrupt digressions; verbatim quotations from real named sources.
- Judge the document as a whole. If authorship appears mixed, score the dominant share and explain the mixture.
- If you find NO genuine LLM fingerprints, say so explicitly and give a low score.

You MUST respond with STRICT JSON only: no markdown fences, no commentary before or after the JSON. Exact schema:
{"score": <integer 0-100>, "verdict": "<one short sentence verdict>", "reasoning": "<2-5 sentences explaining your decision>", "evidence": ["<short verbatim quote from the document> — <brief note why it supports your verdict>", ...]}

Every item in "evidence" MUST contain a verbatim substring quoted from the provided document (2-5 items). Do not invent quotes.`;

interface ChatCompletionLike {
  choices?: { message?: { content?: string | null } }[];
}

function buildExcerpt(text: string): string {
  if (text.length <= 24_000) return text;
  const sliceLen = 8_000;
  const start = text.slice(0, sliceLen);
  const midStart = Math.floor(text.length / 2 - sliceLen / 2);
  const middle = text.slice(midStart, midStart + sliceLen);
  const end = text.slice(text.length - sliceLen);
  return `${start}\n\n[...omitted...]\n\n${middle}\n\n[...omitted...]\n\n${end}`;
}

function parseLlmReply(reply: string): LlmReview | null {
  try {
    let t = reply.trim();
    // Strip markdown code fences if the model added them anyway.
    t = t.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "");
    // Extract the first {...} block (greedy to last }, then fall back to lazy).
    let jsonStr = t.match(/\{[\s\S]*\}/)?.[0];
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonStr ?? "");
    } catch {
      jsonStr = t.match(/\{[\s\S]*?\}/)?.[0];
      parsed = JSON.parse(jsonStr ?? "");
    }
    if (typeof parsed !== "object" || parsed === null) return null;
    const obj = parsed as Record<string, unknown>;
    const evidence = Array.isArray(obj.evidence)
      ? obj.evidence.map((e) => String(e)).filter((e) => e.trim().length > 0)
      : [];
    return {
      score: clampScore(obj.score),
      verdict: String(obj.verdict ?? "").slice(0, 300) || "AI review verdict unavailable",
      reasoning: String(obj.reasoning ?? "").slice(0, 4000),
      evidence: evidence.slice(0, 6),
    };
  } catch (e) {
    console.error("[veritas] failed to parse LLM reply as JSON:", e);
    return null;
  }
}

/**
 * Forensic LLM review of the text. Uses the user's Groq key when provided,
 * otherwise the built-in fallback provider. Returns null on ANY failure.
 */
export async function runLlmReview(
  text: string,
  groqKey: string | null
): Promise<{ review: LlmReview; provider: "groq" | "builtin" } | null> {
  const excerpt = buildExcerpt(text);
  try {
    let reply = "";
    if (groqKey) {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${groqKey}`,
        },
        body: JSON.stringify({
          model: "llama-3.3-70b-versatile",
          temperature: 0.1,
          max_tokens: 1500,
          messages: [
            { role: "system", content: FORENSIC_PROMPT },
            { role: "user", content: excerpt },
          ],
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`Groq API error ${res.status}: ${body.slice(0, 300)}`);
      }
      const data = (await res.json()) as ChatCompletionLike;
      reply = data.choices?.[0]?.message?.content ?? "";
    } else if (BUILTIN_PROVIDER_AVAILABLE) {
      const ZAI = (await import("z-ai-web-dev-sdk")).default;
      const zai = await ZAI.create();
      const completion = (await zai.chat.completions.create({
        messages: [
          { role: "assistant", content: FORENSIC_PROMPT },
          { role: "user", content: excerpt },
        ],
        thinking: { type: "disabled" },
        temperature: 0.1,
      })) as unknown as ChatCompletionLike;
      reply = completion.choices?.[0]?.message?.content ?? "";
    } else {
      throw new Error(
        "no Groq API key saved and the built-in LLM provider is unavailable on this deployment"
      );
    }
    if (!reply.trim()) throw new Error("LLM returned an empty response");
    const review = parseLlmReply(reply);
    if (!review) throw new Error("LLM reply did not contain valid JSON");
    return { review, provider: groqKey ? "groq" : "builtin" };
  } catch (e) {
    console.error(
      "[veritas] LLM review failed:",
      e instanceof Error ? e.message : e,
      `- provider: ${groqKey ? "groq" : "builtin"}`
    );
    return null;
  }
}

// ---------------------------------------------------------------------------
// Web plagiarism scan (BYOK Tavily/SerpAPI or built-in fallback search)
// ---------------------------------------------------------------------------

const MAX_WEB_PAGES = 2;
const MIN_PAGE_WORDS = 300;
const PAGE_TRUNCATE_CHARS = 6000;

interface WebSearchHit {
  url?: string;
  name?: string;
  title?: string;
  snippet?: string;
  content?: string;
  raw_content?: string;
}

function isHttpUrl(url: string | undefined | null): url is string {
  return typeof url === "string" && /^https?:\/\//i.test(url);
}

function searchQueryFor(sentence: string): string {
  // Strip punctuation-heavy quotes and cap length: very long quoted phrases are
  // rejected by search backends (422) and quoting hurts recall.
  const cleaned = sentence
    .replace(/["""]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 90);
  const cutAt = cleaned.lastIndexOf(" ");
  return cutAt > 40 ? cleaned.slice(0, cutAt) : cleaned;
}

function usablePage(title: string, url: string, raw: string): ExtraDoc | null {
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text || countWords(text) < MIN_PAGE_WORDS) return null; // skip snippets
  return {
    id: "web-page",
    title: (title || url || "Web source").slice(0, 200),
    url,
    text: text.slice(0, PAGE_TRUNCATE_CHARS),
  };
}

async function fetchSerpapiPage(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; VeritasScan/1.0)" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    return stripHtml(html);
  } catch {
    return null;
  }
}

/**
 * Run a web plagiarism scan: pick distinctive sentences, query the search
 * provider, fetch page texts, and return them as extraDocs for the detector.
 * Never throws — returns { extraDocs: [], pagesFetched: 0 } on total failure.
 */
export async function runWebScan(
  text: string,
  searchKey: string | null,
  searchProvider: "tavily" | "serpapi" | "builtin"
): Promise<WebScanResult> {
  const queries = pickSearchSentences(text).map(searchQueryFor);
  if (!queries.length) return { extraDocs: [], pagesFetched: 0 };

  // Resolve the search mode up front; on hosts without the built-in fallback
  // (e.g. Vercel) a saved provider key is required.
  const mode:
    | { kind: "tavily"; key: string }
    | { kind: "serpapi"; key: string }
    | { kind: "builtin" }
    | { kind: "none" } = searchKey
    ? searchProvider === "serpapi"
      ? { kind: "serpapi", key: searchKey }
      : { kind: "tavily", key: searchKey }
    : BUILTIN_PROVIDER_AVAILABLE
      ? { kind: "builtin" }
      : { kind: "none" };
  if (mode.kind === "none") return { extraDocs: [], pagesFetched: 0 };

  const pages: ExtraDoc[] = [];
  const seenUrls = new Set<string>();
  let zai: Awaited<ReturnType<(typeof import("z-ai-web-dev-sdk"))["default"]["create"]>> | null = null;

  const addPage = (title: string, url: string | null, raw: string): boolean => {
    if (!url || seenUrls.has(url)) return false;
    const doc = usablePage(title, url, raw);
    if (!doc) return false;
    seenUrls.add(url);
    pages.push({ ...doc, id: `web-${pages.length}` });
    return true;
  };

  for (const query of queries) {
    if (pages.length >= MAX_WEB_PAGES) break;
    try {
      if (mode.kind === "tavily") {
        const res = await fetch("https://api.tavily.com/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            api_key: mode.key,
            query,
            max_results: 4,
            include_raw_content: true,
          }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) throw new Error(`Tavily error ${res.status}`);
        const data = (await res.json()) as { results?: WebSearchHit[] };
        for (const hit of data.results ?? []) {
          if (pages.length >= MAX_WEB_PAGES) break;
          if (!isHttpUrl(hit.url)) continue;
          const raw = hit.raw_content ?? hit.content ?? "";
          addPage(hit.title ?? hit.url, hit.url, raw);
        }
      } else if (mode.kind === "serpapi") {
        const apiUrl =
          `https://serpapi.com/search.json?api_key=${encodeURIComponent(mode.key)}` +
          `&q=${encodeURIComponent(query)}&num=4`;
        const res = await fetch(apiUrl, { signal: AbortSignal.timeout(15_000) });
        if (!res.ok) throw new Error(`SerpAPI error ${res.status}`);
        const data = (await res.json()) as {
          organic_results?: { title?: string; link?: string; snippet?: string }[];
        };
        for (const hit of data.organic_results ?? []) {
          if (pages.length >= MAX_WEB_PAGES) break;
          if (!isHttpUrl(hit.link)) continue;
          // Try the full page first; snippets rarely reach 300 words.
          const pageText = (await fetchSerpapiPage(hit.link)) ?? hit.snippet ?? "";
          addPage(hit.title ?? hit.link, hit.link, pageText);
        }
      } else {
        // Built-in fallback provider: web_search + page_reader
        // (original development environment only).
        if (!zai) {
          const ZAI = (await import("z-ai-web-dev-sdk")).default;
          zai = await ZAI.create();
        }
        const hits = (await zai.functions.invoke("web_search", {
          query,
          num: 5,
        })) as unknown as WebSearchHit[];
        const topUrls: string[] = [];
        for (const hit of hits ?? []) {
          if (isHttpUrl(hit.url) && !topUrls.includes(hit.url)) topUrls.push(hit.url);
          if (topUrls.length >= 2) break;
        }
        for (const url of topUrls) {
          if (pages.length >= MAX_WEB_PAGES) break;
          try {
            const page = (await zai.functions.invoke("page_reader", { url })) as unknown as {
              data?: { html?: string; title?: string };
            };
            const html = page?.data?.html ?? "";
            addPage(page?.data?.title ?? url, url, stripHtml(html));
          } catch (e) {
            console.error(`[veritas] page_reader failed for ${url}:`, e instanceof Error ? e.message : e);
          }
        }
      }
    } catch (e) {
      // Skip failed provider calls, keep scanning.
      console.error(
        `[veritas] web scan query failed (${searchProvider}):`,
        e instanceof Error ? e.message : e
      );
    }
  }

  return { extraDocs: pages, pagesFetched: pages.length };
}

// ---------------------------------------------------------------------------
// Keys loading
// ---------------------------------------------------------------------------

/** Load + decrypt a user's stored API keys. Returns nulls when absent. */
export async function loadUserKeys(userId: string | null): Promise<UserKeys> {
  if (!userId) return { groqKey: null, searchKey: null, searchProvider: "tavily" };
  const rows = await db.apiKey.findMany({ where: { userId } });
  const { decryptSecret } = await import("@/lib/crypto");
  let groqKey: string | null = null;
  let searchKey: string | null = null;
  let searchProvider: "tavily" | "serpapi" = "tavily";
  for (const row of rows) {
    try {
      if (row.type === "groq") groqKey = decryptSecret(row.encrypted);
      if (row.type === "search") {
        searchKey = decryptSecret(row.encrypted);
        searchProvider = row.provider === "serpapi" ? "serpapi" : "tavily";
      }
    } catch (e) {
      console.error(`[veritas] failed to decrypt key row ${row.id} (${row.type}):`, e);
    }
  }
  return { groqKey, searchKey, searchProvider };
}

// ---------------------------------------------------------------------------
// Full orchestration
// ---------------------------------------------------------------------------

/**
 * Run the complete VeritasScan pipeline and assemble a VeritasReport.
 * Pure (no DB writes) — the analyze route persists the returned report.
 *
 * Pipeline:
 *  1. heuristic AI + (web scan if enabled) + (LLM review if enabled) in parallel
 *  2. plagiarism detection — after web scan so fetched pages become extraDocs
 *  3. blend scores: finalScore = 0.6*heuristic + 0.4*llm (heuristic alone if no LLM)
 */
export async function orchestrateScan(input: OrchestrateInput): Promise<VeritasReport> {
  const { text, title, user } = input;
  const warnings: string[] = [];

  // Defense-in-depth gating: forensic stages require a session.
  const useWebScan = Boolean(user) && input.useWebScan;
  const useLlmReview = Boolean(user) && input.useLlmReview;
  if (!user && (input.useWebScan || input.useLlmReview)) {
    warnings.push(
      "forensic_disabled_anonymous: Web Plagiarism Scan and LLM AI Review require an account — sign in (and optionally add API keys) to unlock them."
    );
  }

  const wordCount = countWords(text);
  const keys = await loadUserKeys(user?.id ?? null);

  // Phase A — independent stages in parallel.
  const heuristicPromise = Promise.resolve()
    .then(() => runHeuristicAi(text))
    .catch((e) => {
      throw new Error(`AI detection stage failed: ${e instanceof Error ? e.message : e}`);
    });

  const webScanPromise: Promise<WebScanResult | null> = useWebScan
    ? runWebScan(text, keys.searchKey, keys.searchProvider)
    : Promise.resolve(null);

  const llmPromise: Promise<{ review: LlmReview; provider: "groq" | "builtin" } | null> =
    useLlmReview ? runLlmReview(text, keys.groqKey) : Promise.resolve(null);

  const [heuristic, webScan, llmResult] = await Promise.all([
    heuristicPromise,
    webScanPromise,
    llmPromise,
  ]);

  // Phase B — plagiarism needs the web-scan extraDocs, so it runs after Phase A.
  const plagiarism = await runPlagiarism(text, webScan?.extraDocs);

  // Provider provenance + warnings.
  let llmProvider: "groq" | "builtin" | null = null;
  let llmReview: LlmReview | null = null;
  if (useLlmReview) {
    if (llmResult) {
      llmReview = llmResult.review;
      llmProvider = llmResult.provider;
      if (llmResult.provider === "builtin") {
        warnings.push(
          "llm_builtin_provider: no Groq API key saved — the LLM AI Review ran on the built-in fallback provider."
        );
      }
    } else {
      warnings.push(
        !keys.groqKey && !BUILTIN_PROVIDER_AVAILABLE
          ? "llm_provider_unavailable: no Groq API key saved and the built-in LLM provider is not available on this deployment - add a Groq key in Settings to enable the LLM AI Review."
          : "llm_provider_error: the LLM AI Review could not be completed and was skipped."
      );
    }
  }

  let searchProvider: "tavily" | "builtin" | null = null;
  if (useWebScan && webScan) {
    if (keys.searchKey) {
      // Report schema only distinguishes user-key vs builtin providers.
      searchProvider = "tavily";
    } else if (BUILTIN_PROVIDER_AVAILABLE) {
      searchProvider = "builtin";
      warnings.push(
        "search_builtin_provider: no web-search API key saved — the Web Plagiarism Scan ran on the built-in fallback provider."
      );
    }
    if (webScan.pagesFetched === 0) {
      warnings.push(
        !keys.searchKey && !BUILTIN_PROVIDER_AVAILABLE
          ? "search_provider_unavailable: no web-search API key saved and the built-in search provider is not available on this deployment - add a Tavily or SerpAPI key in Settings to enable the Web Plagiarism Scan."
          : "search_provider_error: the web scan found no usable pages; plagiarism was checked against the built-in corpus only."
      );
    }
  }

  // Final blended AI score.
  const heuristicScore = round1(heuristic.score);
  const finalScore = llmReview
    ? round1(0.6 * heuristicScore + 0.4 * llmReview.score)
    : heuristicScore;

  const lowConfidence =
    heuristic.confidence === "low" ||
    (llmReview !== null && Math.abs(llmReview.score - heuristicScore) > 30);

  const verdict = llmReview ? llmReview.verdict : heuristic.verdict;

  const resolvedTitle =
    (title ?? "").trim() ||
    `${text.trim().split(/\s+/).slice(0, 8).join(" ")}${countWords(text) > 8 ? "…" : ""}` ||
    "Untitled scan";

  const report: VeritasReport = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    title: resolvedTitle,
    wordCount,
    warnings,
    ai: {
      heuristicScore,
      finalScore,
      verdict,
      lowConfidence,
      signals: Array.isArray(heuristic.signals) ? heuristic.signals : [],
      llmReview,
      llmProvider,
    },
    plagiarism: {
      similarityIndex: plagiarism.similarityIndex,
      matchedTokenCount: plagiarism.matchedTokenCount,
      totalTokenCount: plagiarism.totalTokenCount,
      sources: Array.isArray(plagiarism.sources) ? plagiarism.sources : [],
      matchedSegments: Array.isArray(plagiarism.matchedSegments) ? plagiarism.matchedSegments : [],
      webSourcesChecked: webScan?.pagesFetched ?? 0,
      searchProvider,
    },
  };

  return report;
}
