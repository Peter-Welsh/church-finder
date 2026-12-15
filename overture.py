"""Shared settings for the Overture downloads (used by fetch_us.py and fetch_territories.py)."""
import os

import duckdb

RELEASE = "2026-10-21.0"   # newer releases are listed at docs.overturemaps.org
SRC = f"""read_parquet(
  's3://overturemaps-us-west-2/release/{RELEASE}/theme=places/type=place/*',
  hive_partitioning = 1)"""

# Columns kept from each download, in this order. extract.py reads them by name.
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


def connect():
    con = duckdb.connect()
    con.sql("INSTALL httpfs; LOAD httpfs; SET s3_region = 'us-west-2';")
    return con


def save(con, select_sql, path):
    """Write a query's result to a Parquet file. The file only appears once it is complete,
    so an interrupted download never leaves a partial file behind."""
    tmp = path + ".part"
    con.sql(f"COPY ({select_sql}) TO '{tmp}' (FORMAT parquet)")
    os.replace(tmp, path)
