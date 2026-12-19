/**
 * Client for the VeritasScan detector microservice.
 *
 * The detection engine (TF-IDF / n-gram plagiarism matching and heuristic
 * AI-writing stylometry) runs as a separate FastAPI process on port 3020.
 * Implementation: mini-services/detector-service/main.py
 */

const DETECTOR_BASE = process.env.DETECTOR_URL ?? "http://localhost:3020";
const DETECTOR_TIMEOUT_MS = 120_000;

// ---------------------------------------------------------------------------
// Shapes shared with the microservice (consumed by the orchestration layer)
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
// Error helpers
// ---------------------------------------------------------------------------

/** Rewrap network failures into an actionable "engine offline" error. */
function wrapEngineError(e: unknown, endpoint: string): Error {
  if (e instanceof Error && e.name === "TimeoutError") {
    return new Error(
      `Detection engine at ${DETECTOR_BASE} timed out on ${endpoint} after ${DETECTOR_TIMEOUT_MS / 1000}s.`
    );
  }
  return new Error(
    `Detection engine is not reachable at ${DETECTOR_BASE}. Start it with: ` +
      `cd mini-services/detector-service && python3 -m venv .venv && ` +
      `.venv/bin/pip install -r requirements.txt && .venv/bin/python main.py ` +
      `(see the README). Original error: ${e instanceof Error ? e.message : e}`
  );
}

async function postJson<T>(endpoint: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${DETECTOR_BASE}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(DETECTOR_TIMEOUT_MS),
    });
  } catch (e) {
    throw wrapEngineError(e, endpoint);
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `Detection engine returned ${res.status} for ${endpoint}: ${detail.slice(0, 300)}`
    );
  }
  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------
// Detection calls
// ---------------------------------------------------------------------------

/** Heuristic AI-writing detection via the detector microservice. */
export async function runAiDetection(text: string): Promise<HeuristicAiResponse> {
  return postJson<HeuristicAiResponse>("/detect/ai", { text });
}

/** Plagiarism detection via the detector microservice. */
export async function runPlagiarismDetection(
  text: string,
  extraDocs?: DetectorExtraDoc[]
): Promise<PlagiarismResponse> {
  return postJson<PlagiarismResponse>("/detect/plagiarism", {
    text,
    corpusOnly: !extraDocs?.length,
    extraDocs: extraDocs ?? [],
  });
}
