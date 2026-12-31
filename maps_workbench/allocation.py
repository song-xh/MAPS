"""Assign whole source days once, then slice their ordered arrivals for each experiment."""

import random
from collections import defaultdict
from functools import lru_cache
from math import isclose
from pathlib import Path

import numpy as np
import pyarrow.parquet as pq

from . import assets
from .external import window
from .spec import ScenarioConfig


def plan(dataset, scenario):
    if scenario.network != dataset["network"] or not dataset["available"]:
        raise ValueError("Choose an available dataset and its matching network.")
    if scenario.split not in dataset["splits"]:
        raise ValueError(f"Unsupported split. Choose {', '.join(dataset['splits'])}")
    if (scenario.window_start < dataset["window_start"] or scenario.window_end > dataset["window_end"]):
        raise ValueError(f"Choose arrivals within {dataset['window_start']}–{dataset['window_end']}.")
    owners = {platform: name for name, platform in dataset["platform_map"].items()}
    platforms = {f"P{i + 1}" for i in range(scenario.platforms)}
    sources = scenario.sources or owners
    if set(sources) != platforms or not set(sources.values()) <= set(owners.values()):
        raise ValueError("Select one available source for each platform.")
    if not scenario.weights.keys() <= platforms:
        raise ValueError("Supply shares only for the selected platforms.")
    if scenario.allocation != "weighted" and (sources != owners or scenario.weights):
        raise ValueError("Choose weighted allocation to change original order ownership.")
    return dict(scenario.model_dump(), sources=sources, dataset_path=dataset["path"])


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


@lru_cache(maxsize=32)
def _day(path, source, platforms, shares, seed):
    table = pq.read_table(path, columns=["source_platform", "parcel_type", "arrival_time_s"])
    eligible = table["source_platform"].to_numpy() == source
    arrivals = table["arrival_time_s"].to_numpy()
    kinds = table["parcel_type"].to_numpy()
    groups = {}
    for number, kind in enumerate(("pickup", "dropoff")):
        indices = np.flatnonzero(eligible & (kinds == kind))
        if len(platforms) > 1:
            np.random.default_rng([seed, number]).shuffle(indices)
        sizes = _sizes(len(indices), shares)
        for platform, rows in zip(platforms, np.split(indices, np.cumsum(sizes)[:-1])):
            rows = rows[np.argsort(arrivals[rows], kind="stable")]
            groups[platform, kind] = (arrivals[rows], rows)
    return groups


def _windows(settings):
    start, end = window(settings["window_start"], settings["window_end"])
    for source, platforms, shares in _groups(settings):
        path = settings["dataset_path"]
        day = _day(path, source, platforms, shares, settings["partition_seed"])
        for (platform, kind), (times, indices) in day.items():
            lower, upper = np.searchsorted(times, [start, end])
            yield path, platform, kind, len(times), indices[lower:upper]


def counts(settings):
    daily, available, sampled = defaultdict(dict), defaultdict(dict), defaultdict(dict)
    for _, platform, kind, total, rows in _windows(settings):
        daily[platform][kind] = total
        available[platform][kind] = len(rows)
        quota = settings[kind + "s_per_platform"]
        sampled[platform][kind] = len(rows) if quota == "all" else min(quota, len(rows))
    errors = [f"{p} has no tasks. Check the arrival window and pickup or dropoff limits."
              for p, counts in sampled.items() if not sum(counts.values())]
    return dict(daily=daily, available=available, sampled=sampled, errors=errors)


def allocated_orders(settings):
    """Read only sampled records into the MPCS order representation."""
    rng = random.Random(settings["seed"])
    selected = defaultdict(list)
    source = None
    for path, platform, kind, _, indices in _windows(settings):
        if source != path:
            source = path
            table = pq.read_table(path)
        count = settings["sample_counts"][platform][kind]
        if count < len(indices):
            indices = indices[rng.sample(range(len(indices)), count)]
        for row in table.take(indices).to_pylist():
            row["platform_id"] = platform
            selected[platform].append(row)
    return selected


def availability(root: Path, scenario: dict) -> dict:
    config = ScenarioConfig.model_validate(scenario)
    dataset = assets.get_asset(root, "datasets", config.dataset)
    return counts(plan(dataset, config))
