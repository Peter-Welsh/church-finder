"""Download places of worship in US territories (they have their own country
codes in Overture, so the main download skipped them).
Run from the project root:  python fetch_territories.py
Writes territories_worship.parquet. Each area is a small query.
"""
import duckdb

con = duckdb.connect()
con.sql("INSTALL httpfs; LOAD httpfs; SET s3_region = 'us-west-2';")
SRC = """read_parquet(
  's3://overturemaps-us-west-2/release/2026-10-21.0/theme=places/type=place/*',
  hive_partitioning = 1)"""

# Same columns, in the same order, as the main download.
COLUMNS = """id,
  names.primary AS name,
  taxonomy.primary AS category,
  taxonomy.hierarchy AS hierarchy,
  addresses[1].freeform AS street,
  addresses[1].locality AS city,
  addresses[1].region AS state,
  addresses[1].postcode AS postcode,
  websites[1] AS website,
  phones[1] AS phone,
  bbox.xmin AS lon,
  bbox.ymin AS lat"""

BOXES = {
    "Puerto Rico": (-67.5, -65.0, 17.8, 18.6),
    "US Virgin Islands": (-65.2, -64.5, 17.6, 18.5),
    "Guam and Northern Mariana Islands": (144.5, 146.1, 13.2, 20.6),
    "American Samoa": (-171.0, -168.0, -14.6, -14.1),
}

first = True
for name, (x0, x1, y0, y1) in BOXES.items():
    print("Downloading", name, "...")
    query = f"""
      SELECT {COLUMNS} FROM {SRC}
      WHERE bbox.xmin BETWEEN {x0} AND {x1} AND bbox.ymin BETWEEN {y0} AND {y1}
        AND addresses[1].country IN ('PR', 'VI', 'GU', 'MP', 'AS')
        AND list_contains(taxonomy.hierarchy, 'place_of_worship')"""
    con.sql(("CREATE TABLE t AS " if first else "INSERT INTO t ") + query)
    first = False

con.sql("COPY t TO 'territories_worship.parquet' (FORMAT parquet)")
con.sql("SELECT count(*) AS places, count(postcode) AS with_postcode FROM t").show()
print("Wrote territories_worship.parquet")
