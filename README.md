# Church Finder

Find a church, synagogue, mosque, temple or gurdwara near you: search by ZIP code, by city, or by clicking the map, then narrow the results by faith.

**Live:** <https://church-finder-w0cn.onrender.com/>

Built on [Overture Maps](https://overturemaps.org) place data for a take-home assignment.

## Why this idea

Finding a congregation is a real, ordinary need, and it is a good fit for open place data. The listings are small and local, and people want them by distance and by faith, not as a generic business directory. The data is also messy in useful ways (missing ZIPs, faiths that have to be inferred, odd spellings of city names), which made it a good test of product judgment, not just plumbing.

## What it does

- Search by **ZIP code**, **city** (for example `Tucson, AZ`), **your current location**, or by **clicking the map**.
- Radius of 1, 3, 5, 10 or 25 miles (5 by default). Changing it re-zooms the map to fit the new results.
- Filter by **faith** with a grouped picker. The first pick is a single choice that closes the list; after that it takes several. Ticking every box is the same as "All faiths".
- Results are sorted by distance and capped at the nearest 999. Each result links to its website and phone number where listed, and has a **Directions** link that opens Google Maps with the place as the destination.
- Numbered pins on the map match the numbers in the list. Tapping a pin opens its details.
- Covers the 50 states and DC, plus Puerto Rico, the US Virgin Islands, Guam, the Northern Mariana Islands and American Samoa.
- Shareable URLs (except for "Use my location" searches, which are kept out of the address bar on purpose): `zip`, `d` (faiths), `r` (radius), `lat`, `lon` and `label` are all validated before use.
- A "Random" button that searches a random ZIP, and "Reset" back to the first-load view.

## How it works

There is **no backend**. It is a static site: `public/` plus precomputed JSON in `public/data/`.

```
Overture Maps (GeoParquet on S3)
        |  fetch_us.py, fetch_territories.py     slow, run once per release
        v
us_worship.parquet, territories_worship.parquet  (git-ignored)
        |  extract.py                            cleans, classifies, shards
        v
public/data/
    zip3/<prefix>.json     places grouped by the first 3 digits of the ZIP (~898 files)
    index.json             maps 0.25-degree map cells to the files that cover them
    taxonomy.json          the faith picker, generated from TREE in extract.py
    cities/<letter>.json   city lookup, one file per first letter
```

A search loads the shard for the ZIP (or the cell under the clicked point), plus its neighbors listed in `index.json`, then filters by distance in the browser. The largest shard is about 170 KB gzipped, so a search is a handful of small requests.

The map is [MapLibre GL JS](https://maplibre.org) 4.7.1, loaded from jsDelivr after first paint so the form is usable immediately. Tiles come from [OpenFreeMap](https://openfreemap.org) (the "liberty" style, no API key). Fonts are the system stack.

### Rebuilding the data

Needs Python 3 and `duckdb`. From the project root, in PowerShell:

```powershell
pip install duckdb
python fetch_us.py            # national scan of Overture places, slow
python fetch_territories.py   # PR, VI, GU, MP, AS (they use their own country codes)
python extract.py             # writes everything under public/data/
```

The Overture release (`2026-10-21.0`), the columns and an atomic save helper live in `overture.py`. `extract.py` fails the build if any denomination value has no entry in the picker, so the filter can never silently drop a category.

### Running it locally

```powershell
python -m http.server 8000 -d public
```

Then open <http://localhost:8000>. Pushing to `main` redeploys the Render static site (publish directory `public`, no build command).

## Key decisions and trade-offs

- **Precomputed static files instead of a database or API.** Free hosting, fast, nothing to run or secure. The cost is that data changes need a rebuild and redeploy, and the repo grows by about 19 MB of history each time the data is regenerated.
- **Sharding by ZIP prefix, with a cell index for neighbors.** Keeps every download small, and lets a radius search cross ZIP boundaries and state lines without loading a national file.
- **Classification by Overture's category first, then by name rules.** Many places have no usable category, so the name rules recover a lot of faiths, but they are imperfect (see below). Names are matched in order, and the first rule that fits wins.
- **Aggressive cleaning.** Places are dropped if they have no name, no valid ZIP, or look like a rectory, parsonage, food pantry, school, office or parking lot (unless the name also says church, temple and so on). Exact duplicates are removed. A missing state is filled in from the ZIP's majority state.
- **Capped at 999 results.** Keeps the list and map responsive in dense areas such as New York.
- **Pins are drawn on one canvas, not as page elements.** The first version used one map marker per result, which lagged badly on phones with 999 results. Drawing the pins on a single canvas over the map fixed that, and keeps overlapping pins stacked with the nearest on top.
- **Paged results list on phones.** Phones show 10 cards at a time with a "Show more" button. Wide screens render everything and let the browser skip off-screen cards.
- **City names are normalized** (St/Saint, Mt/Mount, Ft/Fort) and repeated names get a choice list. A typo gets "Did you mean?" suggestions based on edit distance. The Python (`norm_city`) and JavaScript (`normCity`) versions must be changed together, and shared test vectors keep them in step.
- **No `innerHTML` anywhere.** Links are sanitized, lookups use `Map`, and URL parameters are validated.

## Known limitations

- **Missing listings.** Some real congregations are absent from Overture or filed under a generic `religious_organization` category. For example, St Michael the Archangel in Overland Park appears as "SMA Center for Worship".
- **Inferred faiths.** Name matching can be wrong, and the page says so ("Some faiths and denominations are inferred from names"). One known false positive is a church whose name includes "Manse". There is no per-place marker for inferred values.
- **City search only finds cities with at least one listed place**, ignores full state names, and only suggests corrections within the same first letter.
- **Search centers are approximate.** ZIP and city searches center on the middle of the listed places, not the true centroid. A ZIP with no listed places can't be located, and the ZIP filled in after a map click is the nearest place's ZIP.
- **Crowded areas.** Only the nearest 999 places are shown, so in a dense city widening the radius may not change the map.
- **Map pins are not keyboard-focusable.** The numbered buttons in the results list are, and do the same thing.
- **No WebGL.** Browsers without it show a message instead of the map; the list still works.
- **Phones.** The numeric keypad hint on the search box was removed so that city names can be typed.
- **Directions** point to the coordinates in Overture, which may not be at the entrance.
- **Use my location** needs HTTPS (or `localhost`), so it can't be tested from a phone over a plain `http://192.168…` address.

## Privacy

There are no accounts, cookies, analytics or storage, and searches are not sent anywhere I run. Search results are computed in your browser from static files. The map tile server (OpenFreeMap) and the script CDN (jsDelivr) do see ordinary web requests, including your IP address and the area of the map you view.

"Use my location" asks your browser for your position only when you press the button. The position is used in your browser to run the search and is not stored. It is deliberately left out of the page address and history, so these searches can't be shared or restored on reload. The Directions link sends nothing anywhere until you tap it, and then opens Google Maps with the place's coordinates, under Google's own privacy terms.

## Performance

Measured on the live site on December 18, 2026, from a desktop with Chrome's cache disabled:

- The page itself is 1.3 KB compressed and arrives in about 140 ms.
- DOMContentLoaded is at about 305 ms and the full load at about 555 ms, inside the 1-second target.
- A typical ZIP file (the 941 area around San Francisco) is about 25 KB compressed and arrives in about 90 ms. Data files are served gzipped.

These are from one machine and one connection, so a phone on cellular will be slower.

## Testing

Automated checks so far have been throwaway harnesses: a stub `duckdb` feeding synthetic rows into the real `extract.py`; the real `app.js` in headless Chromium against the generated files, with a stand-in for MapLibre; and Python and JavaScript city normalization checked against shared test vectors.

They do not cover the real DuckDB queries against live Overture data, or real MapLibre rendering. Those have been checked by hand, in Firefox and on a phone.

## Next steps

- Measure the time from pressing Search to results (target: 3 seconds) on a phone and on a throttled connection. The page-load target is met, but this has not been measured yet.
- Give `/data/*` a cache lifetime. Render currently sends `max-age=0`, so every visit revalidates. An hour or so is a safe starting point, since the data only changes when it is regenerated.
- Add a content-security-policy in Render's headers (test it carefully, since a wrong one breaks the map), and self-host MapLibre in `public/vendor/` or add integrity hashes.
- Handle `religious_organization` places that look like congregations.
- Suggest corrections when the first letter of a city is wrong.

## Data and attribution

Place data is from the [Overture Maps Foundation](https://overturemaps.org) (release `2026-10-21.0`), © Overture Maps Foundation. The places theme is released mainly under [CDLA Permissive 2.0](https://cdla.dev/permissive-2-0/); Overture lists each contributing source and its own license on its [attribution page](https://docs.overturemaps.org/attribution/), which also applies to this data. The JSON in `public/data/` is a cleaned and reorganized extract of it.

Map tiles and style: [OpenFreeMap](https://openfreemap.org), © OpenMapTiles, data from [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors. Map library: [MapLibre GL JS](https://maplibre.org) (BSD 3-Clause).
