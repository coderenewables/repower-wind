// A background worker of the search: gets its farm once, then one job after the other.

import { makeRunner } from "./optimise.js";

let run;
onmessage = ({ data }) => {
  try {
    if (data.setup) run = makeRunner(data.setup);
    else {
      let last = 0;
      const tell = (t) => {
        if (performance.now() - last < 100) return;
        last = performance.now();
        postMessage({ tell: t });
      };
      postMessage({ result: run(data.job, tell) });
    }
  } catch (e) {
    postMessage({ error: e.message });
  }
};
