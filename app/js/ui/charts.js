// The report's charts and maps, as SVG. Colours come from the page's style, so they follow the
// light or dark mode and turn light on paper.

import { Projection } from "../geo.js";
import { h, number, svg } from "./dom.js";

/** Round axis steps from 0 to at least `top`. */
export function ticks(top, wanted = 4) {
  const rough = top / wanted;
  const unit = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * unit).find((s) => s >= rough * 0.999);
  return Array.from({ length: Math.ceil(top / step - 1e-9) + 1 }, (_, i) => i * step);
}

/** A figure whose marks show a note when pointed at or reached with the keyboard. */
function figure(title, note, chart, hits = []) {
  const tip = h("div", { class: "tip", hidden: true });
  const plot = h("div", { class: "plot" }, chart, tip);
  for (const { node, lines } of hits) {
    const show = () => {
      tip.replaceChildren(h("strong", {}, lines[0]), ...lines.slice(1).map((l) => h("div", {}, l)));
      tip.hidden = false;
      const [a, b] = [node.getBoundingClientRect(), plot.getBoundingClientRect()];
      tip.style.left = `${Math.max(0, Math.min(a.x + a.width / 2 - b.x - tip.offsetWidth / 2, b.width - tip.offsetWidth))}px`;
      tip.style.top = `${Math.max(0, a.y - b.y - tip.offsetHeight - 6)}px`;
    };
    const hide = () => { tip.hidden = true; };
    node.setAttribute("tabindex", "0");
    node.setAttribute("role", "img");
    node.setAttribute("aria-label", lines.join(", "));
    node.addEventListener("pointerenter", show);
    node.addEventListener("focus", show);
    node.addEventListener("pointerleave", hide);
    node.addEventListener("blur", hide);
  }
  return h("figure", {}, h("figcaption", {}, h("strong", {}, title), note && h("span", {}, note)), plot);
}

const W = 420;
const H = 230;
const EDGE = { left: 36, right: 74, top: 10, bottom: 38 };

/** Axes shared by both charts of the turbine count. */
function frame(counts, steps) {
  const [w, t] = [W - EDGE.left - EDGE.right, H - EDGE.top - EDGE.bottom];
  const band = w / counts.length;
  const x = (i) => EDGE.left + band * (i + 0.5);
  const y = (v) => EDGE.top + t * (1 - v / steps.at(-1));
  const every = Math.ceil(counts.length / 12);
  const digits = steps[1] % 1 ? 1 : 0;
  return { x, y, band, axes: [
    steps.map((s) => svg("line", { class: s ? "grid" : "axis", x1: EDGE.left, x2: W - EDGE.right, y1: y(s), y2: y(s) })),
    steps.map((s) => svg("text", { x: EDGE.left - 7, y: y(s) + 4, "text-anchor": "end" }, number(s, digits))),
    counts.map((c, i) => (i % every ? null : svg("text", { x: x(i), y: H - EDGE.bottom + 17, "text-anchor": "middle" }, String(c)))),
    svg("text", { x: EDGE.left + w / 2, y: H - 4, "text-anchor": "middle" }, "New turbines"),
  ] };
}
const canvas = (...parts) => svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart" }, parts);

/** Energy of the farm against the number of new turbines. */
export function energyChart(curve, chosen) {
  const { x, y, band, axes } = frame(curve.map((c) => c.count), ticks(Math.max(...curve.map((c) => c.energy)) / 1000 * 1.08));
  const at = (c, i) => [x(i), y(c.energy / 1000)];
  const end = curve.findIndex((c) => c.count === chosen);
  const hits = curve.map((c, i) => ({
    node: svg("rect", { class: "hit", x: x(i) - band / 2, y: EDGE.top, width: band, height: H - EDGE.top - EDGE.bottom }),
    lines: [`${number(c.energy / 1000, 1)} GWh a year`, `with ${c.count} new turbine${c.count > 1 ? "s" : ""}`],
  }));
  return figure("Energy by number of turbines", "GWh a year, after wakes, before other losses.", canvas(axes,
    svg("polyline", { class: "line", points: curve.map((c, i) => at(c, i).join()).join(" ") }),
    curve.map((c, i) => svg("circle", { class: `dot${i === end ? " chosen" : ""}`, cx: at(c, i)[0], cy: at(c, i)[1], r: i === end ? 6 : curve.length > 25 ? 0 : 4 })),
    end >= 0 && svg("text", { class: "strong", x: at(curve[end], end)[0], y: at(curve[end], end)[1] - 11, "text-anchor": end > curve.length * 0.8 ? "end" : "middle" }, `${chosen} chosen`),
    hits.map((t) => t.node)), hits);
}

/** What each further turbine adds, against the least share set. */
export function shareChart(curve, chosen, share) {
  const { x, y, band, axes } = frame(curve.map((c) => c.count), [0, 25, 50, 75, 100]);
  const wide = Math.min(24, band - 2);
  const bar = (c, i) => {
    const top = y(Math.min(Math.max(c.share, 0), 1) * 100);
    const [a, b, base, r] = [x(i) - wide / 2, x(i) + wide / 2, y(0), Math.min(4, wide / 2, y(0) - top)];
    return svg("path", { class: `bar${c.count > chosen ? " off" : ""}`, d: `M${a},${base}V${top + r}Q${a},${top} ${a + r},${top}H${b - r}Q${b},${top} ${b},${top + r}V${base}Z` });
  };
  const hits = curve.map((c, i) => ({
    node: svg("rect", { class: "hit", x: x(i) - band / 2, y: EDGE.top, width: band, height: H - EDGE.top - EDGE.bottom }),
    lines: [`${number(c.share * 100, 1)} %`, `turbine ${c.count}${c.count > chosen ? ", not built" : ""}`, `least share ${number(share * 100)} %`],
  }));
  return figure("What each further turbine adds", `In % of its energy without wakes.${curve.some((c) => c.count > chosen) ? " Pale: not built." : ""}`, canvas(axes, curve.map(bar),
    svg("line", { class: "limit", x1: EDGE.left, x2: W - EDGE.right, y1: y(share * 100), y2: y(share * 100) }),
    svg("text", { x: W - EDGE.right + 5, y: y(share * 100) - 3 }, "Least share"),
    svg("text", { x: W - EDGE.right + 5, y: y(share * 100) + 10 }, `${number(share * 100)} %`),
    hits.map((t) => t.node)), hits);
}

const COMPASS = ["N", "NNE", "ENE", "E", "ESE", "SSE", "S", "SSW", "WSW", "W", "WNW", "NNW"];

/** How often the wind comes from each of twelve directions. */
export function windRose(freq) {
  const [size, r] = [250, 98];
  const mid = size / 2;
  const top = ticks(Math.max(...freq) * 100, 3);
  const scale = r / top.at(-1);
  const at = (deg, d) => `${mid + Math.sin(deg * Math.PI / 180) * d},${mid - Math.cos(deg * Math.PI / 180) * d}`;
  const hits = freq.map((f, i) => {
    const [a, b, d] = [i * 30 - 13.5, i * 30 + 13.5, Math.max(f * 100 * scale, 0.5)];
    return { node: svg("path", { class: "wedge", d: `M${mid},${mid}L${at(a, d)}A${d},${d} 0 0 1 ${at(b, d)}Z` }), lines: [`${number(f * 100, 1)} % of the time`, `from ${COMPASS[i]}`] };
  });
  return figure("Where the wind comes from", "Share of the time, at hub height.", svg("svg", { viewBox: `0 0 ${size} ${size}`, class: "chart rose" },
    top.slice(1).map((t) => svg("circle", { class: "grid ring", cx: mid, cy: mid, r: t * scale })),
    hits.map((t) => t.node),
    [["N", 0], ["E", 90], ["S", 180], ["W", 270]].map(([t, d]) => { const [x, y] = at(d, r + 12).split(","); return svg("text", { x, y: Number(y) + 4, "text-anchor": "middle" }, t); }),
    top.slice(1).map((t) => { const [x, y] = at(45, t * scale).split(","); return svg("text", { class: "halo", x, y, "text-anchor": "middle" }, `${number(t, t % 1 ? 1 : 0)} %`); })), hits);
}

/** The farm before or after, to scale, north up. */
export function layoutMap(project, r, after) {
  const projection = Projection.forSite(project.turbines);
  const place = (p) => projection.toPlane(p);
  const site = r.site.polygons.map((rings) => rings.map((ring) => ring.map(place)));
  const seen = [...site.flat(2), ...r.old.turbines.map(place)];
  const [xs, ys] = [seen.map((p) => p.x), seen.map((p) => p.y)];
  const [w, e, s, n] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const [wide, tall] = [e - w, n - s];
  const pad = 26;
  const height = Math.round(Math.min(Math.max(W * tall / wide, 200), 520));
  const k = Math.min((W - 2 * pad) / wide, (height - 2 * pad) / tall);
  const at = ({ x, y }) => [W / 2 + (x - (w + e) / 2) * k, height / 2 - (y - (s + n) / 2) * k];
  const path = (lines, close) => lines.map((l) => `M${l.map((p) => at(p).map((v) => v.toFixed(1)).join()).join("L")}${close ? "Z" : ""}`).join("");
  const dot = (t, kind, size) => { const [cx, cy] = at(place(t)); return svg("circle", { class: `at ${kind}`, cx, cy, r: size }); };
  const label = (t) => { const [x, y] = at(place(t)); return svg("text", { class: "halo", x, y: y - 9, "text-anchor": "middle" }, t.id); };
  const meters = ticks(80 / k, 1)[1];
  const shown = after ? [...r.new.turbines, ...r.new.kept] : r.old.turbines;
  const hits = shown.map((t) => {
    const [cx, cy] = at(place(t));
    return { node: svg("circle", { class: "hit", cx, cy, r: 12 }), lines: [`${number(t.aep / 1000, 1)} GWh a year`, `${t.id}${t.type ? `, ${t.type}` : ""}`] };
  });
  return figure(after ? "New layout" : "Today", null, svg("svg", { viewBox: `0 0 ${W} ${height}`, class: "chart map-still" },
    (project.features?.list ?? []).map((f) => svg("path", { class: `feature ${f.kind}`, d: path(f.segments.map((q) => q.map(place)), false) })),
    site.map((rings) => svg("path", { class: "site", d: path(rings, true) })),
    r.neighbours.used.map((t) => dot(t, "other", 3)), r.neighbours.leftOut.flatMap((g) => g.places).map((t) => dot(t, "unknown", 3)),
    after ? [r.new.turbines.map((t) => dot(t, "rotor", project.future.rotor / 2 * k)), r.new.kept.map((t) => dot(t, "old", 5)), r.new.turbines.map((t) => dot(t, "new", 5)), shown.length <= 40 && r.new.turbines.map(label)]
      : r.old.turbines.map((t) => dot(t, "old", 5)),
    svg("path", { class: "scale", d: `M12,${height - 10}h${meters * k}`, fill: "none" }),
    svg("text", { class: "halo", x: 12, y: height - 15 }, meters >= 1000 ? `${number(meters / 1000, meters % 1000 ? 1 : 0)} km` : `${number(meters)} m`),
    hits.map((t) => t.node)), hits);
}
