// Run with node --test tests/magic.test.mjs on Node 22.18+.
import { test } from "node:test";
import assert from "node:assert/strict";
import { identifyDrawing, guessBehavior } from "../worker/ai.ts";
import { lookAtPhoto, liftDrawing } from "../worker/magic.ts";

const jpeg = new Uint8Array([0xff, 0xd8, 0xff]);
const opts = { holiday: "Spring", artist: "", taken: ["Pip"] };
const request = { kind: "penguin", look: "blue penguin", hidden: "", aspect: 1 };

test("vision results retain one central figure and one copy of each companion", async () => {
  const subjects = [
    { role: "decoration", kind: "star", box: [10, 10, 80, 80] },
    { role: "friend", kind: "dog", box: [550, 300, 890, 820], name: "Moss" },
    { role: "friend", kind: "puppy", box: [565, 300, 870, 820], name: "Moss" },
    { role: "friend", kind: "cat", box: [0.50, 0.90, 0.06, 0.12], name: "PIP" },
    { role: "friend", kind: "mouse", box: [null, 0, 700, 800] },
  ];
  const result = await lookAtPhoto({ run: async () => ({ response: { drawing: true, subjects } }) }, jpeg, opts);
  assert.deepEqual(result.map(s => [s.role, s.kind]), [["star", "cat"], ["friend", "dog"]]);
  assert.deepEqual(result[0].box, [60, 120, 500, 900]);
  assert.notEqual(result[0].name.toLowerCase(), "pip");
  assert.equal(result[1].name, "Moss");
});

test("a malformed grade is never treated as a perfect copy", async () => {
  const ai = { run: async (_, req) => req.multipart ? { image: "AA==" } : { response: { faithful: 73 } } };
  const result = await liftDrawing(ai, jpeg, request);
  assert.equal(result.faithful, null);
});

test("a weak first attempt is corrected and the winning rig follows its image", async () => {
  let attempts = 0;
  const ai = { run: async (_, req) => {
    if (req.multipart) return { image: "image" + ++attempts };
    const faithful = attempts === 1 ? 4 : 9;
    return { response: { faithful, pose: "right", eyes: [{ c: [100 * attempts, 500], w: 30, h: 40 }] } };
  } };
  const result = await liftDrawing(ai, jpeg, request);
  assert.equal(attempts, 2);
  assert.equal(result.faithful, 9);
  assert.ok(result.image.endsWith("image2"));
  assert.deepEqual(result.rig.eyes[0].c, [200, 500]);
});

test("no AI binding is distinct from an empty page", async () => {
  assert.equal(await lookAtPhoto(undefined, jpeg, opts), null);
  assert.equal(await liftDrawing(undefined, jpeg, request), null);
  const empty = { run: async () => ({ response: { drawing: false, subjects: [] } }) };
  assert.deepEqual(await lookAtPhoto(empty, jpeg, opts), []);
  const fallback = await identifyDrawing(undefined, jpeg, { ...opts, hint: "cat with scarf" });
  assert.equal(fallback.source, "fallback");
  assert.equal(fallback.behavior, "walker");
  assert.equal(guessBehavior("red racecar"), "vehicle");
  assert.equal(guessBehavior("blue airplane"), "flyer");
  assert.equal(guessBehavior("birthday cupcake"), "hopper");
});
