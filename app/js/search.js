// How many new turbines, and where: adds turbines one at a time at the best position left, then
// improves the layout by moving them. Works on a `Farm` (wake.js); runs in a worker or in Node.

/** Repeatable random numbers in [0, 1) from a seed (mulberry32). */
export function randomFrom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Chosen by trial on sites with 10 to 50 turbines, from HOT 0.01 to 3 and LOCAL 0.7 to 0.95.
const HOT = 2; // first temperature, in medians of how much a move changes the energy
const LOCAL = 0.9; // share of the moves that go to a position nearby

/** Finds the candidates around a point. */
class Grid {
  constructor(points, size) {
    this.points = points;
    this.size = size;
    this.squares = new Map();
    points.forEach((p, i) => {
      const key = this.#key(p.x, p.y);
      if (!this.squares.has(key)) this.squares.set(key, []);
      this.squares.get(key).push(i);
    });
  }

  #key(x, y) {
    return `${Math.floor(x / this.size)}_${Math.floor(y / this.size)}`;
  }

  within(p, r) {
    const out = [];
    for (let x = p.x - r; x < p.x + r + this.size; x += this.size)
      for (let y = p.y - r; y < p.y + r + this.size; y += this.size)
        for (const i of this.squares.get(this.#key(x, y)) ?? []) {
          const q = this.points[i];
          if ((q.x - p.x) ** 2 + (q.y - p.y) ** 2 <= r * r) out.push(i);
        }
    return out;
  }
}

/**
 * Fills the farm one turbine at a time, each where it adds most with all wakes counted.
 * `free`: MWh a year of every candidate without wakes; `most`: turbines allowed; `share`: the
 * least a further turbine must add, as a share of its energy without wakes.
 *
 * Returns {steps, count, stop}. `steps` has one entry per turbine: its candidate, what it adds,
 * its share, and the energy of the farm with it. `count` turbines pass the rule; up to `beyond`
 * more are added to show what follows. `stop`: "limit", "share" or "space".
 */
export function fill(farm, { free, most, share, beyond = 3, tell = () => {} }) {
  const slots = new Array(most).fill(-1);
  const base = farm.layout(slots); // energy of the turbines that stay
  // What a candidate adds only shrinks as turbines are added around it (nearly: more turbulence
  // helps wakes to fade). So an old value is a ceiling, and only the highest need a new one.
  const ceiling = Float64Array.from(free);
  const open = [...ceiling.keys()];
  const steps = [];
  let count = null;
  let stop = "limit";
  for (let n = 0; n < most; n++) {
    open.sort((a, b) => ceiling[b] - ceiling[a] || a - b);
    let best = -1;
    let top = -Infinity;
    const blocked = new Set();
    for (let i = 0, batch = 8; i < open.length && ceiling[open[i]] > top; i += batch) {
      if (i) batch = 32;
      const part = open.slice(i, i + batch);
      const clear = farm.clear(n, part);
      const usable = part.filter((c, q) => clear[q] || !blocked.add(c));
      if (!usable.length) continue;
      const gains = farm.gains(n, usable);
      usable.forEach((c, q) => {
        ceiling[c] = gains[q];
        if (gains[q] > top) [best, top] = [c, gains[q]];
      });
    }
    // turbines never leave during the filling, so these stay too near for good
    if (blocked.size) open.splice(0, open.length, ...open.filter((c) => !blocked.has(c)));
    if (best < 0) {
      stop = "space";
      break;
    }
    slots[n] = best;
    const before = n ? steps[n - 1].energy : base;
    const energy = farm.layout(slots);
    const adds = energy - before;
    if (adds < share * free[best] && count === null) {
      count = n;
      stop = "share";
    }
    steps.push({ candidate: best, adds, share: adds / free[best], energy });
    tell({ count: n + 1, energy });
    if (count !== null && n + 1 >= count + beyond) break;
  }
  return { steps, count: count ?? steps.length, stop: count === null ? stop : "share", base };
}

/**
 * Improves a layout by simulated annealing, then by plain ascent. `moves`: how many to try.
 * Returns {slots, energy}: the best layout seen, calculated in full; never worse than the start.
 */
export function improve(farm, { points, step, start, moves, seed, tell = () => {} }) {
  const random = randomFrom(seed);
  const grid = new Grid(points, step * 2);
  const slots = [...start];
  const n = slots.length;
  let energy = farm.layout(slots);
  let best = { slots: [...slots], energy };
  if (!n || points.length < 2) return best;
  const refresh = () => {
    energy = farm.layout(slots);
    if (energy > best.energy) best = { slots: [...slots], energy };
  };
  const propose = (reach) => {
    const m = Math.floor(random() * n);
    let c;
    if (random() < LOCAL) {
      const near = grid.within(points[slots[m]], reach);
      c = near[Math.floor(random() * near.length)];
    } else c = Math.floor(random() * points.length);
    return c === slots[m] || !farm.clear(m, [c])[0] ? null : [m, c];
  };

  // how much moves change the energy sets the starting temperature
  const sizes = [];
  for (let i = 0; i < 400 && sizes.length < 40; i++) {
    const p = propose(4 * step);
    if (p) sizes.push(Math.abs(farm.price(...p)));
  }
  if (!sizes.length) return best;
  const hot = HOT * sizes.sort((a, b) => a - b)[sizes.length >> 1];
  const annealing = Math.round(moves * 0.8);
  let accepted = 0;
  for (let i = 0; i < annealing; i++) {
    const done = i / annealing;
    const p = propose(step * (1.5 + 4.5 * (1 - done)));
    if (i % 200 === 0) tell({ done: 0.8 * done, energy: best.energy });
    if (!p) continue;
    const gain = farm.price(...p);
    const temperature = hot * 10 ** (-3 * done);
    if (gain < 0 && random() >= Math.exp(gain / temperature)) continue;
    farm.accept();
    slots[p[0]] = p[1];
    if (++accepted % 40 === 0) refresh();
  }
  refresh();

  // ascent from the best layout: each turbine to the best position around it, until none gains
  slots.splice(0, n, ...best.slots);
  refresh();
  let left = moves - annealing;
  for (let calm = 0, m = 0; calm < n && left > 0; m = (m + 1) % n) {
    const near = grid.within(points[slots[m]], step * 2.1).filter((c) => c !== slots[m]);
    const clear = farm.clear(m, near);
    const usable = near.filter((_, i) => clear[i]);
    left -= Math.max(usable.length, 1);
    const gains = usable.length ? farm.gains(m, usable) : [];
    const top = gains.reduce((b, g, i) => (g > gains[b] ? i : b), 0);
    calm++;
    if (!(gains[top] > 1e-6 * energy)) continue;
    const [was, last] = [slots[m], energy];
    slots[m] = usable[top];
    energy = farm.layout(slots);
    if (energy > last) calm = 0;
    else {
      slots[m] = was;
      energy = farm.layout(slots);
    }
    if (energy > best.energy) best = { slots: [...slots], energy };
    tell({ done: 1 - (0.2 * left) / (moves - annealing), energy: best.energy });
  }
  return { slots: best.slots, energy: farm.layout(best.slots) };
}
