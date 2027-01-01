"""Follow one recorded parcel back to its selected source row and preparation rules."""

import json
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pyarrow.compute as pc
import pyarrow.parquet as pq
from fastapi import APIRouter

from . import assets, frame_index, import_jobs
from .coordinates import to_wgs84
from .daily_import import ATTRIBUTES
from .external import source_order_id
from .sensitivity import AdaptationChange, compare_adaptation, suggested_window
from .source_tables import read_tables
from .storage import home

router = APIRouter()


def _native(dataset, ref, parcel, timezone):
    """Default presets retain a manifest ID. Custom city splits also retain a row."""
    path = Path(dataset["path"]) / ref["file"]
    table = assets.read_parcel_day(path)
    matches = pc.indices_nonzero(pc.equal(table["order_id"], ref["order_id"]))
    rows = {}
    for index, row in zip(matches.to_pylist(), table.take(matches).to_pylist(), strict=True):
        if ref.get("row") and ref["row"] != index + 1:
            continue
        time = datetime.fromtimestamp(row["start_epoch_s"], ZoneInfo(timezone))
        kind = "pickup" if row["parcel_type"] == 0 else "dropoff"
        point = "origin" if kind == "pickup" else "destination"
        xy = to_wgs84(row[point + "_lon"], row[point + "_lat"], dataset["crs"])
        if (
            time.hour * 3600 + time.minute * 60 + time.second == parcel["arrival_s"]
            and kind == parcel["parcel_type"]
            and list(xy) == parcel["point"]
            and row["fare_amount"] == parcel["fare"]
            and row["capacity_units"] == parcel["capacity_units"]
        ):
            # The preset keeps the first row when only trip end times differ.
            key = tuple(v for k, v in row.items() if k != "end_epoch_s")
            rows.setdefault(key, (index + 1, time.date().isoformat(), row))
    if len(rows) != 1:
        return None
    (line, date, row), = rows.values()
    return {
        "source": {**ref, "group": "parcel-v2", "row": line, "date": date, "sheet": None},
        "mapping": {name: str(i) for i, name in enumerate(assets.PARCEL_COLUMNS, 1)},
        "header": False, "raw": row, "generated": [],
        "time": {"timezone": timezone, "time_format": "unix_s", "date_source": "arrival_time"},
        "derivation": {"labels": {"0": "pickup", "1": "dropoff"}},
    }


def _reviewed_values(dataset, options, ref, mapping):
    """Read the named row of a pre-group import only while its original file is available."""
    paths = [Path(p) for p in options["paths"] if Path(p).name == ref["file"]]
    if len(paths) != 1 or not paths[0].is_file():
        return None
    if paths[0].stat().st_mtime > datetime.fromisoformat(dataset["created_at"]).timestamp():
        return None
    try:
        table, = read_tables(paths, options)
        cells = next((values for line, values in table.rows() if line == ref["row"]), None)
        if cells:
            raw = {k: cells[table.columns.index(col)].strip() for k, col in mapping.items()}
            if raw.get("order_id", "") == ref["order_id"]:
                return raw
    except (OSError, ValueError):
        return None
    return None


def _imported(dataset, ref):
    fixed = dataset["schema"] == "mapped-parcel-v1"
    path = Path(dataset["path"])
    if not fixed:
        path /= ref["date"] + ".parquet"
    filters = [("source_row", "=", ref["row"]), ("source", "=", ref["file"])]
    if ref["table"] is not None:
        filters.append(("source_table", "=", ref["table"]))
    rows = pq.read_table(path, filters=filters).to_pylist()
    if len(rows) != 1:
        return None
    row = rows[0]
    options = dataset["options"]
    source = {**ref, "group": row.get("source_group"), "sheet": None}
    raw = json.loads(row["source_values"]) if "source_values" in row else None
    if fixed:
        # A recorded parcel key can include a generated ID for a blank input cell.
        source["order_id"] = raw["order_id"].strip() if raw is not None else source_order_id(row)
        group = {"header": dataset["format"] != "haikou", "timezone": dataset["timezone"]}
        generated = list(ATTRIBUTES) if dataset.get("derivation") else []
        mapping = {
            field: dataset["mapping"].get(field, field)
            for field in raw or dataset["fields"]
        }
        if not group["header"]:
            mapping = {field: str(i) for i, field in enumerate(dataset["fields"], 1)}
    elif source["group"] is None:
        group = {"header": options.get("header", False), "timezone": dataset["timezone"]}
        mapping = dataset["mapping"]
        generated = row["generated"]
        raw = _reviewed_values(dataset, options, ref, mapping)
    else:
        group = next(g for g in dataset["groups"] if g["id"] == source["group"])
        override = next((g for g in options.get("groups", []) if g["id"] == group["id"]), {})
        options = {**options, **override}
        mapping = group["mapping"]
        generated = row["generated"]
        if ref["table"] is not None:
            source.update(dataset["source_tables"][ref["table"]])
        elif raw is None:
            raw = _reviewed_values(dataset, options, ref, mapping)
    if fixed and raw is not None and "capacity_units" not in raw and not generated:
        generated = ["capacity_units"]
    date_source = options.get("date_source", "auto")
    if date_source == "auto":
        date_source = "date" if "date" in mapping else "arrival_time"
    rules = dataset.get("derivation", {}).copy()
    if "labels" in rules:
        rules["labels"] = rules["labels"].get(source["group"], {})
    return {
        "source": source, "raw": raw, "mapping": mapping, "header": group["header"],
        "raw_source": ("partition" if "source_values" in row else "source_file") if raw else None,
        "generated": generated, "derivation": rules, "snapped": row.get("snapped"),
        "before_snap": row.get("before_snap"),
        "time": {
            "timezone": group["timezone"], "time_format": options.get("time_format", "auto"),
            "date_source": date_source, "date_format": options.get("date_format", "auto"),
        },
    }


def order_lineage(root: Path, run_id: str, parcel_id: str) -> dict:
    meta, catalog = frame_index.read_catalog(root, run_id)
    ref = meta.get("order_sources", {}).get(parcel_id)
    if not ref or parcel_id not in catalog:
        return {"available": False, "reason": "This recording has no source reference for the order."}
    settings, parcel = meta["settings"], catalog[parcel_id]
    origin = parcel["origin"]
    result = {
        "available": True, "run_id": run_id, "parcel_id": parcel_id, "parcel": parcel,
        **{
            key: {"id": settings[key], "name": settings.get(key + "_name", settings[key]),
                  "version": settings.get(key + "_version")}
            for key in ("dataset", "network")
        },
        "allocation": {
            "platform": origin, "mode": settings.get("allocation") or "original",
            "sources": settings.get("sources"), "weights": settings.get("weights"),
            "partition_seed": settings["partition_seed"] if settings.get("allocation") == "weighted" else None,
            "sample_seed": str(meta["sample_seed"]), "run_seed": settings["seed"],
            "sample_counts": settings.get("sample_counts", {}).get(origin),
            "window": [settings["window_start"], settings["window_end"]],
        },
        "import_seed": settings.get("import_seed"),
        "match": {
            "crs": settings.get("order_crs", meta.get("source_crs")), "normalized_crs": "EPSG:4326",
            "node": parcel["road_node_id"], "point": parcel["point"],
            "distance_m": ref["distance_m"], "max_distance_m": settings.get("max_distance_m"),
        },
    }
    if settings["dataset"] == "synthetic":
        result["allocation"]["mode"] = "synthetic"
        result["match"].update(crs=None, normalized_crs=None, method="generated_node")
        return {
            **result, "source": {"group": settings["split"], "file": None, "sheet": None,
                                  "row": None, "date": None, "order_id": ref["order_id"]},
            "raw": {}, "mapping": {}, "generated": list(ATTRIBUTES),
            "time": {"time_format": "Simulation clock"},
            "derivation": {
                "pool": f"{settings['split']}:{origin}", "source": ref["file"],
                "pickups": settings["pickups_per_platform"], "dropoffs": settings["dropoffs_per_platform"],
                "fare_amount": parcel["fare"], "capacity_units": parcel["capacity_units"],
            },
        }
    try:
        dataset = assets.get_asset(root, "datasets", settings["dataset"])
        if dataset["builtin"]:
            evidence = _native(dataset, ref, parcel, settings.get("timezone", meta.get("source_timezone")))
        else:
            evidence = _imported(dataset, ref)
            result["match"]["unmatched"] = dataset["unmatched"]
    except (OSError, ValueError):
        return {**result, "available": False, "source": ref,
                "reason": "The referenced source partition is unavailable."}
    if evidence is None:
        return {**result, "available": False, "source": ref,
                "reason": "The recorded source row could not be uniquely identified."}
    result["match"]["snapped"] = evidence.pop("snapped", None)
    result["match"]["before_snap"] = evidence.pop("before_snap", None)
    return {**result, **evidence}


@router.get("/api/runs/{run_id}/lineage")
def lineage(run_id: str, parcel: str) -> dict:
    return order_lineage(home(), run_id, parcel)


@router.post("/api/imports/{key}/adaptation")
def adaptation(key: str, change: AdaptationChange, background: bool = False) -> dict:
    root = home()
    if background:
        return import_jobs.start(root, compare_adaptation, root, key, change)
    return compare_adaptation(root, key, change)


@router.get("/api/datasets/{key}/adaptation-window")
def adaptation_window(key: str, day: str) -> dict:
    return suggested_window(assets.get_asset(home(), "datasets", key), day)
