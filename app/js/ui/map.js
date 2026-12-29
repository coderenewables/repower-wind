// The map: turbines, neighbours, site, setbacks and the new layout, and editing the site.
// Leaflet (app/vendor/leaflet) draws it. The background map is only loaded when asked for.

import { h, number } from "./dom.js";

export const COLOURS = { new: "#d9480f", old: "#2a78d6", other: "#74858d", site: "#74858d", spots: "#1baf7a" };
const at = (p) => [p.lat, p.lon];
const tip = (...lines) => h("div", {}, lines.filter(Boolean).map((l) => h("div", {}, l)));

export class FarmMap {
  #L = window.L;
  #background = null;
  #corners;
  #drawing = null;

  constructor(node, { toggleKeep, setOutline }) {
    const L = this.#L;
    this.toggleKeep = toggleKeep;
    this.setOutline = setOutline;
    this.map = L.map(node, { preferCanvas: true, zoomSnap: 0.5, doubleClickZoom: false }).setView([55, 9], 6);
    this.map.attributionControl.setPrefix(false);
    L.control.scale({ imperial: false }).addTo(this.map);
    this.layers = {};
    // later panes lie on top, so turbines stay clickable
    ["features", "spots", "site", "others", "farm", "fresh"].forEach((name, i) => {
      this.map.createPane(name).style.zIndex = 410 + i * 10;
      this.layers[name] = L.layerGroup().addTo(this.map);
      this.layers[name].renderer = L.canvas({ pane: name, padding: 0.3 });
    });
    // canvases of upper panes would swallow the clicks meant for lower ones
    for (const name of ["features", "spots", "site", "others", "fresh"]) this.map.getPane(name).style.pointerEvents = "none";
    this.#corners = L.layerGroup().addTo(this.map);
    this.map.on("click", (e) => this.#click(e));
    new ResizeObserver(() => this.map.invalidateSize()).observe(node);
  }

  background(on) {
    this.#background ??= this.#L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19, attribution: "© OpenStreetMap contributors",
    });
    if (on) this.#background.addTo(this.map);
    else this.#background.remove();
  }

  fit(points) {
    if (points.length) this.map.fitBounds(points.map(at), { padding: [40, 40], maxZoom: 15 });
  }

  #fill(name, items) {
    const layer = this.layers[name];
    layer.clearLayers();
    items.forEach((i) => i.addTo(layer));
  }

  #dot(p, pane, radius, style) {
    return this.#L.circleMarker(at(p), { pane, renderer: this.layers[pane].renderer, radius, weight: 2, opacity: 1, fillOpacity: 1, ...style });
  }

  turbines(turbines, keep) {
    this.#fill("farm", turbines.map((t) => {
      const kept = keep.includes(t.id);
      return this.#dot(t, "farm", 6, { color: COLOURS.old, fillColor: kept ? COLOURS.old : "#fff" })
        .bindTooltip(tip(`${t.id}, ${t.type}`, kept ? "Stays. Click to replace it." : "Is replaced. Click to keep it."))
        .on("click", (e) => {
          this.#L.DomEvent.stopPropagation(e);
          if (!this.#drawing) this.toggleKeep(t.id);
        });
    }));
  }

  neighbours(list) {
    this.#fill("others", list.map((t) => this.#dot(t, "others", 3, { color: COLOURS.other, fillColor: COLOURS.other, weight: 1 })));
  }

  site(polygons) {
    this.polygons = polygons;
    this.#fill("site", polygons.map((rings) => this.#L.polygon(rings.map((r) => r.map(at)), {
      pane: "site", renderer: this.layers.site.renderer, color: COLOURS.site, weight: 2, fillOpacity: 0.05,
    })));
  }

  features(list) {
    const thin = { homes: "#b23a0b", buildings: "#b23a0b", water: "#2a78d6", power: "#7a5cc6" };
    this.#fill("features", list.map((f) => this.#L.polyline(f.segments.map((s) => s.map(at)), {
      pane: "features", renderer: this.layers.features.renderer, color: thin[f.kind] ?? "#74858d", weight: 1.5, opacity: 0.8,
    })));
  }

  spots(list) {
    this.#fill("spots", list.map((p) => this.#dot(p, "spots", 2, { stroke: false, fillColor: COLOURS.spots, fillOpacity: 0.6 })));
  }

  fresh(turbines, rotor) {
    this.#fill("fresh", turbines.flatMap((t) => [
      this.#L.circle(at(t), { pane: "fresh", renderer: this.layers.fresh.renderer, radius: rotor / 2, color: COLOURS.new, weight: 1, fillOpacity: 0.15 }),
      this.#dot(t, "fresh", 6, { color: "#fff", fillColor: COLOURS.new })
        .bindTooltip(h("span", {}, t.id), { permanent: true, direction: "top", offset: [0, -6], className: "new-label" }),
    ]));
  }

  // ---------------------------------------------------------------- editing the site
  /** Corners to drag; a small one between two adds a corner; a double click removes one. */
  edit(on) {
    this.#corners.clearLayers();
    if (!on || !this.polygons) return;
    const L = this.#L;
    const polygons = this.polygons.map((rings) => rings.map((r) => r.map((p) => ({ ...p }))));
    const done = () => this.setOutline(polygons);
    const mark = (p, small, title) => L.marker(at(p), {
      draggable: true, keyboard: false, title,
      icon: L.divIcon({ className: `corner${small ? " mid" : ""}`, iconSize: small ? [10, 10] : [14, 14] }),
    }).addTo(this.#corners);
    const lines = this.layers.site.getLayers();
    polygons.forEach((rings, i) => rings.forEach((ring) => {
      const redraw = () => lines[i].setLatLngs(rings.map((r) => r.map(at)));
      const move = (p) => (e) => {
        ({ lat: p.lat, lng: p.lon } = e.target.getLatLng());
        redraw();
      };
      ring.forEach((p, q) => {
        mark(p, false, "Drag to move, double-click to remove").on("drag", move(p)).on("dragend", done).on("dblclick", () => {
          if (ring.length > 3) ring.splice(q, 1);
          done();
        });
        const next = ring[(q + 1) % ring.length];
        const middle = { lat: (p.lat + next.lat) / 2, lon: (p.lon + next.lon) / 2 };
        mark(middle, true, "Drag to add a corner").on("dragstart", () => ring.splice(q + 1, 0, middle)).on("drag", move(middle)).on("dragend", done);
      });
    }));
  }

  /** Starts drawing a new outline, corner by corner; `finish` ends it. */
  draw() {
    this.edit(false);
    this.#drawing = { points: [], line: this.#L.polyline([], { color: COLOURS.new, weight: 2 }).addTo(this.#corners) };
    this.map.getContainer().style.cursor = "crosshair";
  }

  #click(e) {
    if (!this.#drawing) return;
    const { points, line } = this.#drawing;
    points.push({ lat: e.latlng.lat, lon: e.latlng.lng });
    line.setLatLngs([...points, points[0]].map(at));
    this.#L.circleMarker(e.latlng, { radius: 4, color: COLOURS.new }).addTo(this.#corners);
  }

  /** Returns the ring drawn, or null with fewer than three corners. */
  finish() {
    const points = this.#drawing?.points ?? [];
    this.#drawing = null;
    this.#corners.clearLayers();
    this.map.getContainer().style.cursor = "";
    return points.length > 2 ? points : null;
  }
}

/** What the marks on the map mean. */
export function legend({ neighbours, spots, fresh, features, background }) {
  const key = (colour, text, filled, line) => h("span", {}, h("i", { class: `key${line ? " line" : ""}`, style: { color: colour, background: filled ? colour : "transparent" } }), text);
  return [
    key(COLOURS.old, "Existing, replaced"), key(COLOURS.old, "Existing, stays", true),
    neighbours > 0 && key(COLOURS.other, `Other turbines (${number(neighbours)})`, true),
    key(COLOURS.site, "Site", false, true),
    features && key("#b23a0b", "Buildings", false, true),
    spots && key(COLOURS.spots, "Possible position", true),
    fresh && key(COLOURS.new, "New turbine", true),
    background || h("span", {}, "The background map comes from OpenStreetMap, whose server then sees roughly where the site is."),
  ];
}
