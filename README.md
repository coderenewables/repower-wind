# WindSwap

Wind farm repowering, made easy. Upload the turbines of an existing farm, name the new turbine, and
get the number of new turbines, their positions, the energy gain and a report.

Everything is calculated in the browser, on your own computer. There is no server, and uploaded files
are not sent anywhere.

It is for a first look. It is not a yield assessment, and it does not cover noise, shadow flicker,
permits, cables or cost.

## Use it

Open the website, or run it from a copy of this repository:

```sh
python3 -m http.server 8000   # then open http://localhost:8000
```

"Try it with a sample" loads ten turbines in Denmark, with real positions and invented energies.

**You need**

- a CSV with an ID, a type and coordinates for every turbine; energy and wind speed per turbine help
- rated power, rotor diameter and hub height of the old and the new turbine; the app never guesses
  these
- power curves if you have them; without one, the curve is made from rated power and rotor diameter,
  as in WattOdds

**What it does**

1. Reads the wind around the farm from the Global Wind Atlas (saved in this repository).
2. Calculates the old farm, with the neighbouring turbines, and corrects the wind until the result
   matches the energy you gave.
3. Finds where new turbines may stand: inside the site, and away from houses, roads, power lines and
   water. The distances it starts with are placeholders, not rules.
4. Adds turbines until the export limit is reached, or the next one would add too little, or the site
   is full. Then it improves the positions.
5. Writes the report.

## What to keep in mind

| Point | Effect |
|---|---|
| The atlas is modelled wind | Give the farm's energy: the wind is then corrected to it |
| Steep ground | The atlas and the wake model are weak there; the app warns when the wind varies a lot |
| Curves made from basic specs | 2 to 5 % too much energy for two real turbines tested |
| Neighbours without specs | Most turbines in OpenStreetMap have none. Enter them, or their wakes are left out, and the report says so |
| Houses and roads | Loaded from public OpenStreetMap servers, which are often busy. You can upload a file instead. Without either, the report says that distances were not checked |
| Farms built after the turbine list was saved | No saved wind there: upload a `.lib` file from globalwindatlas.info |

## Privacy

Two buttons contact other servers: "Show the background map" and "Load from OpenStreetMap". Both show
OpenStreetMap's servers roughly where the site is. The page tells the browser to send data to no others.

The website counts visits with Cloudflare Web Analytics: the page's address, load times and the browser,
without cookies. Files, entries and results are not part of it. Cloudflare adds the counter, so a copy
you run yourself has none.

## For developers

No build step: plain JavaScript modules, a WebAssembly file and data files.

| Where | What |
|---|---|
| `app/js/run.js` | The whole calculation, from the entries to the result |
| `app/index.html`, `app/js/ui`, `app/js/main.js` | The app's page |
| `index.html`, `landing` | The landing page |
| `app/wasm` | The wake kernel, compiled |
| `data/turbines`, `data/wind` | The turbine list and the wind, with how to refresh them |
| `docs/PLAN.md` | Decisions, method and sources |

```sh
npm test                                # the calculation (Node 22)
python3 -m unittest discover -s tests   # the scripts and the data
npm run test:browser                    # the page (needs Playwright with Chromium)
```

### Publish

The website is a Cloudflare Worker without a script: it only serves files. `wrangler.jsonc` holds its
name and web address, `.assetsignore` says which files of this repository are served, and `_headers`
adds two security headers.

- **On every push to `main`:** in the Cloudflare dashboard, Workers & Pages > Create application >
  GitHub, choose this repository, keep the name `repower-wind`, leave the build command empty and keep
  the deploy command `npx wrangler deploy`.
- **By hand:** `npm ci`, then `npx wrangler login` (once) and `npm run deploy`.
- **Try it first:** `npm run dev` serves the site on your computer the way Cloudflare does.

## Licences

| Part | Licence |
|---|---|
| Code | [Apache 2.0](LICENSE) |
| `app/wasm/wake.wasm` | [Proprietary](app/wasm/LICENSE.md): not covered by the Apache licence |
| `app/vendor/leaflet` | [BSD 2-Clause](app/vendor/leaflet/LICENSE) |
| `fonts` | SIL Open Font License 1.1: [Archivo](fonts/LICENSE-archivo.txt), [Atkinson Hyperlegible Next](fonts/LICENSE-atkinson.txt), [IBM Plex Mono](fonts/LICENSE-plex-mono.txt) |
| `data/turbines`, `samples` | © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL 1.0 |
| `data/wind` | Global Wind Atlas 4 and Generalized Wind Climates, DTU, CC BY 4.0; [changes](data/wind/LICENSE.md) |
