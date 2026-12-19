# VeritasScan

Self-hostable plagiarism screening and AI-writing detection with an evidence-first report viewer — every verdict comes with quoted evidence you can verify, not just a bare percentage.

---

## Project status: shelved

An honest note from the author:

> After seeing GPT Astra 6.3 in the market, I have changed my plans and moved on to building something else. This project no longer motivates me to work on it, so I'm skipping it for now — there are bigger things in the tech world that I want to chase. With GPT's Astra 6.3 superpowers around, this started to feel like yet another calculator project.
>
> Will meet you if I ever build something bigger in the near future.

The code is complete and runs locally, so clone it, use it, fork it, or learn from it. Everything below still works.

---

## Features

**Two-layer AI detection**
- Layer 1 - statistical heuristics (Python engine): sentence burstiness, vocabulary richness (TTR), function-word ratio, repeated phrase rate, punctuation density, transition-word usage, paragraph-length variance.
- Layer 2 - LLM forensic review: reads the actual text and returns a score backed by quoted evidence passages.
- Weighted verdict: `final = 0.6 x heuristic + 0.4 x LLM`, plus a low-confidence flag when the layers disagree.

**Plagiarism screening**
- TF-IDF (word 1-2 grams, sublinear TF, smoothed IDF) blended 50/50 with character 5-gram Jaccard similarity, matched at sentence level.
- Compare against a local corpus library, and optionally against live web pages.
- Per-source similarity, matched token counts, and matched segment highlights.

**Evidence-first reports**
- Every AI verdict lists the concrete passages that support human authorship or AI patterns (verbatim quotes, local specifics, inconsistencies).
- Side-by-side matched plagiarism segments.

**Platform**
- File ingestion: PDF, DOCX, TXT, or pasted text (10 MB limit).
- Anonymous free tier (local engine) and authenticated tier (web scan + LLM review).
- BYOK: bring your own Groq API key (LLM review) and Tavily/SerpAPI key (web scan); keys are AES-256-GCM encrypted at rest.
- Scan history with persisted full reports, corpus management UI.

## Getting started

Prerequisites: Bun (or Node 20+) and Python 3.10+. PDF and DOCX text extraction run in-process via `unpdf` and `fflate` — no system binaries needed.

```bash
# 1. Clone and install
git clone https://github.com/Qadyyr/veritas.git veritasscan
cd veritasscan
bun install

# 2. Configure environment
cp .env.example .env

# 3. Create the SQLite database
bun run db:push

# 4. Set up the detection engine (one-time)
cd mini-services/detector-service
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt    # Windows: .venv\Scripts\pip install -r requirements.txt
cd ../..
```

Then run the two services:

```bash
# terminal 1 — detection engine (FastAPI, port 3020)
cd mini-services/detector-service
.venv/bin/python main.py                     # Windows: .venv\Scripts\python main.py

# terminal 2 — web app (port 3000)
bun run dev               # serves http://localhost:3000
```

That is the whole setup: two processes, two ports (3020 engine, 3000 app). Open `http://localhost:3000` and analyze your first document. If the web app reports the engine is unreachable, terminal 1 is not running.

### Works without any API keys

- Heuristic AI-writing detection (layer 1)
- Plagiarism screening against the bundled corpus (`db/corpus.json`)
- Scan history, corpus manager, accounts

### Unlock more with your own keys (BYOK)

Save keys in Settings (encrypted at rest; only masked values ever leave the server):

| Key | Unlocks |
|---|---|
| Groq | LLM forensic AI review (layer 2) |
| Tavily or SerpAPI | Web plagiarism scan against live pages |

A built-in fallback LLM/search provider exists only in the original development environment; on your own machine or server those two features require BYOK keys. Reports show a clear warning when a key is missing.

## Architecture

| Component | Tech |
|---|---|
| Web app + API | Next.js 16 (App Router), TypeScript, Tailwind 4, shadcn/ui |
| Detection engine | Python microservice — FastAPI, scikit-learn, NumPy |
| Database | SQLite via Prisma (local file, or hosted Turso) |

```
Browser -> Next.js API routes -> detector microservice (plagiarism + AI heuristics, port 3020)
                             -> LLM provider (Groq BYOK)
                             -> Search provider (Tavily/SerpAPI BYOK)
```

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

## Configuration

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | Yes | SQLite file path, e.g. `file:../db/custom.db` (relative paths resolve against `prisma/schema.prisma`) |
| `DETECTOR_URL` | Optional | Base URL of the detector microservice (default `http://localhost:3020`) |
| `API_KEY_SECRET` | Recommended | AES-256-GCM key for encrypting stored provider keys. Generate with `openssl rand -base64 32`. Falls back to a development value if unset — set a real one if you keep user data. |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | Optional | Hosted SQLite (Turso); overrides `DATABASE_URL` when set. Apply the schema with `bun run db:turso`. |
| `GOOGLE_CLIENT_ID/SECRET`, `GITHUB_CLIENT_ID/SECRET`, `CLOUDFLARE_*` | Optional | OAuth sign-in. Redirect callback for every provider: `<your-origin>/api/auth/oauth/<provider>/callback`. |

## Production build

```bash
bun run build:standalone
bun run start             # web app on port 3000
# the detection engine runs the same as in development (.venv/bin/python main.py)
```

## Hosting notes

The detection engine is a long-running Python process, so the stack targets
hosts with a persistent disk (VPS, home server, PaaS containers) rather than
serverless platforms — run both services and keep the SQLite file on
persistent storage. If you prefer a managed database, point `DATABASE_URL`
at a hosted SQLite instance such as Turso (schema: `bun run db:turso`) and
remember that the LLM review and web scan require BYOK keys (see above).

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

- Provider keys are encrypted (AES-256-GCM) before storage; only masked values ever leave the server. Set a strong `API_KEY_SECRET` in production.
- Uploads are processed in memory / temp files and never persisted as files.
- The SQLite database and `upload/` directory are gitignored and must never be committed.
