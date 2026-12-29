# Wind around the world's wind farms

Wind climate from the Global Wind Atlas 4, for every atlas cell within 2 km of a turbine in
`data/turbines`. Made by `scripts/wind.py`; do not edit by hand. Read by `app/js/wind.js`.

The atlas's website refuses requests from other web pages, so the numbers come from its two open
datasets and are saved here.

| From | What | Used for |
|---|---|---|
| [Global Wind Atlas 4](https://doi.org/10.11583/DTU.28955267.v1) | Mean wind speed on a 250 m grid at 10, 50, 100, 150 and 200 m; air density at 50 m | How windy each position is. Hills and roughness are in it |
| [Generalized Wind Climates](https://doi.org/10.11583/DTU.28945943.v1) | Frequency and Weibull A and k in 12 sectors, per 0.025° cell (about 2.5 km), for a roughness length of 0.1 m | How the wind is spread over directions and speeds. Its level is replaced by the 250 m mean speed |

It is a rough, modelled wind resource for a first look. It does not replace measurements.

## Files

- `index.json`: source, settings and the number of cells in each tile.
- `tiles/<i>_<j>.bin.gz`: 50 × 50 cells. The centre of the tile's first cell is at latitude
  `-64 + 1.25 i` and longitude `-180 + 1.25 j`.

A tile holds these arrays one after the other, compressed with gzip. `n` is its number of cells,
which runs fastest in every array. In the one-byte arrays, 255 means no data.

| Array | Type | Value |
|---|---|---|
| cell `[n]` | uint16 | row × 50 + column, rows to the north |
| lowest speed at 100 m in the cell `[n]` | uint16 | 0.01 m/s |
| step of the speeds at 100 m `[n]` | uint8 | 0.001 m/s; 20 except in some mountain cells |
| air density at 50 m `[n]` | uint8 | 0.5 + 0.004 q kg/m³ |
| frequency `[12][n]` | uint8 | relative to the most frequent sector; sector 1 is north |
| Weibull A `[4][12][n]` | uint8 | 0.1 q m/s, at 50, 100, 150, 200 m |
| Weibull k `[4][12][n]` | uint8 | 0.025 q |
| speed at 10 m relative to 100 m `[2][2][n]` | uint8 | 0.01 q, mean per quarter of the cell |
| mean speed at 100 m `[10][10][n]` | uint8 | lowest speed + step × q; point m is at the cell centre + 0.0025° (m − 5) |
| speed relative to another height, three times `[10][10][n]` | uint8 | 0.01 q: 50 to 100 m, 150 to 100 m, 200 to 150 m |

To refresh after a new turbine list (needs `numpy`, `requests`, `tifffile`, `imagecodecs`,
`numcodecs` and 2 GB of disk):

```
python3 scripts/wind.py fetch CACHE   # reads some GB, about 10 minutes; can be interrupted
python3 scripts/wind.py pack CACHE
```
