import type { Env } from "../alchemy.run.ts";

/**
 * Daily caps on AI work, so nobody can run up the Cloudflare bill. Counted in points:
 * a typical drawing is one look (1) and one lift (3). Resets at midnight UTC.
 */
export const COST = { look: 1, lift: 3, polish: 2, name: 1 } as const;
const PER_VISITOR = 600; // ~150 drawings; a whole classroom can share one address
const PER_VILLAGE = 800; // ~200 drawings
const EVERYONE = 4000; // ~1000 drawings

/** Not a valid village code, so nobody can visit this Durable Object. */
const LEDGER = "!ai-usage";

/** One key per visitor. IPv6 homes get a whole /64, so only that part counts. Hashed: no addresses are stored. */
async function visitorKey(request: Request): Promise<string> {
  const ip = request.headers.get("cf-connecting-ip") ?? "local";
  let who = ip;
  if (ip.includes(":")) {
    const [head = "", tail] = ip.split("::");
    const left = head ? head.split(":") : [], right = tail ? tail.split(":") : [];
    const full = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
    who = full.slice(0, 4).join(":");
  }
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`sketch-village:${who}`)));
  return `visitor:${[...hash.subarray(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Counts some AI work. False when today's allowance is used up (then nothing is counted). */
export async function spend(env: Env, request: Request, world: string, points: number): Promise<boolean> {
  return env.WORLD.getByName(LEDGER).spend(points, [
    { key: await visitorKey(request), cap: PER_VISITOR },
    { key: `village:${world}`, cap: PER_VILLAGE },
    { key: "everyone", cap: EVERYONE },
  ]);
}
