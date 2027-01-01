"""Order import and road matching for external MPCS scenarios."""

from __future__ import annotations

import csv
import gzip
import json
import random
import re
from collections import Counter
from datetime import date as calendar_date
from datetime import datetime, time
from math import isfinite
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

from mpcs.core.Domain import GeoPoint
from mpcs.core.RoadArtifact import load_road_network_artifact
from mpcs.core.TaskUtils import _gcj02_to_wgs84
from mpcs.utils.Economics import haversine_distance

from .external import prepare_external, window
from .roads import bounds, import_network, preview_indices

__all__ = ["import_dataset", "import_network", "prepare_external"]

ORDER_FIELDS = (
    "order_id", "platform_id", "parcel_type", "arrival_time",
    "longitude", "latitude", "fare_amount", "capacity_units",
)
HAIKOU_FIELDS = (
    "order_id", "start_epoch_s", "end_epoch_s", "origin_lon", "origin_lat",
    "destination_lon", "destination_lat",
)


def _source_rows(path: Path, kind: str, mapping: dict):
    def columns(names):
        fields = {key: mapping.get(key, key) for key in ORDER_FIELDS}
        if "capacity_units" not in mapping and "capacity_units" not in names:
            del fields["capacity_units"]
        missing = [f"{key} ({name})" for key, name in fields.items() if name not in names]
        if missing:
            raise ValueError(f"{path.name}: missing columns: {', '.join(missing)}")
        return fields

    if kind == "parquet":
        with pq.ParquetFile(path) as source:
            fields = columns(source.schema_arrow.names)
            index = 0
            for batch in source.iter_batches(columns=list(fields.values())):
                for raw in batch.to_pylist():
                    index += 1
                    yield index, {key: raw[name] for key, name in fields.items()}
        return

    opener = gzip.open if path.suffix.lower() == ".gz" else open
    with opener(path, "rt", encoding="utf-8-sig", newline="") as source:
        reader = csv.reader(source, strict=True)
        if kind == "haikou":
            names = HAIKOU_FIELDS
            fields = {name: name for name in names}
        else:
            names = next(reader, ())
            fields = columns(names)
        indices = {key: names.index(name) for key, name in fields.items()}
        try:
            for raw in reader:
                if len(raw) != len(names):
                    yield reader.line_num, None
                else:
                    yield reader.line_num, {key: raw[i] for key, i in indices.items()}
        except csv.Error as error:
            raise ValueError(f"{path.name}:{reader.line_num}: {error}") from error


def _arrival(value, timezone: ZoneInfo) -> tuple[int, str | None]:
    text = str(value).strip()
    try:
        if text.isdecimal():
            stamp = datetime.fromtimestamp(int(text), timezone)
        elif ":" in text and "-" not in text:
            stamp = time.fromisoformat(text)
        else:
            stamp = datetime.fromisoformat(text)
            if stamp.tzinfo is not None:
                stamp = stamp.astimezone(timezone)
    except (ValueError, OSError, OverflowError) as error:
        raise ValueError("arrival_time must be HH:MM[:SS], ISO datetime or Unix seconds") from error
    date = stamp.date().isoformat() if isinstance(stamp, datetime) else None
    return stamp.hour * 3600 + stamp.minute * 60 + stamp.second, date


def _point(lon, lat, label="longitude/latitude") -> GeoPoint:
    try:
        return GeoPoint(longitude_deg=float(lon), latitude_deg=float(lat))
    except (TypeError, ValueError) as error:
        raise ValueError(f"invalid {label} in degrees") from error


def _parcel_fields(raw: dict) -> dict:
    kind = str(raw["parcel_type"]).strip().lower()
    if kind not in ("pickup", "dropoff"):
        raise ValueError("parcel_type must be pickup or dropoff")
    try:
        fare = float(raw["fare_amount"])
        if not isfinite(fare) or fare < 0:
            raise ValueError
    except (TypeError, ValueError) as error:
        raise ValueError("fare_amount must be a nonnegative number") from error
    try:
        units = float(raw.get("capacity_units", 1))
        if not units.is_integer() or units < 1:
            raise ValueError
    except (TypeError, ValueError) as error:
        raise ValueError("capacity_units must be a positive integer") from error
    return {"parcel_type": kind, "fare_amount": fare, "capacity_units": int(units)}


def _haikou_fields(raw: dict) -> dict:
    try:
        start, end = int(raw["start_epoch_s"]), int(raw["end_epoch_s"])
    except (TypeError, ValueError) as error:
        raise ValueError("start_epoch_s and end_epoch_s must be Unix seconds") from error
    origin = _point(raw["origin_lon"], raw["origin_lat"], "origin_lon/origin_lat")
    destination = _point(raw["destination_lon"], raw["destination_lat"], "destination_lon/destination_lat")
    return {
        "start_epoch_s": start, "end_epoch_s": end,
        "origin_lon": origin.longitude_deg, "origin_lat": origin.latitude_deg,
        "destination_lon": destination.longitude_deg, "destination_lat": destination.latitude_deg,
    }


def _derive_haikou(rows: list[dict], seed: int) -> None:
    rng = random.Random(seed)
    for row in rows:
        pickup = rng.random() < 0.7
        endpoint = "origin" if pickup else "destination"
        row.update(
            longitude=row[f"{endpoint}_lon"], latitude=row[f"{endpoint}_lat"],
            parcel_type="pickup" if pickup else "dropoff",
            fare_amount=rng.randint(1000, 1500) / 100 if pickup else 0.0,
            capacity_units=rng.randint(2, 10),
        )


def import_dataset(options: dict, directory: Path) -> dict:
    """Validate a time window, freeze derived attributes and bind each parcel to a road node."""
    sources = [Path(p).resolve() for p in options.get("paths", ())]
    kind = options["format"]
    if kind not in ("haikou", "csv", "parquet"):
        raise ValueError("Order format must be csv, parquet or haikou")
    if not sources or len(set(sources)) != len(sources):
        raise ValueError("Select distinct order files")
    haikou = kind == "haikou"
    if haikou and not 2 <= len(sources) <= 16:
        raise ValueError("Choose two to sixteen Haikou daily files, one per platform")
    if not options.get("network_path"):
        raise ValueError("Select a registered network before importing orders")
    network_path = Path(options["network_path"]).resolve()
    crs = str(options.get("crs") or ("GCJ-02" if haikou else "EPSG:4326")).upper()
    if crs not in ("EPSG:4326", "GCJ-02"):
        raise ValueError("Order CRS must be EPSG:4326 or GCJ-02")
    try:
        timezone = ZoneInfo(options.get("timezone", "Asia/Shanghai"))
    except ZoneInfoNotFoundError as error:
        raise ValueError(f"Unknown timezone: {options['timezone']}") from error
    start_time = options.get("window_start") or ("09:00" if haikou else "00:00")
    end_time = options.get("window_end") or ("09:05" if haikou else "24:00")
    start, end = window(start_time, end_time)
    seed = int(options.get("seed", 20250308))
    max_distance = float(options.get("max_distance_m", 1000))
    if not isfinite(max_distance) or max_distance <= 0:
        raise ValueError("max_distance_m must be positive")
    invalid = options.get("invalid_rows", "reject")
    unmatched = options.get("unmatched") or invalid
    if invalid not in ("reject", "filter") or unmatched not in ("reject", "filter", "snap"):
        raise ValueError("Choose reject/filter for invalid rows and reject/filter/snap for unmatched points")

    stats = Counter(raw_rows=0, invalid_rows=0, duplicate_rows=0, outside_window=0, outside_date=0,
                    unmatched_rows=0, snapped_rows=0)
    errors, warnings = [], []
    records = {}
    platform_map = {}
    dates = set()
    mapping = options.get("mapping", {})
    for idx, path in enumerate(sources):
        date_filter = None
        if haikou:
            match = re.search(r"order_(\d{8})", path.name)
            if not match:
                raise ValueError(f"{path.name}: expected a Haikou file named order_YYYYMMDD")
            date_filter = calendar_date.fromisoformat(match[1]).isoformat()
            platform_map[path.name] = f"P{len(platform_map) + 1}"
        for line, raw in _source_rows(path, kind, mapping):
            stats["raw_rows"] += 1
            try:
                if raw is None:
                    raise ValueError("unexpected column count")
                arrival, date = _arrival(raw["start_epoch_s" if haikou else "arrival_time"], timezone)
                if date_filter and date != date_filter:
                    stats["outside_date"] += 1
                    continue
                if not start <= arrival < end:
                    stats["outside_window"] += 1
                    continue
                raw_id = str(raw["order_id"] if raw["order_id"] is not None else "").strip()
                if haikou:
                    source_platform = path.name
                    attrs = _haikou_fields(raw)
                    attrs["source_order_id"] = raw_id
                    if not raw_id:
                        raw_id = f"anon-{path.name}-{line}"
                        stats["anonymous_rows"] += 1
                    if attrs["end_epoch_s"] < attrs["start_epoch_s"]:
                        stats["reversed_timestamps"] += 1
                else:
                    source_platform = str(raw["platform_id"] if raw["platform_id"] is not None else "").strip()
                    if not source_platform:
                        raise ValueError("platform_id is required")
                    if not raw_id:
                        raise ValueError("order_id is required")
                    point = _point(raw["longitude"], raw["latitude"])
                    attrs = _parcel_fields(raw)
                    attrs.update(longitude=point.longitude_deg, latitude=point.latitude_deg)
                if date:
                    dates.add(date)
                platform_id = platform_map.setdefault(source_platform, f"P{len(platform_map) + 1}")
                key = (platform_id, raw_id)
                if key in records:
                    stats["duplicate_rows"] += 1
                    if records[key]["arrival_time_s"] <= arrival:
                        continue
                records[key] = {
                    "order_id": raw_id, "platform_id": platform_id, "source_platform": source_platform,
                    "arrival_time_s": arrival, "source_date": date,
                    "source": path.name, "source_table": idx, "source_row": line,
                    "source_values": json.dumps({k: "" if v is None else str(v) for k, v in raw.items()}),
                    **attrs,
                }
            except ValueError as error:
                message = f"{path.name}:{line}: {error}"
                if invalid == "reject":
                    raise ValueError(message) from error
                stats["invalid_rows"] += 1
                if len(errors) < 20:
                    errors.append(message)

    if not records:
        raise ValueError("No valid orders in this window. " + " ".join(errors[:2]))
    if not 2 <= len(platform_map) <= 16:
        raise ValueError("MPCS needs 2–16 distinct platforms in the selected window")
    rows = sorted(records.values(), key=lambda row: (row["arrival_time_s"], row["platform_id"], row["order_id"]))
    if haikou:
        _derive_haikou(rows, seed)
        warnings.append("Each source day represents one platform. Parcel type, fare and capacity are derived.")
        if crs == "GCJ-02":
            warnings.append("GCJ-02 is inferred from local map matching. The source has no CRS declaration.")
        if stats["reversed_timestamps"]:
            warnings.append("End timestamps before arrival are retained for audit. Deadlines follow scenario rules.")
    elif len(dates) > 1:
        warnings.append("The simulation aligns orders from different dates by local time of day.")
    if stats["duplicate_rows"]:
        warnings.append("Kept the earliest arrival for each platform and order ID.")
    points = [_point(row["longitude"], row["latitude"]) for row in rows]
    if crs == "GCJ-02":
        points = [_gcj02_to_wgs84(point) for point in points]
    valid = []
    with load_road_network_artifact(network_path, source_cache_size=1) as road:
        nodes = road.nearest_node_ids(points)
        for row, point, node in zip(rows, points, nodes, strict=True):
            location = road.location(node)
            distance = haversine_distance(point, location, 6371008.8)
            row["snapped"] = distance > max_distance
            row["before_snap"] = [point.longitude_deg, point.latitude_deg] if row["snapped"] else None
            if distance > max_distance:
                stats["unmatched_rows"] += 1
                message = (f"{row['source']}:{row['source_row']}: nearest road node is "
                           f"{distance:.1f} m away, beyond max_distance_m={max_distance:g}")
                if unmatched == "reject":
                    raise ValueError(message)
                if len(errors) < 20:
                    errors.append(message)
                if unmatched == "filter":
                    continue
                stats["snapped_rows"] += 1
                point = location
            row.update(longitude=point.longitude_deg, latitude=point.latitude_deg,
                       road_node_id=node, map_distance_m=round(distance, 3))
            valid.append(row)

    counts = {p: {"pickup": 0, "dropoff": 0} for p in platform_map.values()}
    for row in valid:
        counts[row["platform_id"]][row["parcel_type"]] += 1
    empty = [p for p, types in counts.items() if not sum(types.values())]
    if empty:
        raise ValueError(f"No usable orders for {', '.join(empty)}. Check the window, CRS and network coverage. "
                         + " ".join(errors[:2]))
    stats["valid_rows"] = len(valid)
    stats["filtered_rows"] = stats["raw_rows"] - len(valid) - stats["duplicate_rows"]
    metadata = {
        "format": kind, "schema": "mapped-parcel-v1", "seed": seed, "crs": crs,
        "network_path": str(network_path), "normalized_crs": "EPSG:4326",
        "platforms": len(platform_map), "platform_map": platform_map,
        "window_start": start_time, "window_end": end_time, "timezone": timezone.key,
        "max_distance_m": max_distance, "invalid_rows": invalid, "unmatched": unmatched,
    }
    if haikou:
        metadata["derivation"] = {
            "pickup_probability": 0.7, "pickup_fare": [10, 15], "dropoff_fare": 0,
            "capacity_units": [2, 10], "pickup_point": "origin", "dropoff_point": "destination",
        }
    output = directory.resolve() / "orders.parquet"
    table = pa.Table.from_pylist(valid)
    pq.write_table(table.replace_schema_metadata({b"maps": json.dumps(metadata).encode()}), output)
    coords = np.array([(row["longitude"], row["latitude"]) for row in valid])
    return {
        **metadata, "path": str(output), "stats": dict(stats), "counts": counts, "errors": errors,
        **{k: stats[k] for k in ("raw_rows", "valid_rows", "duplicate_rows", "filtered_rows", "unmatched_rows")},
        "fields": list(HAIKOU_FIELDS if haikou else ORDER_FIELDS), "mapping": mapping,
        "dates": sorted(dates), "splits": ["test"], "bounds": bounds(coords),
        "coverage": 1 - stats["unmatched_rows"] / len(rows),
        "preview": [{k: v for k, v in row.items() if k not in ("source_values", "before_snap")} for row in valid[:6]],
        "spatial_preview": coords[preview_indices(len(valid), 400)].tolist(),
        "warnings": warnings,
    }
