# Wind turbines of the world

Every object tagged `generator:source=wind` in OpenStreetMap, on the date given in `index.json`.
Made by `scripts/turbines.py`; do not edit by hand.

- `index.json`: source, date, number of turbines, and the number in each tile.
- `tiles/<corner>.tsv.gz`: one 5° × 5° tile, named after its south-west corner (`N50E005`).
  Tab-separated text, compressed with gzip, sorted by id.

| Column | Meaning |
|---|---|
| `id` | OpenStreetMap id, with `n` (node), `w` (way) or `r` (relation) in front |
| `lat`, `lon` | position in degrees, WGS 84 |
| `kw` | rated power, from `generator:output:electricity` |
| `rotor` | rotor diameter in m, from `rotor:diameter` |
| `hub` | hub height in m, from `height:hub` |
| `manufacturer`, `model`, `operator` | as tagged |

An empty value means that the tag is missing or is not a plain number with a unit. Nothing is
filled in. Most turbines have no specs: about 7 % have power, rotor and hub height.

To refresh the list: `python3 scripts/turbines.py`. It takes about 5 minutes, and stops without
writing if no server returns the whole list.
