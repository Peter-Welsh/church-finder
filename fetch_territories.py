"""Download places of worship in US territories. They have their own country codes in
Overture, so fetch_us.py skips them. Each area is a small, quick query.
Run from the project root:  python fetch_territories.py   -> territories_worship.parquet
"""
from overture import COLUMNS, SRC, connect, save

BOXES = {   # name: (min lon, max lon, min lat, max lat)
    "Puerto Rico": (-67.5, -65.0, 17.8, 18.6),
    "US Virgin Islands": (-65.2, -64.5, 17.6, 18.5),
    "Guam and Northern Mariana Islands": (144.5, 146.1, 13.2, 20.6),
    "American Samoa": (-171.0, -168.0, -14.6, -14.1),
}
COUNTRIES = "'PR', 'VI', 'GU', 'MP', 'AS'"

con = connect()
for i, (name, (x0, x1, y0, y1)) in enumerate(BOXES.items()):
    print("Downloading", name, "...")
    query = f"""
      SELECT {COLUMNS} FROM {SRC}
      WHERE bbox.xmin BETWEEN {x0} AND {x1} AND bbox.ymin BETWEEN {y0} AND {y1}
        AND addresses[1].country IN ({COUNTRIES})
        AND list_contains(taxonomy.hierarchy, 'place_of_worship')"""
    con.sql(("CREATE TABLE t AS " if i == 0 else "INSERT INTO t ") + query)

con.sql("SELECT count(*) AS places, count(postcode) AS with_postcode FROM t").show()
save(con, "SELECT * FROM t", "territories_worship.parquet")
print("Wrote territories_worship.parquet")
