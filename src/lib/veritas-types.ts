// VeritasScan — shared report/scan types, used by both API routes and client UI.

export type LlmReview = {
  score: number;
  verdict: string;
  reasoning: string;
  evidence: string[];
};

export type VeritasReport = {
  id: string;
  createdAt: string;
  title: string;
  wordCount: number;
  warnings: string[];
  ai: {
    heuristicScore: number;
    finalScore: number;
    verdict: string;
    lowConfidence: boolean;
    signals: string[];
    llmReview: LlmReview | null;
    llmProvider: "groq" | "builtin" | null;
  };
  plagiarism: {
    similarityIndex: number;
    matchedTokenCount: number;
    totalTokenCount: number;
    sources: {
      id: string;
      title: string;
      url: string | null;
      similarity: number;
      matchedSentences: number;
    }[];
    matchedSegments: { text: string; sourceTitle: string; similarity: number }[];
    webSourcesChecked: number;
    searchProvider: "tavily" | "builtin" | null;
  };
};

export type SessionUser = { id: string; email: string; name: string | null };

export type OAuthProviderId = "google" | "github" | "cloudflare";

export type OAuthProviderInfo = {
  id: OAuthProviderId;
  label: string;
  configured: boolean;
};

export type KeysInfo = {
  hasGroqKey: boolean;
  hasSearchKey: boolean;
  groqKeyMasked: string | null;
  searchKeyMasked: string | null;
  searchProvider: "tavily" | "serpapi" | null;
};

export type HistoryItem = {
  id: string;
  title: string;
  createdAt: string;
  wordCount: number;
  aiFinalScore: number;
  plagiarismIndex: number;
};

export type CorpusDocInfo = {
  id: string;
  title: string;
  source: string;
  url: string | null;
  words: number;
};
