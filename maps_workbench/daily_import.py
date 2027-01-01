"""Prepare local day partitions for experiments with independent platform allocation."""

import csv
import json
import random
import shutil
from collections import Counter, defaultdict
from contextlib import ExitStack
from math import isfinite
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

from mpcs.core.RoadArtifact import load_road_network_artifact
from mpcs.utils.Economics import haversine_distance

from . import assets
from .imports import _parcel_fields
from .order_review import (
    AcceptedProfile,
    identity,
    identity_rules,
)
from .order_review import (
    location as order_location,
)
from .order_sources import OrderSource
from .roads import bounds, preview_indices
from .storage import database

ATTRIBUTES = ("parcel_type", "fare_amount", "capacity_units")


class Adaptation:
    def __init__(self, options, source):
        self.modes = {
            key: options.get("adaptation", {}).get(key, "fill") for key in ATTRIBUTES
        }
        for key, mode in self.modes.items():
            if mode not in ("source", "fill", "generate"):
                raise ValueError(f"Unknown adaptation for {key}")
            if mode == "source" and any(
                not g["mapping"].get(key) for g in source.groups
            ):
                raise ValueError(f"Map {key} or choose a generation rule.")
        options = dict(options)
        disabled = {
            "parcel_type": ("pickup_probability",),
            "fare_amount": ("pickup_fare", "dropoff_fare"),
            "capacity_units": ("capacity_units",),
        }
        for key, names in disabled.items():
            if self.modes[key] == "source":
                for name in names:
                    options.pop(name, None)
        self.labels = {}
        overrides = {g["id"]: g for g in options.get("groups", [])}
        for group in source.groups:
            if self.modes["parcel_type"] == "generate" or not group["mapping"].get(
                "parcel_type"
            ):
                continue
            settings = {**options, **overrides.get(group["id"], {})}
            labels = {
                str(settings.get(kind + "_value", kind)).strip().lower(): kind
                for kind in ("pickup", "dropoff")
            }
            if "" in labels or len(labels) != 2:
                raise ValueError(
                    f"{group['id']}: use distinct pickup and dropoff labels."
                )
            self.labels[group["id"]] = labels
        self.probability = float(options.get("pickup_probability", 0.7))
        self.fares = [
            round(float(v) * 100) for v in options.get("pickup_fare", [10, 15])
        ]
        self.dropoff = float(options.get("dropoff_fare", 0))
        self.units = options.get("capacity_units", [2, 10])
        if not 0 <= self.probability <= 1:
            raise ValueError("Pickup probability must be between 0 and 1.")
        if (
            len(self.fares) != 2
            or not 0 <= self.fares[0] <= self.fares[1]
            or self.dropoff < 0
        ):
            raise ValueError("Fares must be nonnegative with minimum ≤ maximum.")
        if (
            len(self.units) != 2
            or not all(isinstance(v, int) for v in self.units)
            or not 1 <= self.units[0] <= self.units[1]
        ):
            raise ValueError(
                "Use positive whole capacity units with minimum ≤ maximum."
            )
        self.rng = random.Random(int(options.get("seed", 42)))

    def apply(self, raw, group):
        generated = [
            k
            for k, mode in self.modes.items()
            if mode == "generate" or (mode == "fill" and not raw.get(k))
        ]
        if "parcel_type" in generated:
            kind = "pickup" if self.rng.random() < self.probability else "dropoff"
        else:
            kind = self.labels[group].get(raw.get("parcel_type", "").lower())
            if not kind:
                raise ValueError(
                    "Unknown or missing parcel type. Check the label mapping."
                )
        raw["parcel_type"] = kind
        if "fare_amount" in generated:
            raw["fare_amount"] = (
                self.rng.randint(*self.fares) / 100
                if kind == "pickup"
                else self.dropoff
            )
        if "capacity_units" in generated:
            raw["capacity_units"] = self.rng.randint(*self.units)
        return _parcel_fields(raw), generated


def _partition(source, folder, progress, days, invalid, minutes):
    # A source file can span many dates, and multiple files can contribute to one day.
    with ExitStack() as stack:
        writers = {}
        for idx, line, row in source.rows(progress):
            try:
                second, day = source.arrival(row)
            except ValueError as error:
                invalid(idx, line, error)
                continue
            if day not in writers:
                handle = stack.enter_context(
                    (folder / day).open("w", newline="", encoding="utf-8")
                )
                writers[day] = csv.writer(handle)
            writers[day].writerow((second, idx, line, *row))
            days[day]["raw_rows"] += 1
            minutes[day][second // 60] += 1


def _unique_orders(path, source, stats, invalid, rules, missing):
    orders = {}
    with path.open(encoding="utf-8", newline="") as handle:
        for second, idx, line, *row in csv.reader(handle):
            raw = source.raw(row)
            missing.update(k for k, v in raw.items() if not v)
            idx, line, second = int(idx), int(line), int(second)
            owner = raw.get("platform_id", "")
            if raw.get("end_time"):
                try:
                    end, date = source.end_time(row)
                    if (date or path.name, end) < (path.name, second):
                        stats["reversed_timestamps"] += 1
                except ValueError:
                    stats["invalid_end_times"] += 1
            group = source.group_id(idx)
            rule = rules[group]
            if not raw.get("order_id"):
                stats["anonymous_rows"] += 1
            key = owner, identity(rule, raw, group, row, idx, line)
            if key in orders:
                stats["duplicate_rows"] += 1
                if orders[key][0] <= second:
                    continue
            identifier = raw.get("order_id") if rule["method"] == "order_id" else None
            identifier = identifier or f"row-{idx + 1}-{line}"
            if len(rules) > 1:
                identifier = f"{group}:{identifier}"
            orders[key] = (second, idx, line, owner, identifier, raw)

    def generation_order(item):
        # Seeded parcel attributes follow the reviewed business key for simultaneous arrivals.
        second, idx, line, owner, _, raw = item
        group = source.group_id(idx)
        if rules[group]["method"] == "order_id":
            return second, 0, owner, raw.get("order_id") or f"anon-{idx + 1}-{line}", group
        return second, 1, idx, line

    return sorted(orders.values(), key=generation_order)


def _prepare(options, source, output, network, progress):
    identity_by_group = identity_rules(options, source.groups)
    missing = Counter()
    profile = AcceptedProfile()
    destinations = "destination_lon" in source.indices
    adaptation = Adaptation(options, source)
    crs = options.get(
        "crs", "GCJ-02" if options.get("format") == "haikou" else "EPSG:4326"
    )
    radius = float(options.get("max_distance_m", 1000))
    if not isfinite(radius) or radius <= 0:
        raise ValueError("Choose a positive snap distance.")
    invalid_rows = options.get("invalid_rows", "filter")
    unmatched = options.get("unmatched", "filter")
    if invalid_rows not in ("filter", "reject") or unmatched not in (
        "filter",
        "reject",
        "snap",
    ):
        raise ValueError("Choose how to handle invalid rows and unmatched points.")
    stats = Counter(
        raw_rows=0,
        invalid_rows=0,
        duplicate_rows=0,
        unmatched_rows=0,
        snapped_rows=0,
        outside_window=0,
        outside_date=0,
        valid_rows=0,
        pickup=0,
        dropoff=0,
    )
    generated = Counter(dict.fromkeys(ATTRIBUTES, 0))
    days = defaultdict(lambda: Counter(raw_rows=0, valid_rows=0, pickup=0, dropoff=0))
    minutes = defaultdict(Counter)
    errors, warnings, samples, points, extents = [], [], [], [], []

    def invalid(idx, line, reason):
        message = f"{source.name(idx)}:{line}: {reason}"
        if invalid_rows == "reject":
            raise ValueError(message)
        stats["invalid_rows"] += 1
        if len(errors) < 20:
            errors.append(message)

    rules = {
        "adaptation": adaptation.modes,
        "pickup_probability": adaptation.probability,
        "pickup_fare": [v / 100 for v in adaptation.fares],
        "dropoff_fare": adaptation.dropoff,
        "capacity_units": adaptation.units,
        "pickup_point": "origin",
        "dropoff_point": "destination" if destinations else "origin",
    }
    if adaptation.modes["parcel_type"] != "generate":
        rules["labels"] = adaptation.labels
    if adaptation.modes["parcel_type"] == "source":
        del rules["pickup_probability"]
    if adaptation.modes["fare_amount"] == "source":
        del rules["pickup_fare"], rules["dropoff_fare"]
    if adaptation.modes["capacity_units"] == "source":
        del rules["capacity_units"]
    if any(rule["method"] == "order_id" for rule in identity_by_group.values()):
        rules["order_id_generation_order"] = ["arrival_time_s", "source_platform", "order_id"]
    zones = sorted({g["timezone"] for g in source.groups})
    metadata = {
        "deduplication": identity_by_group,
        "schema": "mapped-parcel-v2",
        "format": options.get("format", "auto"),
        "seed": int(options.get("seed", 42)),
        "crs": crs,
        "normalized_crs": "EPSG:4326",
        "network_path": network["path"],
        "network": network["id"],
        "timezone": zones[0] if len(zones) == 1 else source.zone.key,
        "source_timezones": zones,
        "formats": sorted(
            {f["format"] for g in source.groups for f in g["files"] if f["selected"]}
        ),
        "window_start": "00:00",
        "window_end": "24:00",
        "derivation": rules,
        "max_distance_m": radius,
        "invalid_rows": invalid_rows,
        "unmatched": unmatched,
    }
    counts = defaultdict(lambda: Counter(pickup=0, dropoff=0))
    first_day = {}
    with (
        TemporaryDirectory(dir=output.parent) as tmp,
        load_road_network_artifact(Path(network["path"]), source_cache_size=1) as road,
    ):
        folder = Path(tmp)
        _partition(source, folder, progress, days, invalid, minutes)
        stats["raw_rows"] = (
            sum(d["raw_rows"] for d in days.values()) + stats["invalid_rows"]
        )
        for index, (date, day) in enumerate(sorted(days.items())):
            progress("Matching days", index, len(days), date)
            rows, coords, nodes = [], [], []
            for second, idx, line, owner, identifier, raw in _unique_orders(
                folder / date, source, stats, invalid, identity_by_group, missing
            ):
                try:
                    # Keep the reviewed values before generation overwrites mapped fields.
                    original = json.dumps(raw, ensure_ascii=False, separators=(",", ":"))
                    fields, derived = adaptation.apply(raw, source.group_id(idx))
                    point, node = order_location(raw, fields["parcel_type"], road, crs)
                except ValueError as exc:
                    invalid(idx, line, exc)
                    continue
                stats["before_" + fields["parcel_type"]] += 1
                rows.append(
                    dict(
                        order_id=f"{owner}:{identifier}" if owner else identifier,
                        source_order_id=raw.get("order_id", ""),
                        source_platform=owner,
                        source_date=date,
                        arrival_time_s=second,
                        end_time=raw.get("end_time", ""),
                        source=source.name(idx),
                        source_table=idx,
                        source_row=line,
                        source_group=source.group_id(idx),
                        source_values=original,
                        generated=derived,
                        **fields,
                    )
                )
                coords.append(point)
                nodes.append(node)
            valid = []
            pending = [p for p, node in zip(coords, nodes, strict=True) if node is None]
            nearest = iter(road.nearest_node_ids(pending)) if pending else iter(())
            for row, point, node in zip(rows, coords, nodes, strict=True):
                if node is None:
                    node = next(nearest)
                location = road.location(node)
                distance = haversine_distance(point, location, 6371008.8)
                row["snapped"] = distance > radius
                row["before_snap"] = [point.longitude_deg, point.latitude_deg] if row["snapped"] else None
                if distance > radius:
                    stats["unmatched_rows"] += 1
                    message = f"{row['source']}:{row['source_row']}: nearest node {distance:.1f} m away"
                    if unmatched == "reject":
                        raise ValueError(message)
                    if len(errors) < 20:
                        errors.append(message)
                    if unmatched == "filter":
                        continue
                    stats["snapped_rows"] += 1
                    point = location
                row.update(
                    longitude=point.longitude_deg,
                    latitude=point.latitude_deg,
                    road_node_id=node,
                    map_distance_m=round(distance, 3),
                )
                kind = row["parcel_type"]
                generated.update(row["generated"])
                counts[row["source_platform"]][kind] += 1
                first_day.setdefault(row["source_platform"], date)
                day[kind] += 1
                stats[kind] += 1
                valid.append(row)
            day["valid_rows"] = len(valid)
            stats["valid_rows"] += len(valid)
            if valid:
                profile.add_day(valid)
                table = pa.Table.from_pylist(valid)
                pq.write_table(
                    table.replace_schema_metadata(
                        {b"maps": json.dumps(metadata).encode()}
                    ),
                    output / f"{date}.parquet",
                )
                samples.extend({k: v for k, v in row.items() if k not in ("source_values", "before_snap")}
                               for row in valid[: 6 - len(samples)])
                xy = np.array([(r["longitude"], r["latitude"]) for r in valid])
                extents.extend([xy.min(axis=0), xy.max(axis=0)])
                points.extend(xy[preview_indices(len(valid), 400)].tolist())
    if not stats["valid_rows"]:
        raise ValueError(
            "No usable orders. Check fields, coordinates and network. "
            + " ".join(errors[:2])
        )
    stats["filtered_rows"] = (
        stats["raw_rows"] - stats["valid_rows"] - stats["duplicate_rows"]
    )
    if stats["reversed_timestamps"] or stats["invalid_end_times"]:
        warnings.append(
            "The arrival column sets the local day. Inconsistent end times are retained for audit."
        )
    if len(zones) > 1:
        warnings.append(
            "Days and times use each group's local clock. The simulation compares local hours across groups."
        )
    if crs == "GCJ-02" and metadata["format"] == "haikou":
        warnings.append(
            "GCJ-02 is inferred from local map matching. The source has no declared CRS."
        )
    if stats["duplicate_rows"]:
        warnings.append(
            "Kept the earliest arrival for each reviewed key within its layout, source platform and day."
        )
    sources = sorted(k for k, v in days.items() if v["valid_rows"])
    owners = {k: f"P{i + 1}" for i, k in enumerate(sorted(set(counts) - {""}))}
    stats["unowned_rows"] = sum(counts.get("", {}).values())
    if owners and stats["unowned_rows"]:
        warnings.append(
            f"{stats['unowned_rows']:,} orders have no platform. Split daily orders to include all sources."
        )
    platforms = min(16, max(2, len(owners)))
    defaults = (
        {platform: first_day[name] for name, platform in owners.items()}
        if 2 <= len(owners) <= 16 and not stats["unowned_rows"]
        else {f"P{i + 1}": sources[i % len(sources)] for i in range(platforms)}
    )
    summary = profile.summary(stats["valid_rows"], generated)
    summary.update(missing=dict(missing), groups=source.groups)
    (output.parent / "profile.json").write_text(
        json.dumps(
            {
                **summary,
                "days": days,
                "candidate_minutes": minutes,
                "stats": stats,
                "deduplication": identity_by_group,
                "generated": generated,
                "derivation": rules,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    return {
        **metadata,
        "profile": {k: v for k, v in summary.items() if k != "groups"},
        "source_tables": [
            {"file": table.path.name, "sheet": table.sheet}
            for table in source.tables
        ],
        "groups": [
            {
                k: g[k]
                for k in ("id", "columns", "mapping", "header", "timezone")
                if k in g
            }
            for g in source.groups
        ],
        "path": str(output),
        "options": options,
        "fields": source.columns,
        "mapping": source.mapping,
        "platforms": platforms,
        "platform_map": owners,
        "sources": sources,
        "default_sources": {"test": defaults},
        "splits": ["test"],
        "counts": {p: dict(counts[name]) for name, p in owners.items()},
        "days": [{"date": date, **v} for date, v in sorted(days.items())],
        "stats": dict(stats),
        "generated": dict(generated),
        "bounds": bounds(np.array(extents)),
        "warnings": warnings,
        "errors": errors,
        "preview": samples,
        "spatial_preview": [points[i] for i in preview_indices(len(points), 400)],
        "coverage": 1
        - stats["unmatched_rows"] / (stats["before_pickup"] + stats["before_dropoff"]),
        **{k: options.get(k, "") for k in ("source", "description", "url")},
    }


def preview_daily(root, options, progress=lambda *_: None):
    source = OrderSource(options)
    progress("Preparing network", 0, 1, "")
    network = assets.network_detail(root, options["network"])
    name = options.get("name", "").strip() or source.paths[0].stem
    options = {
        **options,
        "paths": [str(p) for p in source.paths],
    }
    reuse = assets._import_key(options, source.paths)
    with database(root) as db:
        existing = db.execute(
            """SELECT data,registered FROM assets WHERE kind='datasets' AND reuse_key=? AND name=?
               ORDER BY version DESC LIMIT 1""",
            (reuse, name),
        ).fetchone()
    if existing:
        data = json.loads(existing["data"])
        keyed = any(rule["method"] == "order_id" for rule in data.get("deduplication", {}).values())
        if not keyed or not any(data["generated"].values()) or "order_id_generation_order" in data["derivation"]:
            return {**data, "reused": True, "registered": bool(existing["registered"])}
    key = uuid4().hex
    directory = root / "assets" / key
    output = directory / "days"
    output.mkdir(parents=True)
    try:
        report = _prepare(options, source, output, network, progress)
        from .allocation import suggest

        report["suggestion"] = suggest(
            {**report, "id": key, "available": True, "builtin": False}
        )
        progress("Saving quality report", 1, 1, "")
        return assets.register(
            root, "datasets", name, report, key=key, preview=True, reuse_key=reuse
        )
    except Exception:
        shutil.rmtree(directory)
        raise
