"""How usable is the city column for a city search?  Reads local files only (fast).
Run from the project root:  python check_cities.py
"""
import os

import duckdb

files = [p for p in ("us_worship.parquet", "territories_worship.parquet") if os.path.exists(p)]
SRC = f"read_parquet({files!r})"
con = duckdb.connect()
CITIES = f"SELECT lower(trim(city)) AS city, state, count(*) AS places FROM {SRC} WHERE city IS NOT NULL GROUP BY 1, 2"

print("--- Overview ---")
con.sql(f"""
  SELECT (SELECT count(*) FROM {SRC}) AS places,
         (SELECT count(city) FROM {SRC}) AS with_city,
         (SELECT count(*) FROM ({CITIES})) AS distinct_city_state_pairs,
         (SELECT count(*) FROM ({CITIES}) WHERE places = 1) AS cities_with_one_place
""").show()

print("--- City names used in the most states (ambiguity) ---")
con.sql(f"SELECT city, count(DISTINCT state) AS states, sum(places) AS places FROM ({CITIES}) GROUP BY 1 ORDER BY states DESC LIMIT 10").show()

print("--- Saint / St spellings of St. Louis ---")
con.sql(f"SELECT city, state, places FROM ({CITIES}) WHERE city LIKE 'st%louis' OR city LIKE 'saint%louis' ORDER BY places DESC LIMIT 10").show()

print("--- 20 random cities that have exactly one place (how messy are small ones?) ---")
con.sql(f"SELECT city, state FROM ({CITIES}) WHERE places = 1 ORDER BY random() LIMIT 20").show(max_rows=20)
