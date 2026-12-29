// Small helpers to build the page. Text always goes in as text, never as HTML: names and IDs come
// from uploaded files.

const SVG = "http://www.w3.org/2000/svg";

function fill(node, props, children) {
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "style") Object.assign(node.style, v);
    else if (["value", "checked", "disabled", "hidden", "selected"].includes(k) && node.namespaceURI !== SVG) node[k] = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  node.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

export const h = (tag, props, ...children) => fill(document.createElement(tag), props, children);
export const svg = (tag, props, ...children) => fill(document.createElementNS(SVG, tag), props, children);
export const put = (node, ...children) => node.replaceChildren(...children.flat(Infinity).filter(Boolean));

export const number = (v, digits = 0) => new Intl.NumberFormat("en", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);
export const percent = (v, digits = 1) => `${number(v * 100, digits)} %`;
export const signed = (v, digits = 0) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${number(Math.abs(v), digits)}`;

/**
 * A labelled number box. `value` and `set` are in the project's unit, which is `scale` times the
 * one shown. An empty box is null. `start`: the starting value, marked as such until changed.
 */
export function numberField({ label, unit, value, set, scale = 1, start, placeholder, min = 0, hint }) {
  const shown = (v) => (v === null || v === undefined ? "" : String(Number((v * scale).toPrecision(8))));
  const tag = h("span", { class: "tag" }, "starting value");
  const mark = (v) => { tag.hidden = start === undefined || v !== start; };
  const input = h("input", {
    type: "number", step: "any", min, value: shown(value), placeholder, inputmode: "decimal",
    onchange: () => {
      const v = input.value.trim() === "" ? null : Number(input.value) / scale;
      const wrong = input.validity.badInput || (v !== null && !(v >= min / scale));
      input.setAttribute("aria-invalid", wrong);
      if (wrong) return;
      if (v === null && start !== undefined && start !== null) {
        input.value = shown(start);
        set(start);
        return mark(start);
      }
      set(v);
      mark(v);
    },
  });
  mark(value);
  return h("label", { class: "field" }, label, h("span", { class: "in" }, input, unit && h("span", { class: "unit" }, unit)), tag, hint && h("span", { class: "hint" }, hint));
}

export function textField(label, value, set, placeholder) {
  const input = h("input", { type: "text", value, placeholder, onchange: () => set(input.value.trim()) });
  return h("label", { class: "field" }, label, input);
}

export function selectField({ label, value, options, set }) {
  const select = h("select", { onchange: () => set(select.value) },
    options.map(([v, text]) => h("option", { value: v, selected: String(v) === String(value) }, text)));
  return h("label", { class: "field" }, label, select);
}

export const check = ({ label, value, set }) => {
  const input = h("input", { type: "checkbox", checked: value, onchange: () => set(input.checked) });
  return h("label", { class: "check" }, input, h("span", {}, label));
};

/** A button that opens a file and hands over its name and text. */
export function fileButton({ label, accept, read, className = "file", more }) {
  const input = h("input", { type: "file", accept, onchange: async () => {
    const [file] = input.files;
    if (file) await read(file.name, await file.text());
    input.value = "";
  } });
  const node = h("label", { class: className }, input, h(more ? "strong" : "span", {}, label), more && h("span", { class: "hint" }, more));
  const over = (on) => (e) => {
    e.preventDefault();
    node.classList.toggle("over", on);
  };
  node.addEventListener("dragover", over(true));
  node.addEventListener("dragleave", over(false));
  node.addEventListener("drop", async (e) => {
    over(false)(e);
    const [file] = e.dataTransfer.files;
    if (file) await read(file.name, await file.text());
  });
  return node;
}

export const button = (label, onclick, props = {}) => h("button", { type: "button", class: "btn", onclick, ...props }, label);
export const say = (kind, ...children) => h("div", { class: `say ${kind}`, role: kind === "error" ? "alert" : null }, ...children);

/** Offers text as a file to save. */
export function save(name, type, text) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
