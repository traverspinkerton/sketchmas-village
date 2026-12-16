// Run with node --test tests/moderation.test.mjs on Node 22.18+.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildModerationState,
  MODERATION_MODEL,
  MODERATION_QUESTIONS,
  MODERATION_THRESHOLDS,
  moderateContent,
  OPENROUTER_DECISIONS_URL,
} from "../worker/moderation.ts";

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

function allSafeAnswers(overrides = {}) {
  return {
    sexual_or_nudity: { type: "noul", noul: 0.02, confidence: 0.98 },
    violence_or_gore: { type: "noul", noul: 0.05, confidence: 0.95 },
    hate_or_harassment: { type: "noul", noul: 0.01, confidence: 0.99 },
    drugs_or_unsafe: { type: "noul", noul: 0.03, confidence: 0.97 },
    ...overrides,
  };
}

test("skips moderation cleanly when OPENROUTER_API_KEY is missing or blank", async () => {
  let called = false;
  const fetchImpl = async () => {
    called = true;
    throw new Error("should not fetch");
  };
  assert.deepEqual(
    await moderateContent(undefined, { context: "Uploaded photo", images: [{ bytes: jpeg, mimeType: "image/jpeg" }] }, { fetchImpl }),
    { status: "skipped", allowed: true },
  );
  assert.deepEqual(
    await moderateContent("   ", { context: "Village name", texts: { "Village name": "Snowy Hollow" } }, { fetchImpl }),
    { status: "skipped", allowed: true },
  );
  assert.equal(called, false);
});

test("sends OpenRouter Decisions request with google/gemini-decision-2, plain string texts, and image_url data URLs", async () => {
  let seenUrl = "";
  let seenInit = null;
  const fetchImpl = async (url, init) => {
    seenUrl = String(url);
    seenInit = init;
    return new Response(JSON.stringify({ answers: allSafeAnswers() }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const result = await moderateContent(
    "sk-or-test-key",
    {
      context: "Child's drawing cutout and name",
      images: [
        { bytes: jpeg, mimeType: "image/jpeg" },
        { bytes: png, mimeType: "image/png" },
      ],
      texts: { name: "Sprinkles", hint: "", greeting: "Hello friend!" },
    },
    { fetchImpl },
  );

  assert.equal(result.status, "allowed");
  assert.equal(result.allowed, true);
  assert.equal(seenUrl, OPENROUTER_DECISIONS_URL);
  assert.equal(seenInit.method, "POST");
  assert.equal(seenInit.headers.Authorization, "Bearer sk-or-test-key");

  const body = JSON.parse(seenInit.body);
  assert.equal(body.model, MODERATION_MODEL);
  assert.deepEqual(body.provider, { sort: "latency" });
  assert.deepEqual(Object.keys(body.questions), Object.keys(MODERATION_QUESTIONS));
  for (const q of Object.values(body.questions)) {
    assert.equal(q.type, "noul");
  }

  // OpenRouter Decisions API expects plain strings and top-level image_url objects in `state`.
  assert.equal(typeof body.state[0], "string");
  assert.equal(body.state[1], "name: Sprinkles");
  assert.equal(body.state[2], "greeting: Hello friend!");
  assert.deepEqual(body.state[3], {
    type: "image_url",
    image_url: { url: "data:image/jpeg;base64,/9j/4A==", detail: "low" },
  });
  assert.deepEqual(body.state[4], {
    type: "image_url",
    image_url: { url: "data:image/png;base64,iVBORw==", detail: "low" },
  });
});

test("blocks content when any category reaches its threshold", async () => {
  const fetchImpl = async () =>
    new Response(
      JSON.stringify({
        answers: allSafeAnswers({
          hate_or_harassment: { type: "noul", noul: MODERATION_THRESHOLDS.hate_or_harassment, confidence: 0.88 },
        }),
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );

  const result = await moderateContent(
    "sk-or-test-key",
    { context: "New village name", texts: { "Village name": "bad word" } },
    { fetchImpl },
  );

  assert.equal(result.status, "blocked");
  assert.equal(result.allowed, false);
  assert.deepEqual(result.flagged, ["hate_or_harassment"]);
  assert.equal(result.refused, false);
});

test("treats provider safety refusals as blocked (fail closed)", async () => {
  const fetchImpl = async () =>
    new Response(
      JSON.stringify({
        answers: allSafeAnswers({
          sexual_or_nudity: { type: "refusal" },
        }),
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );

  const result = await moderateContent(
    "sk-or-test-key",
    { context: "Uploaded photo", images: [{ bytes: jpeg, mimeType: "image/jpeg" }] },
    { fetchImpl },
  );

  assert.equal(result.status, "blocked");
  assert.equal(result.allowed, false);
  assert.equal(result.refused, true);
  assert.deepEqual(result.flagged, ["sexual_or_nudity"]);
});

test("fails closed with error status on HTTP failure, network error, or incomplete answers", async () => {
  const httpErr = await moderateContent(
    "sk-or-test-key",
    { context: "Village name", texts: { "Village name": "Maple Street" } },
    {
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: { message: "Rate limited" } }), { status: 429 }),
    },
  );
  assert.equal(httpErr.status, "error");
  assert.equal(httpErr.allowed, false);
  assert.match(httpErr.detail, /Rate limited/);

  const netErr = await moderateContent(
    "sk-or-test-key",
    { context: "Village name", texts: { "Village name": "Maple Street" } },
    {
      fetchImpl: async () => {
        throw new Error("socket closed");
      },
    },
  );
  assert.equal(netErr.status, "error");
  assert.equal(netErr.allowed, false);

  const incomplete = await moderateContent(
    "sk-or-test-key",
    { context: "Village name", texts: { "Village name": "Maple Street" } },
    {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ answers: { sexual_or_nudity: { type: "noul", noul: 0.01 } } }),
          { status: 200 },
        ),
    },
  );
  assert.equal(incomplete.status, "error");
  assert.equal(incomplete.allowed, false);
});

test("hedges slow requests and aborts the slower attempt when the backup finishes first", async () => {
  let calls = 0;
  let firstAborted = false;
  const fetchImpl = async (_url, init) => {
    const attempt = ++calls;
    if (attempt === 1) {
      return new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => {
          firstAborted = true;
          reject(new Error("aborted"));
        });
      });
    }
    return new Response(JSON.stringify({ answers: allSafeAnswers() }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const result = await moderateContent(
    "sk-or-test-key",
    { context: "Drawing", images: [{ bytes: png, mimeType: "image/png" }] },
    { fetchImpl, hedgeMs: 25, timeoutMs: 2000 },
  );

  assert.equal(result.status, "allowed");
  assert.equal(calls, 2);
  assert.equal(firstAborted, true);
});

test("retries once on transient 429 or network failure and succeeds when backup responds", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    if (calls === 1) {
      return new Response(JSON.stringify({ error: { message: "Resource exhausted" } }), { status: 429 });
    }
    return new Response(JSON.stringify({ answers: allSafeAnswers() }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const result = await moderateContent(
    "sk-or-test-key",
    { context: "Drawing", images: [{ bytes: png, mimeType: "image/png" }] },
    { fetchImpl, hedgeMs: 2500 },
  );

  assert.equal(result.status, "allowed");
  assert.equal(calls, 2);
});

test("buildModerationState omits empty text fields and empty images", () => {
  const state = buildModerationState({
    context: "Test",
    texts: { empty: "   ", present: "Snowman" },
    images: [{ bytes: new Uint8Array(), mimeType: "image/jpeg" }],
  });
  assert.equal(state.length, 2);
  assert.equal(state[1], "present: Snowman");
});
