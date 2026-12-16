/**
 * VeritasScan detection engine.
 *
 * TypeScript port of the original detector microservice (kept behavior-compatible):
 *  - plagiarism: TF-IDF cosine similarity (word 1-2 grams, sublinear TF, smoothed
 *    IDF, L2 norm) blended 50/50 with character 5-gram Jaccard at sentence level
 *  - AI-writing heuristics: sentence-length burstiness, lexical diversity (TTR),
 *    function-word ratio, transition-word density, repeated 4-gram rate,
 *    punctuation variety, paragraph-length variance and human-marker pull
 *
 * Runs in-process inside the Next.js server, so no secondary service or port
 * is required (also what makes serverless deployment possible).
 */

import fs from "fs";
import path from "path";

// ---------------------------------------------------------------------------
// Public shapes (consumed by the orchestration layer)
// ---------------------------------------------------------------------------

export interface DetectorExtraDoc {
  id: string;
  title: string;
  url: string | null;
  text: string;
}

export interface HeuristicAiResponse {
  score: number;
  verdict: string;
  confidence: "low" | "medium" | "high";
  features: Record<string, number>;
  signals: string[];
}

export interface PlagiarismSource {
  id: string;
  title: string;
  url: string | null;
  similarity: number;
  matchedSentences: number;
}

export interface PlagiarismSegment {
  text: string;
  sourceTitle: string;
  similarity: number;
}

export interface PlagiarismResponse {
  similarityIndex: number;
  totalTokenCount: number;
  matchedTokenCount: number;
  sources: PlagiarismSource[];
  matchedSegments: PlagiarismSegment[];
}

// ---------------------------------------------------------------------------
// Constants (mirrored from the original engine)
// ---------------------------------------------------------------------------

const CORPUS_PATH = path.join(process.cwd(), "db", "corpus.json");

const MIN_CORPUS_DOC_WORDS = 100; // ignore corpus docs shorter than this
const MIN_INPUT_SENT_CHARS = 25; // input sentences shorter than this are ignored for matching
const MIN_SENT_WORDS_AI = 3; // sentences used by the AI detector need >= this many words
const MATCH_THRESHOLD = 0.55; // sentence-level similarity above this counts as matched
const TOP_CANDIDATES = 8; // corpus sentences considered per input sentence
const TOP_SEGMENTS = 10; // matched segments returned

const FUNC_WORDS = new Set(
  `the of and to a in that is was for with as by on at or be are this from which
   have has it their they an but not can will shall must should`.split(/\s+/)
);

const TRANSITION_PHRASES = [
  "however", "moreover", "furthermore", "additionally", "therefore", "thus",
  "consequently", "in conclusion", "overall", "specifically",
];

const MARKER_WORDS = new Set(
  `i we my me our ours you your myself really actually honestly basically
   maybe probably kinda gonna wanna yeah`.split(/\s+/)
);

const SENT_SPLIT_RE = /(?<=[.!?])\s+/;
const WORD_RE = /[a-z0-9']+/g;
const DASH_RE = /[-\u2013\u2014]/g;
const PARA_SPLIT_RE = /\n\s*\n/;
const TRANSITION_RE = new RegExp(`\\b(?:${TRANSITION_PHRASES.join("|")})\\b`, "g");

// ---------------------------------------------------------------------------
// Small text helpers
// ---------------------------------------------------------------------------

function splitSentences(text: string): string[] {
  return text
    .trim()
    .split(SENT_SPLIT_RE)
    .map((p) => p.trim())
    .filter((p) => p.length >= MIN_INPUT_SENT_CHARS);
}

/** Whitespace word count (mirrors Python str.split()). */
function whitespaceWords(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

function tokenize(text: string): string[] {
  return text.toLowerCase().match(WORD_RE) ?? [];
}

/** Lowercase word tokens used by the TF-IDF vectorizer (>= 2 word chars). */
function tokenizeForTfidf(sentence: string): string[] {
  return sentence.toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) ?? [];
}

function char5grams(text: string): Set<string> {
  const s = text.toLowerCase().replace(/\s+/g, " ").trim();
  const grams = new Set<string>();
  if (s.length < 5) return grams;
  for (let i = 0; i <= s.length - 5; i++) grams.add(s.slice(i, i + 5));
  return grams;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const g of a) if (b.has(g)) inter++;
  if (inter === 0) return 0;
  return inter / (a.size + b.size - inter);
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function meanStd(values: number[]): { mean: number; std: number } {
  if (!values.length) return { mean: 0, std: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return { mean, std: Math.sqrt(variance) };
}

// ---------------------------------------------------------------------------
// Corpus loading (cached by file mtime)
// ---------------------------------------------------------------------------

interface InternalDoc {
  id: string;
  title: string;
  source: string;
  url: string | null;
  text: string;
  wordCount: number;
  sentences?: string[];
  sentGrams?: Set<string>[];
}

interface CorpusCache {
  mtimeMs: number;
  docs: InternalDoc[];
}

let corpusCache: CorpusCache | null = null;

function prepareDoc(
  item: { id?: string; title?: string; source?: string; url?: string | null; text?: string },
  fallbackId: string,
  defaultSource: string
): InternalDoc {
  const text = typeof item.text === "string" ? item.text : "";
  const doc: InternalDoc = {
    id: item.id?.trim() || fallbackId,
    title: item.title?.trim() || "Untitled document",
    source: item.source?.trim() || defaultSource,
    url: typeof item.url === "string" && item.url ? item.url : null,
    text,
    wordCount: whitespaceWords(text).length,
  };
  if (doc.wordCount >= MIN_CORPUS_DOC_WORDS) {
    doc.sentences = splitSentences(text);
    doc.sentGrams = doc.sentences.map((s) => char5grams(s));
  }
  return doc;
}

async function loadCorpus(): Promise<InternalDoc[]> {
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(CORPUS_PATH).mtimeMs;
  } catch {
    return [];
  }
  if (corpusCache && corpusCache.mtimeMs === mtimeMs) return corpusCache.docs;

  let raw: unknown = [];
  try {
    raw = JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8"));
  } catch (e) {
    console.error("[detector] failed to read corpus.json:", e);
    raw = [];
  }
  const list = Array.isArray(raw) ? raw : [];
  const docs = list.map((item, i) =>
    prepareDoc(item as Record<string, unknown>, `doc-${i + 1}`, "corpus")
  );
  corpusCache = { mtimeMs, docs };
  console.log(`[detector] loaded ${docs.length} corpus docs`);
  return docs;
}

// ---------------------------------------------------------------------------
// TF-IDF vectorization (sklearn-compatible defaults)
// ---------------------------------------------------------------------------

type SparseVector = Map<string, number>;

/** Unigram + bigram term counts for one sentence (word n-grams, n = 1..2). */
function termCounts(sentence: string): Map<string, number> {
  const tokens = tokenizeForTfidf(sentence);
  const counts = new Map<string, number>();
  for (let i = 0; i < tokens.length; i++) {
    counts.set(tokens[i], (counts.get(tokens[i]) ?? 0) + 1);
    if (i + 1 < tokens.length) {
      const bigram = `${tokens[i]} ${tokens[i + 1]}`;
      counts.set(bigram, (counts.get(bigram) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * TF-IDF vectors with L2 normalization.
 * Mirrors TfidfVectorizer(ngram_range=(1, 2), sublinear_tf=True):
 *   tf  = 1 + ln(count)                (sublinear)
 *   idf = ln((1 + N) / (1 + df)) + 1   (smoothed)
 */
function buildTfidfVectors(sentences: string[]): SparseVector[] {
  const termFreqs = sentences.map(termCounts);

  const df = new Map<string, number>();
  for (const tf of termFreqs) {
    for (const term of tf.keys()) df.set(term, (df.get(term) ?? 0) + 1);
  }
  const n = sentences.length;
  const idf = new Map<string, number>();
  for (const [term, d] of df) idf.set(term, Math.log((1 + n) / (1 + d)) + 1);

  return termFreqs.map((tf) => {
    const vec: SparseVector = new Map();
    let sumSq = 0;
    for (const [term, count] of tf) {
      const weight = (1 + Math.log(count)) * (idf.get(term) ?? 0);
      if (!(weight > 0)) continue;
      vec.set(term, weight);
      sumSq += weight * weight;
    }
    const norm = Math.sqrt(sumSq) || 1;
    for (const [term, weight] of vec) vec.set(term, weight / norm);
    return vec;
  });
}

/** Cosine similarity of two L2-normalized sparse vectors (dot product). */
function cosineSim(a: SparseVector, b: SparseVector): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [term, weight] of small) {
    const other = large.get(term);
    if (other !== undefined) dot += weight * other;
  }
  return dot;
}

// ---------------------------------------------------------------------------
// Plagiarism detection
// ---------------------------------------------------------------------------

export async function runPlagiarismDetection(
  text: string,
  extraDocs?: DetectorExtraDoc[]
): Promise<PlagiarismResponse> {
  try {
    return await runPlagiarismInner(text, extraDocs ?? []);
  } catch (e) {
    // The detector must never take the whole analysis down.
    console.error("[detector] plagiarism stage error:", e);
    return {
      similarityIndex: 0,
      totalTokenCount: whitespaceWords(text).length,
      matchedTokenCount: 0,
      sources: [],
      matchedSegments: [],
    };
  }
}

async function runPlagiarismInner(
  text: string,
  extraDocs: DetectorExtraDoc[]
): Promise<PlagiarismResponse> {
  const corpusDocs = await loadCorpus();
  const docs = [...corpusDocs, ...extraDocs.map((d, i) => prepareDoc(d, `web-${i + 1}`, "web"))];
  const usable = docs.filter((d) => d.wordCount >= MIN_CORPUS_DOC_WORDS && d.sentences?.length);

  const totalTokens = whitespaceWords(text).length;
  const sentences = splitSentences(text);
  const sourcesOut: PlagiarismSource[] = [];
  const segmentsScored: { sim: number; sent: string; title: string }[] = [];
  let matchedTokens = 0;

  if (usable.length && sentences.length && totalTokens > 0) {
    const corpusSents: string[] = [];
    const corpusSentGrams: Set<string>[] = [];
    const sentOwner: number[] = [];
    usable.forEach((doc, di) => {
      doc.sentences!.forEach((s, si) => {
        corpusSents.push(s);
        corpusSentGrams.push(doc.sentGrams![si]);
        sentOwner.push(di);
      });
    });

    const vectors = buildTfidfVectors([...corpusSents, ...sentences]);
    const corpusVecs = vectors.slice(0, corpusSents.length);
    const inputVecs = vectors.slice(corpusSents.length);

    const simSum = new Map<string, number>();
    const matchCount = new Map<string, number>();

    for (let i = 0; i < sentences.length; i++) {
      const grams = char5grams(sentences[i]);
      const sTokens = whitespaceWords(sentences[i]).length;

      // Top TF-IDF candidates (stable sort: ties keep corpus order).
      const row = corpusVecs
        .map((vec, j) => ({ j, cos: cosineSim(inputVecs[i], vec) }))
        .sort((a, b) => b.cos - a.cos || a.j - b.j)
        .slice(0, TOP_CANDIDATES);

      let bestSim = 0;
      let bestOwner = -1;
      for (const { j, cos } of row) {
        const sim = 0.5 * cos + 0.5 * jaccard(grams, corpusSentGrams[j]);
        if (sim > bestSim) {
          bestSim = sim;
          bestOwner = sentOwner[j];
        }
      }

      if (bestOwner >= 0 && bestSim > MATCH_THRESHOLD) {
        const doc = usable[bestOwner];
        matchedTokens += sTokens;
        simSum.set(doc.id, (simSum.get(doc.id) ?? 0) + bestSim * sTokens);
        matchCount.set(doc.id, (matchCount.get(doc.id) ?? 0) + 1);
        segmentsScored.push({ sim: bestSim, sent: sentences[i], title: doc.title });
      }
    }

    for (const doc of usable) {
      const count = matchCount.get(doc.id) ?? 0;
      if (count > 0) {
        sourcesOut.push({
          id: doc.id,
          title: doc.title,
          url: doc.url,
          similarity: round1(((simSum.get(doc.id) ?? 0) / totalTokens) * 100),
          matchedSentences: count,
        });
      }
    }
    sourcesOut.sort((a, b) => b.similarity - a.similarity);
  }

  segmentsScored.sort((a, b) => b.sim - a.sim);
  const matchedSegments = segmentsScored.slice(0, TOP_SEGMENTS).map((s) => ({
    text: s.sent,
    sourceTitle: s.title,
    similarity: round1(s.sim * 100),
  }));

  const similarityIndex = totalTokens > 0 ? Math.min(100, (matchedTokens / totalTokens) * 100) : 0;

  return {
    similarityIndex: round1(similarityIndex),
    totalTokenCount: totalTokens,
    matchedTokenCount: matchedTokens,
    sources: sourcesOut,
    matchedSegments,
  };
}

// ---------------------------------------------------------------------------
// AI-writing detection (heuristic)
// ---------------------------------------------------------------------------

export function runAiDetection(text: string): HeuristicAiResponse {
  const tokens = tokenize(text);
  const totalWords = tokens.length;
  const lower = text.toLowerCase();

  const flat = text.trim().replace(/\s+/g, " ");
  const sentences = flat
    .split(SENT_SPLIT_RE)
    .filter((s) => s && whitespaceWords(s).length >= MIN_SENT_WORDS_AI);
  const sentLens = sentences.map((s) => whitespaceWords(s).length);
  const nSent = sentLens.length;

  const { mean: meanLen, std: stdLen } = meanStd(sentLens);
  const burstiness = meanLen > 0 ? stdLen / meanLen : 0;

  const first1000 = tokens.slice(0, 1000);
  const ttr = first1000.length ? new Set(first1000).size / first1000.length : 0;

  let funcCount = 0;
  for (const t of tokens) if (FUNC_WORDS.has(t)) funcCount++;
  const funcRatio = totalWords ? funcCount / totalWords : 0;

  const transCount = (lower.match(TRANSITION_RE) ?? []).length;
  const transDensity = totalWords ? (transCount / totalWords) * 100 : 0;

  const gramCounts = new Map<string, number>();
  for (let i = 0; i + 3 < tokens.length; i++) {
    const gram = `${tokens[i]} ${tokens[i + 1]} ${tokens[i + 2]} ${tokens[i + 3]}`;
    gramCounts.set(gram, (gramCounts.get(gram) ?? 0) + 1);
  }
  const totalGrams = Math.max(0, tokens.length - 3);
  let repeated = 0;
  for (const c of gramCounts.values()) if (c > 1) repeated += c - 1;
  const repRatio = totalGrams ? repeated / totalGrams : 0;

  const punctMarks =
    (text.match(/,/g)?.length ?? 0) +
    (text.match(/;/g)?.length ?? 0) +
    (text.match(/:/g)?.length ?? 0) +
    (text.match(DASH_RE)?.length ?? 0);
  const punctVariety = nSent ? punctMarks / nSent : 0;

  let paragraphs = text.split(PARA_SPLIT_RE).filter((p) => whitespaceWords(p).length >= 5);
  let paraBasis = "blank-line";
  if (paragraphs.length < 3) {
    const lineParas = text.split(/\s*\n\s*/).filter((p) => whitespaceWords(p).length >= 5);
    if (lineParas.length >= 3) {
      paragraphs = lineParas;
      paraBasis = "line";
    }
  }
  let paraBurst = 0;
  if (paragraphs.length >= 3) {
    const { mean: pMean, std: pStd } = meanStd(paragraphs.map((p) => whitespaceWords(p).length));
    paraBurst = pMean > 0 ? pStd / pMean : 0;
  }

  let markers = 0;
  for (const t of tokens) {
    if (MARKER_WORDS.has(t)) markers++;
    if (t.includes("'")) markers++;
  }
  for (let i = 0; i + 1 < tokens.length; i++) {
    if (tokens[i] === "kind" && tokens[i + 1] === "of") markers++;
    else if (tokens[i] === "sort" && tokens[i + 1] === "of") markers++;
  }
  const markerRate = totalWords ? (markers / totalWords) * 100 : 0;

  if (totalWords === 0 || nSent === 0) {
    return {
      score: 0,
      verdict: "Very likely human-written",
      confidence: "low",
      features: {
        burstiness: 0, lexicalDiversity: 0, avgSentenceLength: 0,
        sentenceLengthStdDev: 0, functionWordRatio: 0,
        transitionWordDensity: 0, repeatedPhraseRatio: 0,
        punctuationVariety: 0,
      },
      signals: ["Text too short to analyze."],
    };
  }

  // ----- combine into a 0-100 AI-likelihood score -----
  let aiBurst = clamp01((0.65 - burstiness) / 0.45);
  const aiLex = clamp01((0.62 - ttr) / 0.22);
  const aiFunc = clamp01((funcRatio - 0.3) / 0.14);
  const aiRep = clamp01(repRatio / 0.12);
  let aiPunct = clamp01((0.55 - punctVariety) / 0.55);
  const aiPara = paragraphs.length >= 3 ? clamp01((0.45 - paraBurst) / 0.35) : 0;
  const aiTrans = clamp01((transDensity - 0.8) / 1.6);
  const humanPull = Math.min(markerRate, 2.5) / 2.5;

  if (nSent < 3) {
    // Too few sentences for rhythm statistics - damp those signals.
    aiBurst *= 0.5;
    aiPunct *= 0.5;
  }

  // Low burstiness combined with dense transitions is the strongest template signature.
  const aiCombo = 6.0 * aiBurst * aiTrans;

  let score =
    12.0 +
    22.0 * aiBurst +
    11.0 * aiLex +
    9.0 * aiFunc +
    10.0 * aiRep +
    7.0 * aiPunct +
    12.0 * aiPara +
    16.0 * aiTrans +
    aiCombo -
    18.0 * humanPull;
  score = Math.max(0, Math.min(100, score));

  const aiMass =
    22.0 * aiBurst + 11.0 * aiLex + 9.0 * aiFunc + 10.0 * aiRep +
    7.0 * aiPunct + 12.0 * aiPara + 16.0 * aiTrans + aiCombo;
  const conflict = humanPull >= 0.5 && aiMass >= 30.0;

  let confidence: HeuristicAiResponse["confidence"];
  if (totalWords < 120 || conflict) confidence = "low";
  else if (Math.abs(score - 50) >= 24) confidence = "high";
  else confidence = "medium";

  let verdict: string;
  if (score >= 70) verdict = "Very likely AI-generated";
  else if (score >= 45) verdict = "Possibly AI-assisted";
  else if (score >= 25) verdict = "Likely human-written with editing";
  else verdict = "Very likely human-written";

  // ----- human-readable signals -----
  const signals: string[] = [];
  if (aiBurst >= 0.55) {
    signals.push(`Low sentence-length variation (burstiness ${burstiness.toFixed(2)}) - typical of AI text`);
  } else if (burstiness >= 0.6) {
    signals.push(`High sentence-length variation (burstiness ${burstiness.toFixed(2)}) - natural human rhythm`);
  }
  if (aiLex >= 0.6) {
    signals.push(`Limited vocabulary variety (type-token ratio ${ttr.toFixed(2)}) - AI signal`);
  } else if (ttr >= 0.68) {
    signals.push(`Rich, varied vocabulary (type-token ratio ${ttr.toFixed(2)}) - human signal`);
  }
  if (aiFunc >= 0.6) {
    signals.push(`High function-word ratio (${funcRatio.toFixed(2)}) - glue-heavy, AI-like prose`);
  } else if (totalWords >= 60 && funcRatio <= 0.24) {
    signals.push(`Low function-word ratio (${funcRatio.toFixed(2)}) - punchy, human style`);
  }
  if (aiRep >= 0.4) {
    signals.push(`Repeated 4-word phrases (${(repRatio * 100).toFixed(1)}% duplicated) - template-like, AI signal`);
  }
  if (aiPunct >= 0.55) {
    signals.push(`Low punctuation variety (${punctVariety.toFixed(2)} marks/sentence) - flat, AI-like cadence`);
  } else if (punctVariety >= 0.9) {
    signals.push(`Rich punctuation (${punctVariety.toFixed(2)} marks/sentence) - human signal`);
  }
  if (aiTrans >= 0.5) {
    signals.push(`Heavy transition-word use (${transDensity.toFixed(1)} per 100 words) - hallmark of templated AI writing`);
  } else if (totalWords >= 60 && transDensity <= 0.3) {
    signals.push(`Few transition words (${transDensity.toFixed(1)} per 100 words) - human signal`);
  }
  if (aiPara >= 0.55) {
    signals.push(`Uniform paragraph lengths (${paraBasis}-level burstiness ${paraBurst.toFixed(2)}) - AI signal`);
  } else if (paragraphs.length >= 3 && paraBurst >= 0.6) {
    signals.push(`Varied paragraph lengths (${paraBasis}-level burstiness ${paraBurst.toFixed(2)}) - human signal`);
  }
  if (markerRate >= 0.8) {
    signals.push(`Personal/colloquial markers (${markerRate.toFixed(1)} per 100 words) - human signal`);
  }
  if (!signals.length) {
    signals.push("No dominant stylistic signals - text sits near the human/AI boundary.");
  }

  return {
    score: round2(score),
    verdict,
    confidence,
    features: {
      burstiness: round2(burstiness),
      lexicalDiversity: round2(ttr),
      avgSentenceLength: round2(meanLen),
      sentenceLengthStdDev: round2(stdLen),
      functionWordRatio: round2(funcRatio),
      transitionWordDensity: round2(transDensity),
      repeatedPhraseRatio: round2(repRatio),
      punctuationVariety: round2(punctVariety),
    },
    signals,
  };
}
