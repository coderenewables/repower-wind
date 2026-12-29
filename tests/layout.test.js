import assert from "node:assert/strict";
import { test } from "node:test";
import { Projection } from "../app/js/geo.js";
import { energyUnit, guessColumns, parseTable, readLayout, toNumber } from "../app/js/layout.js";

const read = (text, options) => {
  const table = parseTable(text);
  return readLayout(table, guessColumns(table.header), options);
};

test("a plain file with degrees", () => {
  const text = "Turbine ID,Latitude,Longitude,Turbine Type,Wind speed (m/s),AEP (MWh)\nT1,53.0,8.9,V80,6.8,4100\n\"T 2\",53.01,8.91,\"V80, 2 MW\",6.9,4200\n";
  const { turbines, problems } = read(text, { unit: energyUnit("AEP (MWh)") });
  assert.deepEqual(problems, []);
  assert.deepEqual(turbines[1], { id: "T 2", lat: 53.01, lon: 8.91, type: "V80, 2 MW", speed: 6.9, aep: 4200 });
});

test("semicolons, decimal commas and UTM metres", () => {
  const p = Projection.utm(32, false).toPlane({ lat: 53, lon: 8.9 });
  const de = (v) => v.toFixed(2).replace(".", ",");
  const { turbines, problems } = read(`\uFEFFName;Easting;Northing;Model\r\nA1;${de(p.x)};${de(p.y)};E-66\r\n`, { zone: 32 });
  assert.deepEqual(problems, []);
  assert.ok(Math.abs(turbines[0].lat - 53) < 1e-6 && Math.abs(turbines[0].lon - 8.9) < 1e-6);
  assert.equal(turbines[0].aep, null);
  assert.match(read("Name;Easting;Northing;Model\nA;500000;5800000;E").problems[0], /UTM zone/);
});

test("columns are found by their usual names", () => {
  assert.deepEqual(guessColumns(["WTG", "x", "y", "wtg_type", "annual_energy_gwh"]), { x: 1, y: 2, aep: 4, type: 3, id: 0 });
  assert.deepEqual(guessColumns(["turbine", "lat", "lon", "type"]), { lat: 1, lon: 2, type: 3, id: 0 });
  assert.deepEqual(guessColumns(["a", "b"]), {});
  assert.deepEqual(["AEP [GWh]", "aep_kwh", "energy"].map(energyUnit), ["GWh", "kWh", null]);
});

test("numbers", () => {
  assert.equal(toNumber("1.234,5"), 1234.5);
  assert.equal(toNumber("1,234.5"), 1234.5);
  assert.equal(toNumber("6,8"), 6.8);
  assert.equal(toNumber("4,100", true), 4100);
  assert.equal(toNumber("-0.5"), -0.5);
  for (const v of ["", "n/a", "12 abc", "1.2.3"]) assert.ok(Number.isNaN(toNumber(v)), v);
  const { turbines } = read('id,lat,lon,type,aep\nA,53,8.9,V,"4,100"\nB,53,8.91,V,"4,350"\n', { unit: "MWh" });
  assert.deepEqual(turbines.map((t) => t.aep), [4100, 4350]);
});

test("problems name the line, and nothing is guessed", () => {
  const { turbines, problems } = read("id,lat,lon,type,aep\nA,53,8.9,,4000\nA,53,x,V80,4000\nC,153,8,V80,\nD,53,9,V80,-3\n", { unit: "MWh" });
  assert.equal(turbines.length, 0);
  assert.deepEqual(problems, [
    "Line 2: no turbine type.",
    "Line 3: turbine ID A is already on line 2.",
    "Line 3: the coordinates are not numbers.",
    "Line 4: 153, 8 is not a latitude and longitude in degrees.",
    "Line 5: -3 is not a possible annual energy of one turbine.",
    "2 of 4 turbines have no annual energy. Fill in all or none.",
  ]);
  assert.match(read("id,lat,lon,type,aep\nA,53,8.9,V,4000\n").problems[0], /unit/);
  assert.match(read("id,lat,lon,type\nA,53,8.9,V\nB,53.01,8.9,V\nC,8.9,53,V\n").problems[0], /C: more than 60 km|A, B, C/);
  assert.throws(() => parseTable("id,lat\n"), /at least one turbine/);
});
