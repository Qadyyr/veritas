# VeritasScan

Self-hostable AI-writing detection and plagiarism screening platform, built for academic integrity workflows. Combines a local TF-IDF/n-gram similarity engine with a two-layer AI-writing detector and an evidence-first report viewer, so every verdict can be defended with quoted evidence instead of a bare percentage.

## Features

**Two-layer AI detection**
- Layer 1 - Statistical heuristics (Python microservice): sentence burstiness, vocabulary richness (TTR), function-word ratio, repeated phrase rate, punctuation density, transition-word usage, paragraph-length variance.
- Layer 2 - LLM forensic review: reads the actual text and returns a score with quoted evidence passages.
- Weighted verdict: `final = 0.6 x heuristic + 0.4 x LLM`, plus a low-confidence flag.

**Plagiarism screening**
- TF-IDF + character n-gram shingle matching against a local corpus library.
- Optional web scan: retrieves live pages and adds them as comparison sources.
- Per-source similarity, matched token counts, and matched segment highlights.

**Evidence-first reports**
- Every AI verdict lists the concrete passages that support human authorship or AI patterns (verbatim quotes, local specifics, inconsistencies).
- Side-by-side matched plagiarism segments.

**Platform**
- File ingestion: PDF, DOCX, TXT, or pasted text (10 MB limit).
- Anonymous free tier (local engine) and authenticated tier (web scan + LLM review).
- BYOK: bring your own Groq API key (LLM review) and Tavily/SerpAPI key (web scan); keys are AES-encrypted at rest.
- Scan history with persisted full reports.
- Corpus management UI.

## Architecture

| Component | Tech | Port |
|---|---|---|
| Web app + API | Next.js 16 (App Router), TypeScript, Tailwind 4, shadcn/ui, Prisma/SQLite | 3000 |
| Detection engine | Python FastAPI microservice (scikit-learn, NumPy) | 3020 |

```
Browser -> Next.js API routes -> Python detector (plagiarism + heuristics)
                             -> LLM provider (Groq BYOK or built-in fallback)
                             -> Search provider (Tavily/SerpAPI BYOK or built-in fallback)
```

## Getting started

Prerequisites: Bun (or Node 20+), Python 3.11+, poppler-utils (`pdftotext`).

```bash
# 1. Install app dependencies
bun install

# 2. Configure environment
cp .env.example .env      # sets DATABASE_URL to file:./db/custom.db

# 3. Create the database schema
bun run db:push

# 4. Install + start the detection microservice
cd mini-services/detector-service
pip install -r requirements.txt
bun run dev               # serves http://localhost:3020

# 5. Start the web app (from the repo root)
bun run dev               # serves http://localhost:3000
```

Open `http://localhost:3000`, register an account (optional - anonymous scans use the local engine), and optionally save your Groq / Tavily / SerpAPI keys in Settings to unlock the LLM review and web scan on your own providers.

## API routes

| Method | Route | Purpose |
|---|---|---|
| POST | `/api/analyze` | Multipart file or JSON text -> full report (AI + plagiarism) |
| GET/POST | `/api/auth/register`, `/api/auth/login`, `/api/auth/logout` | Session auth |
| GET | `/api/auth/me` | Current user + BYOK key status |
| PUT/DELETE | `/api/settings/keys` | Save / remove encrypted provider keys |
| GET/POST | `/api/corpus` | List / add corpus documents |
| GET | `/api/history` | Scan history for the current user |
| GET | `/api/scans/[id]` | Full persisted report |

## Report schema (abridged)

```jsonc
{
  "ai": {
    "heuristicScore": 23.5,       // layer 1
    "finalScore": 20.1,           // 0.6 x heuristic + 0.4 x llm
    "verdict": "Likely human-written...",
    "lowConfidence": false,
    "signals": ["..."],           // per-signal readings
    "llmReview": { "score": 15, "evidence": ["quoted passages..."] }
  },
  "plagiarism": {
    "similarityIndex": 0,         // % matched tokens
    "sources": [ { "url": "...", "similarity": 1.2 } ],
    "matchedSegments": [ "..." ]
  }
}
```

## Responsible use

Detection scores are probabilistic indicators, not proof. This tool is designed around an evidence-based principle (mirrored in guidance such as the HEC Framework on Generative AI): a detection score alone must never be the basis of an academic integrity decision. Reports are built so that a human reviewer can verify the quoted evidence, compare writing samples, and conduct an oral check before any verdict. Always complement automated screening with institutional policy and human judgment.

## Security notes

- Provider keys are encrypted (AES-256-GCM) before storage; only masked values ever leave the server.
- Uploads are processed in memory / temp files and never persisted as files.
- The SQLite database and `upload/` directory are gitignored and must never be committed.
