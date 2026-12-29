// The whole search: fills the farm, improves the layout from several starts, and checks that one
// turbine more or fewer would not be the better answer. The heavy work goes to a pool of workers.
//
// The result depends on the input and the seed only, not on the number of workers or their speed.

import { fill, improve } from "./search.js";
import { Farm } from "./wake.js";

/** Moves tried per turbine and number of starts, for each turbine count. */
export const EFFORT = {
  quick: { name: "Quick", moves: 150, starts: 1 },
  normal: { name: "Normal", moves: 600, starts: 3 },
  thorough: { name: "Thorough", moves: 2000, starts: 6 },
};

/** What a worker does. `setup`: {module, input} and, for a search, {free, points, step}. */
export function makeRunner({ module, input, free, points, step }) {
  const farm = new Farm(module, input);
  return (job, tell) => {
    if (job.kind === "fill") return fill(farm, { free, ...job, tell });
    if (job.kind === "improve") return improve(farm, { points, step, ...job, tell });
    farm.layout(job.slots); // "evaluate": one layout, in full
    return { ...farm.each(), power: job.power ? farm.power() : null };
  };
}

/** Runs jobs one after the other in this thread: for tests, and where there are no workers. */
export function localPool(setup) {
  const run = makeRunner(setup);
  return { run: async (job, tell) => run(job, tell), close() {} };
}

/** Runs jobs in `size` web workers. */
export function workerPool(setup, size) {
  const queue = [];
  const workers = Array.from({ length: size }, () => {
    const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    const slot = { worker, job: null };
    worker.postMessage({ setup });
    worker.onmessage = ({ data }) => {
      if (data.tell) return slot.job?.tell?.(data.tell);
      const { job } = slot;
      slot.job = null;
      if (data.error) job?.reject(new Error(data.error));
      else job?.resolve(data.result);
      next();
    };
    worker.onerror = (e) => {
      const failed = [slot.job, ...queue.splice(0)].filter(Boolean);
      slot.job = null;
      failed.forEach((j) => j.reject(new Error(e.message || "A background worker could not start.")));
    };
    return slot;
  });
  const next = () => {
    for (const slot of workers) if (!slot.job && queue.length) {
      slot.job = queue.shift();
      slot.worker.postMessage({ job: slot.job.job });
    }
  };
  return {
    run: (job, tell) => new Promise((resolve, reject) => {
      queue.push({ job, tell, resolve, reject });
      next();
    }),
    close() {
      workers.forEach((s) => s.worker.terminate());
      [...workers.map((s) => s.job), ...queue.splice(0)].filter(Boolean).forEach((j) => j.reject(new Error("stopped")));
    },
  };
}

/**
 * @param pool from `localPool` or `workerPool`
 * @param free MWh a year of every candidate without wakes
 * @param most turbines the export limit allows
 * @param share least a further turbine must add, as a share of its energy without wakes
 * @param effort a key of EFFORT
 * Returns {count, slots, energy, base, stop, curve, checked}. `base`: energy of the kept turbines
 * alone; `curve`: energy at each count while filling; `checked`: [{count, energy, adds, share}]
 * after improvement, `adds` being the step from one turbine fewer.
 */
export async function optimise(pool, { free, most, share, effort = "normal", seed = 1, tell = () => {} }) {
  const { moves, starts } = EFFORT[effort];
  tell({ stage: "Adding turbines", done: 0 });
  const filled = await pool.run({ kind: "fill", most, share }, (t) => tell({ stage: "Adding turbines", done: t.count / most }));
  const { steps, base } = filled;
  const curve = steps.map((s, i) => ({ count: i + 1, energy: s.energy, share: s.share }));
  const none = { count: 0, slots: [], energy: base, base, stop: filled.stop, curve, checked: [] };
  if (!steps.length) return none;

  const best = new Map([[0, { slots: [], energy: base }]]);
  const improveAll = async (counts) => {
    const wanted = counts.filter((n) => n >= 1 && n <= steps.length && !best.has(n));
    const progress = new Map();
    const jobs = wanted.flatMap((n) => Array.from({ length: starts }, (_, i) => ({
      kind: "improve", start: steps.slice(0, n).map((s) => s.candidate), moves: moves * n, seed: seed * 1000003 + n * 1009 + i,
    })));
    const results = await Promise.all(jobs.map((job) => pool.run(job, (t) => {
      progress.set(job, t.done);
      tell({ stage: `Improving layouts of ${wanted.join(", ")} turbines`, done: [...progress.values()].reduce((a, b) => a + b, 0) / jobs.length });
    })));
    for (const r of results) if (!(best.get(r.slots.length)?.energy >= r.energy)) best.set(r.slots.length, r);
  };
  // what turbine number n adds, against the energy without wakes of the turbines it is one of
  const shareOf = (n) => {
    const { slots, energy } = best.get(n);
    return (energy - best.get(n - 1).energy) / (slots.reduce((s, c) => s + free[c], 0) / n);
  };

  let count = Math.max(filled.count, 1);
  let last = 0;
  for (let round = 0; round < 4; round++) {
    await improveAll([count - 1, count, count + 1]);
    if (last >= 0 && count < steps.length && shareOf(count + 1) >= share) [count, last] = [count + 1, 1];
    else if (last <= 0 && shareOf(count) < share) [count, last] = [count - 1, -1];
    else break;
    if (!count) return { ...none, stop: "share" };
  }
  await improveAll([count - 1, count]);
  const checked = [...best.keys()].filter((n) => n && best.has(n - 1)).sort((a, b) => a - b)
    .map((n) => ({ count: n, energy: best.get(n).energy, adds: best.get(n).energy - best.get(n - 1).energy, share: shareOf(n) }));
  const stop = count === most ? "limit" : count === steps.length && filled.stop === "space" ? "space" : "share";
  return { count, ...best.get(count), base, stop, curve, checked };
}

