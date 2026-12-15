"""Download US places of worship from Overture. This is the slow step; run it once per release.
Run from the project root:  python fetch_us.py   -> us_worship.parquet
"""
import os

from overture import COLUMNS, SRC, connect, save

OUT = "us_worship.parquet"
if os.path.exists(OUT):
    raise SystemExit(f"{OUT} already exists. Delete it to download again.")

con = connect()
con.sql("SET enable_progress_bar = true;")
print("Downloading from Overture (slow, one time only)...")
save(con, f"""
  SELECT {COLUMNS} FROM {SRC}
  WHERE bbox.xmin BETWEEN -180 AND -65 AND bbox.ymin BETWEEN 17 AND 72
    AND addresses[1].country = 'US'
    AND list_contains(taxonomy.hierarchy, 'place_of_worship')""", OUT)
print("Wrote", OUT)
