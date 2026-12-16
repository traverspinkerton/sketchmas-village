// Run the existing dev-only Filament exporter without a Worker or a cloud account.
import { createServer } from "vite";
import { chromium } from "playwright";
const server = await createServer({ server: { host: "127.0.0.1", port: 0 } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
  page.on("pageerror", console.error);
  const result = new Promise((resolve, reject) => {
    page.on("console", msg => {
      const line = msg.text();
      if (line.startsWith("[export]") || msg.type() === "error") console.log(line);
      if (line.includes("[export] failed")) reject(new Error(line));
      if (line.includes("[export] all themes exported")) resolve();
    });
  });
  await page.goto(server.resolvedUrls.local[0] + "?exportAssets&theme=christmas");
  await Promise.race([result, new Promise((_, reject) => {
    setTimeout(() => reject(new Error("Asset export timed out")), 240000).unref();
  })]);
} finally {
  await browser?.close();
  await server.close();
}
