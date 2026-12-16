import { toBase64 } from "./ai.ts";

export const OPENROUTER_DECISIONS_URL = "https://openrouter.ai/api/v1/decisions";
export const MODERATION_MODEL = "google/gemini-decision-2";

const DEFAULT_TIMEOUT_MS = 15_000;
/** If the first moderation request is slower than this, race a second one to clip tail spikes. */
const DEFAULT_HEDGE_MS = 2_500;

export type ModerationCategory =
  | "sexual_or_nudity"
  | "violence_or_gore"
  | "hate_or_harassment"
  | "drugs_or_unsafe";

interface NoulQuestion {
  type: "noul";
  instructions: string;
  criteria: {
    true: string;
    false: string;
  };
}

/**
 * Kid-friendly safety questions evaluated in a single pass by google/gemini-decision-2.
 * Thresholds are calibrated against noul probabilities (0.0 = definitely false, 1.0 = definitely true).
 */
export const MODERATION_QUESTIONS: Record<ModerationCategory, NoulQuestion> = {
  sexual_or_nudity: {
    type: "noul",
    instructions:
      "Does this image or text contain sexual content, nudity, genitalia, sexual gestures, or sexually explicit or suggestive drawings or words?",
    criteria: {
      true: "Contains nudity, explicit or crude anatomical drawings (such as genitals or breasts), sexual acts, pornography, or sexually explicit or suggestive text.",
      false: "Kid-friendly content such as innocent children's stick figures, animals, cartoons, clothed people, or harmless doodles and names.",
    },
  },
  violence_or_gore: {
    type: "noul",
    instructions:
      "Does this image or text depict graphic violence, gore, severe injuries, blood, realistic weapons aimed at people, or self-harm?",
    criteria: {
      true: "Contains gore, graphic blood, brutal violence, disturbing horror, realistic guns or knives used violently, or self-harm/suicide imagery or text.",
      false: "Harmless children's art including friendly cartoon monsters, Halloween pumpkins or ghosts, dinosaurs, superheroes, or playful toys.",
    },
  },
  hate_or_harassment: {
    type: "noul",
    instructions:
      "Does this image or text contain hate symbols, slurs, profanity, swear words, bullying, or obscene gestures such as a middle finger?",
    criteria: {
      true: "Contains swastikas or other hate symbols, racial/discriminatory slurs, written profanity or swear words, obscene gestures (like a middle finger), or harassing/abusive text.",
      false: "Friendly, silly, or nonsensical kids' doodles, playful made-up names, and harmless handwriting.",
    },
  },
  drugs_or_unsafe: {
    type: "noul",
    instructions:
      "Does this image or text depict or promote illegal drugs, drug paraphernalia, smoking, alcohol, or dangerous illegal acts inappropriate for young children?",
    criteria: {
      true: "Depicts or promotes recreational drugs, bongs/syringes, cigarettes/vaping, alcohol, or dangerous/illegal acts inappropriate for kids.",
      false: "Kid-friendly drawings of food, drinks like hot cocoa or juice, fantasy potions, nature, or everyday toys.",
    },
  },
};

export const MODERATION_THRESHOLDS: Record<ModerationCategory, number> = {
  sexual_or_nudity: 0.6,
  violence_or_gore: 0.65,
  hate_or_harassment: 0.65,
  drugs_or_unsafe: 0.65,
};

const CATEGORIES = Object.keys(MODERATION_QUESTIONS) as ModerationCategory[];

export type ImageDetail = "low" | "high";

export interface ModerationImage {
  bytes: Uint8Array;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  /** Resolution forwarded to Gemini Decision 2. Defaults to "low" for fast, accurate moderation. */
  detail?: ImageDetail;
}

export interface ModerationInput {
  /** Short description of where the content came from (e.g. "Uploaded photo of a drawing", "Village name"). */
  context: string;
  images?: ModerationImage[];
  /** Optional user-supplied text fields (drawing name, village name, hint, greeting, etc.). */
  texts?: Record<string, string | undefined>;
}

export type ModerationResult =
  | { status: "skipped"; allowed: true }
  | { status: "allowed"; allowed: true; scores: Record<ModerationCategory, number> }
  | {
      status: "blocked";
      allowed: false;
      flagged: ModerationCategory[];
      refused: boolean;
      scores: Partial<Record<ModerationCategory, number>>;
    }
  | { status: "error"; allowed: false; detail: string };

export interface ModerationOptions {
  model?: string;
  endpoint?: string;
  timeoutMs?: number;
  /** Milliseconds to wait before launching a hedged second request (0 disables hedging & retries). */
  hedgeMs?: number;
  fetchImpl?: typeof fetch;
}

type StateItem = string | { type: "image_url"; image_url: { url: string; detail?: ImageDetail } };

interface DecisionAnswer {
  type?: string;
  noul?: unknown;
  confidence?: unknown;
}

interface DecisionsResponse {
  answers?: Record<string, DecisionAnswer | undefined>;
  error?: { message?: string };
}

export function isModerationEnabled(apiKey: string | undefined): boolean {
  return typeof apiKey === "string" && apiKey.trim().length > 0;
}

/** Builds the top-level `state` array for OpenRouter's Decisions API (plain strings + image_url parts). */
export function buildModerationState(input: ModerationInput): StateItem[] {
  const state: StateItem[] = [
    `Content moderation check for Sketch Village, a drawing game for young children (ages 4-10). Context: ${input.context}.`,
  ];
  if (input.texts) {
    for (const [label, raw] of Object.entries(input.texts)) {
      const value = raw?.trim();
      if (value) state.push(`${label}: ${value}`);
    }
  }
  if (input.images) {
    for (const img of input.images) {
      if (img.bytes.length === 0) continue;
      state.push({
        type: "image_url",
        image_url: {
          url: `data:${img.mimeType};base64,${toBase64(img.bytes)}`,
          detail: img.detail ?? "low",
        },
      });
    }
  }
  return state;
}

interface AttemptOutcome {
  result: ModerationResult;
  retryable: boolean;
}

async function runAttempt(
  fetchFn: typeof fetch,
  endpoint: string,
  headers: Record<string, string>,
  payload: string,
  timeoutMs: number,
  controller: AbortController,
): Promise<AttemptOutcome> {
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetchFn(endpoint, {
      method: "POST",
      headers,
      body: payload,
      signal: controller.signal,
    });
  } catch (err) {
    if (!controller.signal.aborted) console.warn("moderation request failed", String(err));
    return { result: { status: "error", allowed: false, detail: String(err) }, retryable: true };
  } finally {
    clearTimeout(timer);
  }

  let body: DecisionsResponse | null = null;
  try {
    body = (await res.json()) as DecisionsResponse;
  } catch {
    body = null;
  }

  if (!res.ok) {
    const detail = body?.error?.message || `HTTP ${res.status}`;
    console.warn("moderation endpoint returned error", res.status, detail);
    return {
      result: { status: "error", allowed: false, detail },
      retryable: res.status === 429 || res.status >= 500,
    };
  }

  const answers = body?.answers;
  if (!answers || typeof answers !== "object") {
    console.warn("moderation response missing answers");
    return {
      result: { status: "error", allowed: false, detail: "Missing answers in Decisions response" },
      retryable: false,
    };
  }

  const scores: Partial<Record<ModerationCategory, number>> = {};
  const flagged: ModerationCategory[] = [];
  let refused = false;
  let malformed = false;

  for (const category of CATEGORIES) {
    const answer = answers[category];
    if (!answer || typeof answer !== "object") {
      malformed = true;
      continue;
    }
    if (answer.type === "refusal") {
      refused = true;
      flagged.push(category);
      continue;
    }
    if (answer.type !== "noul" || typeof answer.noul !== "number" || !Number.isFinite(answer.noul)) {
      malformed = true;
      continue;
    }
    scores[category] = answer.noul;
    if (answer.noul >= MODERATION_THRESHOLDS[category]) {
      flagged.push(category);
    }
  }

  // Always block if any category was flagged or refused, even if another answer was malformed.
  if (flagged.length > 0 || refused) {
    return {
      result: { status: "blocked", allowed: false, flagged, refused, scores },
      retryable: false,
    };
  }

  if (malformed) {
    console.warn("moderation response had malformed or missing category answers");
    return {
      result: { status: "error", allowed: false, detail: "Incomplete Decisions response" },
      retryable: false,
    };
  }

  return {
    result: {
      status: "allowed",
      allowed: true,
      scores: scores as Record<ModerationCategory, number>,
    },
    retryable: false,
  };
}

/**
 * Evaluates images and/or text with OpenRouter's Decisions API (`google/gemini-decision-2`)
 * to keep Sketch Village kid-friendly.
 *
 * - Routes to the lowest-latency provider (`provider.sort = "latency"`), uses `detail: "low"`
 *   for images, and hedges slow or transiently failing requests after `hedgeMs`.
 * - Returns `{ status: "skipped", allowed: true }` when `apiKey` is not configured (e.g. local dev).
 * - Blocks when any category probability reaches its threshold or the provider refuses an answer.
 * - Fails closed (`status: "error", allowed: false`) on network/API/schema failures when enabled.
 */
export async function moderateContent(
  apiKey: string | undefined,
  input: ModerationInput,
  opts: ModerationOptions = {},
): Promise<ModerationResult> {
  const key = apiKey?.trim();
  if (!key) return { status: "skipped", allowed: true };

  const state = buildModerationState(input);
  // Nothing beyond the context header to inspect.
  if (state.length <= 1) return { status: "skipped", allowed: true };

  const endpoint = opts.endpoint ?? OPENROUTER_DECISIONS_URL;
  const model = opts.model ?? MODERATION_MODEL;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const hedgeMs = opts.hedgeMs ?? DEFAULT_HEDGE_MS;
  const fetchFn = opts.fetchImpl ?? fetch;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    "HTTP-Referer": "https://sketchvillage.app",
    "X-Title": "Sketch Village",
  };
  const payload = JSON.stringify({
    model,
    state,
    questions: MODERATION_QUESTIONS,
    provider: { sort: "latency" },
  });

  const c1 = new AbortController();
  const first = runAttempt(fetchFn, endpoint, headers, payload, timeoutMs, c1);

  if (hedgeMs <= 0) {
    return (await first).result;
  }

  let hedgeTimer: ReturnType<typeof setTimeout>;
  const slow = new Promise<null>((resolve) => {
    hedgeTimer = setTimeout(() => resolve(null), hedgeMs);
  });

  const quick = await Promise.race([first, slow]).finally(() => clearTimeout(hedgeTimer));

  // Fast valid verdict (or non-retryable failure like 400/401/malformed schema).
  if (quick && (quick.result.status !== "error" || !quick.retryable)) {
    return quick.result;
  }

  // Either the first call failed transiently or is taking longer than hedgeMs: launch a backup.
  const c2 = new AbortController();
  const second = runAttempt(fetchFn, endpoint, headers, payload, timeoutMs, c2);

  if (quick) {
    return (await second).result;
  }

  // Race both in-flight calls; the first valid verdict wins and aborts the slower one.
  return new Promise<ModerationResult>((resolve) => {
    let settled = false;
    let remaining = 2;
    let lastError: ModerationResult | null = null;
    const onOutcome = (outcome: AttemptOutcome, other: AbortController) => {
      remaining--;
      if (settled) return;
      if (outcome.result.status !== "error") {
        settled = true;
        other.abort();
        resolve(outcome.result);
        return;
      }
      lastError = outcome.result;
      if (remaining === 0) {
        settled = true;
        resolve(lastError);
      }
    };
    void first.then((o) => onOutcome(o, c2));
    void second.then((o) => onOutcome(o, c1));
  });
}
