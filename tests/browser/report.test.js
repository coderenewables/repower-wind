// The report in a real browser; see page.test.js.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
const press = (page, name) => page.getByRole("button", { name, exact: true }).click();

test("report, print and exports of a run", async () => {
  const { page, errors, context } = await open(browser, server.url);
  await press(page, "Try it with a sample");
  await press(page, "Use these turbines");
  await page.getByText("other turbines in OpenStreetMap").waitFor();
  await page.getByLabel("Name of the farm").fill("Hill <b>Farm</b>");
  await page.getByText("All are replaced. Keep some?").click();
  await page.getByLabel("T10", { exact: true }).check();
  await press(page, "Calculate");
  await page.getByRole("button", { name: "Open the report" }).waitFor({ timeout: 90000 });

  const [csv] = await Promise.all([page.waitForEvent("download"), press(page, "Layout as CSV")]);
  assert.equal(csv.suggestedFilename(), "Hill-b-Farm-b-new-layout.csv");
  const rows = readFileSync(await csv.path(), "utf8").trim().split("\r\n");
  assert.equal(rows.length, 1 + 4 + 1); // four new ones (19.2 of 20 MW, less 0.66) and the one that stays
  assert.match(rows.at(-1), /^T10,55\.\d+,8\.\d+,V47,.*,stays$/);

  await press(page, "Open the report");
  assert.equal(await page.getByRole("heading", { level: 1 }).innerText(), "Hill <b>Farm</b>");
  await page.getByText("4 new turbines of 4.8 MW replace 9 of the 10 existing ones.").waitFor();
  await page.locator("#report").getByText("Distances to houses, roads, power lines and water were not checked.").waitFor();
  const sections = await page.locator(".part h2").allInnerTexts();
  assert.deepEqual(sections, ["Old and new", "How many turbines", "New layout", "Existing farm", "Wind", "Turbines", "Site", "Neighbours", "Starting values nobody changed", "Method", "Not covered", "Sources"]);

  // a chart's note, by mouse and by keyboard
  const mark = page.locator(".chart rect.hit").first();
  await mark.hover();
  await page.locator(".tip:visible", { hasText: "with 1 new turbine" }).waitFor();
  await page.mouse.move(0, 0);
  await mark.focus();
  await page.locator(".tip:visible", { hasText: "with 1 new turbine" }).waitFor();

  // no table row may be printed on top of what follows
  await page.emulateMedia({ media: "print" });
  const over = await page.evaluate(() => [...document.querySelectorAll(".part > *")].filter((n) => n.nextElementSibling && n.getBoundingClientRect().bottom > n.nextElementSibling.getBoundingClientRect().top + 1).length);
  assert.equal(over, 0);
  assert.ok(!await page.locator(".top").isVisible());
  await page.emulateMedia({ media: "screen" });

  await press(page, "Back");
  await page.getByLabel("Export limit").fill("12");
  await page.getByLabel("Export limit").blur();
  assert.ok(await page.getByRole("button", { name: "Open the report" }).isDisabled());
  assert.deepEqual(errors, []);
  await context.close();
});
