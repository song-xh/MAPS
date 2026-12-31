"""Preview one reviewed adaptation change against the actual window, sample and fleet."""

import json
from collections import Counter
from pathlib import Path
from typing import Literal

import numpy as np
import pyarrow.parquet as pq
from pydantic import BaseModel, ConfigDict, Field

from . import allocation, assets
from .daily_import import preview_daily
from .external import prepare_external, window
from .spec import ExperimentSpec, ScenarioConfig
from .storage import database


def suggested_window(dataset, day):
    """Choose a busy five-minute interval with observed orders on both sides of a tighter limit."""
    if dataset.get("schema") != "mapped-parcel-v2" or day not in dataset["sources"]:
        raise ValueError("Choose a reviewed daily dataset and one of its source days.")
    path = Path(dataset["path"]) / (day + ".parquet")
    table = pq.read_table(path, columns=["arrival_time_s", "map_distance_m"])
    bins = table["arrival_time_s"].to_numpy() // 300
    distances = table["map_distance_m"].to_numpy()
    counts = np.bincount(bins)
    order = np.argsort(-counts, kind="stable")
    choice = order[0]
    limit = dataset["max_distance_m"] / 2
    for block in order:
        if counts[block] < 2:
            break
        values = np.sort(distances[bins == block])
        if values[0] == values[-1]:
            continue
        choice = block
        median = values[len(values) // 2]
        limit = float(median if 0 < median < values[-1] else (values[0] + values[-1]) / 2)
        break

    def clock(block):
        return f"{block // 12:02}:{block % 12 * 5:02}"

    return {"window_start": clock(choice), "window_end": clock(choice + 1), "max_distance_m": limit}


class AdaptationChange(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    factor: Literal["max_distance_m", "pickup_probability"]
    value: float
    day: str
    window_start: str
    window_end: str
    seed: int = Field(default=11, ge=0)
    partition_seed: int = Field(default=42, ge=0)
    pickups_per_platform: int = Field(default=20, ge=0)
    dropoffs_per_platform: int = Field(default=5, ge=0)

    def scenario(self, dataset):
        return ScenarioConfig(
            dataset=dataset["id"], network=dataset["network"], platforms=2, allocation="weighted",
            sources={"P1": self.day, "P2": self.day}, partition_seed=self.partition_seed,
            window_start=self.window_start, window_end=self.window_end,
            pickups_per_platform=self.pickups_per_platform, dropoffs_per_platform=self.dropoffs_per_platform,
            vehicles_per_platform=5, vehicle_capacity=30, step_size_s=20, deadline_s=720, service_radius_km=4,
        )


def _condition(dataset, change):
    scenario = change.scenario(dataset)
    info = {k: dataset[k] for k in ("id", "name", "version")}
    if change.day not in dataset["sources"]:
        return {**info, "retained": 0, "sampled": 0, "platforms": {}, "fleet": None}, [], []
    settings = allocation.plan(dataset, scenario)
    supply = allocation.counts(settings)
    file = Path(dataset["path"]) / (change.day + ".parquet")
    columns = [
        "source", "source_row", "source_order_id", "parcel_type", "fare_amount", "capacity_units",
        "road_node_id", "map_distance_m", "longitude", "latitude", "order_id",
    ]
    if dataset.get("source_tables"):
        columns.append("source_table")
    table = pq.read_table(file, columns=columns)
    retained = []
    for _, platform, _, _, indices in allocation._windows(settings):
        for row in table.take(indices).to_pylist():
            row["platform"] = platform
            row["parcel_id"] = f"{platform}:{row.pop('order_id')}"
            retained.append(row)
    sampled = []
    fleet = None
    if not supply["errors"]:
        _, prepared = prepare_external({
            **settings, "seed": change.seed, "network_path": dataset["network_path"],
            "sample_counts": supply["sampled"], "speed_km_per_s": scenario.speed_kmh / 3600,
        })
        try:
            sampled_ids = {entry.canonical_order_id for entry in prepared.task_partition.manifest.entries}
            sampled = [row for row in retained if row["parcel_id"] in sampled_ids]
            fleet = {v.vehicle_id: v.current_road_node_id for group in prepared.initial_vehicles.values()
                     for v in group}
        finally:
            prepared.road_network.close()
    platforms = {
        p: {"retained": sum(counts.values()), "sampled": sum(supply["sampled"][p].values()) if fleet else 0}
        for p, counts in supply["available"].items()
    }
    return {
        **info, "platforms": platforms, "fleet": fleet, "retained": len(retained), "sampled": len(sampled),
        "retained_pickups": sum(row["parcel_type"] == "pickup" for row in retained),
        "sampled_pickups": sum(row["parcel_type"] == "pickup" for row in sampled),
    }, retained, sampled


def _compare(before, after, by_table):
    def index(rows):
        return {(r["source_table" if by_table else "source"], r["source_row"]): r for r in rows}

    left, right = index(before), index(after)
    if len(left) != len(before) or len(right) != len(after):
        return None
    changes = Counter()
    common = left.keys() & right.keys()
    changed = 0
    examples = []
    for key in sorted(common):
        fields = [name for name in ("parcel_type", "fare_amount", "capacity_units", "platform",
                                    "road_node_id", "map_distance_m", "longitude", "latitude")
                  if left[key][name] != right[key][name]]
        if fields:
            changes.update(fields)
            changed += 1
            if len(examples) < 6:
                examples.append({"before": left[key], "after": right[key], "fields": fields})
    for a, b, side in ((left, right, "before"), (right, left, "after")):
        examples.extend({side: a[key]} for key in sorted(a.keys() - b.keys())[:6])
    return {
        "common": len(common), "before_only": len(left) - len(common), "after_only": len(right) - len(common),
        "changed": changed, "attributes": changes, "examples": examples,
    }


def _design(dataset, change):
    return ExperimentSpec(
        name=f"{dataset['name']} v{dataset['version']} · {change.factor} · {change.day}",
        scenario=change.scenario(dataset), algorithms=["greedy", "mra"], seeds=[change.seed],
        parameters={"greedy": {"cross_mechanism": "pool-random"}},
    ).model_dump()


def compare_adaptation(root, key, change: AdaptationChange, progress=lambda *_: None):
    baseline = assets.get_asset(root, "datasets", key)
    if baseline.get("schema") != "mapped-parcel-v2" or change.day not in baseline["sources"]:
        raise ValueError("Choose a reviewed daily dataset and one of its source days.")
    change.scenario(baseline)
    start, end = window(change.window_start, change.window_end)
    previous = (baseline["max_distance_m"] if change.factor == "max_distance_m"
                else baseline["derivation"].get("pickup_probability"))
    if (previous is None or previous == change.value
            or (change.factor == "pickup_probability" and not baseline["generated"]["parcel_type"])):
        raise ValueError("Choose a different value for an active preparation rule.")
    options = baseline["options"]
    paths = [Path(p) for p in options["paths"]]
    # Reuse the importer's saved identity before accepting row numbers as shared across versions.
    with database(root) as db:
        original = db.execute("SELECT reuse_key FROM assets WHERE id=?", (key,)).fetchone()[0]
    if not all(p.is_file() for p in paths) or assets._import_key(options, paths) != original:
        raise ValueError("The reviewed source files are missing or changed. Import the current files first.")
    variant = preview_daily(root, {
        **options, change.factor: change.value,
        "adaptation_change": {"dataset": key, "version": baseline["version"], "factor": change.factor,
                              "before": previous, "after": change.value},
    }, progress)
    try:
        progress("Comparing samples", 0, 2, change.day)
        before, retained, sampled = _condition(baseline, change)
        progress("Comparing samples", 1, 2, change.day)
        after, kept, selected = _condition(variant, change)
        path = Path(variant["path"]).parent / "profile.json"
        minutes = json.loads(path.read_text(encoding="utf-8"))["candidate_minutes"][change.day]
        candidates = sum(count for minute, count in minutes.items() if start <= int(minute) * 60 < end)
        tables = variant["source_tables"]
        by_table = bool(baseline.get("source_tables"))
        unique = (baseline["source_tables"] == tables if by_table
                  else len({(f["file"], f["sheet"]) for f in tables}) == len(tables))
        ready = before["fleet"] is not None and after["fleet"] is not None
        return {
            **{k: variant[k] for k in ("id", "registered", "reused") if k in variant},
            "input": change.model_dump(), "import_seed": baseline["seed"], "previous": previous,
            "candidates": candidates, "before": before, "after": after,
            "retained": _compare(retained, kept, by_table) if unique else None,
            "sampled": _compare(sampled, selected, by_table) if unique and ready else None,
            "fleet_changed": before["fleet"] != after["fleet"] if ready else None,
            "experiments": [_design(dataset, change) for dataset in (baseline, variant)] if ready else [],
        }
    except Exception:
        if not variant.get("reused"):
            assets.discard_preview(root, variant["id"])
        raise
