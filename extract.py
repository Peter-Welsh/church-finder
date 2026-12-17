"""Build the site's data from the Overture downloads.

Reads us_worship.parquet (fetch_us.py) and territories_worship.parquet (fetch_territories.py),
then writes to public/data:
  zip3/<prefix>.json  places grouped by the first three digits of the ZIP code
  index.json          which of those files hold places in each map cell (for radius searches)
  cities/<letter>.json  one entry per city, spellings merged (for the app's city search)
  taxonomy.json       the denomination tree the picker is built from

Run from the project root:  python extract.py
"""
import gzip
import json
import math
import os
import random
import re
import shutil
import sys
import unicodedata
from collections import Counter, defaultdict

import duckdb

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

SOURCES = [p for p in ("us_worship.parquet", "territories_worship.parquet") if os.path.exists(p)]
OUT = os.path.join("public", "data")
FIELDS = ["name", "street", "city", "state", "zip", "website", "phone", "lat", "lon", "d"]

# Map cells for radius searches. The app reads both numbers from index.json.
CELLS_PER_DEGREE = 4   # cells are 0.25 degrees wide
STRIDE = 10000         # cell id = floor(lat * n) * STRIDE + floor(lon * n); unique while |lon * n| < STRIDE / 2

random.seed(1)  # the printed samples are the same on every run

# The picker is built from this tree. Group nodes have children. A leaf matches places whose
# denomination value `d` equals its key, unless it lists other values in "match".
# "christian" and "protestant" are the values for places Overture files under those headings
# without naming a denomination, and "other" is a generic place of worship. Every value must be
# matched by some leaf, so that ticking every box gives the same places as "All denominations".
TREE = [
    {"key": "christian", "label": "Christian", "children": [
        {"key": "roman_catholic", "label": "Roman Catholic"},
        {"key": "orthodox", "label": "Orthodox"},
        {"key": "protestant_group", "label": "Protestant", "children": [
            {"key": "baptist", "label": "Baptist"},
            {"key": "methodist", "label": "Methodist"},
            {"key": "lutheran", "label": "Lutheran"},
            {"key": "presbyterian", "label": "Presbyterian"},
            {"key": "pentecostal", "label": "Pentecostal"},
            {"key": "episcopal", "label": "Episcopal / Anglican"},
            {"key": "church_of_christ", "label": "Church of Christ"},
            {"key": "ucc", "label": "United Church of Christ"},
            {"key": "adventist", "label": "Seventh-day Adventist"},
            {"key": "nazarene", "label": "Nazarene"},
            {"key": "mennonite", "label": "Mennonite"},
            {"key": "protestant", "label": "Other Protestant"},
        ]},
        {"key": "lds", "label": "Latter-day Saints"},
        {"key": "jehovahs_witness", "label": "Jehovah's Witnesses"},
        {"key": "unspecified", "label": "Non-denominational / not listed", "match": ["christian"],
         "noun": "non-denominational or unlisted"},
    ]},
    {"key": "faiths", "label": "Other faiths", "children": [
        {"key": "jewish", "label": "Jewish"},
        {"key": "muslim", "label": "Muslim"},
        {"key": "buddhist", "label": "Buddhist"},
        {"key": "hindu", "label": "Hindu"},
        {"key": "sikh", "label": "Sikh"},
    ]},
    {"key": "other", "label": "Place of worship, type not listed", "noun": "unclassified"},
]

OVERTURE = {
    "baptist_place_of_worship": "baptist",
    "roman_catholic_place_of_worship": "roman_catholic",
    "pentecostal_place_of_worship": "pentecostal",
    "anglican_or_episcopal_place_of_worship": "episcopal",
    "methodist_place_of_worship": "methodist",
    "lutheran_place_of_worship": "lutheran",
    "protestant_place_of_worship": "protestant",
    "jehovahs_witness_place_of_worship": "jehovahs_witness",
    "eastern_orthodox_place_of_worship": "orthodox",
    "greek_orthodox_place_of_worship": "orthodox",
    "russian_orthodox_place_of_worship": "orthodox",
    "armenian_apostolic_place_of_worship": "orthodox",
    "jewish_place_of_worship": "jewish",
    "muslim_place_of_worship": "muslim",
    "buddhist_place_of_worship": "buddhist",
    "hindu_place_of_worship": "hindu",
    "sikh_place_of_worship": "sikh",
}

# Unambiguous non-Christian words, for places misfiled as Christian.
FAITH_RULES = [
    ("jewish", r"chabad|synagogue|\bshul\b"),
    ("muslim", r"masjid|mosque|islamic"),
    ("buddhist", r"buddhist|buddha"),
    ("hindu", r"\bhindu\b|mandir"),
    ("sikh", r"gurdwara|sikh"),
]

# Order matters: the first match wins. A None key means "leave unlabeled".
CHRISTIAN_RULES = [
    (None, r"christian scien|christ,? scientist|apostolic catholic|old catholic|polish national|independent catholic|liberal catholic|church of the east"),
    ("ucc", r"united church of christ"),
    ("methodist", r"methodist|metodista|\bame\b|\ba\.m\.e\b"),
    ("lutheran", r"lutheran|luterana"),
    ("presbyterian", r"presbyterian|presbiteriana"),
    ("episcopal", r"episcopal|anglican"),
    ("baptist", r"baptist|bautista"),
    ("adventist", r"adventist|adventista"),
    ("nazarene", r"nazarene|nazareno"),
    ("mennonite", r"mennonite"),
    ("lds", r"latter[ -]?day saints|mormon|\blds\b"),
    ("jehovahs_witness", r"jehovah'?s witness|kingdom hall"),
    ("pentecostal", r"pentecost|assembl\w* of god|asamblea de dios|church of god in christ|\bcogic\b|foursquare"),
    ("church_of_christ", r"church(es)? of christ"),
    ("orthodox", r"orthodox|ortodox"),
    ("roman_catholic", r"catholic|catolic"),
]

FAITH = [(k, re.compile(p)) for k, p in FAITH_RULES]
CHRISTIAN = [(k, re.compile(p)) for k, p in CHRISTIAN_RULES]
NOISE = re.compile(r"\b(muni|bus stop|light rail|parsonage|rectory|manse|food (distribution|pantry|bank)|soup kitchen)\b")
# Schools, parking and diocesan offices are not congregations, unless the name also says church, temple, etc.
OFFSITE = re.compile(r"\b(school|academy|preschool|daycare|day care|kindergarten|child ?care|learning cent(er|re)|parking|diocese|archdiocese|chancery|pastoral center)\b")
CONGREGATION = re.compile(r"\b(church|chapel|cathedral|temple|synagogue|mosque|masjid|congregation|iglesia|templo|tabernacle)\b")
ZIP = re.compile(r"\s*(\d{5})")


def infer(name):
    """Denomination key suggested by the words in a name, or None."""
    text = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    for key, pattern in FAITH + CHRISTIAN:
        if pattern.search(text):
            return key
    return None


def classify(category, name):
    """(denomination key, inferred from the name?) for one place."""
    d = OVERTURE.get(category)
    if d:
        return d, False
    guess = infer(name)
    if guess:
        return guess, True
    return ("christian" if category == "christian_place_of_worship" else "other"), False


def cell_id(lat, lon):
    return math.floor(lat * CELLS_PER_DEGREE) * STRIDE + math.floor(lon * CELLS_PER_DEGREE)


CITY_FIELDS = ["name", "state", "lat", "lon", "n", "key"]
CITY_WORDS = {"st": "saint", "ste": "sainte", "mt": "mount", "ft": "fort"}


def norm_city(name):
    """Lookup key for a city name. app.js has the same rules (normCity), so change them together."""
    text = unicodedata.normalize("NFKD", name)
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    text = re.sub(r"['\u2019\u2018`.]", "", text)
    text = re.sub(r"[^a-z0-9]+", " ", text).strip()
    return " ".join(CITY_WORDS.get(w, w) for w in text.split())


def load_rows():
    if not SOURCES:
        raise SystemExit("No parquet files found. Run fetch_us.py (and fetch_territories.py) from the project root first.")
    con = duckdb.connect()
    return con.sql(f"""
      SELECT name, category, street, city, state, postcode, website, phone, lat, lon
      FROM read_parquet({SOURCES!r})
    """).fetchall()


def collect_labels(nodes, labels):
    for n in nodes:
        labels[n["key"]] = n["label"]
        collect_labels(n.get("children", []), labels)
    return labels


def write_cities(cities):
    """cities/<letter>.json: one entry per city, for the app's city search.
    Returns (cities, files, raw bytes, gzipped bytes)."""
    by_letter = defaultdict(list)
    for (key, state), (n, lat, lon, spellings) in sorted(cities.items()):
        name = spellings.most_common(1)[0][0]
        if name.isupper() or name.islower():
            name = name.title()
        letter = key[0] if "a" <= key[0] <= "z" else "_"
        by_letter[letter].append([name, state, round(lat / n, 4), round(lon / n, 4), n, key])

    city_dir = os.path.join(OUT, "cities")
    new_dir = city_dir + ".new"
    shutil.rmtree(new_dir, ignore_errors=True)
    os.makedirs(new_dir)
    raw_total = gz_total = 0
    for letter, items in sorted(by_letter.items()):
        raw = json.dumps({"fields": CITY_FIELDS, "rows": items}, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        with open(os.path.join(new_dir, letter + ".json"), "wb") as f:
            f.write(raw)
        raw_total += len(raw)
        gz_total += len(gzip.compress(raw))
    if os.path.isdir(city_dir):
        shutil.rmtree(city_dir)
    os.rename(new_dir, city_dir)
    return len(cities), len(by_letter), raw_total, gz_total


def leaf_values(nodes):
    """Every denomination value that some picker entry matches."""
    for n in nodes:
        if "children" in n:
            yield from leaf_values(n["children"])
        else:
            yield from n.get("match", [n["key"]])


def main():
    rows = load_rows()
    labels = collect_labels(TREE, {})

    # Some places have no state; borrow the most common one from other places in the same ZIP.
    votes = defaultdict(Counter)
    for r in rows:
        m = ZIP.match(r[5] or "")
        if r[4] and m:
            votes[m.group(1)][r[4]] += 1
    zip_state = {z: c.most_common(1)[0][0] for z, c in votes.items()}
    cities = {}                   # (city key, state) -> [places, sum of lat, sum of lon, spelling counts]

    seen = set()
    shards = defaultdict(list)    # zip3 -> rows
    cells = defaultdict(set)      # zip3 -> map cells that hold its places
    stats = Counter()             # (denomination, inferred?) -> places
    dropped = Counter()
    inferred_names = defaultdict(list)
    unlabeled = []
    kept = 0

    for name, cat, street, city, state, postcode, website, phone, lat, lon in rows:
        if not name:
            dropped["no name"] += 1
            continue
        m = ZIP.match(postcode or "")
        if not m:
            dropped["no or invalid ZIP"] += 1
            continue
        zip5 = m.group(1)
        if zip5 == "00000":
            dropped["placeholder ZIP 00000"] += 1
            continue
        low = name.lower()
        if NOISE.search(low):
            dropped["transit or noise"] += 1
            continue
        if OFFSITE.search(low) and not CONGREGATION.search(low):
            dropped["school, office or parking"] += 1
            continue
        if street:
            key = (low.strip(), street.lower().strip(), zip5)
            if key in seen:
                dropped["exact duplicate"] += 1
                continue
            seen.add(key)

        d, inferred = classify(cat, name)
        if inferred:
            inferred_names[d].append(name)
        elif d in ("christian", "other"):
            unlabeled.append(name)

        lat, lon = round(lat, 5), round(lon, 5)
        state = state or zip_state.get(zip5)
        city_key = norm_city(city) if city else ""
        if city_key:
            c = cities.setdefault((city_key, state or ""), [0, 0.0, 0.0, Counter()])
            c[0] += 1
            c[1] += lat
            c[2] += lon
            c[3][city.strip()] += 1
        zip3 = zip5[:3]
        shards[zip3].append([name, street or "", city or "", state or "", zip5,
                             website or "", phone or "", lat, lon, d])
        cells[zip3].add(cell_id(lat, lon))
        stats[(d, inferred)] += 1
        kept += 1

    unmatched = {d for d, _ in stats} - set(leaf_values(TREE))
    if unmatched:
        raise SystemExit(f"These denomination values match no picker entry, so ticking every box would not "
                         f"give the same places as 'All denominations': {sorted(unmatched)}. Add them to TREE.")

    # Write into a fresh folder and swap it in, so a prefix with no places left
    # never keeps an old file.
    os.makedirs(OUT, exist_ok=True)
    shard_dir = os.path.join(OUT, "zip3")
    new_dir = shard_dir + ".new"
    shutil.rmtree(new_dir, ignore_errors=True)
    os.makedirs(new_dir)
    sizes = []
    for zip3, items in sorted(shards.items()):
        raw = json.dumps({"fields": FIELDS, "rows": items}, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        with open(os.path.join(new_dir, zip3 + ".json"), "wb") as f:
            f.write(raw)
        sizes.append((zip3, len(items), len(raw), len(gzip.compress(raw))))
    if os.path.isdir(shard_dir):
        shutil.rmtree(shard_dir)
    os.rename(new_dir, shard_dir)

    index = {"cellsPerDegree": CELLS_PER_DEGREE, "stride": STRIDE,
             "shards": {z: sorted(c) for z, c in sorted(cells.items())}}
    index_raw = json.dumps(index, separators=(",", ":")).encode("utf-8")
    with open(os.path.join(OUT, "index.json"), "wb") as f:
        f.write(index_raw)
    with open(os.path.join(OUT, "taxonomy.json"), "w", encoding="utf-8") as f:
        json.dump(TREE, f, ensure_ascii=False)

    city_stats = write_cities(cities)
    report(len(rows), kept, dropped, stats, labels, sizes, index_raw, city_stats, inferred_names, unlabeled)


def report(total, kept, dropped, stats, labels, sizes, index_raw, city_stats, inferred_names, unlabeled):
    print(f"\nKept {kept:,} of {total:,} rows")
    for reason, n in dropped.most_common():
        print(f"  dropped {n:>8,}  {reason}")

    print("\nBy denomination (Overture label / inferred from name):")
    keys = {k for k, _ in stats}
    for k in sorted(keys, key=lambda k: -(stats[(k, False)] + stats[(k, True)])):
        print(f"  {labels.get(k, k):26} {stats[(k, False)]:>8,} {stats[(k, True)]:>8,}")

    print(f"\nShards: {len(sizes)} files, "
          f"{sum(s[2] for s in sizes) / 1e6:.0f} MB raw, "
          f"{sum(s[3] for s in sizes) / 1e6:.0f} MB gzipped")
    print(f"index.json: {len(index_raw) / 1000:.0f} KB raw, {len(gzip.compress(index_raw)) / 1000:.0f} KB gzipped")
    n_cities, n_files, city_raw, city_gz = city_stats
    print(f"Cities: {n_cities:,} in {n_files} files, {city_raw / 1e6:.1f} MB raw, {city_gz / 1e6:.2f} MB gzipped")
    print("Largest 8 (prefix, rows, KB gzipped):")
    for z, n, _, gz in sorted(sizes, key=lambda s: -s[3])[:8]:
        print(f"  {z}  {n:>5,} rows  {gz / 1000:>6.0f} KB")

    print("\nSample inferred names (check these by eye):")
    for k in sorted(inferred_names):
        names = inferred_names[k]
        print(f"\n[{labels.get(k, k)}] {len(names):,} inferred")
        for n in random.sample(names, min(5, len(names))):
            print("   ", n)

    print("\nSample names left unlabeled:")
    for n in random.sample(unlabeled, min(15, len(unlabeled))):
        print("   ", n)

    print("\nDone. Data written to", OUT)


if __name__ == "__main__":
    main()
