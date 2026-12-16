/** WebCrypto password hashing (PBKDF2-SHA256) and HMAC access tokens. */

export const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const HASH_BITS = 256;
const HASH_BYTES = HASH_BITS / 8;
const TOKEN_NONCE_BYTES = 16;
const TOKEN_SECRET_BYTES = 32;

const encoder = new TextEncoder();

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(str: string): Uint8Array | null {
  if (!str || !/^[A-Za-z0-9_-]+$/.test(str)) return null;
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

async function derivePbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    key,
    HASH_BITS,
  );
  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<{ hash: string; salt: string; iters: number }> {
  const salt = new Uint8Array(SALT_BYTES);
  crypto.getRandomValues(salt);
  const derived = await derivePbkdf2(password, salt, PBKDF2_ITERATIONS);
  return { hash: toBase64Url(derived), salt: toBase64Url(salt), iters: PBKDF2_ITERATIONS };
}

export async function verifyPassword(
  password: string,
  stored: { hash: string; salt: string; iters: number },
): Promise<boolean> {
  const salt = fromBase64Url(stored.salt);
  const expected = fromBase64Url(stored.hash);
  if (!salt || !expected || expected.length !== HASH_BYTES) return false;
  const iters = Math.max(10_000, Math.min(PBKDF2_ITERATIONS, Math.floor(stored.iters || PBKDF2_ITERATIONS)));
  const derived = await derivePbkdf2(password, salt, iters);
  return constantTimeEqual(derived, expected);
}

export function randomTokenSecret(): string {
  const bytes = new Uint8Array(TOKEN_SECRET_BYTES);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

const hmacKeyCache = new Map<string, Promise<CryptoKey>>();

function getHmacKey(secret: string): Promise<CryptoKey> | null {
  let cached = hmacKeyCache.get(secret);
  if (cached) return cached;
  const secretBytes = fromBase64Url(secret);
  if (!secretBytes) return null;
  cached = crypto.subtle.importKey(
    "raw",
    secretBytes as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  if (hmacKeyCache.size >= 64) hmacKeyCache.clear();
  hmacKeyCache.set(secret, cached);
  return cached;
}

export async function signAccessToken(secret: string, role: "owner" | "guest" = "guest"): Promise<string> {
  const keyPromise = getHmacKey(secret);
  if (!keyPromise) throw new Error("Invalid token secret");
  const nonceBytes = new Uint8Array(TOKEN_NONCE_BYTES);
  crypto.getRandomValues(nonceBytes);
  // The role is signed. Legacy tokens have a 22-character nonce and remain guests.
  const nonce = role === "owner" ? "owner-" + toBase64Url(nonceBytes) : toBase64Url(nonceBytes);
  const key = await keyPromise;
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(nonce)));
  return `${nonce}.${toBase64Url(sig)}`;
}

export async function verifyAccessToken(token: string | null | undefined, secret: string): Promise<boolean> {
  if (!token || typeof token !== "string" || token.length > 200) return false;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return false;
  const nonce = token.slice(0, dot);
  const sigStr = token.slice(dot + 1);
  if (!nonce || !sigStr) return false;
  const sig = fromBase64Url(sigStr);
  const keyPromise = getHmacKey(secret);
  if (!sig || !keyPromise || sig.length !== HASH_BYTES) return false;
  const key = await keyPromise;
  return crypto.subtle.verify("HMAC", key, sig as BufferSource, encoder.encode(nonce));
}
