#!/usr/bin/env python3
"""Build data/turbines/ from OpenStreetMap: every wind turbine in the world, in 5 degree tiles.

    python3 scripts/turbines.py              download today's list and write the tiles
    python3 scripts/turbines.py --tsv FILE   write the tiles from a list downloaded before

Standard library only. The output is a derived database of OpenStreetMap and stays under the
ODbL 1.0 (data/turbines/LICENSE.md). Specs are what the tags say and nothing else: a tag that is
not a plain number with a unit is left empty, never guessed.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import io
import json
import math
import re
import shutil
import sys
import urllib.parse
import urllib.request
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "data" / "turbines"
AGENT = "repower-it data script"
SERVERS = (
    "https://overpass-api.de/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
)
TAGINFO = "https://taginfo.openstreetmap.org/api/4/tag/stats?key=generator:source&value=wind"
TAGS = (
    "generator:output:electricity", "rotor:diameter", "height:hub", "height", "manufacturer",
    "model", "manufacturer:type", "start_date", "operator",
)  # fmt: skip
QUERY = (
    '[out:csv(::type,::id,::lat,::lon,{};true;"\\t")][timeout:900][maxsize:1500000000];'
    'nwr["generator:source"="wind"];out center;'
).format(",".join(f'"{t}"' for t in TAGS))
TILE = 5  # degrees
COLUMNS = ("id", "lat", "lon", "kw", "rotor", "hub", "manufacturer", "model", "operator")

POWER = re.compile(r"^\s*([0-9]+(?:[.,][0-9]+)?)\s*(W|kW|MW|GW)\s*$", re.IGNORECASE)
LENGTH = re.compile(r"^\s*([0-9]+(?:\.[0-9]+)?)\s*(m)?\s*$", re.IGNORECASE)
TO_KW = {"w": 1e-3, "kw": 1.0, "mw": 1e3, "gw": 1e6}


def number(value: float) -> str:
    return f"{value:.3f}".rstrip("0").rstrip(".")


def power_kw(text: str) -> str:
    """Rated power in kW, or empty. A number without a unit says nothing reliable."""
    m = POWER.match(text)
    value = float(m[1].replace(",", ".")) * TO_KW[m[2].lower()] if m else 0.0
    return number(value) if 0 < value <= 30_000 else ""


def length_m(text: str, top: float) -> str:
    """A length in metres, or empty."""
    m = LENGTH.match(text)
    value = float(m[1]) if m else 0.0
    return number(value) if 0 < value <= top else ""


def tile_name(lat: float, lon: float) -> str:
    """South-west corner of the tile: N50E005, S35W070."""
    a, o = (math.floor(v / TILE) * TILE for v in (min(lat, 89.999), min(lon, 179.999)))
    return f"{'S' if a < 0 else 'N'}{abs(a):02d}{'W' if o < 0 else 'E'}{abs(o):03d}"


def read_rows(tsv: str) -> list[tuple[str, ...]]:
    """Turbines of an Overpass CSV answer, one tuple of COLUMNS each."""
    reader = csv.reader(io.StringIO(tsv), delimiter="\t", quoting=csv.QUOTE_NONE)
    head = next(reader)
    if head[:4] != ["@type", "@id", "@lat", "@lon"] or tuple(head[4:]) != TAGS:
        raise SystemExit(f"unexpected answer: {head}")
    rows = []
    for r in reader:
        if not r:
            continue
        if len(r) != len(head):
            raise SystemExit(f"broken row: {r}")
        kind, ident, lat, lon, kw, rotor, hub, _height, maker, model, mtype, _start, operator = (
            v.strip() for v in r
        )
        rows.append((
            kind[0] + ident, f"{float(lat):.6f}", f"{float(lon):.6f}", power_kw(kw),
            length_m(rotor, 350), length_m(hub, 250), maker, model or mtype, operator,
        ))  # fmt: skip
    return rows


def download() -> str:
    """The world list, from the first server that gives all of it."""
    with urllib.request.urlopen(urllib.request.Request(TAGINFO, headers={"User-Agent": AGENT}), timeout=60) as r:
        expected = json.load(r)["data"][0]["count"]
    body = urllib.parse.urlencode({"data": QUERY}).encode()
    for url in SERVERS:
        print(f"asking {url} (about 5 minutes)", flush=True)
        try:
            request = urllib.request.Request(url, body, {"User-Agent": AGENT})
            with urllib.request.urlopen(request, timeout=960) as r:
                text = r.read().decode("utf-8")
        except OSError as e:
            print(f"  failed: {e}")
            continue
        # Overpass answers 200 with a short list when it runs out of time, so count.
        n = text.count("\n") - 1
        if abs(n - expected) <= 0.01 * expected:
            return text
        print(f"  {n} turbines, but OpenStreetMap counts {expected}: not used")
    raise SystemExit("no server gave the whole list; nothing written")


def write(rows: list[tuple[str, ...]], date: str, out: Path) -> dict:
    tiles: dict[str, list] = {}
    for r in rows:
        tiles.setdefault(tile_name(float(r[1]), float(r[2])), []).append(r)
    folder = out / "tiles"
    if folder.exists():
        shutil.rmtree(folder)
    folder.mkdir(parents=True)
    for name, members in tiles.items():
        members.sort(key=lambda r: (r[0][0], int(r[0][1:])))
        text = "\n".join(["\t".join(COLUMNS)] + ["\t".join(m) for m in members]) + "\n"
        (folder / f"{name}.tsv.gz").write_bytes(gzip.compress(text.encode(), 9, mtime=0))
    index = {
        "source": "OpenStreetMap contributors, ODbL 1.0",
        "date": date,
        "tile_degrees": TILE,
        "turbines": len(rows),
        "tiles": {k: len(tiles[k]) for k in sorted(tiles)},
    }
    (out / "index.json").write_text(json.dumps(index, indent=1) + "\n")
    return index


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--tsv", type=Path, help="an Overpass answer saved before")
    p.add_argument("--date", help="date of the data, YYYY-MM-DD (default: today, UTC)")
    p.add_argument("--save", type=Path, help="also keep the downloaded answer here")
    a = p.parse_args()
    if a.tsv and not a.date:
        p.error("--tsv needs --date, the day it was downloaded")
    import datetime

    date = a.date or datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    text = a.tsv.read_text(encoding="utf-8") if a.tsv else download()
    if a.save:
        a.save.write_text(text, encoding="utf-8")
    index = write(read_rows(text), date, OUT)
    print(f"{index['turbines']} turbines in {len(index['tiles'])} tiles, {date}")


if __name__ == "__main__":
    sys.exit(main())
