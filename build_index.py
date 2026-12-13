"""Build public/data/index.json: which ZIP-prefix files hold places in each
0.25-degree map cell. The app uses it to find neighboring files for a radius
search. Run after extract.py:  python build_index.py
"""
import glob
import gzip
import json
import math
import os

DATA = os.path.join("public", "data")
shards = {}

for path in glob.glob(os.path.join(DATA, "zip3", "*.json")):
    zip3 = os.path.basename(path)[:-5]
    with open(path, encoding="utf-8") as f:
        shard = json.load(f)
    i_lat = shard["fields"].index("lat")
    i_lon = shard["fields"].index("lon")
    # Must match cellId() in app.js: floor(lat * 4) * 10000 + floor(lon * 4)
    cells = {math.floor(r[i_lat] * 4) * 10000 + math.floor(r[i_lon] * 4) for r in shard["rows"]}
    shards[zip3] = sorted(cells)

raw = json.dumps({"shards": shards}, separators=(",", ":")).encode("utf-8")
with open(os.path.join(DATA, "index.json"), "wb") as f:
    f.write(raw)

pairs = sum(len(v) for v in shards.values())
print(f"{len(shards)} shards, {pairs:,} shard/cell pairs")
print(f"index.json: {len(raw) / 1000:.0f} KB raw, {len(gzip.compress(raw)) / 1000:.0f} KB gzipped")
