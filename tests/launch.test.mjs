import { test } from "node:test";
import assert from "node:assert/strict";
import { makeVillageCode, WORLD_ID_RE } from "../src/shared.ts";
import { randomTokenSecret, signAccessToken, verifyAccessToken } from "../worker/auth.ts";

test("new invitation codes are opaque and old links still parse", () => {
  const code = makeVillageCode();
  assert.match(code, /^[a-z0-9]{16}$/);
  assert.match(code, WORLD_ID_RE);
  assert.match("maple-street-a4k9", WORLD_ID_RE);
});

test("the token signature binds the role and the village", async () => {
  const key = randomTokenSecret();
  const owner = await signAccessToken(key, "owner");
  const guest = await signAccessToken(key);
  assert.ok(await verifyAccessToken(owner, key));
  assert.ok(await verifyAccessToken(guest, key));
  assert.equal(await verifyAccessToken(owner, randomTokenSecret()), false);
  assert.equal(await verifyAccessToken("owner-" + guest, key), false);
});
