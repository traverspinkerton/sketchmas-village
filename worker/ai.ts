import { BEHAVIORS, FACINGS, type Behavior, type Facing } from "../src/shared.ts";

export interface Identity {
  kind: string;
  name: string;
  behavior: Behavior;
  facing: Facing;
  size: number;
  greeting: string;
  /** Whether the child already drew eyes on it; null when the model couldn't tell. */
  hasEyes: boolean | null;
  source: "vision" | "caption" | "fallback";
}

const VISION_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";
const CAPTION_MODEL = "@cf/llava-hf/llava-1.5-7b-hf";

export const SIZES: Record<string, number> = { tiny: 0.9, small: 1.3, medium: 1.8, large: 2.6, huge: 3.4 };

export const FESTIVE_NAMES = [
  "Jingles", "Sprinkles", "Tinsel", "Pudding", "Snowdrop", "Cocoa", "Gumdrop", "Twinkle",
  "Nutmeg", "Holly", "Pepper", "Mistletoe", "Clementine", "Biscuit", "Marshmallow", "Pip",
];

const GREETINGS = [
  "One minute I was on paper, now I’m here!",
  "Can you draw me a friend?",
  "Hello! Let’s explore the village!",
  "Look how puffy I am!",
  "I'm so happy to be here!",
];

const KEYWORDS: Array<[RegExp, Behavior]> = [
  [/\b(?:bird|robin|owl|angel|star|snowflake|butterfly|bee|plane|jet|rocket|dragon|fairy|bat|ghost|balloon|cloud|ufo|helicopter|kite|moon|sun|fly|wing|cardinal|dove|parrot|airplane|spaceship)s?\b/i, "flyer"],
  [/\b(?:bunny|rabbit|frog|kangaroo|grasshopper|cricket|bouncy|ball|elf|jelly|present|gift|cake|cookie|cupcake|pumpkin)s?\b/i, "hopper"],
  [/\b(?:car|truck|train|bus|sleigh|sled|bike|bicycle|tractor|boat|ship|vehicle|scooter|race|taxi|racecar|motorcycle|sailboat)s?\b/i, "vehicle"],
  [/\b(?:tree|house|home|castle|flower|candy ?cane|ornament|stocking|wreath|bell|candle|building|tower|plant|mountain|rainbow|heart|snow ?globe|gingerbread house)s?\b/i, "still"],
];

export function guessBehavior(text: string): Behavior {
  for (const [re, behavior] of KEYWORDS) if (re.test(text)) return behavior;
  return "walker";
}

export const pick = <T,>(xs: readonly T[]) => xs[Math.floor(Math.random() * xs.length)]!;

export function clean(s: unknown, max: number): string {
  if (typeof s !== "string") return "";
  return s.replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
}

export const greetingFor = (artist: string) =>
  artist && Math.random() < 0.7
    ? pick([`Thank you for drawing me, ${artist}!`, `Hi ${artist}! I love my new home!`, `${artist} made me! Isn't that magical?`])
    : pick(GREETINGS);

function fallback(hint: string, artist: string): Identity {
  const kind = clean(hint, 40) || "doodle friend";
  return {
    kind,
    name: pick(FESTIVE_NAMES),
    behavior: guessBehavior(kind),
    facing: "front",
    size: SIZES.medium!,
    greeting: greetingFor(artist),
    hasEyes: null,
    source: "fallback",
  };
}

function normalize(raw: Record<string, unknown>, hint: string, artist: string, source: Identity["source"]): Identity {
  const kind = clean(raw.kind, 40) || clean(hint, 40) || "doodle friend";
  let behavior = clean(raw.behavior, 12).toLowerCase() as Behavior;
  if (!BEHAVIORS.includes(behavior)) behavior = guessBehavior(kind);
  let facing = clean(raw.facing, 8).toLowerCase() as Facing;
  if (!FACINGS.includes(facing)) facing = "front";
  const sizeWord = clean(raw.size, 8).toLowerCase();
  let size = SIZES[sizeWord] ?? SIZES.medium!;
  if (behavior === "vehicle" || behavior === "still") size = Math.max(size, SIZES.medium!);
  const name = clean(raw.name, 28).replace(/^"|"$/g, "") || pick(FESTIVE_NAMES);
  const greeting = clean(raw.greeting, 90) || greetingFor(artist);
  const hasEyes = typeof raw.has_eyes === "boolean" ? raw.has_eyes : null;
  return { kind, name, behavior, facing, size, greeting, hasEyes, source };
}

export function parseJsonLoose(text: string): Record<string, unknown> | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

const SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string" },
    name: { type: "string" },
    behavior: { type: "string", enum: [...BEHAVIORS] },
    facing: { type: "string", enum: [...FACINGS] },
    size: { type: "string", enum: Object.keys(SIZES) },
    greeting: { type: "string" },
    has_eyes: { type: "boolean" },
  },
  required: ["kind", "name", "behavior", "facing", "size", "greeting", "has_eyes"],
};

/**
 * Looks at a child's drawing and decides what it is, what to call it and how
 * it should move around the world. Never throws: falls back to friendly defaults.
 */
export async function identifyDrawing(
  ai: Ai,
  jpeg: Uint8Array,
  opts: { hint: string; holiday: string; artist: string },
): Promise<Identity> {
  if (!ai?.run) return fallback(opts.hint, opts.artist);
  const hintLine = opts.hint ? `The young artist says this is: "${clean(opts.hint, 60)}". Trust them.` : "";
  const artistLine = opts.artist ? `The artist's name is ${opts.artist}.` : "";
  const prompt = `You are the friendly spirit of a cozy ${opts.holiday} village made of children's drawings.
Look at this child's drawing (cut out and placed on white). ${hintLine} ${artistLine}
Reply with ONLY a JSON object with these fields:
- "kind": what it depicts, 1-3 lowercase words (e.g. "reindeer", "snowman", "race car", "christmas tree").
- "name": a short, cute, ${opts.holiday}-flavoured first name for it (e.g. "Twinkle", "Sir Sprinkles"). Max 3 words.
- "behavior": how it moves in a 3D world. "walker" for people, animals and creatures that walk; "hopper" for bunnies, frogs and bouncy things; "flyer" for birds, angels, stars, snowflakes, planes, fairies, dragons; "vehicle" for cars, trains, sleighs, boats; "still" for trees, houses, presents, flowers and other objects.
- "facing": which way the subject faces in the picture: "left", "right" or "front".
- "size": "tiny", "small", "medium", "large" or "huge" relative to a child (a mouse is tiny, a dog is small, a person is medium, a house or tree is large).
- "greeting": one short, cheerful, kid-friendly thing it would say to the child who drew it, max 12 words, ${opts.holiday} themed.${opts.artist ? ` It may thank ${opts.artist} by name.` : ""}
- "has_eyes": true if the child already drew eyes on it (dots, circles or lines for eyes count), false if there are no drawn eyes.`;

  const dataUrl = `data:image/jpeg;base64,${toBase64(jpeg)}`;

  try {
    const result = (await ai.run(VISION_MODEL as keyof AiModels, {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ],
      response_format: { type: "json_schema", json_schema: SCHEMA },
      max_tokens: 300,
      temperature: 0.6,
    } as never)) as { response?: unknown };
    const response = result?.response;
    const parsed =
      typeof response === "object" && response !== null
        ? (response as Record<string, unknown>)
        : typeof response === "string"
          ? parseJsonLoose(response)
          : null;
    if (parsed) return normalize(parsed, opts.hint, opts.artist, "vision");
  } catch (err) {
    console.warn("vision model failed", String(err));
  }

  // Smaller captioning model as a second opinion.
  try {
    const result = (await ai.run(CAPTION_MODEL as keyof AiModels, {
      image: [...jpeg],
      prompt: "In 1 to 3 words, what does this child's drawing show?",
      max_tokens: 16,
    } as never)) as { description?: string };
    const kind = clean(result?.description, 40).toLowerCase().replace(/[.!]+$/, "").replace(/^(a|an|the)\s+/, "");
    if (kind) return normalize({ kind }, opts.hint, opts.artist, "caption");
  } catch (err) {
    console.warn("caption model failed", String(err));
  }

  return fallback(opts.hint, opts.artist);
}

// ---------------------------------------------------------------------------
// Magic polish: an image-editing model redraws the child's drawing as a
// cleaner, completed, picture-book character while keeping their idea.

const POLISH_MODEL = "@cf/black-forest-labs/flux-2-klein-9b";

/** Quick 1-3 word guess at what a drawing shows, used to steer the polish. */
export async function quickKind(ai: Ai, jpeg: Uint8Array): Promise<string> {
  try {
    const result = (await ai.run(VISION_MODEL as keyof AiModels, {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "In 1 to 3 lowercase words, what does this child's drawing show? Reply with only the words." },
            { type: "image_url", image_url: { url: `data:image/jpeg;base64,${toBase64(jpeg)}` } },
          ],
        },
      ],
      max_tokens: 12,
      temperature: 0.2,
    } as never)) as { response?: unknown };
    return clean(result?.response, 40).toLowerCase().replace(/[.!"]+/g, "").replace(/^(a|an|the)\s+/, "");
  } catch (err) {
    console.warn("quick kind failed", String(err));
    return "";
  }
}

function polishPrompt(kind: string, holiday: string): string {
  const subject = kind ? `of a ${kind}` : "";
  return `Redraw this child's drawing ${subject} as a polished, adorable cartoon character for a cozy ${holiday} children's picture book.
Keep the child's idea: the same subject, pose, overall silhouette, proportions and the colors they chose.
Clean up wobbly lines, complete anything unfinished, and make it one whole connected character (attach floating parts, e.g. join a head to its body with a neck).
If it is a person, animal or creature, give it a cute friendly face with eyes.
Style: bold thick dark outlines, bright saturated flat colors, simple soft cel shading.
Exactly one character, full body, centered, filling most of the frame, on a plain pure white background. No text, no ground, no shadow, no scenery.`;
}

/** Output size matching the drawing's aspect: long side 512, multiples of 16. */
function polishSize(aspect: number): { width: number; height: number } {
  const a = Math.min(2, Math.max(0.5, aspect || 1));
  const round16 = (n: number) => Math.max(256, Math.round(n / 16) * 16);
  return a >= 1 ? { width: 512, height: round16(512 / a) } : { width: round16(512 * a), height: 512 };
}

/**
 * Returns the polished drawing as a base64-encoded JPEG string on white, or null
 * if the model failed. Never throws.
 */
export async function polishDrawing(
  ai: Ai,
  jpeg: Uint8Array,
  opts: { kind: string; holiday: string; aspect: number; seed?: number },
): Promise<string | null> {
  try {
    const { width, height } = polishSize(opts.aspect);
    const form = new FormData();
    form.append("prompt", polishPrompt(opts.kind, opts.holiday));
    form.append("input_image_0", new Blob([jpeg], { type: "image/jpeg" }), "drawing.jpg");
    form.append("width", String(width));
    form.append("height", String(height));
    if (opts.seed !== undefined) form.append("seed", String(opts.seed));
    const req = new Response(form);
    const result = (await ai.run(POLISH_MODEL as keyof AiModels, {
      multipart: { body: req.body, contentType: req.headers.get("content-type") ?? "multipart/form-data" },
    } as never)) as { image?: string };
    return result?.image ?? null;
  } catch (err) {
    console.warn("polish model failed", String(err));
    return null;
  }
}
