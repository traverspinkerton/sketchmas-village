import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { resolve } from "node:path";

test("public homepage works without game, third-party or account requests", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: "reduce" });
  const unexpected = [];
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://example.test" || !/^\/(?:assets\/[\w-]+\.css|favicon\.svg|fredoka\.ttf|wordmark\.webp|snow-day(-tall)?\.webp)?$/.test(url.pathname)) {
      unexpected.push(url.href);
      return route.abort();
    }
    return route.fulfill({ path: resolve("dist", url.pathname.slice(1) || "index.html") });
  });
  for (const width of [320,390,768,1024,1440]) {
    await page.setViewportSize({width,height:900});
    await page.goto("https://example.test/");
    await page.evaluate(() => document.fonts.ready);
    assert.ok(await page.locator(".logo").evaluate(el => el.naturalWidth > 0));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await page.click('nav a[href="#parents"]');
    await page.getByText("Can we play on a computer?").click();
    assert.ok(await page.getByText(/full browser play/).isVisible());
  }
  assert.deepEqual(unexpected, []);
});
