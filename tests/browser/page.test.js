// The page in a real browser. Needs Playwright with Chromium; run with `npm run test:browser`.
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

const press = (page, name, exact = true) => page.getByRole("button", { name, exact }).click();
async function sample(page) {
  await press(page, "Try it with a sample");
  await press(page, "Use these turbines");
  await page.getByText("other turbines in OpenStreetMap").waitFor();
}
async function calculate(page, name = "Calculate") {
  await press(page, name);
  await page.getByRole("button", { name: "Calculate again" }).waitFor({ timeout: 90000 });
}
const tile = (page, what) => page.locator(".tile", { hasText: what }).locator(".value").first().innerText();

test("from the sample to a result, a change, and a saved project", async () => {
  const { page, errors, asked, context } = await open(browser, server.app);
  await sample(page);
  assert.ok(!asked.some((u) => u.startsWith("https:")), "nothing outside is asked before the user wants it");
  const fonts = await page.evaluate(() => document.fonts.ready.then((all) => [...all].filter((f) => f.status === "loaded").map((f) => f.family.replaceAll('"', ""))));
  assert.deepEqual(fonts.sort(), ["Archivo", "Atkinson Hyperlegible Next", "IBM Plex Mono"]);
  await press(page, "Load from OpenStreetMap");
  await page.getByText("4 features from OpenStreetMap").waitFor();
  await calculate(page);
  assert.equal(await tile(page, "Turbines"), "4");
  const energy = await tile(page, "Annual energy");
  assert.match(energy, /^7\d\.\d GWh$/);

  const [saved] = await Promise.all([page.waitForEvent("download"), press(page, "Save the project")]);
  assert.equal(saved.suggestedFilename(), "ten-old-turbines-repowering.json");
  const path = await saved.path();

  // a change marks the result as old; the next one uses it
  await page.getByLabel("Export limit").fill("10");
  await page.getByLabel("Export limit").blur();
  await page.getByText("You changed something since").waitFor();
  await calculate(page, "Calculate again");
  assert.equal(await tile(page, "Turbines"), "2");

  page.once("dialog", (d) => d.accept());
  await press(page, "Start over");
  await page.locator('input[accept=".json"]').setInputFiles({ name: "p.json", mimeType: "application/json", buffer: readFileSync(path) });
  await page.getByText("4 features from OpenStreetMap").waitFor();
  assert.equal(await tile(page, "Annual energy"), energy);
  assert.equal(await page.getByText("You changed something since").count(), 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test("no house data: the app says so, before and after", async () => {
  const { page, context } = await open(browser, server.app, { overpass: null });
  await sample(page);
  await press(page, "Load from OpenStreetMap");
  await page.getByText("No server gave the map features").waitFor();
  await page.getByText("Not checked yet").waitFor();

  // the way round: the query to run elsewhere, and its export, whose tags are plain properties
  await page.getByText("Get the features by hand").click();
  assert.match(await page.getByLabel("Query for the map features").inputValue(), /^\[out:json\].*way\["building"\].*out geom qt;$/);
  await calculate(page);
  await page.getByText("Distances to houses, roads, power lines and water were not checked.").waitFor();
  const house = { type: "Feature", properties: { "@id": "way/1", building: "house" }, geometry: { type: "Polygon", coordinates: [[[8.5545, 55.8225], [8.5547, 55.8225], [8.5547, 55.8227], [8.5545, 55.8225]]] } };
  await page.locator('input[accept=".geojson,.json"]').setInputFiles({ name: "export.geojson", mimeType: "application/geo+json", buffer: Buffer.from(JSON.stringify({ type: "FeatureCollection", features: [house] })) });
  await page.getByText(/1 features? from export.geojson.*1 homes/).waitFor();
  await context.close();
});

test("a site that grows after the houses were loaded is not called checked", async () => {
  const { page, context } = await open(browser, server.app);
  await sample(page);
  await press(page, "Load from OpenStreetMap");
  await page.getByText("4 features from OpenStreetMap").waitFor();
  await page.getByLabel("Buffer around the existing turbines").fill("900");
  await page.getByLabel("Buffer around the existing turbines").blur();
  await calculate(page);
  await page.getByText("were loaded for a smaller area").waitFor();
  await context.close();
});

test("a click right after typing counts, by mouse and by touch", async () => {
  const { page, errors, context } = await open(browser, server.app, { hasTouch: true });
  await sample(page);
  await page.getByLabel("Export limit").fill("10");
  await calculate(page);
  assert.equal(await tile(page, "Turbines"), "2");
  await page.getByLabel("Name of the farm").fill("Another name");
  await page.getByRole("button", { name: "Calculate again" }).tap();
  await page.getByRole("button", { name: "Stop" }).waitFor();
  await page.getByRole("button", { name: "Calculate again" }).waitFor({ timeout: 90000 });
  assert.equal(await page.getByText("You changed something since").count(), 0);
  // the click must not run what the change made incomplete, nor open the old report
  await page.locator(".card", { hasText: "New turbine" }).getByLabel("Rated power").fill("");
  await press(page, "Open the report");
  await page.getByText("New turbine: enter the rated power").waitFor();
  assert.ok(await page.locator("#report").isHidden());
  assert.deepEqual(errors, []);
  await context.close();
});

test("a run can be stopped, and started again", async () => {
  const { page, errors, context } = await open(browser, server.app);
  await sample(page);
  await page.getByText("Spacing, turbulence and search").click();
  await page.locator("label", { hasText: /^Search/ }).locator("select").selectOption("thorough");
  await press(page, "Calculate");
  await page.getByText("Adding turbines").or(page.getByText("Improving layouts")).first().waitFor();
  await press(page, "Stop");
  await page.getByRole("button", { name: "Calculate", exact: true }).waitFor();
  assert.equal(await page.locator(".tile").count(), 0);
  await page.locator("label", { hasText: /^Search/ }).locator("select").selectOption("quick");
  await calculate(page);
  assert.equal(await tile(page, "Turbines"), "4");
  assert.deepEqual(errors, []);
  await context.close();
});

test("a file of the user's own: nothing is filled in for them", async () => {
  const { page, context } = await open(browser, server.app);
  // the sample first, so that its specs could leak into the next farm
  await sample(page);
  await press(page, "Change the file");
  const csv = "name;lat;lon;model\nA;54,5000;9,1000;Old\nB;54,5040;9,1000;Old\n<b>C</b>;54,5080;9,1000;Old\n";
  await page.locator('input[accept=".csv,.txt,.tsv"]').setInputFiles({ name: "farm.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByText("3 turbines read.").waitFor();
  await press(page, "Use these turbines");
  await page.getByText("Existing turbine Old: enter the rated power, rotor diameter, hub height.").waitFor();
  await page.getByText("New turbine: enter the rated power, rotor diameter, hub height.").waitFor();
  assert.ok(await page.getByRole("button", { name: "Calculate", exact: true }).isDisabled());
  await page.getByText("All are replaced. Keep some?").click();
  await page.getByLabel("<b>C</b>").check();
  await page.getByText("1 turbine stays").waitFor();
  await context.close();
});

test("the outline can be edited on the map", async () => {
  const { page, errors, context } = await open(browser, server.app);
  await sample(page);
  await press(page, "Edit the outline");
  await page.getByText("You changed the outline.").waitFor();
  const corners = page.locator(".corner:not(.mid)");
  const count = await corners.count();
  assert.ok(count >= 4 && count <= 20, `${count} corners`);
  const place = await page.locator(".corner.mid").first().boundingBox();
  await page.mouse.move(place.x + 5, place.y + 5);
  await page.mouse.down();
  await page.mouse.move(place.x + 40, place.y - 20, { steps: 4 });
  await page.mouse.up();
  await page.waitForFunction((n) => document.querySelectorAll(".corner:not(.mid)").length === n, count + 1);
  await corners.first().dblclick();
  await page.waitForFunction((n) => document.querySelectorAll(".corner:not(.mid)").length === n, count);
  await press(page, "Done with the outline");
  // a new one, corner by corner
  await press(page, "Draw a new outline");
  const map = await page.locator("#map").boundingBox();
  for (const [x, y] of [[0.3, 0.3], [0.6, 0.3], [0.6, 0.7]]) await page.mouse.click(map.x + map.width * x, map.y + map.height * y);
  await press(page, "Finish the outline");
  await press(page, "Edit the outline");
  assert.equal(await corners.count(), 3);
  await press(page, "Back to a buffer around the farm");
  assert.equal(await corners.count(), 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test("a phone shows everything without sideways scrolling", async () => {
  const { page, errors, context } = await open(browser, server.app, { size: { width: 375, height: 740 }, scheme: "dark" });
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(await wide() <= 0);
  await press(page, "Try it with a sample");
  await page.getByText("10 turbines read.").waitFor();
  assert.ok(await wide() <= 0);
  await press(page, "Use these turbines");
  await page.getByText("other turbines in OpenStreetMap").waitFor();
  await calculate(page);
  assert.ok(await wide() <= 0);
  assert.deepEqual(errors, []);
  await context.close();
});
