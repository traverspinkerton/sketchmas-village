// Integration test against a local Worker with isolated storage. No cloud AI calls.
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { MAX_CREATIONS_PER_WORLD, makeVillageCode } from "../src/shared.ts";

const base = new URL(process.env.VILLAGE_TEST_URL || "http://localhost:1337");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(base.hostname));
test("private villages preserve artwork and separate guests from owners", { timeout: 30000 }, async t => {
  const code = makeVillageCode();
  const url = new URL("/api/worlds/" + code, base);
  const request = (path, method, token, data) => fetch(url.href + path, {
    method, headers: token ? { authorization: "Bearer " + token } : {},
    body: data instanceof FormData ? data : JSON.stringify(data), redirect: "error",
  });
  const name = "Maple Hollow";
  const password = "example family pass";
  assert.equal((await request("", "POST", null, { name })).status, 400);
  const created = await request("", "POST", null, { name, password });
  assert.equal(created.status, 201);
  const { token: owner, world } = await created.json();
  assert.equal(world.locked, true);
  assert.equal((await (await request("", "GET")).json()).name, "Private village");
  assert.equal((await request("/creations", "GET")).status, 401);
  const { token: guest } = await (await request("/unlock", "POST", null, { password })).json();
  assert.ok(guest && owner && guest !== owner);
  assert.equal((await request("/settings", "PATCH", guest, { name: "Other" })).status, 403);
  assert.equal((await request("/settings", "PATCH", owner, { password: null })).status, 400);
  assert.equal((await request("/share-cards", "POST", owner)).status, 403);
  const form = new FormData();
  form.set("image", new Blob([Uint8Array.of(137,80,78,71,13,10,26,10)]), "test.png");
  form.set("preview", new Blob([Uint8Array.of(255,216,255)]), "test.jpg");
  form.set("identity", JSON.stringify({name: "Star"}));
  const first = await request("/creations", "POST", guest, form);
  assert.equal(first.status, 201);
  const { creation } = await first.json();
  const path = "/creations/" + creation.id;
  assert.equal((await request(path, "DELETE", guest)).status, 403);
  assert.equal((await request("/images/" + creation.id + ".png", "GET", guest)).headers.get("cache-control"), "private, no-store");
  for (let i = 1; i < MAX_CREATIONS_PER_WORLD; i++) {
    const res = await request("/creations", "POST", guest, form);
    assert.equal(res.status, 201);
    await res.body.cancel();
  }
  const active = async () => (await (await request("/creations", "GET", owner)).json()).creations;
  const initial = await active();
  assert.equal(initial.length, MAX_CREATIONS_PER_WORLD);
  const archive = async (cursor = "") => (await request("/archive" + cursor, "GET", owner)).json();
  assert.deepEqual(await archive(), {creations: [], next: null});
  const restore = "/archive/" + creation.id + "/restore";
  const image = "/images/" + creation.id + ".png";
  assert.equal((await request("/archive", "GET", guest)).status, 403);
  assert.equal((await request("/archive?before=1.5", "GET", owner)).status, 400);
  assert.equal((await request("/archive?before=0", "GET", owner)).status, 400);
  assert.equal((await request(restore, "POST", owner)).status, 409);

  // Several arrivals can finish simultaneously from the photo queue.
  const inserts = await Promise.all(Array.from({length: 26}, async () => {
    const res = await request("/creations", "POST", guest, form);
    assert.equal(res.status, 201);
    return res.json();
  }));
  assert.deepEqual(new Set(inserts.map(x => x.archivedId)), new Set(initial.slice(0,26).map(c => c.id)));
  assert.equal((await active()).length, MAX_CREATIONS_PER_WORLD);
  assert.equal((await request(path, "DELETE", owner)).status, 409);
  assert.equal((await request(image, "GET", guest)).status, 404);
  assert.equal((await request(image, "GET", owner)).status, 200);
  assert.equal((await request(restore, "POST", guest)).status, 403);
  assert.equal((await request(path + "?archived=1", "DELETE", guest)).status, 403);
  const firstPage = await archive();
  assert.equal(firstPage.creations.length, 24);
  assert.equal(typeof firstPage.next, "string");
  // Archiving a new drawing between requests must not repeat a page item.
  const arriving = await (await request("/creations", "POST", owner, form)).json();
  assert.equal(arriving.archivedId, initial[26].id);
  const secondPage = await archive("?before=" + firstPage.next);
  assert.equal(secondPage.next, null);
  assert.deepEqual([...firstPage.creations, ...secondPage.creations], initial.slice(0,26).reverse());
  const restored = await request(restore, "POST", owner);
  assert.equal(restored.status, 200);
  assert.deepEqual(await restored.json(), {creation, archivedId: initial[27].id});
  assert.equal((await request(restore, "POST", owner)).status, 409);
  assert.equal((await request(path + "?archived=1", "DELETE", owner)).status, 409);
  assert.equal((await request(image, "GET", guest)).status, 200);
  assert.deepEqual((await active()).at(-1), creation);
  const old = initial[27].id;
  assert.equal((await request("/creations/" + old + "?archived=1", "DELETE", owner)).status, 200);
  assert.equal((await request("/images/" + old + ".png", "GET", owner)).status, 404);
  assert.equal((await request("/archive/" + old + "/restore", "POST", owner)).status, 404);
  assert.equal((await request("/creations/" + arriving.creation.id, "DELETE", owner)).status, 200);
  const spare = await request("/archive/" + initial[1].id + "/restore", "POST", owner);
  assert.deepEqual(await spare.json(), {creation: initial[1], archivedId: null});
  assert.equal((await active()).length, MAX_CREATIONS_PER_WORLD);
  const connect = async token => {
    const endpoint = new URL(url.href + "/ws");
    endpoint.protocol = "ws:";
    endpoint.searchParams.set("key", token);
    const socket = new WebSocket(endpoint);
    t.after(() => socket.close());
    await once(socket, "open");
    return socket;
  };
  const host = await connect(owner);
  const visitor = await connect(guest);
  const closed = once(visitor, "close");
  const hostSettings = new Promise(resolve => host.addEventListener("message", e => {
    const data = JSON.parse(e.data);
    if (data.t === "settings") resolve(data);
  }));
  const changed = await request("/settings", "PATCH", owner, {password: "replacement pass"});
  assert.equal(changed.status, 200);
  assert.equal((await closed)[0].code, 4001);
  assert.equal((await hostSettings).authChanged, false);
  assert.equal(host.readyState, WebSocket.OPEN);
  const {token: next} = await changed.json();
  assert.equal((await request("/creations", "GET", owner)).status, 200);
  assert.equal((await request("/creations", "GET", guest)).status, 401);
  assert.equal((await request(path, "DELETE", next)).status, 200);
});
