"""
VeritasScan detector-service.

Plagiarism + AI-writing detection microservice (FastAPI, pure Python + sklearn/numpy).
Port 3020 is hardcoded on purpose - the Next.js app expects it.

Endpoints:
    GET  /health               -> {"status": "ok", "corpusCount": int}
    POST /detect/plagiarism    body {"text": str, "corpusOnly": bool = true}
    POST /detect/ai            body {"text": str}
"""

import json
import os
import re
import time
from collections import Counter
from typing import List, Optional

import numpy as np
import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

# ---------------------------------------------------------------------------
# constants
# ---------------------------------------------------------------------------

PORT = 3020  # hardcoded on purpose (do NOT read the PORT env var)
HOST = "0.0.0.0"
# db/ lives at the repo root (two levels up from this service)
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DB_DIR = os.path.join(REPO_ROOT, "db")
CORPUS_PATH = os.path.join(DB_DIR, "corpus.json")

MIN_CORPUS_DOC_WORDS = 100   # ignore corpus docs shorter than this
MIN_INPUT_SENT_CHARS = 25    # input sentences shorter than this are ignored for matching
MIN_SENT_WORDS_AI = 3        # sentences used by the AI detector need >= this many words
MATCH_THRESHOLD = 0.55       # sentence-level similarity above this counts as matched
COS_SHORTLIST = 0.10         # tf-idf prefilter before computing char-5-gram jaccard
TOP_CANDIDATES = 8           # corpus sentences considered per input sentence
TOP_SEGMENTS = 10            # matched segments returned

FUNC_WORDS = frozenset("""
the of and to a in that is was for with as by on at or be are this from which
have has it their they an but not can will shall must should
""".split())

TRANSITION_PHRASES = [
    "however", "moreover", "furthermore", "additionally", "therefore", "thus",
    "consequently", "in conclusion", "overall", "specifically",
]

MARKER_WORDS = frozenset("""
i we my me our ours you your myself really actually honestly basically
maybe probably kinda gonna wanna yeah
""".split())

_SENT_SPLIT_RE = re.compile(r"(?<=[.!?])\s+")
_WORD_RE = re.compile(r"[a-z0-9']+")
_DASH_RE = re.compile(r"[-\u2013\u2014]")
_PARA_SPLIT_RE = re.compile(r"\n\s*\n")

# ---------------------------------------------------------------------------
# seed corpus (original reference texts written for VeritasScan; written to
# db/corpus.json when that file does not exist)
# ---------------------------------------------------------------------------

SEED_CORPUS = [
    {
        "id": "req-eng-001",
        "title": "Software Requirements Engineering: A Practical Overview",
        "source": "corpus",
        "url": None,
        "text": (
            "Requirements engineering is the branch of systems and software engineering concerned with the "
            "systematic discovery, analysis, documentation, validation, and ongoing management of requirements. "
            "A requirement is a statement of a capability or a constraint that a system must satisfy, expressed "
            "in a form that can be verified and traced back to a stakeholder need. International guidance such "
            "as ISO/IEC/IEEE 29148 treats requirements engineering as a continuous life-cycle activity rather "
            "than a single phase performed once at the start of a project.\n\n"
            "The discipline is commonly decomposed into four interlocking activities. Elicitation gathers needs "
            "from stakeholders through interviews, facilitated workshops, observation of existing work "
            "practices, analysis of legacy documentation, and prototyping. Skilled analysts distinguish between "
            "stated wants and underlying needs, because stakeholders frequently describe solutions when the real "
            "problem sits one level deeper. Analysis negotiates and prioritizes the gathered input, resolves "
            "conflicts among stakeholders, and checks every candidate requirement for completeness, consistency, "
            "feasibility, and unambiguity. Specification records the agreed requirements in a document or model, "
            "such as a software requirements specification, use cases, or user stories, using a uniform "
            "structure so that each statement can be uniquely identified, traced to its rationale, and later "
            "verified by a test. Validation confirms with stakeholders that the documented requirements describe "
            "a system that would deliver the intended value; common techniques include inspections, walkthroughs, "
            "and the early construction of executable acceptance criteria.\n\n"
            "Requirements management continues long after the first specification is approved. Change control "
            "evaluates each proposed modification for its impact on scope, schedule, cost, and existing design "
            "work. Traceability links requirements to their origin, to design elements, and to verification "
            "cases, so the effect of a change can be assessed systematically. A baseline fixes an agreed set of "
            "requirements at a point in time, and subsequent edits flow through a controlled approval path "
            "instead of being made silently.\n\n"
            "Well-formed requirements share several attributes. They are necessary, unambiguous, concise, "
            "atomic, feasible, verifiable, and free of unnecessary design decisions unless the design itself is "
            "a constraint. Vague adjectives such as fast, robust, or user-friendly are replaced with measurable "
            "thresholds, for example a response time below two seconds for the ninety-fifth percentile of "
            "requests. Every requirement carries a unique identifier and a priority so that release planning can "
            "trade scope against schedule in a controlled way.\n\n"
            "Common pitfalls include premature commitment to a single solution, gold plating, silent "
            "assumptions about the operating environment, and neglect of nonfunctional requirements such as "
            "performance, security, reliability, and maintainability. Post-mortems of troubled projects "
            "repeatedly identify incomplete or rapidly changing requirements among the leading root causes, "
            "which is why mature organizations run requirements engineering as a managed discipline with "
            "defined roles, tooling, and review gates."
        ),
    },
    {
        "id": "srs-wiki-001",
        "title": "Software Requirements Specification (SRS)",
        "source": "corpus",
        "url": None,
        "text": (
            "A software requirements specification, usually abbreviated SRS, is a structured document that "
            "states what a proposed software system must do and under which constraints it must operate. It is "
            "the contract between the customer and the development team: the customer relies on it to confirm "
            "that their needs were understood, and the team relies on it to plan, build, and test the product. "
            "An SRS describes the product from the point of view of its users and maintainers rather than from "
            "the point of view of its internal design, so it deliberately avoids dictating algorithms, data "
            "structures, or internal architecture.\n\n"
            "Most specifications follow a common outline derived from standards such as IEEE 830 and its "
            "successor ISO/IEC/IEEE 29148. An introduction states the purpose, scope, and intended audience of "
            "the document and defines the terms used. An overall description places the product in context: it "
            "lists the user classes, the operating environment, the known constraints, and the assumptions on "
            "which the rest of the document depends. The largest section enumerates the functional requirements, "
            "typically grouped by feature or by user role, each with a unique identifier and a short rationale. "
            "Separate subsections cover external interfaces, performance requirements, safety and security "
            "requirements, and quality attributes such as reliability, availability, and maintainability. Many "
            "specifications close with appendices containing a glossary, a traceability matrix, and a list of "
            "documents cited.\n\n"
            "Good specifications share recognizable qualities. They are complete, in that no essential "
            "requirement is missing or deferred without notice. They are consistent, so two requirements never "
            "contradict one another. They are unambiguous, so every reader with the relevant background arrives "
            "at the same interpretation. Each requirement is verifiable, meaning a test or inspection can "
            "determine whether the delivered system satisfies it, and modifiable, meaning the numbering and "
            "cross-referencing survive changes. In practice, achieving these qualities requires reviews in which "
            "authors, testers, and stakeholders read the document together and file defects against unclear "
            "statements.\n\n"
            "Critics note that a large SRS can ossify: by the time it is finished, the market or the technology "
            "may have moved. Agile teams therefore often replace the single monolithic specification with a "
            "product backlog of user stories supported by acceptance criteria, keeping the same underlying "
            "discipline of unambiguous, verifiable statements while distributing the document across "
            "iterations. Whatever the format, the essential purpose remains the same: to make the behavior of "
            "the intended system explicit enough to build, test, and accept."
        ),
    },
    {
        "id": "scrum-guide-001",
        "title": "The Scrum Guide: A Minimal Framework for Agile Product Development",
        "source": "corpus",
        "url": None,
        "text": (
            "Scrum is a lightweight framework for developing and sustaining complex products. It is built on "
            "empiricism: the idea that knowledge comes from experience and that decisions should be based on "
            "what is observed rather than on detailed upfront prediction. Scrum prescribes only a small set of "
            "roles, events, and artifacts, and relies on the transparency, inspection, and adaptation of each "
            "of them to control risk and steer the product.\n\n"
            "A Scrum Team consists of a product owner, a scrum master, and developers. The product owner is "
            "accountable for maximizing the value of the product and for ordering the product backlog, a "
            "single, prioritized list of everything that might be needed in the product. The scrum master is "
            "accountable for the effectiveness of the team, coaching the members in Scrum theory and practice "
            "and removing obstacles that slow them down. The developers turn backlog items into a usable "
            "increment each sprint; they are responsible for quality, for the definition of done, and for "
            "estimating the work they accept.\n\n"
            "Work proceeds in sprints, fixed-length iterations of one month or less, most commonly two weeks, "
            "during which the team produces an increment that meets the definition of done. A sprint begins "
            "with sprint planning, where the team selects backlog items and sketches a plan for delivering "
            "them. Each working day starts with a daily scrum, a fifteen-minute event in which developers "
            "inspect progress toward the sprint goal and adjust the plan for the next day. At the end of the "
            "sprint, the sprint review presents the increment to stakeholders, whose feedback shapes the "
            "backlog, and the sprint retrospective examines how the team worked so that the next sprint can "
            "improve.\n\n"
            "Scrum is deliberately incomplete. It does not describe engineering practices, and teams typically "
            "combine it with techniques such as continuous integration, test automation, and refactoring. The "
            "framework fails quietly when its pillars are ignored: a backlog that is not transparent, a "
            "definition of done that is watered down, or a retrospective that produces no changes all erode the "
            "empirical control on which Scrum depends. When applied honestly, Scrum gives organizations a "
            "regular, predictable rhythm of delivery and a built-in mechanism for adapting plans to what has "
            "been learned."
        ),
    },
    {
        "id": "ecom-dev-001",
        "title": "E-commerce in Developing Markets: Growth, Barriers, and Mobile-First Adoption",
        "source": "corpus",
        "url": None,
        "text": (
            "E-commerce in developing markets has followed a different trajectory from the desktop-centered, "
            "card-based model of early Western online retail. Growth is overwhelmingly mobile-first: most "
            "shoppers reach stores through inexpensive Android phones over intermittent mobile data, so "
            "successful platforms design for small screens, low bandwidth, and unreliable connectivity before "
            "they design for visual polish. Payment is another divergence. Card penetration is low in many "
            "economies, so platforms lean on cash on delivery, mobile money services, bank transfers, and "
            "increasingly, embedded installment schemes. Cash on delivery remains popular because it converts "
            "the moment of payment into a moment of trust, but it raises costs through failed deliveries and "
            "cash handling.\n\n"
            "Logistics shape the economics of every order. Address systems in many cities are informal, so "
            "couriers rely on phone calls, landmarks, and local knowledge to complete last-mile delivery. "
            "Layered pickup networks, in which customers collect parcels from kiosks, agents, and convenience "
            "shops, cut the cost of failed home deliveries and are now a standard feature of the largest "
            "marketplaces. Warehousing tends to be fragmented, with platforms mixing dark stores, third-party "
            "couriers, and informal cross-border flows.\n\n"
            "Trust is built socially as much as technically. Buyers rely on ratings, chat with sellers before "
            "purchasing, and expect to bargain the way they would in a physical market. A large share of "
            "commerce therefore happens inside social channels: sellers run storefronts on messaging apps, "
            "post catalogs on social networks, and close sales in comment threads before arranging payment and "
            "delivery. Marketplaces compete by guaranteeing escrow, returns, and dispute resolution, which "
            "individual social sellers cannot easily offer.\n\n"
            "Regulation and inclusion efforts are catching up. Governments are formalizing digital identity, "
            "consumer protection, and data localization rules, while central banks push interoperable "
            "instant-payment rails that let small merchants accept digital money without acquiring a card "
            "terminal. The result is a fast-growing but uneven landscape: smartphone penetration and cheap "
            "data keep expanding the buyer base, yet unreliable addressing, thin credit histories, and return "
            "fraud still tax every transaction. Businesses that thrive tend to be pragmatic hybrids, combining "
            "the reach of social selling with the guarantees of a marketplace and the physical presence of "
            "neighborhood pickup points."
        ),
    },
    {
        "id": "petcare-retail-001",
        "title": "Running a Modern Pet-Care Retail Business",
        "source": "corpus",
        "url": None,
        "text": (
            "A modern pet-care retail business sells more than food and accessories; it sells reassurance to "
            "people who treat companion animals as family members. That emotional context shapes "
            "merchandising. Premiumization is visible in every category: owners increasingly buy biologically "
            "appropriate diets, limited-ingredient formulas for animals with sensitivities, and supplements "
            "for joints, skin, and coat. Staff who can explain ingredient panels, feeding amounts by life "
            "stage, and the difference between complete and complementary foods convert that interest into "
            "loyalty, so product training for floor staff is a core investment rather than an afterthought.\n\n"
            "The category mix extends well beyond consumables. Successful stores combine everyday staples, "
            "such as litter and kibble, with durable goods like harnesses, enrichment toys, and travel crates, "
            "and with services that bring owners through the door: grooming, nail trims, vaccination clinics "
            "run with local veterinarians, and small-scale boarding or daycare. Services smooth revenue "
            "between big food purchases and create a natural setting for recommending products, though they "
            "introduce scheduling, insurance, and hygiene requirements that pure retail does not have.\n\n"
            "Operations differ from general retail in one important way: much of the inventory is perishable "
            "or bulky. Dry food has best-before dates that must be rotated, frozen raw diets need real "
            "cold-chain capacity, and litter dominates shelf space and shipping weight. Retailers therefore "
            "manage replenishment closely, negotiate supplier-led auto-replenishment, and use loyalty programs "
            "to forecast demand for specific brands and sizes. Omnichannel expectations have arrived here as "
            "in every other retail segment: owners reorder heavy items for delivery, browse toys in person, "
            "and book grooming appointments online.\n\n"
            "Regulation and welfare expectations increasingly influence the trade. Many jurisdictions restrict "
            "the sale of animals in shops, pushing stores toward partnerships with shelters for adoption "
            "events. Staff are expected to recognize signs of neglect or illness and to refer owners to "
            "veterinary care rather than diagnose. Waste rules, packaging sustainability, and honest labeling "
            "of treats and chews all draw growing scrutiny. A store that treats these obligations as part of "
            "its brand, rather than as compliance overhead, is better placed in a market where word of mouth "
            "among devoted owners is the strongest advertising channel available."
        ),
    },
]

# ---------------------------------------------------------------------------
# corpus loading (cached by file mtime)
# ---------------------------------------------------------------------------

_corpus_cache = {"mtime": None, "docs": []}


def ensure_corpus() -> None:
    """Create the seed corpus file if it does not exist yet."""
    if not os.path.exists(CORPUS_PATH):
        os.makedirs(DB_DIR, exist_ok=True)
        with open(CORPUS_PATH, "w", encoding="utf-8") as f:
            json.dump(SEED_CORPUS, f, indent=2, ensure_ascii=False)
        print(f"[corpus] created seed corpus at {CORPUS_PATH} ({len(SEED_CORPUS)} docs)", flush=True)


def load_corpus():
    ensure_corpus()
    try:
        mtime = os.path.getmtime(CORPUS_PATH)
    except OSError:
        return []
    if _corpus_cache["mtime"] != mtime:
        docs = []
        try:
            with open(CORPUS_PATH, "r", encoding="utf-8") as f:
                raw = json.load(f)
        except (OSError, ValueError) as exc:
            print(f"[corpus] failed to read {CORPUS_PATH}: {exc}", flush=True)
            raw = []
        for item in raw if isinstance(raw, list) else []:
            text = str(item.get("text") or "")
            doc = {
                "id": str(item.get("id") or f"doc-{len(docs) + 1}"),
                "title": str(item.get("title") or "Untitled document"),
                "source": str(item.get("source") or "corpus"),
                "url": item.get("url") if isinstance(item.get("url"), str) else None,
                "text": text,
                "wordCount": len(text.split()),
            }
            if doc["wordCount"] >= MIN_CORPUS_DOC_WORDS:
                doc["sentences"] = split_sentences(text)
                doc["sentGrams"] = [char5grams(s) for s in doc["sentences"]]
            docs.append(doc)
        _corpus_cache["mtime"] = mtime
        _corpus_cache["docs"] = docs
        print(f"[corpus] loaded {len(docs)} docs from {CORPUS_PATH}", flush=True)
    return _corpus_cache["docs"]


# ---------------------------------------------------------------------------
# shared text helpers
# ---------------------------------------------------------------------------

def split_sentences(text: str):
    parts = _SENT_SPLIT_RE.split(text.strip())
    return [p.strip() for p in parts if p and len(p.strip()) >= MIN_INPUT_SENT_CHARS]


def tokenize(text: str):
    return _WORD_RE.findall(text.lower())


def char5grams(text: str):
    s = re.sub(r"\s+", " ", text.lower()).strip()
    if len(s) < 5:
        return set()
    return {s[i:i + 5] for i in range(len(s) - 4)}


def jaccard(a: set, b: set) -> float:
    if not a or not b:
        return 0.0
    inter = len(a & b)
    if inter == 0:
        return 0.0
    return inter / len(a | b)


def clamp01(x: float) -> float:
    return max(0.0, min(1.0, x))


# ---------------------------------------------------------------------------
# plagiarism detection
# ---------------------------------------------------------------------------

def _prepare_doc(item: dict, idx: int, default_source: str) -> dict:
    """Prepare a raw {id,title,url,text} item into the internal doc shape."""
    text = str(item.get("text") or "")
    doc = {
        "id": str(item.get("id") or f"{default_source}-{idx + 1}"),
        "title": str(item.get("title") or "Untitled document"),
        "source": str(item.get("source") or default_source),
        "url": item.get("url") if isinstance(item.get("url"), str) else None,
        "text": text,
        "wordCount": len(text.split()),
    }
    if doc["wordCount"] >= MIN_CORPUS_DOC_WORDS:
        doc["sentences"] = split_sentences(text)
        doc["sentGrams"] = [char5grams(s) for s in doc["sentences"]]
    return doc


def run_plagiarism(text: str, extra_docs=None) -> dict:
    docs = list(load_corpus())
    if extra_docs:
        for i, item in enumerate(extra_docs):
            if isinstance(item, dict):
                docs.append(_prepare_doc(item, i, "web"))
    usable = [d for d in docs if d["wordCount"] >= MIN_CORPUS_DOC_WORDS and d.get("sentences")]
    total_tokens = len(text.split())
    sentences = split_sentences(text)
    sources_out = []
    segments_scored = []
    matched_tokens = 0

    if usable and sentences and total_tokens > 0:
        corpus_sents = []
        corpus_sent_grams = []
        sent_owner = []
        for di, d in enumerate(usable):
            for si, s in enumerate(d["sentences"]):
                corpus_sents.append(s)
                corpus_sent_grams.append(d["sentGrams"][si])
                sent_owner.append(di)

        try:
            vectorizer = TfidfVectorizer(ngram_range=(1, 2), sublinear_tf=True)
            matrix = vectorizer.fit_transform(corpus_sents + sentences)
            cos = cosine_similarity(matrix[len(corpus_sents):], matrix[: len(corpus_sents)])
        except ValueError:
            cos = np.zeros((len(sentences), len(corpus_sents)))

        sim_sum = {}
        match_count = {}
        for i, sent in enumerate(sentences):
            grams = char5grams(sent)
            s_tokens = len(sent.split())
            row = cos[i]
            candidates = sorted(range(len(corpus_sents)), key=lambda j: row[j], reverse=True)[:TOP_CANDIDATES]
            best_sim, best_owner = 0.0, -1
            for j in candidates:
                c = float(row[j])
                jac = jaccard(grams, corpus_sent_grams[j])
                sim = 0.5 * c + 0.5 * jac
                if sim > best_sim:
                    best_sim, best_owner = sim, sent_owner[j]
            if best_owner >= 0 and best_sim > MATCH_THRESHOLD:
                doc = usable[best_owner]
                matched_tokens += s_tokens
                sim_sum[doc["id"]] = sim_sum.get(doc["id"], 0.0) + best_sim * s_tokens
                match_count[doc["id"]] = match_count.get(doc["id"], 0) + 1
                segments_scored.append((best_sim, sent, doc["title"]))

        for doc in usable:
            count = match_count.get(doc["id"], 0)
            if count > 0:
                sources_out.append({
                    "id": doc["id"],
                    "title": doc["title"],
                    "url": doc["url"],
                    "similarity": round(sim_sum[doc["id"]] / total_tokens * 100.0, 1),
                    "matchedSentences": count,
                })
        sources_out.sort(key=lambda s: s["similarity"], reverse=True)

    segments_scored.sort(key=lambda t: t[0], reverse=True)
    matched_segments = [
        {"text": sent, "sourceTitle": title, "similarity": round(sim * 100.0, 1)}
        for sim, sent, title in segments_scored[:TOP_SEGMENTS]
    ]
    similarity_index = min(100.0, (matched_tokens / total_tokens * 100.0) if total_tokens else 0.0)

    return {
        "similarityIndex": round(similarity_index, 1),
        "totalTokenCount": total_tokens,
        "matchedTokenCount": matched_tokens,
        "sources": sources_out,
        "matchedSegments": matched_segments,
    }


# ---------------------------------------------------------------------------
# AI-writing detection (heuristic)
# ---------------------------------------------------------------------------

def run_ai(text: str) -> dict:
    tokens = tokenize(text)
    total_words = len(tokens)
    lower = text.lower()

    flat = re.sub(r"\s+", " ", text.strip())
    sentences = [s for s in _SENT_SPLIT_RE.split(flat) if s and len(s.split()) >= MIN_SENT_WORDS_AI]
    sent_lens = [len(s.split()) for s in sentences]
    n_sent = len(sent_lens)

    mean_len = float(np.mean(sent_lens)) if n_sent else 0.0
    std_len = float(np.std(sent_lens)) if n_sent else 0.0
    burstiness = (std_len / mean_len) if mean_len > 0 else 0.0

    first1000 = tokens[:1000]
    ttr = (len(set(first1000)) / len(first1000)) if first1000 else 0.0

    func_count = sum(1 for t in tokens if t in FUNC_WORDS)
    func_ratio = (func_count / total_words) if total_words else 0.0

    trans_count = 0
    for phrase in TRANSITION_PHRASES:
        trans_count += len(re.findall(r"\b" + re.escape(phrase) + r"\b", lower))
    trans_density = (trans_count / total_words * 100.0) if total_words else 0.0

    grams4 = [tuple(tokens[i:i + 4]) for i in range(max(0, len(tokens) - 3))]
    gram_counts = Counter(grams4)
    repeated = sum(c - 1 for c in gram_counts.values() if c > 1)
    rep_ratio = (repeated / len(grams4)) if grams4 else 0.0

    if n_sent:
        punct_marks = text.count(",") + text.count(";") + text.count(":") + len(_DASH_RE.findall(text))
        punct_variety = punct_marks / n_sent
    else:
        punct_variety = 0.0

    paragraphs = [p for p in _PARA_SPLIT_RE.split(text) if len(p.split()) >= 5]
    para_basis = "blank-line"
    if len(paragraphs) < 3:
        line_paras = [p for p in re.split(r"\s*\n\s*", text) if len(p.split()) >= 5]
        if len(line_paras) >= 3:
            paragraphs = line_paras
            para_basis = "line"
    para_burst = 0.0
    if len(paragraphs) >= 3:
        plens = [len(p.split()) for p in paragraphs]
        pmean = float(np.mean(plens))
        para_burst = (float(np.std(plens)) / pmean) if pmean > 0 else 0.0

    markers = sum(1 for t in tokens if t in MARKER_WORDS)
    markers += sum(1 for t in tokens if "'" in t)
    for i in range(len(tokens) - 1):
        if tokens[i] == "kind" and tokens[i + 1] == "of":
            markers += 1
        elif tokens[i] == "sort" and tokens[i + 1] == "of":
            markers += 1
    marker_rate = (markers / total_words * 100.0) if total_words else 0.0

    # ----- combine into a 0-100 AI-likelihood score -----
    if total_words == 0 or n_sent == 0:
        return {
            "score": 0.0,
            "verdict": "Very likely human-written",
            "confidence": "low",
            "features": {
                "burstiness": 0.0, "lexicalDiversity": 0.0, "avgSentenceLength": 0.0,
                "sentenceLengthStdDev": 0.0, "functionWordRatio": 0.0,
                "transitionWordDensity": 0.0, "repeatedPhraseRatio": 0.0,
                "punctuationVariety": 0.0,
            },
            "signals": ["Text too short to analyze."],
        }

    ai_burst = clamp01((0.65 - burstiness) / 0.45)
    ai_lex = clamp01((0.62 - ttr) / 0.22)
    ai_func = clamp01((func_ratio - 0.30) / 0.14)
    ai_rep = clamp01(rep_ratio / 0.12)
    ai_punct = clamp01((0.55 - punct_variety) / 0.55)
    ai_para = clamp01((0.45 - para_burst) / 0.35) if len(paragraphs) >= 3 else 0.0
    ai_trans = clamp01((trans_density - 0.8) / 1.6)
    human_pull = min(marker_rate, 2.5) / 2.5

    if n_sent < 3:  # too few sentences for rhythm statistics - damp those signals
        ai_burst *= 0.5
        ai_punct *= 0.5

    # low burstiness combined with dense transitions is the strongest template signature
    ai_combo = 6.0 * ai_burst * ai_trans

    score = (
        12.0
        + 22.0 * ai_burst
        + 11.0 * ai_lex
        + 9.0 * ai_func
        + 10.0 * ai_rep
        + 7.0 * ai_punct
        + 12.0 * ai_para
        + 16.0 * ai_trans
        + ai_combo
        - 18.0 * human_pull
    )
    score = max(0.0, min(100.0, score))

    ai_mass = 22.0 * ai_burst + 11.0 * ai_lex + 9.0 * ai_func + 10.0 * ai_rep \
        + 7.0 * ai_punct + 12.0 * ai_para + 16.0 * ai_trans + ai_combo
    conflict = human_pull >= 0.5 and ai_mass >= 30.0

    if total_words < 120 or conflict:
        confidence = "low"
    elif abs(score - 50.0) >= 24.0:
        confidence = "high"
    else:
        confidence = "medium"

    if score >= 70:
        verdict = "Very likely AI-generated"
    elif score >= 45:
        verdict = "Possibly AI-assisted"
    elif score >= 25:
        verdict = "Likely human-written with editing"
    else:
        verdict = "Very likely human-written"

    # ----- human-readable signals -----
    signals = []
    if ai_burst >= 0.55:
        signals.append(f"Low sentence-length variation (burstiness {burstiness:.2f}) - typical of AI text")
    elif burstiness >= 0.60:
        signals.append(f"High sentence-length variation (burstiness {burstiness:.2f}) - natural human rhythm")
    if ai_lex >= 0.60:
        signals.append(f"Limited vocabulary variety (type-token ratio {ttr:.2f}) - AI signal")
    elif ttr >= 0.68:
        signals.append(f"Rich, varied vocabulary (type-token ratio {ttr:.2f}) - human signal")
    if ai_func >= 0.60:
        signals.append(f"High function-word ratio ({func_ratio:.2f}) - glue-heavy, AI-like prose")
    elif total_words >= 60 and func_ratio <= 0.24:
        signals.append(f"Low function-word ratio ({func_ratio:.2f}) - punchy, human style")
    if ai_rep >= 0.40:
        signals.append(f"Repeated 4-word phrases ({rep_ratio * 100:.1f}% duplicated) - template-like, AI signal")
    if ai_punct >= 0.55:
        signals.append(f"Low punctuation variety ({punct_variety:.2f} marks/sentence) - flat, AI-like cadence")
    elif punct_variety >= 0.90:
        signals.append(f"Rich punctuation ({punct_variety:.2f} marks/sentence) - human signal")
    if ai_trans >= 0.50:
        signals.append(f"Heavy transition-word use ({trans_density:.1f} per 100 words) - hallmark of templated AI writing")
    elif total_words >= 60 and trans_density <= 0.3:
        signals.append(f"Few transition words ({trans_density:.1f} per 100 words) - human signal")
    if ai_para >= 0.55:
        signals.append(f"Uniform paragraph lengths ({para_basis}-level burstiness {para_burst:.2f}) - AI signal")
    elif len(paragraphs) >= 3 and para_burst >= 0.60:
        signals.append(f"Varied paragraph lengths ({para_basis}-level burstiness {para_burst:.2f}) - human signal")
    if marker_rate >= 0.8:
        signals.append(f"Personal/colloquial markers ({marker_rate:.1f} per 100 words) - human signal")
    if not signals:
        signals.append("No dominant stylistic signals - text sits near the human/AI boundary.")

    return {
        "score": round(score, 2),
        "verdict": verdict,
        "confidence": confidence,
        "features": {
            "burstiness": round(burstiness, 2),
            "lexicalDiversity": round(ttr, 2),
            "avgSentenceLength": round(mean_len, 2),
            "sentenceLengthStdDev": round(std_len, 2),
            "functionWordRatio": round(func_ratio, 2),
            "transitionWordDensity": round(trans_density, 2),
            "repeatedPhraseRatio": round(rep_ratio, 2),
            "punctuationVariety": round(punct_variety, 2),
        },
        "signals": signals,
    }


# ---------------------------------------------------------------------------
# FastAPI app
# ---------------------------------------------------------------------------

app = FastAPI(title="VeritasScan detector-service", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


class PlagiarismRequest(BaseModel):
    text: str
    corpusOnly: bool = True
    extraDocs: Optional[List[dict]] = None


class AIRequest(BaseModel):
    text: str


@app.get("/")
def root():
    return {
        "service": "VeritasScan detector-service",
        "port": PORT,
        "endpoints": ["GET /health", "POST /detect/plagiarism", "POST /detect/ai"],
    }


@app.get("/health")
def health():
    docs = load_corpus()
    return {"status": "ok", "corpusCount": len(docs)}


@app.post("/detect/plagiarism")
def detect_plagiarism_endpoint(req: PlagiarismRequest):
    t0 = time.time()
    text = req.text or ""
    result = run_plagiarism(text, extra_docs=req.extraDocs)
    elapsed_ms = int((time.time() - t0) * 1000)
    print(
        f"[detect/plagiarism] chars={len(text)} corpusOnly={req.corpusOnly} "
        f"extraDocs={len(req.extraDocs) if req.extraDocs else 0} "
        f"tokens={result['totalTokenCount']} matchedTokens={result['matchedTokenCount']} "
        f"sources={len(result['sources'])} similarityIndex={result['similarityIndex']} "
        f"elapsed_ms={elapsed_ms}",
        flush=True,
    )
    return result


@app.post("/detect/ai")
def detect_ai_endpoint(req: AIRequest):
    t0 = time.time()
    text = req.text or ""
    result = run_ai(text)
    elapsed_ms = int((time.time() - t0) * 1000)
    print(
        f"[detect/ai] chars={len(text)} score={result['score']} "
        f"verdict={result['verdict']!r} confidence={result['confidence']} "
        f"elapsed_ms={elapsed_ms}",
        flush=True,
    )
    return result


ensure_corpus()  # make sure the seed corpus exists at import/startup time

if __name__ == "__main__":
    uvicorn.run(app, host=HOST, port=PORT)
