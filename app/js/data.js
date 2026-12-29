// Reading the files under data/: compressed tiles, the same way in a page and in Node.

export const DATA = new URL("../../data/", import.meta.url);

/** The bytes at `path` under data/, or null when there is no such file. */
export async function readFile(path) {
  const url = new URL(path, DATA);
  if (url.protocol === "file:") {
    const { readFile: read } = await import("node:fs/promises");
    return read(url).catch((e) => {
      if (e.code === "ENOENT") return null;
      throw e;
    });
  }
  const answer = await fetch(url);
  if (answer.status === 404) return null;
  if (!answer.ok) throw new Error(`Could not load ${path}: the server answered ${answer.status}.`);
  return new Uint8Array(await answer.arrayBuffer());
}

/** Unpacks gzip; bytes a server has already unpacked are returned as they are. */
export async function gunzip(bytes) {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function readJson(path) {
  const bytes = await readFile(path);
  if (!bytes) throw new Error(`${path} is missing.`);
  return JSON.parse(new TextDecoder().decode(bytes));
}
