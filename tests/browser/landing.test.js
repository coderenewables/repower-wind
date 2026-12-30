// The landing page in a real browser, and its figures against a run of the app.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, open, serve } from "./serve.js";

let server;
let browser;
before(async () => {
  server = await serve();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
});

const figures = (page) => page.locator("figure dd:visible").evaluateAll((all) => all.map((dd) => dd.firstChild.data));

test("the landing page shows both farms, asks nobody else, and opens the app", async () => {
  const { page, errors, asked, context } = await open(browser, server.url);
  assert.deepEqual(await figures(page), ["4", "19.2 MW", "73.6 GWh"]);
  await page.getByText("Today", { exact: true }).click();
  assert.deepEqual(await figures(page), ["10", "6.6 MW", "17.3 GWh"]);
  await page.keyboard.press("ArrowRight");
  assert.deepEqual(await figures(page), ["4", "19.2 MW", "73.6 GWh"]);
  assert.equal(await page.evaluate(() => document.fonts.ready.then((all) => [...all].filter((f) => f.status === "error").length)), 0);
  assert.ok(asked.every((u) => u.startsWith(server.url)), "only its own server is asked");

  await page.getByRole("link", { name: "Open WindSwap" }).first().click();
  await page.getByRole("button", { name: "Try it with a sample" }).waitFor();
  assert.equal(page.url(), server.app);
  assert.deepEqual(errors, []);
  await context.close();
});

test("Cloudflare's visit counter may run on both pages", async () => {
  for (const url of [server.url, server.app]) {
    const { page, context } = await open(browser, url);
    await context.route("https://static.cloudflareinsights.com/**", (route) => route.fulfill({
      headers: { "access-control-allow-origin": "*" }, contentType: "text/javascript", body: 'fetch("/cdn-cgi/rum", { method: "POST" })',
    }));
    await Promise.all([page.waitForRequest("**/cdn-cgi/rum"), page.addScriptTag({ url: "https://static.cloudflareinsights.com/beacon.min.js/v1", type: "module" })]);
    await context.close();
  }
});

test("the landing page fits a phone", async () => {
  const { page, context } = await open(browser, server.url, { size: { width: 340, height: 740 } });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0);
  await context.close();
});

test("the landing page's figures are those of the app's sample", async () => {
  const { page, context } = await open(browser, server.app);
  await page.getByRole("button", { name: "Try it with a sample" }).click();
  await page.getByRole("button", { name: "Use these turbines" }).click();
  await page.getByRole("button", { name: "Calculate", exact: true }).click();
  await page.getByRole("button", { name: "Calculate again" }).waitFor({ timeout: 90000 });
  const tile = (what) => page.locator(".tile", { hasText: what }).innerText();
  assert.match(await tile("Turbines"), /\n4\n+today 10$/);
  assert.match(await tile("Power"), /\n19\.2 MW\n+today 6\.6 MW$/);
  assert.match(await tile("Annual energy"), /\n73\.6 GWh\n+today 17\.3 GWh \(\+327.%\)$/); // 4.3 times
  await context.close();
});
