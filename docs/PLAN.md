# WindSwap: plan

A web app for wind farm repowering. The user uploads an existing layout and describes the new
turbine; the app returns the number of new turbines, their positions, the energy gain and a report.
All calculation runs in the user's browser. There is no server.

Status: built, 2026-12-29. Figures marked *measured* were tested for this plan; figures marked
*starting value* are placeholders the user can change in the app.

## 1. Decisions

| # | Question | Decision (owner, 2026-12-29) |
|---|---|---|
| D1 | Engine | JavaScript and WebAssembly, not Pyodide (section 2) |
| D2 | Number of turbines | Fill up to the export limit (MW), and stop earlier when the next turbine would add less than a set share of a wake-free turbine's AEP (*starting value* 80 %) |
| D3 | Site area | An outline around the old turbines plus a buffer, which the user can edit on the map or replace with a GeoJSON or KML boundary |
| D4 | Existing AEP | Used to calibrate the wind speed, not only to compare |
| D5 | Old turbines | All removed unless the user marks some to keep. Kept turbines cast wakes, count in the AEP and use up export limit |
| D6 | Neighbours without specs | The user types specs once per group. A group left blank casts no wake and is listed in the report |
| D7 | Setbacks | Houses, roads, power lines and water from OpenStreetMap, each distance editable or off. The distances are placeholders, not regulation |
| D8 | Wake kernel | CodeRenewables' proprietary kernel, shipped as a compiled `.wasm` file under its own notice. Everything else here is Apache 2.0 |

Turbine type and specs are never assumed. If the rated power, rotor diameter or hub height of an
own turbine (old or new) is missing, the run stops and names what is missing.

## 2. Can it run in Pyodide?

Yes. The CodeRenewables evaluator runs in Pyodide and gives the same AEP as native Python. It is
slower to load and to run than the same model compiled to WebAssembly, so D1 does without it.
*Measured* on one case (25 turbines, 40 neighbours, 36 directions, 44 speeds) in Node on a
cloud machine; the AEP was identical to the printed 0.001 MWh in every row:

| Engine | Full evaluation | One turbine move |
|---|---:|---:|
| Python, native | 976 ms | 11.3 ms |
| Python, Pyodide | 1,162 ms | 14.8 ms |
| Kernel, WebAssembly, 1 thread | 169 ms | 3.7 ms |
| Kernel, native, 4 threads | 47 ms | 1.1 ms |

Pyodide with its packages took 14 s to be ready and is about 35 MB; the test kernel is 0.18 MB.

## 3. Inputs

**Layout CSV.** Column names are matched loosely, and the user confirms the match.

| Column | Needed | Notes |
|---|---|---|
| Turbine ID | yes | unique |
| Coordinates | yes | latitude/longitude, or easting/northing with the UTM zone chosen by the user |
| Turbine type | yes | specs are asked for once per type |
| Mean wind speed | no | the user gives its height |
| Annual AEP | no | per turbine |

**Also asked for**

- Old turbine types: rated power, rotor diameter, hub height, and a power curve if there is one.
- Farm P50 AEP, when the CSV has no AEP per turbine.
- New turbine: rated power, rotor diameter, hub height, and a power curve if there is one.
- Export limit in MW.
- Losses other than wakes, and whether the AEP given is before or after them.
- Ambient turbulence (*starting value* 10 %) and spacing (*starting value* an ellipse, 5 D along the
  prevailing wind and 3 D across).

**Power curve from basic specs.** WattOdds' method (`genericCurve` in its `engine.js`): the power in
the wind times a power coefficient of 0.46, blended smoothly into rated power, cut-in 3 m/s, cut-out
25 m/s. The same method serves old and new turbines. A thrust curve is also needed for wakes, and
WattOdds has none: it is taken from the user's file, else derived from the power curve by momentum
theory. The report says which was used.

## 4. Data

| Data | Source | How it reaches the browser |
|---|---|---|
| Surrounding turbines | OpenStreetMap (ODbL) | Worldwide list saved in this repository, in 5° tiles |
| Mean wind speed on a 250 m grid, and air density | Global Wind Atlas 4 (CC BY 4.0) | Cells within 2 km of a known turbine, extracted once and saved here in tiles |
| Spread of the wind over directions and speeds | Its Generalized Wind Climates (CC BY 4.0) | Same |
| Houses, roads, lines, water | OpenStreetMap | Fetched live from Overpass, or uploaded as a file |

**Turbine list.** Downloaded on 2026-12-29: 484,085 turbines, 6.5 MB compressed. OpenStreetMap's own
count that day was 484,068. Tags are sparse:

| Tags present | Share |
|---|---:|
| Power, rotor and hub height | 6.6 % |
| Power and rotor | 11.3 % |
| Model name | 25.1 % |
| None of power, rotor, model | 63.3 % |

So the user will be asked about most neighbours (D6). Turbines within 50 m of an uploaded one are
treated as the same turbine. The list is a derived database, so it keeps the ODbL and its
attribution, in its own folder. A script refreshes it, and the app shows its date.

**Global Wind Atlas.** A web page cannot fetch it directly: the atlas refuses requests from other
sites (*tested* in Chromium). The full archive is published by DTU under CC BY 4.0 and can be read in
parts. For 55.0° N 9.0° E, the values read from the archive match the atlas's own file to its two
decimals. Outside the saved cells the user can upload a `.lib` file from the atlas's website.

**Overpass.** Both public servers tried for this plan returned an error (504) for a site-sized query.
The app tries several servers, then offers a file upload. It never reads a failed query as "no
houses": without setback data, the report says that setbacks were not checked.

## 5. Method

1. **Wind.** The 250 m grid gives the mean speed at each position, with hills and roughness in it.
   The wind climate of the atlas cell gives its spread over directions and speeds. So the user is not
   asked for a roughness.
2. **Old farm.** Model it with its own turbines and its neighbours, wakes included.
3. **Calibrate.** Find the wind speed factor that makes the modelled old farm match reality, using
   the best input given: AEP per turbine, then farm P50, then wind speed per turbine. AEP per
   turbine gives a factor per turbine, spread over the site by distance. A correction beyond ±10 %
   (*starting value*) raises a warning. With none of these inputs, the atlas is used as it is.
4. **Buildable area.** The site outline less the setbacks, with candidate positions on a grid of half
   a rotor diameter, or wider when a large site would have more than 8,000.
5. **Number of turbines.** Add turbines one at a time, each at the best remaining position with wakes
   counted. This gives AEP against turbine count in one pass, and D2 picks the count.
6. **Positions.** Improve that layout by simulated annealing from several starts, in parallel
   background workers. Then repeat for one turbine fewer and one more, to check the count.
7. **Final AEP.** Recompute in full with 72 directions and 0.5 m/s steps, with wakes from neighbours
   and losses. The search uses 36 directions and 1 m/s, which is within 0.1 percentage points of
   wake loss (*measured*).

Every run takes a seed, so the same inputs give the same layout.

## 6. Report

A page to print or save as PDF, with exports as CSV, GeoJSON and a project file that reopens the run.

- Old against new: turbines, MW, AEP, capacity factor, wake loss.
- AEP against turbine count, and why the search stopped where it did.
- Maps of the old and new layouts, setbacks and neighbours, and a table per turbine.
- The wind used, the calibration factor and where each input came from.
- Neighbours left out, setbacks not checked, starting values not changed, and warnings.

It is a screening study. It does not cover noise, shadow flicker, site suitability, foundations,
cabling, cost or permits, and the report says so.

## 7. Privacy

Uploaded files stay in the browser. Some requests show other servers roughly where the site is: map
tiles and the Overpass query. The app says so before the first one, and works without them (uploaded
setbacks).

## 8. Build order

One topic per pull request, each tested on its own.

| # | Pull request | Done when |
|---|---|---|
| 1 | This plan | agreed |
| 2 | Turbine list, refresh script, licence notice | count matches OpenStreetMap; tiles load in a browser |
| 3 | Wind data and its reader | matches the atlas's published numbers at test points on several continents |
| 4 | Inputs: CSV, projection, turbine specs, power and thrust curves | power curve equals WattOdds' own code |
| 5 | Wake kernel in the browser | AEP matches native, and PyWake, on shared cases |
| 6 | Neighbouring turbines from the list | the farm's own turbines are told apart from neighbours |
| 7 | Old farm model and calibration | recovers a known wind factor on a synthetic farm |
| 8 | Houses, roads, lines and water from OpenStreetMap | a failed or partial answer is never read as "no houses" |
| 9 | Site area, setbacks, candidates | an independent check finds no candidate inside a setback |
| 10 | Turbine count and layout search | at least matches regular grid layouts; repeatable from a seed |
| 11 | The whole calculation | runs from a file to the result, and gives the same result from a saved project |
| 12 | The page: upload, map, steps | full run in a real browser from a sample CSV |
| 13 | Report and exports | prints; the exported layout can be read again |
| 14 | A way round busy map servers | the query's export can be uploaded |
| 15 | Tests on pull requests | run on GitHub for every pull request |
| 16 | Website on Cloudflare | only the files of the site are uploaded; a full run works on Cloudflare's local server |
| 17 | Name, logo and address: WindSwap, `windswap.coderenewables.com` | project files saved under the old name still open |
| 18 | The app at `/app/`, which leaves `/` for a landing page | the browser tests pass at the new place |
| 19 | Landing page | contacts no other server; its figures are those of the app's sample |
| 20 | The landing page's fonts in the app | loaded from the app's own server, in the page, the map and the report |
| 21 | Cloudflare's visit counter allowed on both pages | reports arrive from the live pages |

Step 5 needed two small additions to the kernel in its own repository: a WebAssembly build, and
counting the energy of kept turbines, which it treated only as wake sources.

## 9. What was found while building

| Point | Result |
|---|---|
| Time of a whole run in a browser | *Measured* in Chromium on 4 cores, "normal" search: 7 s for 10 new turbines, 28 s for 25 on 4 × 4 km, 118 s for 50 on 6 × 6 km. The "quick" search takes 51 s for those 50, with the same energy to 0.02 % |
| Gain of the search over placing turbines one by one | 0.65 % more energy for 25 turbines |
| Curves from basic specs | 2 to 4.5 % more energy than two real turbines' published curves |
| Thrust derived from the power curve | Up to 0.17 too low near rated power for one turbine, which lowers the wake loss by about 0.3 percentage points on 25 turbines |
| Setbacks | They decide more than the search. On the sample farm, 500 m to homes rules out 94 % of the site |
| Public Overpass servers | Often refuse; hence the way round in step 14 |

## 10. Open points

| Point | State |
|---|---|
| Complex terrain | The atlas is not reliable there; the app warns when the wind varies a lot over the site |
| Offshore sites | Not covered |
| Wording of the kernel's notice (`app/wasm/LICENSE.md`) | To be checked by the owner |
