"""Assign whole source days once, then slice their ordered arrivals for each experiment."""

import random
from collections import defaultdict
from dataclasses import replace
from functools import lru_cache
from math import isclose
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

from . import assets
from .external import window
from .spec import ScenarioConfig


def plan(dataset, scenario, *, training=False):
    if scenario.network != dataset["network"] or not dataset["available"]:
        raise ValueError("Choose an available dataset and its matching network.")
    # Imported snapshots store days and local times. The training pair assigns
    # their roles without changing the registered, test-only dataset metadata.
    imported_train = training and not dataset["builtin"] and scenario.split == "train"
    if not imported_train and scenario.split not in dataset["splits"]:
        raise ValueError(f"Unsupported split. Choose {', '.join(dataset['splits'])}")
    if scenario.dataset == "synthetic":
        return scenario.model_dump()
    if not dataset["builtin"] and (scenario.window_start < dataset["window_start"]
                                   or scenario.window_end > dataset["window_end"]):
        raise ValueError(f"Choose arrivals within {dataset['window_start']}–{dataset['window_end']}.")
    owners = {platform: name for name, platform in dataset.get("platform_map", {}).items()}
    legacy = dataset.get("schema") == "mapped-parcel-v1"
    platforms = {f"P{i + 1}" for i in range(scenario.platforms)}
    role = "test" if imported_train else scenario.split
    defaults = owners if legacy else dataset["default_sources"][role]
    sources = scenario.sources or defaults
    available = owners.values() if legacy else dataset["sources"]
    if set(sources) != platforms or not set(sources.values()) <= set(available):
        raise ValueError("Select one available source for each platform.")
    if not scenario.weights.keys() <= platforms:
        raise ValueError("Supply shares only for the selected platforms.")
    allocation = scenario.allocation
    if dataset["builtin"]:
        if (not allocation and not scenario.weights and scenario.platforms == dataset["platforms"]
                and len(set(sources.values())) == scenario.platforms):
            return dict(scenario.model_dump(), sources=sources)
        allocation = allocation or "weighted"
    elif not legacy:
        allocation = allocation or default_ownership(dataset)
        if allocation == "original" and dataset["stats"].get("unowned_rows"):
            raise ValueError("Some orders have no source platform. Choose a weighted split.")
    if allocation != "weighted" and (set(owners) != platforms or scenario.weights or legacy and sources != owners):
        raise ValueError("Choose weighted allocation to change original order ownership.")
    return dict(scenario.model_dump(), sources=sources, dataset_path=dataset["path"],
                allocation=allocation, dataset_schema=dataset.get("schema", "parcel-v2"),
                platform_sources=dataset.get("platform_map", {}))


def _groups(settings):
    groups = defaultdict(list)
    for i in range(settings["platforms"]):
        platform = f"P{i + 1}"
        groups[settings["sources"][platform]].append(platform)
    weights = settings["weights"]
    for source, platforms in groups.items():
        if any(p in weights for p in platforms):
            if not all(p in weights for p in platforms) or not isclose(sum(weights[p] for p in platforms), 100):
                raise ValueError(f"Shares for {source} must total 100%.")
            shares = tuple(weights[p] for p in platforms)
        else:
            shares = (1,) * len(platforms)
        yield source, tuple(platforms), shares


def _sizes(total, shares):
    quotas = np.array(shares) * total / sum(shares)
    sizes = np.floor(quotas).astype(int)
    remainder = total - sizes.sum()
    sizes[np.argsort(sizes - quotas, kind="stable")[:remainder]] += 1
    return sizes


def _local_time(epoch):
    # Chengdu and Shanghai parcel-v2 timestamps are Unix seconds in Beijing time.
    return (epoch + 8 * 3600) % 86400


def unique_order_rows(table: pa.Table) -> np.ndarray:
    """Keep the first source row of each MPCS parcel-v2 order, ignoring trip end time."""
    fields = table.drop_columns(["end_epoch_s"])
    indexed = fields.append_column("row", pa.array(np.arange(len(fields))))
    first = indexed.group_by(fields.column_names).aggregate([("row", "min")])
    return np.sort(first["row_min"].to_numpy())


@lru_cache(maxsize=32)
def _city_arrivals(path, modified, bounds, transform):
    """Match the preset's service grid and semantic order identity before counting."""
    from mpcs.core.TaskUtils import gcj02_columns_to_wgs84

    table = assets.read_parcel_day(path)
    table = table.take(unique_order_rows(table))
    arrivals = _local_time(table["start_epoch_s"].to_numpy())
    kinds = table["parcel_type"].to_numpy()
    west, south, east, north = bounds
    result = {}
    for tag, kind, place in [(0, "pickup", "origin"), (1, "dropoff", "destination")]:
        use = kinds == tag
        x = table[place + "_lon"].to_numpy()[use]
        y = table[place + "_lat"].to_numpy()[use]
        if transform:
            x, y = gcj02_columns_to_wgs84(x, y)
        inside = (west <= x) & (x <= east) & (south <= y) & (y <= north)
        result[kind] = np.sort(arrivals[use][inside])
    return result


@lru_cache(maxsize=3)
def _service_bounds(dataset, reference, modified):
    from mpcs.core.TaskUtils import read_canonical_orders
    from mpcs.data.Adapters import order_station_bounds
    from mpcs.experiments.Presets import dataset_preset

    config = dataset_preset(dataset, output_root=Path("output"))
    orders = read_canonical_orders(
        (reference,), replace(config.dataset, arrival_window_start_s=0, arrival_window_end_s=86400))
    points = tuple(point for order in orders for point in (order.pickup_location, order.dropoff_location))
    return order_station_bounds(config, points).service_bounds(config.stations.station_bounds_inset_ratio)


def _city_windows(settings, start, end):
    from mpcs.experiments.Presets import dataset_preset

    config = dataset_preset(settings["dataset"], output_root=Path("output"))
    folder = config.paths.dataset_root
    reference = folder / config.stations.reference_source_file
    bounds = _service_bounds(settings["dataset"], reference, reference.stat().st_mtime_ns)
    for platform, source in settings["sources"].items():
        path = folder / source
        day = _city_arrivals(path, path.stat().st_mtime_ns, bounds, config.dataset.source_crs == "GCJ-02")
        for kind, times in day.items():
            lower, upper = np.searchsorted(times, [start, end])
            yield path, platform, kind, len(times), times[lower:upper]


@lru_cache(maxsize=32)
def _day(path, owners, platforms, shares, seed, native_mtime):
    if native_mtime is not None:
        table = assets.read_parcel_day(path)
        unique = unique_order_rows(table)
        arrivals = _local_time(table["start_epoch_s"].to_numpy())
        kinds = table["parcel_type"].to_numpy()[unique]
    else:
        table = pq.read_table(path, columns=["source_platform", "parcel_type", "arrival_time_s"])
        arrivals = table["arrival_time_s"].to_numpy()
        kinds = table["parcel_type"].to_numpy()
    origins = table["source_platform"].to_numpy() if owners else None
    groups = {}
    for number, kind in enumerate(("pickup", "dropoff")):
        eligible = kinds == (number if native_mtime is not None else kind)
        if shares is None:
            partitions = [np.flatnonzero(eligible & (origins == name)) for name in owners]
        else:
            if owners:
                eligible &= origins == owners[0]
            indices = np.flatnonzero(eligible)
            if native_mtime is not None:
                indices = unique[indices]
            if len(platforms) > 1:
                np.random.default_rng([seed, number]).shuffle(indices)
            sizes = _sizes(len(indices), shares)
            partitions = np.split(indices, np.cumsum(sizes)[:-1])
        for platform, rows in zip(platforms, partitions, strict=True):
            rows = rows[np.argsort(arrivals[rows], kind="stable")]
            groups[platform, kind] = (arrivals[rows], rows)
    return groups


def _windows(settings):
    start, end = window(settings["window_start"], settings["window_end"])
    if not settings.get("dataset_path"):
        yield from _city_windows(settings, start, end)
        return
    original = {p: name for name, p in settings["platform_sources"].items()}
    for source, platforms, shares in _groups(settings):
        path = Path(settings["dataset_path"])
        native_mtime = None
        owners = ()
        if settings["dataset_schema"] == "parcel-v2":
            path = path / source
            native_mtime = path.stat().st_mtime_ns
        elif settings["dataset_schema"] == "mapped-parcel-v2":
            path = path / f"{source}.parquet"
            if settings["allocation"] == "original":
                owners = tuple(original[p] for p in platforms)
                shares = None
        else:
            owners = (source,)
        day = _day(path, owners, platforms, shares, settings["partition_seed"], native_mtime)
        for (platform, kind), (times, indices) in day.items():
            lower, upper = np.searchsorted(times, [start, end])
            yield path, platform, kind, len(times), indices[lower:upper]


def counts(settings):
    if settings["dataset"] == "synthetic":
        from maps_demo.engine import available_orders

        generated = available_orders(settings)
        return {"daily": generated, "available": generated, "sampled": generated, "errors": []}
    daily, available, sampled = defaultdict(dict), defaultdict(dict), defaultdict(dict)
    for _, platform, kind, total, rows in _windows(settings):
        daily[platform][kind] = total
        available[platform][kind] = len(rows)
        quota = settings[kind + "s_per_platform"]
        sampled[platform][kind] = len(rows) if quota == "all" else min(quota, len(rows))
    errors = [f"{p} has no tasks. Check the arrival window and pickup or dropoff limits."
              for p, counts in sampled.items() if not sum(counts.values())]
    return {"daily": daily, "available": available, "sampled": sampled, "errors": errors}


def allocated_orders(settings):
    """Read only sampled records into the MPCS order representation."""
    rng = random.Random(settings["seed"])
    selected = defaultdict(list)
    native = settings["dataset_schema"] == "parcel-v2"
    source = None
    for path, platform, kind, _, indices in _windows(settings):
        if source != path:
            source = path
            table = assets.read_parcel_day(path) if native else pq.read_table(path)
        count = settings["sample_counts"][platform][kind]
        if count < len(indices):
            indices = indices[rng.sample(range(len(indices)), count)]
        for index, row in zip(indices, table.take(indices).to_pylist(), strict=True):
            if native:
                row.update(source=path.name, source_row=int(index) + 1, source_order_id=row["order_id"],
                           order_id=f"{path.name}:{index + 1}:{row['order_id']}",
                           parcel_type=kind, arrival_time_s=_local_time(row["start_epoch_s"]))
            row["platform_id"] = platform
            selected[platform].append(row)
    return selected


def availability(root: Path, scenario: dict) -> dict:
    config = ScenarioConfig.model_validate(scenario)
    dataset = assets.get_asset(root, "datasets", config.dataset)
    return counts(plan(dataset, config))


def default_ownership(dataset):
    if 2 <= len(dataset["platform_map"]) <= 16 and not dataset["stats"].get("unowned_rows"):
        return "original"
    return "weighted"


def suggest(dataset: dict) -> dict:
    """Select the first hour meeting the sample caps, using the experiment's actual partition."""
    if dataset.get("schema") != "mapped-parcel-v2":
        raise ValueError("Select a day-partitioned order dataset.")
    sources = dataset["default_sources"]["test"]
    scenario = ScenarioConfig(
        dataset=dataset["id"], network=dataset["network"], sources=sources, platforms=len(sources),
        allocation=default_ownership(dataset), partition_seed=42, window_end="24:00",
        pickups_per_platform=20, dropoffs_per_platform=5, vehicles_per_platform=5, vehicle_capacity=30,
        step_size_s=20, deadline_s=720, service_radius_km=4,
    )
    settings = plan(dataset, scenario)
    best, best_count = None, 0
    for hour in range(24):
        interval = {"window_start": f"{hour:02}:00", "window_end": f"{hour + 1:02}:00"}
        supply = counts({**settings, **interval})
        if supply["errors"]:
            continue
        total = sum(sum(values.values()) for values in supply["sampled"].values())
        if total > best_count:
            best, best_count = interval, total
        if total == 25 * len(sources):
            break
    if best:
        scenario = scenario.model_copy(update=best)
        reason = (f"{best_count} orders across {len(sources)} platforms in the suggested hour. "
                  "Up to 20 pickups and 5 drop-offs per platform.")
    else:
        reason = ("No single hour supplies every platform. Review the full day and change dates or "
                  "allocation if any platform has no orders.")
    return {"scenario": scenario.model_dump(), "reason": reason}
