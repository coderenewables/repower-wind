import assert from "node:assert/strict";
import { test } from "node:test";
import { densityFactor, genericPower, lookUp, makeTurbine, parseCurve } from "../app/js/turbine.js";

const near = (a, b, tol, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} against ${b}`);

// from WattOdds' own genericCurve (renewables-uncertainty, src/engine.js)
const WATTODDS = [
  { rotor: 80, kw: 2000, rho: 1.225, v: [2.9, 3, 4, 6, 7.5, 9, 10.5, 12, 13.2, 16, 25, 25.1], p: [0, 38.238209, 90.638718, 305.905662, 597.467281, 1031.782725, 1601.875659, 1955.141921, 1995.006072, 1999.950091, 1999.999999, 0] },
  { rotor: 163, kw: 6200, rho: 1.12, v: [2.9, 3, 4, 6, 7.5, 9, 10.5, 12, 13.2, 16, 25, 25.1], p: [0, 145.135854, 344.025728, 1161.086613, 2267.656928, 3906.369108, 5695.747368, 6170.123422, 6196.906873, 6199.969362, 6199.999999, 0] },
];

test("the power curve from basic specs is WattOdds'", () => {
  for (const c of WATTODDS) {
    const f = genericPower(c, c.rho);
    c.v.forEach((v, i) => near(f(v), c.p[i], 1e-5, `${c.kw} kW at ${v} m/s`));
    // and scaling the speed for density, as the wake kernel does, gives the same curve
    const t = makeTurbine({ name: "T", kw: c.kw, rotor: c.rotor, hub: 120 });
    const s = densityFactor(t, c.rho);
    for (const v of [4, 8, 11]) near(t.power(v * s), f(v), 1e-6);
  }
});

test("missing specs are refused, by name", () => {
  assert.throws(() => makeTurbine({ name: "V80", kw: 2000, rotor: 80 }), /V80: hub height missing/);
  assert.throws(() => makeTurbine({ name: "X", kw: "", rotor: 0, hub: 80 }), /rated power, rotor diameter missing/);
  assert.throws(() => makeTurbine({ name: "X", kw: 2000, rotor: 80, hub: 30 }), /hub height must be more/);
});

const V80 = { // Vestas V80 as in PyWake's Horns Rev 1 example
  p: [67, 154, 282, 460, 696, 996, 1341, 1661, 1866, 1958, 1988, 1997, 1999, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000],
  ct: [0.818, 0.806, 0.804, 0.805, 0.806, 0.807, 0.793, 0.739, 0.709, 0.409, 0.314, 0.249, 0.202, 0.167, 0.14, 0.119, 0.102, 0.088, 0.077, 0.067, 0.06, 0.053],
};

test("thrust derived from a power curve is close to a real turbine's", () => {
  const curve = parseCurve(`v,P\n3,0\n${V80.p.map((p, i) => `${i + 4},${p}`).join("\n")}`);
  const t = makeTurbine({ name: "V80", kw: 2000, rotor: 80, hub: 70, curve });
  assert.deepEqual([t.cutIn, t.cutOut, t.powerFrom, t.thrustFrom], [3, 25, "uploaded curve", "power curve"]);
  // Known limit: just below rated power the V80 keeps its thrust longer than the power tells, so
  // the derived value is up to 0.17 low at 11 and 12 m/s. Everywhere else it is within 0.04.
  V80.ct.forEach((ct, i) => {
    const v = i + 4;
    const off = t.thrust(v) - ct;
    if (v === 11 || v === 12) assert.ok(off < 0 && off > -0.17, `${v} m/s: ${off}`);
    else near(t.thrust(v), ct, 0.041, `${v} m/s:`);
  });
  // it never rises above rated speed
  for (let v = 13; v < 25; v += 0.5) assert.ok(t.thrust(v + 0.5) <= t.thrust(v) + 1e-9);
});

test("curve files in the usual forms", () => {
  const want = [[3, 0], [4, 100], [10, 1500], [25, 2000]];
  assert.deepEqual(parseCurve("ws,power\n3,0\n4,100\n10,1500\n25,2000").power, want);
  assert.deepEqual(parseCurve("ws;power;ct\n3;0;0,0\n4;0,1;0,8\n10;1,5;0,8\n25;2;0,1").power, want);
  assert.deepEqual(parseCurve("3\t0\n4\t100\n25\t2000\n10\t1500").power, want);
  assert.equal(parseCurve("3 0 0.9\n4 100 0.8\n10 1500 0.7\n25 2000 0.1").ct[1][1], 0.8);
  assert.equal(parseCurve("3 0\n4 100\n10 1500\n25 2000").ct, null);
  assert.throws(() => parseCurve("a,b\n1,2"), /at least 4/);
  assert.throws(() => parseCurve("3,0\n4,1\n4,2\n5,3"), /twice/);
  const curve = parseCurve("3 0\n4 100\n10 1500\n25 2000");
  assert.throws(() => makeTurbine({ name: "A", kw: 3000, rotor: 90, hub: 80, curve }), /reaches 2000 kW/);
});

test("look-up tables follow the curves", () => {
  const t = makeTurbine({ name: "N", kw: 6000, rotor: 160, hub: 110 });
  const u = lookUp(t);
  for (const v of [3, 5.005, 9.99, 12.345, 24.99]) {
    const i = Math.floor(v / u.step + 1e-9);
    const w = v / u.step - i;
    near(u.pw[i] * (1 - w) + u.pw[i + 1] * w, t.power(v), 0.2, `power at ${v}`);
    near(u.ct[i] * (1 - w) + u.ct[i + 1] * w, t.thrust(v), 1e-3, `thrust at ${v}`);
  }
  assert.deepEqual([u.below, u.above], [3, 25]);
});
