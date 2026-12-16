// Local-only browser test. Exercise real pagination and archive actions with a small render set.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { chromium } from "playwright";
import { makeVillageCode, MAX_CREATIONS_PER_WORLD } from "../src/shared.ts";

const base = new URL(process.env.VILLAGE_TEST_URL || "http://localhost:1337");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(base.hostname));

test("an owner can page through saved drawings, restore a friend and confirm deletion", {timeout: 150000}, async t => {
  const code = makeVillageCode();
  const api = new URL("/api/worlds/" + code, base);
  const created = await fetch(api, {
    method: "POST", body: JSON.stringify({name: "Art Studio", password: "sample pass"}),
  });
  assert.equal(created.status, 201);
  const {token} = await created.json();
  const headers = { authorization: "Bearer " + token };
  const form = new FormData();
  form.set("image", new Blob([await readFile("public/icons/icon-192.png")]), "test.png");
  form.set("preview", new Blob([Uint8Array.of(255,216,255)]), "test.jpg");
  const ids = [];
  for (let i = 0; i < MAX_CREATIONS_PER_WORLD + 25; i++) {
    form.set("identity", JSON.stringify({name: "Star " + i, kind: "star"}));
    const response = await fetch(api + "/creations", {method:"POST", headers, body:form});
    assert.equal(response.status, 201);
    ids.push((await response.json()).creation.id);
  }
  // Leave one visible drawing. Avoid having to build 150 meshes on software GPUs.
  for (const id of ids.slice(25, -1)) {
    const res = await fetch(api + "/creations/" + id, {method:"DELETE", headers});
    assert.equal(res.status, 200);
    await res.body.cancel();
  }
  const browser = await chromium.launch({args: ["--enable-unsafe-swiftshader"]});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:390,height:760}});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(({code, token}) => localStorage.setItem("village-token:" + code, token), {code,token});
  await page.goto(new URL("/w/" + code, base).href);
  await page.click("#start");
  await page.click("#btn-friends");
  await page.click("#btn-archive");
  const question = await page.textContent("#gate-question");
  const answer = question.match(/\d+/g).map(Number).reduce((a,b) => a+b);
  await page.getByRole("button", { name: "Answer " + answer, exact: true }).click();
  await page.waitForSelector("#archive-more");
  assert.equal(await page.locator("#archive-list li").count(), 24);
  await page.click("#archive-more");
  const first = page.locator('#archive-list li[data-id="' + ids[0] + '"]');
  await first.waitFor();
  page.once("dialog", d => d.accept());
  await first.locator(".archive-restore").click();
  await first.waitFor({state:"detached"});
  await page.waitForFunction(() => document.querySelector("#count").textContent === "2");
  const remove = page.locator(".archive-delete").first();
  page.once("dialog", d => d.dismiss());
  await remove.click();
  assert.equal(await page.locator("#archive-list li").count(), 24);
  page.once("dialog", d => d.accept());
  await remove.click();
  await page.waitForFunction(() => document.querySelectorAll("#archive-list li").length === 23);
  await page.click("#archive-back");
  await page.getByText("Star 0", {exact:true}).first().waitFor();
  assert.deepEqual(errors, []);
});
