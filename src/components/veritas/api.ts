// Client-side helpers shared by VeritasScan components: typed fetch wrapper,
// error convention ({ error: string } on non-2xx), formatting and score tones.

export class ApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Fetch wrapper following the API contract: non-2xx responses return
 * JSON `{ error: string }` — surfaced as an ApiError with that message.
 */
export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new ApiError("Network error — could not reach the VeritasScan server.");
  }

  let data: unknown = null;
  const raw = await res.text();
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const msg =
      data &&
      typeof data === "object" &&
      "error" in data &&
      typeof (data as { error: unknown }).error === "string"
        ? (data as { error: string }).error
        : `Request failed (${res.status})`;
    throw new ApiError(msg);
  }

  return data as T;
}

/** JSON request initializer. */
export function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function countWords(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}

/** "23.4%" / "100%" — one decimal only when needed. */
export function pctText(n: number): string {
  if (!Number.isFinite(n)) return "0%";
  return Number.isInteger(n) ? `${n}%` : `${n.toFixed(1)}%`;
}

export type ScoreTone = {
  /** Big-number / emphasis text color. */
  text: string;
  /** Full class override for the Progress indicator color. */
  bar: string;
  /** Badge color classes (pair with variant="outline"). */
  badge: string;
};

/**
 * AI-writing score tone: >=70 red, >=45 amber, else blue (clear bands).
 */
export function aiTone(score: number): ScoreTone {
  if (score >= 70) {
    return {
      text: "text-red-600 dark:text-red-400",
      bar: "[&_[data-slot=progress-indicator]]:bg-red-500",
      badge:
        "border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300",
    };
  }
  if (score >= 45) {
    return {
      text: "text-amber-600 dark:text-amber-400",
      bar: "[&_[data-slot=progress-indicator]]:bg-amber-500",
      badge:
        "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300",
    };
  }
  if (score >= 25) {
    return {
      text: "text-blue-600 dark:text-blue-400",
      bar: "[&_[data-slot=progress-indicator]]:bg-blue-600",
      badge:
        "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-300",
    };
  }
  return {
    text: "text-blue-500 dark:text-blue-400",
    bar: "[&_[data-slot=progress-indicator]]:bg-blue-500",
    badge:
      "border-blue-200 bg-blue-50 text-blue-600 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-300",
  };
}

/**
 * Plagiarism similarity tone: 0-24 blue (clear), 25-49 amber, 50+ red.
 */
export function plagiarismTone(score: number): ScoreTone {
  if (score >= 50) {
    return {
      text: "text-red-600 dark:text-red-400",
      bar: "[&_[data-slot=progress-indicator]]:bg-red-500",
      badge:
        "border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300",
    };
  }
  if (score >= 25) {
    return {
      text: "text-amber-600 dark:text-amber-400",
      bar: "[&_[data-slot=progress-indicator]]:bg-amber-500",
      badge:
        "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300",
    };
  }
  return {
    text: "text-blue-600 dark:text-blue-400",
    bar: "[&_[data-slot=progress-indicator]]:bg-blue-500",
    badge:
      "border-blue-200 bg-blue-50 text-blue-600 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-300",
  };
}
