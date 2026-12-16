# VeritasScan

Self-hostable AI-writing detection and plagiarism screening platform, built for academic integrity workflows. Combines a local TF-IDF/n-gram similarity engine with a two-layer AI-writing detector and an evidence-first report viewer, so every verdict can be defended with quoted evidence instead of a bare percentage.

## Features

**Two-layer AI detection**
- Layer 1 - Statistical heuristics (TypeScript engine): sentence burstiness, vocabulary richness (TTR), function-word ratio, repeated phrase rate, punctuation density, transition-word usage, paragraph-length variance.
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

| Component | Tech |
|---|---|
| Web app + API + detection engine | Next.js 16 (App Router), TypeScript, Tailwind 4, shadcn/ui, Prisma |
| Database | SQLite locally; hosted SQLite (Turso) on serverless hosts |

```
Browser -> Next.js API routes -> in-process detection engine (plagiarism + AI heuristics)
                             -> LLM provider (Groq BYOK)
                             -> Search provider (Tavily/SerpAPI BYOK)
```

Everything runs in a single service on one port - there is no secondary
detector process - which is what makes serverless deployment (Vercel) possible.

## Getting started

Prerequisites: Bun (or Node 20+). No Python, no system binaries - PDF and
DOCX extraction are handled by `unpdf` and `fflate` in-process.

```bash
# 1. Install dependencies
bun install

# 2. Configure environment
cp .env.example .env      # sets DATABASE_URL to file:./db/custom.db

# 3. Create the database schema
bun run db:push

# 4. Start the app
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

## Deploying to Vercel

The app is a standard Next.js project and deploys as-is. Serverless hosts have
a read-only filesystem, so two things must be handled:

**1. Database (required).** SQLite files do not persist on serverless hosts.
Create a free Turso database and point the app at it:

```bash
# one-time setup (from your machine)
turso auth signup
turso db create veritasscan
turso db tokens create veritasscan    # save this token

# create the schema on the hosted database
TURSO_DATABASE_URL=libsql://veritasscan-<your-org>.turso.io \
TURSO_AUTH_TOKEN=<token> \
bun run db:turso
```

Then in Vercel (Project > Settings > Environment Variables) add:

| Variable | Value |
|---|---|
| `TURSO_DATABASE_URL` | `libsql://veritasscan-<your-org>.turso.io` |
| `TURSO_AUTH_TOKEN` | the token from `turso db tokens create` |
| `API_KEY_SECRET` | `openssl rand -base64 32` (enables encrypted BYOK storage) |

**2. Provider keys (BYOK).** The built-in fallback provider only exists in the
development sandbox. On Vercel, LLM AI Review and the Web Plagiarism Scan
require each user to save a Groq key and a Tavily/SerpAPI key in Settings
(reports show a clear warning when they are missing).

Deployment checklist:
- Framework preset: Next.js (auto-detected).
- Root Directory: empty (the repository root - NOT a subfolder).
- Build command / install: defaults; `postinstall` runs `prisma generate`.
- OAuth providers (optional): add the client id/secret env vars and register
  `<your-deployment-url>/api/auth/oauth/<provider>/callback` as the redirect URL.

## Self-hosting

```bash
bun install
bun run db:push
bun run build:standalone
bun run start             # serves on port 3000
```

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
