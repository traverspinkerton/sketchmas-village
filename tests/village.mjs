// Run against the local Worker with isolated storage. Creates a village and a drawing.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { test } from "node:test";

const base = new URL(process.env.VILLAGE_TEST_URL || "http://localhost:1337");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(base.hostname), "Use a local development server");

test("a family can draw, explore, meet and make a postcard", { timeout: 420000 }, async t => {
  const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
  t.after(() => browser.close());
  const errors = [];
  async function visitor(width, height) {
    const page = await browser.newPage({ viewport: { width, height } });
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(base.href);
    return page;
  }
  const page = await visitor(830, 550);
  await page.click("#new-village");
  await page.fill("#create-name", "Pencil Peak");
  await page.fill("#create-password", "sample-pass");
  await page.click("#create-submit");
  await page.waitForURL("**/w/*");
  await page.waitForFunction(() => window.sketchVillage?.graphics.ready);
  const village = page.url();
  await t.test("direct ink survives undo, redo, customization and a reload", async () => {
    const requests = [];
    page.on("request", r => requests.push(r.url()));
    await page.click("#add");
    await page.locator("#paper").click();
    await page.click("#undo-stroke");
    assert.ok(await page.isDisabled("#sketch-send"));
    await page.click("#redo-stroke");
    await page.click("#sketch-style");
    await page.fill("#friend-name", "Blueberry");
    await page.getByRole("button", { name: "Hop", exact: true }).click();
    await page.click('#friend-studio [value="send"]');
    await page.waitForFunction(() => document.querySelector("#count").textContent === "1");
    assert.equal(requests.filter(url => /\/(look|lift)$/.test(url)).length, 0);
    await page.reload();
    await page.click("#start");
    await page.waitForFunction(() => window.sketchVillage?.creatures.list.size === 1);
    assert.equal(await page.evaluate(() => [...window.sketchVillage.creatures.list.values()][0].data.name), "Blueberry");
  });

  await t.test("walk the five routes, claim the buddy, and replay without losing it", async () => {
    for (let i = 0; i < 5; i++) {
      await page.click(".map-launch");
      await page.click(".travel");
      if (i) await page.click(".trail-tip:not(.won):visible", { timeout: 75000 });
      await page.waitForFunction(n => window.sketchVillage.trail.count === n, i + 1, { timeout: 45000 });
    }
    await page.click(".map-launch");
    assert.equal(await page.textContent(".travel"), "Let star rest");
    await page.click(".trial-toggle");
    assert.equal(await page.evaluate(() => window.sketchVillage.trail.count), 0);
    await page.reload();
    await page.click("#start");
    await page.waitForFunction(() => window.sketchVillage?.trail.count === 5);
  });

  await t.test("a second player can join by link, rally and wave", async () => {
    const phone = await visitor(390, 760);
    await phone.click("#join-village");
    await phone.fill("#join-code", village);
    await phone.click("#join-submit");
    await phone.fill("#unlock-password", "sample-pass");
    await phone.click("#unlock-submit");
    await page.waitForFunction(() => window.sketchVillage.visitors.size === 1);
    assert.equal(await phone.locator("#btn-settings").evaluate(e => e.hidden), true);
    assert.equal(await phone.locator("#btn-invite").evaluate(e => e.hidden), true);
    await phone.click(".map-launch");
    await phone.click(".rally");
    await page.waitForSelector(".meet-tip:visible");
    await page.click(".meet-tip");
    await page.click("#btn-dance");
    await phone.waitForFunction(() => [...window.sketchVillage.visitors.values()][0]?.dance.active);
    await phone.close();
    await page.waitForFunction(() => window.sketchVillage.visitors.size === 0);
  });

  await t.test("cancelling photo review sends no photo to the Worker", async () => {
    const requests = [];
    const track = r => { if (/\/(look|lift|creations)$/.test(r.url()) && r.method() === "POST") requests.push(r.url()); };
    page.on("request", track);
    await page.click("#add");
    await page.setInputFiles("#upload", "public/icons/icon-192.png");
    await page.waitForSelector("#grownup-gate.open");
    const question = await page.textContent("#gate-question");
    const sum = question.match(/\d+/g).map(Number).reduce((a, b) => a + b);
    await page.getByRole("button", { name: "Answer " + sum, exact: true }).click();
    await page.waitForSelector("#photo-review[open] canvas");
    await page.click('#photo-review button[value="cancel"]');
    await page.waitForSelector("#photo-review canvas", {state: "detached"});
    page.off("request", track);
    assert.deepEqual(requests, []);
  });

  await t.test("postcard export supports cancellation and downloads an image", async () => {
    await page.click("#btn-photo");
    await page.click("#pose");
    await page.click("#shutter");
    await page.click("#save-photo");
    await page.click("#gate-close");
    await page.click("#postcard[open] #save-photo");
    const question = await page.textContent("#gate-question");
    const sum = question.match(/\d+/g).map(Number).reduce((a, b) => a + b);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Answer " + sum, exact: true }).click();
    const photo = await download;
    assert.equal(photo.suggestedFilename(), "sketch-village.png");
    assert.equal(await photo.failure(), null);
    await photo.delete();
  });
  assert.deepEqual(errors, []);
});
