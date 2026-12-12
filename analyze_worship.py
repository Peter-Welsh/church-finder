import os
import duckdb

con = duckdb.connect()
F = "'us_worship.parquet'"

if not os.path.exists("us_worship.parquet"):
    print("Downloading from Overture (slow, one time only)...")
    con.sql("INSTALL httpfs; LOAD httpfs; SET s3_region = 'us-west-2';")
    con.sql("SET enable_progress_bar = true;")
    con.sql("""
    COPY (
      SELECT id,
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
             bbox.ymin AS lat
      FROM read_parquet(
        's3://overturemaps-us-west-2/release/2026-10-21.0/theme=places/type=place/*',
        hive_partitioning = 1)
      WHERE bbox.xmin BETWEEN -180 AND -65
        AND bbox.ymin BETWEEN 17 AND 72
        AND addresses[1].country = 'US'
        AND list_contains(taxonomy.hierarchy, 'place_of_worship')
    ) TO 'us_worship.parquet' (FORMAT parquet)
    """)
else:
    print("Found us_worship.parquet, skipping download.")

print("--- Biggest 3-digit ZIP prefixes ---")
con.sql(f"""
  SELECT left(postcode, 3) AS zip3, count(*) AS n
  FROM {F} WHERE postcode IS NOT NULL
  GROUP BY 1 ORDER BY n DESC LIMIT 10
""").show()

print("--- Exact duplicates (same name + street + ZIP) ---")
con.sql(f"""
  SELECT count(*) AS duplicate_groups, sum(c - 1) AS extra_rows
  FROM (
    SELECT count(*) AS c FROM {F}
    WHERE postcode IS NOT NULL
    GROUP BY lower(name), lower(street), left(postcode, 5)
    HAVING count(*) > 1
  )
""").show()

print("--- Keywords in names of generic Christian places ---")
con.sql(f"""
  SELECT label, count(*) AS n FROM (
    SELECT CASE
      WHEN lower(name) LIKE '%presbyterian%' OR lower(name) LIKE '%presbiteriana%' THEN 'Presbyterian'
      WHEN lower(name) LIKE '%lutheran%' OR lower(name) LIKE '%luterana%' THEN 'Lutheran'
      WHEN lower(name) LIKE '%methodist%' OR lower(name) LIKE '%metodista%' THEN 'Methodist'
      WHEN lower(name) LIKE '%baptist%' OR lower(name) LIKE '%bautista%' THEN 'Baptist'
      WHEN lower(name) LIKE '%catholic%' OR lower(name) LIKE '%catolica%' THEN 'Catholic'
      WHEN lower(name) LIKE '%episcopal%' OR lower(name) LIKE '%anglican%' THEN 'Episcopal/Anglican'
      WHEN lower(name) LIKE '%latter%day%' THEN 'Latter-day Saints'
      WHEN lower(name) LIKE '%seventh%day%adventist%' THEN 'Seventh-day Adventist'
      WHEN lower(name) LIKE '%assembl%of god%' OR lower(name) LIKE '%asamblea%de dios%' THEN 'Assemblies of God'
      WHEN lower(name) LIKE '%church of god in christ%' THEN 'Church of God in Christ'
      WHEN lower(name) LIKE '%nazarene%' THEN 'Nazarene'
      WHEN lower(name) LIKE '%mennonite%' THEN 'Mennonite'
      WHEN lower(name) LIKE '%orthodox%' THEN 'Orthodox'
      WHEN lower(name) LIKE '%pentecost%' THEN 'Pentecostal'
      WHEN lower(name) LIKE '%church of christ%' THEN 'Church of Christ'
      ELSE 'No keyword'
    END AS label
    FROM {F} WHERE category = 'christian_place_of_worship'
  ) GROUP BY 1 ORDER BY n DESC
""").show(max_rows=30)