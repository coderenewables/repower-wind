#!/usr/bin/env python3
"""Build data/wind/ from the Global Wind Atlas 4 (DTU, CC BY 4.0), around known turbines only.

    pip install numpy numcodecs tifffile imagecodecs requests
    python3 scripts/wind.py fetch CACHE      read the needed parts of the archives (some GB)
    python3 scripts/wind.py pack CACHE       write data/wind/ from the cache

Two datasets are used, both read with range requests, never whole:

- Global Wind Atlas 4 (doi 10.11583/DTU.28955267): mean wind speed at 10, 50, 100, 150 and 200 m
  and air density at 50 m, on a 0.0025 degree (about 250 m) grid, terrain and roughness included.
- Generalized Wind Climates (doi 10.11583/DTU.28945943): per 0.025 degree cell, the frequency and
  Weibull A and k of 12 direction sectors, here for a roughness of 0.1 m. The app uses only their
  shape by direction; the level comes from the first dataset.

`fetch` can be stopped and started again. The packed format is described in data/wind/README.md.
"""

from __future__ import annotations

import argparse
import concurrent.futures as cf
import gzip
import io
import json
import math
import re
import shutil
import struct
import sys
import threading
import time
import zipfile
import zlib
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
TURBINES, OUT = ROOT / "data" / "turbines", ROOT / "data" / "wind"
API = "https://ndownloader.figshare.com/files/{}"
GWC_ARTICLE = 28945943
SPEED = {10: 54328961, 50: 54330146, 100: 54328562, 150: 54329396, 200: 54329744}
DENSITY = 54305951
CELL, TILE = 0.025, 50  # degrees; cells per tile side
LAT0, LON0 = -64.0, -180.0  # centre of cell (0, 0)
NLAT, NLON = 5760, 14400
PIX = 10  # wind speed points per cell side
MARGIN_KM = 2.0  # around every turbine
Z0, ROUGHNESS = 2, 0.1  # index and value of the roughness class used
HEIGHTS, HIDX = (50, 100, 150, 200), slice(1, 5)
RATIOS = ((50, 100), (150, 100), (200, 150))  # heights of speed ratios on the 250 m grid
WORKERS = 16


# ------------------------------------------------------------------ reading remote files in parts
class Remote:
    """Range reads of one figshare file. The storage link behind a file is valid for some seconds
    only, and asking for links too often is refused. So all threads share one link, one of them
    renews it shortly before it expires, and a refusal is followed by a pause."""

    def __init__(self, ident: int):
        self.api = API.format(ident)
        self.url, self.until, self.lock = "", 0.0, threading.Lock()
        self.local = threading.local()
        self.size = None
        self.read(0, 1)

    def _session(self):
        import requests

        if not hasattr(self.local, "s"):
            self.local.s = requests.Session()
        return self.local.s

    def _link(self, stale: str = "") -> str:
        import requests

        with self.lock:
            tries = 0
            while time.time() > self.until or self.url == stale:
                now = time.time()
                try:
                    r = self._session().get(self.api, timeout=60, allow_redirects=False)
                    if r.status_code == 302:
                        self.url, stale = r.headers["Location"], ""
                        life = re.search(r"X-Amz-Expires=(\d+)", self.url)
                        self.until = now + 0.85 * (int(life[1]) if life else 10)
                        break
                    answer = r.status_code
                except requests.RequestException as e:
                    answer = type(e).__name__
                tries += 1
                if tries > 40:
                    raise OSError(f"{self.api}: no download link ({answer})")
                pause = min(15 * tries, 60)
                print(f"  no link ({answer}), waiting {pause} s", flush=True)
                time.sleep(pause)
            return self.url

    def read(self, start: int, n: int) -> bytes:
        import requests

        url = stale = ""
        for attempt in range(8):
            url = self._link(stale)
            try:
                r = self._session().get(
                    url, headers={"Range": f"bytes={start}-{start + n - 1}"}, timeout=90
                )
                if r.status_code == 206 and len(r.content) == n:
                    self.size = int(r.headers["Content-Range"].split("/")[1])
                    return r.content
                stale = url if r.status_code in (400, 403) else ""
            except requests.RequestException:
                stale = ""
            time.sleep(attempt)
        raise OSError(f"{self.api}: could not read {n} bytes at {start}")


class Seekable(io.RawIOBase):
    def __init__(self, remote: Remote):
        self.r, self.p = remote, 0

    def seekable(self):
        return True

    def readable(self):
        return True

    def tell(self):
        return self.p

    def seek(self, o, w=0):
        self.p = o if w == 0 else (self.p + o if w == 1 else self.r.size + o)
        return self.p

    def readinto(self, b):
        n = min(len(b), self.r.size - self.p)
        if n > 0:
            b[:n] = self.r.read(self.p, n)
            self.p += n
        return max(n, 0)


class ZipParts:
    """Members of a remote zip, by name."""

    def __init__(self, remote: Remote, index: Path):
        self.r = remote
        if not index.exists():
            z = zipfile.ZipFile(io.BufferedReader(Seekable(remote), 8 << 20))
            index.write_text(
                json.dumps(
                    {
                        i.filename: (i.header_offset, i.compress_size, i.compress_type, i.CRC)
                        for i in z.infolist()
                    }
                )
            )
        self.index = json.loads(index.read_text())

    def read(self, name: str) -> bytes:
        offset, size, kind, crc = self.index[name]
        raw = self.r.read(offset, 30 + len(name) + 128 + size)
        n, extra = struct.unpack("<HH", raw[26:30])
        body = raw[30 + n + extra :][:size]
        data = zlib.decompress(body, -15) if kind == 8 else body
        if zlib.crc32(data) != crc:
            raise OSError(f"{name}: checksum differs")
        return data


class Raster:
    """One level of a remote cloud-optimised GeoTIFF; ``window`` gives any rectangle of it."""

    def __init__(self, ident: int, level: int = 0):
        import tifffile

        self.r = Remote(ident)
        t = tifffile.TiffFile(io.BufferedReader(Seekable(self.r), 1 << 21))
        top = t.pages[0]
        sx, sy = top.tags["ModelPixelScaleTag"].value[:2]
        x0, y0 = top.tags["ModelTiepointTag"].value[3:5]
        self.p = t.series[0].levels[level].pages[0]
        f = top.imagewidth / self.p.imagewidth
        self.sx, self.sy = sx * f, sy * f
        self.x0, self.y0 = x0 + self.sx / 2, y0 - self.sy / 2  # centre of pixel (0, 0)
        self.h, self.w = self.p.imagelength, self.p.imagewidth
        self.b = self.p.tilewidth
        self.across = -(-self.w // self.b)
        self.offsets, self.counts = self.p.dataoffsets, self.p.databytecounts
        self.cache: dict = {}
        self.lock = threading.Lock()

    def block(self, r: int, c: int) -> np.ndarray:
        with self.lock:
            f = self.cache.get((r, c))
            mine = f is None
            if mine:
                f = self.cache[(r, c)] = cf.Future()
                while len(self.cache) > 256:
                    self.cache.pop(next(iter(self.cache)))
        if mine:
            try:
                k = r * self.across + c
                n = self.counts[k]
                if n:
                    a = self.p.decode(self.r.read(self.offsets[k], n), k)[0].squeeze()
                else:
                    a = np.full((self.b, self.b), np.nan, np.float32)
                full = np.full((self.b, self.b), np.nan, np.float32)
                full[: a.shape[0], : a.shape[1]] = a
                f.set_result(full)
            except BaseException as e:
                f.set_exception(e)
        return f.result()

    def window(self, lat_top: float, lon_left: float, rows: int, cols: int) -> np.ndarray:
        """``rows`` x ``cols`` pixels whose first centre is (lat_top, lon_left)."""
        r0, c0 = round((self.y0 - lat_top) / self.sy), round((lon_left - self.x0) / self.sx)
        out = np.full((rows, cols), np.nan, np.float32)
        for br in range(max(r0, 0) // self.b, min(r0 + rows - 1, self.h - 1) // self.b + 1):
            cs = np.arange(c0, c0 + cols) % self.w  # wraps at the date line
            rs = np.arange(r0, r0 + rows)
            inr = (rs // self.b == br) & (rs >= 0) & (rs < self.h)
            for bc in np.unique(cs // self.b):
                inc = cs // self.b == bc
                out[np.ix_(inr, inc)] = self.block(br, int(bc))[
                    np.ix_(rs[inr] % self.b, cs[inc] % self.b)
                ]
        return out


# ------------------------------------------------------------------ which cells
def wanted() -> dict[tuple[int, int], np.ndarray]:
    """Cells within MARGIN_KM of a turbine: tile -> sorted local numbers (row * TILE + column)."""
    cells = set()
    for f in sorted((TURBINES / "tiles").glob("*.tsv.gz")):
        for line in gzip.decompress(f.read_bytes()).decode().splitlines()[1:]:
            lat, lon = (float(v) for v in line.split("\t")[1:3])
            da = MARGIN_KM / 111.2
            do = da / max(math.cos(math.radians(lat)), 0.1)
            for i in range(round((lat - da - LAT0) / CELL), round((lat + da - LAT0) / CELL) + 1):
                if 0 <= i < NLAT:
                    for j in range(
                        round((lon - do - LON0) / CELL), round((lon + do - LON0) / CELL) + 1
                    ):
                        cells.add((i, j % NLON))
    tiles: dict = {}
    for i, j in cells:
        tiles.setdefault((i // TILE, j // TILE), []).append(i % TILE * TILE + j % TILE)
    return {k: np.array(sorted(v), np.uint16) for k, v in sorted(tiles.items())}


# ------------------------------------------------------------------ fetch
def fetch(cache: Path) -> None:
    """One archive file after the other, so that few download links are asked for."""
    tiles = wanted()
    print(f"{sum(map(len, tiles.values()))} cells in {len(tiles)} tiles", flush=True)
    n = TILE * PIX

    def corner(ti, tj):
        """Centre of the north-west point of a tile. The points of cell (i, j) are its centre
        + 0.0025 * (m - 5), m = 0..9, south to north and west to east."""
        return LAT0 + CELL * (
            ti * TILE + TILE - 1
        ) + CELL / PIX * 4, LON0 + CELL * tj * TILE - CELL / PIX * 5

    def speed(raster, key, cells):
        w = raster.window(*corner(*key), n, n)[::-1].reshape(TILE, PIX, TILE, PIX)
        return w.transpose(0, 2, 1, 3)[cells // TILE, cells % TILE]

    def density(raster, key, cells):  # one level of the file with points 0.02 degrees apart
        top, left = corner(*key)
        d = raster.window(top - 0.01, left + 0.01, n // 8 + 1, n // 8 + 1)[::-1]
        ri, ci = ((v * 1.25 + 0.6).astype(int) for v in (cells // TILE, cells % TILE))
        return d[np.minimum(ri, d.shape[0] - 1), np.minimum(ci, d.shape[1] - 1)]

    def climate(gwc, key, cells):
        from numcodecs import Blosc

        got = []
        for name, dtype in (("wdfreq", "<f8"), ("A", "<f4"), ("k", "<f4")):
            raw = Blosc().decode(gwc.read(f"GWC_idealized_v2.zarr/{name}/0.0.0.{key[0]}.{key[1]}"))
            a = np.frombuffer(raw, dtype).reshape(12, 6, 5, TILE, TILE)[:, :, Z0]
            a = a[:, :, cells // TILE, cells % TILE].transpose(2, 1, 0)
            # frequencies do not change with height
            got.append(a[:, :1] if name == "wdfreq" else a[:, HIDX])
        return np.concatenate(got, axis=1)  # (cells, 1 + heights + heights, 12)

    jobs = [("rho", lambda: Raster(DENSITY, 3), density)]
    jobs += [(f"ws{h}", lambda i=i: Raster(i), speed) for h, i in SPEED.items()]
    jobs += [("climate", lambda: open_gwc(cache), climate)]
    for name, source, read in jobs:
        folder = cache / name
        folder.mkdir(parents=True, exist_ok=True)
        todo = [k for k in tiles if not (folder / f"{k[0]}_{k[1]}.npy").exists()]
        if not todo:
            continue
        t0, archive = time.time(), source()
        print(f"{name}: {len(todo)} tiles to read", flush=True)

        def one(key):
            tmp = folder / f"{key[0]}_{key[1]}.tmp"
            with tmp.open("wb") as f:
                np.save(f, read(archive, key, tiles[key]).astype(np.float32))
            tmp.rename(tmp.with_suffix(".npy"))

        with cf.ThreadPoolExecutor(WORKERS) as pool:
            for i, _ in enumerate(pool.map(one, todo), 1):
                if i % 200 == 0 or i == len(todo):
                    print(f"  {i} tiles, {time.time() - t0:.0f} s", flush=True)
    (cache / "cells.json").write_text(
        json.dumps({f"{a}_{b}": c.tolist() for (a, b), c in tiles.items()})
    )


def open_gwc(cache: Path) -> ZipParts:
    import requests

    article = requests.get(f"https://api.figshare.com/v2/articles/{GWC_ARTICLE}", timeout=60).json()
    return ZipParts(Remote(article["files"][0]["id"]), cache / "gwc_index.json")


# ------------------------------------------------------------------ pack
def quantise(a, offset, step, top=254):
    """Whole steps above the offset; 255 marks no data."""
    q = np.round((np.asarray(a, float) - offset) / step)
    return np.where(np.isfinite(q), np.clip(q, 0, top), 255).astype(np.uint8)


def pack_tile(z) -> tuple[bytes, dict]:
    ws = z["ws100"].astype(float)
    n = len(ws)
    ok = np.isfinite(ws).any(axis=(1, 2)) & np.isfinite(z["A"]).all(axis=(1, 2))
    z = {k: z[k][ok] for k in ("cells", "A", "k", "wdfreq", "rho", *(f"ws{h}" for h in SPEED))}
    ws = ws[ok]
    m = int(ok.sum())
    freq = z["wdfreq"] / z["wdfreq"].max(axis=1, keepdims=True)
    base = np.floor(np.nanmin(ws, axis=(1, 2)) * 100).astype(np.uint16)
    # steps of 0.02 m/s, wider only where a mountain cell spans more than 254 of them
    step = np.ceil((np.nanmax(ws, axis=(1, 2)) - base / 100) / 254 * 1000).clip(20, 255)
    q = (z["ws10"] / ws).reshape(m, 2, 5, 2, 5)  # mean over quarters of the cell
    cnt = np.isfinite(q).sum(axis=(2, 4))
    low = np.where(cnt > 0, np.nansum(q, axis=(2, 4)) / np.maximum(cnt, 1), np.nan)
    # every array with the cell number running fastest: neighbours alike compress better
    parts = [
        z["cells"].astype("<u2"), base.astype("<u2"),
        step.astype(np.uint8),
        quantise(z["rho"], 0.5, 0.004),
        quantise(freq, 0, 1 / 254).T,
        quantise(z["A"], 0, 0.1).transpose(1, 2, 0),
        quantise(z["k"], 0, 0.025).transpose(1, 2, 0),
        quantise(low, 0, 0.01).transpose(1, 2, 0),
        quantise((ws.T - base / 100).T, 0, step[:, None, None] / 1000).transpose(1, 2, 0),
        *(quantise(z[f"ws{h}"] / z[f"ws{of}"], 0, 0.01).transpose(1, 2, 0) for h, of in RATIOS),
    ]  # fmt: skip
    stats = {"cells": m, "dropped": n - m, "coarse": int((step > 20).sum())}
    return b"".join(p.tobytes() for p in parts), stats


def pack(cache: Path) -> None:
    tiles = wanted()
    have = cache / "cells.json"
    if not have.exists() or json.loads(have.read_text()) != {
        f"{a}_{b}": c.tolist() for (a, b), c in tiles.items()
    }:
        raise SystemExit("the cache is not complete, or was read for another turbine list")
    folder = OUT / "tiles"
    if folder.exists():
        shutil.rmtree(folder)
    folder.mkdir(parents=True)
    total, index = {"cells": 0, "dropped": 0, "coarse": 0}, {}
    for ti, tj in tiles:
        z = {
            v: np.load(cache / v / f"{ti}_{tj}.npy")
            for v in ("rho", "climate", *(f"ws{h}" for h in SPEED))
        }
        c = z.pop("climate")
        z |= {"cells": tiles[ti, tj], "wdfreq": c[:, 0], "A": c[:, 1:5], "k": c[:, 5:9]}
        raw, stats = pack_tile(z)
        for k in total:
            total[k] += stats[k]
        if stats["cells"]:
            (folder / f"{ti}_{tj}.bin.gz").write_bytes(gzip.compress(raw, 9, mtime=0))
            index[f"{ti}_{tj}"] = stats["cells"]
    meta = {
        "source": "Global Wind Atlas 4, DTU Wind and Energy Systems, CC BY 4.0",
        "doi": ["10.11583/DTU.28955267.v1", "10.11583/DTU.28945943.v1"],
        "turbines": json.loads((TURBINES / "index.json").read_text())["date"],
        "margin_km": MARGIN_KM, "roughness_m": ROUGHNESS, "heights_m": HEIGHTS,
        "cells": total["cells"], "tiles": index,
    }  # fmt: skip
    (OUT / "index.json").write_text(json.dumps(meta, separators=(",", ":")) + "\n")
    size = sum(f.stat().st_size for f in folder.iterdir())
    print(total, f"{len(index)} tiles, {size / 1e6:.1f} MB")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("step", choices=("fetch", "pack"))
    p.add_argument("cache", type=Path)
    a = p.parse_args()
    sys.exit({"fetch": fetch, "pack": pack}[a.step](a.cache))
