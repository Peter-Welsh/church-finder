import gzip
import json
import os
import random
import re
import sys
import unicodedata
from collections import Counter, defaultdict

import duckdb

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

SOURCES = [p for p in ("us_worship.parquet", "territories_worship.parquet") if os.path.exists(p)]
OUT = os.path.join("public", "data")
random.seed(1)

TREE = [
    {"key": "christian", "label": "Christian", "children": [
        {"key": "roman_catholic", "label": "Roman Catholic"},
        {"key": "orthodox", "label": "Orthodox"},
        {"key": "protestant", "label": "Protestant", "children": [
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
        ]},
        {"key": "lds", "label": "Latter-day Saints"},
        {"key": "jehovahs_witness", "label": "Jehovah's Witnesses"},
    ]},
    {"key": "jewish", "label": "Jewish"},
    {"key": "muslim", "label": "Muslim"},
    {"key": "buddhist", "label": "Buddhist"},
    {"key": "hindu", "label": "Hindu"},
    {"key": "sikh", "label": "Sikh"},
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
FIELDS = ["name", "street", "city", "state", "zip", "website", "phone", "lat", "lon", "d", "inferred"]


def infer(name):
    text = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    for key, pattern in FAITH:
        if pattern.search(text):
            return key
    for key, pattern in CHRISTIAN:
        if pattern.search(text):
            return key
    return None


labels = {}


def walk(nodes):
    for n in nodes:
        labels[n["key"]] = n["label"]
        walk(n.get("children", []))


walk(TREE)

con = duckdb.connect()
rows = con.sql(f"""
  SELECT name, category, street, city, state, postcode, website, phone, lat, lon
  FROM read_parquet({SOURCES!r})
""").fetchall()

seen = set()
shards = defaultdict(list)
stats = Counter()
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
        key = (name.lower().strip(), street.lower().strip(), zip5)
        if key in seen:
            dropped["exact duplicate"] += 1
            continue
        seen.add(key)

    d, inferred = OVERTURE.get(cat), 0
    if d is None:
        guess = infer(name)
        if guess:
            d, inferred = guess, 1
            inferred_names[d].append(name)
        else:
            d = "christian" if cat == "christian_place_of_worship" else "other"
            unlabeled.append(name)

    stats[(d, inferred)] += 1
    kept += 1
    shards[zip5[:3]].append([
        name, street or "", city or "", state or "", zip5,
        website or "", phone or "", round(lat, 5), round(lon, 5), d, inferred,
    ])

shard_dir = os.path.join(OUT, "zip3")
os.makedirs(shard_dir, exist_ok=True)
sizes = []
for zip3, items in shards.items():
    raw = json.dumps({"fields": FIELDS, "rows": items},
                     separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    with open(os.path.join(shard_dir, zip3 + ".json"), "wb") as f:
        f.write(raw)
    sizes.append((zip3, len(items), len(raw), len(gzip.compress(raw))))
with open(os.path.join(OUT, "taxonomy.json"), "w", encoding="utf-8") as f:
    json.dump(TREE, f, ensure_ascii=False)

print(f"\nKept {kept:,} of {len(rows):,} rows")
for reason, n in dropped.most_common():
    print(f"  dropped {n:>8,}  {reason}")

print("\nBy denomination (Overture label / inferred from name):")
keys = {k for k, _ in stats}
for k in sorted(keys, key=lambda k: -(stats[(k, 0)] + stats[(k, 1)])):
    print(f"  {labels.get(k, k):26} {stats[(k, 0)]:>8,} {stats[(k, 1)]:>8,}")

print(f"\nShards: {len(sizes)} files, "
      f"{sum(s[2] for s in sizes) / 1e6:.0f} MB raw, "
      f"{sum(s[3] for s in sizes) / 1e6:.0f} MB gzipped")
print("Largest 8 (prefix, rows, KB gzipped):")
for z, n, raw, gz in sorted(sizes, key=lambda s: -s[3])[:8]:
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