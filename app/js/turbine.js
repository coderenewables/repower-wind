// Turbine types: specs, power curve and thrust curve. Specs are never assumed: a type without
// rated power, rotor diameter or hub height is refused.

export const RHO0 = 1.225; // kg/m3, the density a curve is for unless stated
const CP = 0.46; // power coefficient below rated power
const SHARPNESS = 8; // of the bend into rated power
export const CUT_IN = 3;
export const CUT_OUT = 25;
const CT_TOP = 0.8; // thrust coefficient where the power coefficient is highest
const STEP = 0.02; // m/s, of the look-up tables

/** WattOdds' power curve from basic specs (`genericCurve` in its engine.js): kW at speed v. */
export function genericPower({ rotor, kw, cutIn = CUT_IN, cutOut = CUT_OUT }, rho = RHO0) {
  const swept = (Math.PI * rotor * rotor) / 4;
  return (v) => {
    if (v < cutIn || v > cutOut) return 0;
    const wind = (0.5 * rho * swept * CP * v ** 3) / 1e3;
    return (wind ** -SHARPNESS + kw ** -SHARPNESS) ** (-1 / SHARPNESS);
  };
}

/** Straight lines through points [[x, y], ...] sorted by x; 0 outside. */
const line = (points) => (v) => {
  if (v < points[0][0] || v > points.at(-1)[0]) return 0;
  let i = 1;
  while (points[i][0] < v) i++;
  const [x0, y0] = points[i - 1];
  const [x1, y1] = points[i];
  return y0 + ((y1 - y0) * (v - x0)) / (x1 - x0);
};

/** Thrust coefficient from a power curve. Up to the speed of the best power coefficient a turbine
 * runs near its highest thrust, taken as 0.8. Beyond it the thrust falls with the power
 * coefficient as momentum theory has it: Cp = 4a(1-a)^2 and Ct = 4a(1-a), scaled to meet 0.8.
 * Against the published curves of the Vestas V80 and the DTU 10 MW turbine it is within about
 * 0.04 at most speeds, and up to 0.17 low just below rated power (tests/turbine.test.js). */
export function thrustFromPower(power, { rotor, cutIn, cutOut }, rho = RHO0) {
  const swept = (Math.PI * rotor * rotor) / 4;
  const cp = (v) => (power(v) * 1e3) / (0.5 * rho * swept * v ** 3);
  let best = 0;
  let at = cutIn;
  for (let v = Math.max(cutIn, 1); v <= cutOut; v += 0.1)
    if (cp(v) > best * 1.0001) [best, at] = [cp(v), v];
  const a0 = (1 - Math.sqrt(1 - CT_TOP)) / 2;
  const ideal = 4 * a0 * (1 - a0) ** 2;
  return (v) => {
    if (v < cutIn || v > cutOut) return 0;
    if (v <= at) return CT_TOP;
    const target = (cp(v) / best) * ideal;
    let [lo, hi] = [0, a0];
    for (let i = 0; i < 40; i++) {
      const a = (lo + hi) / 2;
      if (4 * a * (1 - a) ** 2 < target) lo = a;
      else hi = a;
    }
    return 4 * lo * (1 - lo);
  };
}

/** Reads a power curve: lines of speed (m/s), power (kW, or MW when all are below 50) and, if
 * there, thrust coefficient. Lines without numbers, such as a heading, are skipped. */
export function parseCurve(text) {
  const rows = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const parts = raw.trim().split(/[;\t]|\s*,\s+|\s+/).filter(Boolean);
    const cells = parts.length > 1 ? parts.map((p) => p.replace(",", ".")) : raw.trim().split(",");
    const v = cells.map((c) => (c.trim() === "" ? NaN : Number(c)));
    if (v.length >= 2 && Number.isFinite(v[0]) && Number.isFinite(v[1])) rows.push(v);
  }
  rows.sort((a, b) => a[0] - b[0]);
  if (rows.length < 4) throw new Error("A power curve needs at least 4 lines with a wind speed and a power.");
  if (rows.some((r, i) => i && r[0] === rows[i - 1][0])) throw new Error("The power curve has a wind speed twice.");
  if (rows.some((r) => r[0] < 0 || r[1] < 0)) throw new Error("The power curve has a negative number.");
  const top = Math.max(...rows.map((r) => r[1]));
  if (!(top > 0)) throw new Error("The power curve is zero everywhere.");
  const unit = top < 50 ? 1000 : 1;
  const hasCt = rows.every((r) => Number.isFinite(r[2]) && r[2] >= 0 && r[2] < 1.3) && rows.some((r) => r[2] > 0.1);
  return { power: rows.map((r) => [r[0], r[1] * unit]), ct: hasCt ? rows.map((r) => [r[0], r[2]]) : null };
}

const SPECS = [["kw", "rated power"], ["rotor", "rotor diameter"], ["hub", "hub height"]];

/** Names of the specs a turbine type lacks. */
export const missingSpecs = (t) => SPECS.filter(([k]) => !(Number(t[k]) > 0)).map(([, name]) => name);

/** A turbine type ready for the model, from {name, kw, rotor, hub} and optionally `curve` (from
 * `parseCurve`), `rho` (its density), `cutIn` and `cutOut`. */
export function makeTurbine(spec) {
  const missing = missingSpecs(spec);
  if (missing.length) throw new Error(`${spec.name || "The turbine"}: ${missing.join(", ")} missing.`);
  const { name, kw, rotor, hub, curve } = spec;
  if (hub <= rotor / 2) throw new Error(`${name}: the hub height must be more than half the rotor diameter.`);
  if (curve) {
    const top = Math.max(...curve.power.map((p) => p[1]));
    if (Math.abs(top / kw - 1) > 0.1)
      throw new Error(`${name}: the power curve reaches ${Math.round(top)} kW, but the rated power is ${kw} kW.`);
  }
  const rho = spec.rho || RHO0;
  const running = curve?.power.filter((p) => p[1] > 0).map((p) => p[0]);
  // a curve starts at the last speed without power before the first with
  const from = curve ? Math.max(curve.power.findLast((p) => p[0] < running[0])?.[0] ?? running[0], 0) : CUT_IN;
  const cutIn = spec.cutIn ?? from;
  const cutOut = spec.cutOut ?? (curve ? running.at(-1) : CUT_OUT);
  const t = { name, kw, rotor, hub, rho, cutIn, cutOut };
  t.power = curve ? line(curve.power) : genericPower(t, rho);
  t.thrust = curve?.ct ? line(curve.ct) : thrustFromPower(t.power, t, rho);
  t.powerFrom = curve ? "uploaded curve" : "basic specs";
  t.thrustFrom = curve?.ct ? "uploaded curve" : "power curve";
  return t;
}

/** Power and thrust on an even speed grid, for the wake kernel. The curves are carried on beyond
 * their ends, because the kernel applies the running range at the true speed, not at the
 * density-corrected one. */
export function lookUp(t) {
  const n = Math.round(45 / STEP) + 1;
  const pw = new Float64Array(n);
  const ct = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = Math.min(Math.max(Math.round(i * STEP * 1e6) / 1e6, t.cutIn), t.cutOut);
    pw[i] = t.power(v);
    ct[i] = t.thrust(v);
  }
  return { step: STEP, pw, ct, below: t.cutIn, above: t.cutOut, idle: 0, rotor: t.rotor };
}

/** The speed factor of a curve at another air density (IEC 61400-12-1). */
export const densityFactor = (t, rho) => Math.cbrt(rho / t.rho);
