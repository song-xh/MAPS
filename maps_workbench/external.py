"""Assemble an external order snapshot and a registered road into MPCS inputs."""

from __future__ import annotations

import json
import random
from collections import Counter, defaultdict
from dataclasses import replace
from datetime import time
from math import ceil
from pathlib import Path

import numpy as np
import pyarrow.parquet as pq

from mpcs.config import DatasetSplit, ExperimentConfig
from mpcs.core.Domain import GeoPoint, Parcel, ParcelType, Station
from mpcs.core.Framework import (
    _fleet_seeds_for_split,
    _generate_initial_vehicles,
    _partition_seed_for_split,
)
from mpcs.core.GraphUtils import Region, RegionIndex, StationIndex
from mpcs.core.RoadArtifact import _read_manifest, load_road_network_artifact
from mpcs.data.Adapters import prepare_scenario


def window(start: str, end: str) -> tuple[int, int]:
    def seconds(value):
        try:
            parsed = time.fromisoformat(value)
            if value != parsed.strftime("%H:%M"):
                raise ValueError
        except (ValueError, TypeError) as error:
            raise ValueError("Arrival window must use HH:MM") from error
        return parsed.hour * 3600 + parsed.minute * 60

    lower = seconds(start)
    upper = 86400 if end == "24:00" else seconds(end)
    if upper <= lower:
        raise ValueError("Arrival window end must follow its start within one day")
    return lower, upper


def available_orders(dataset: dict, start: str, end: str) -> dict:
    """Count selectable orders before sampling, without loading a road or a fleet."""
    if dataset.get("schema") == "mapped-parcel-v2":
        from .allocation import counts, plan
        from .spec import ScenarioConfig

        scenario = ScenarioConfig(dataset=dataset["id"], network=dataset["network"], platforms=dataset["platforms"],
                                  window_start=start, window_end=end)
        return counts(plan(dataset, scenario))["available"]
    lower, upper = window(start, end)
    if start < dataset["window_start"] or end > dataset["window_end"]:
        raise ValueError(f"Choose arrivals within {dataset['window_start']}–{dataset['window_end']}.")
    if start == dataset["window_start"] and end == dataset["window_end"]:
        return dataset["counts"]
    table = pq.read_table(dataset["path"], columns=["platform_id", "parcel_type"],
                          filters=[("arrival_time_s", ">=", lower), ("arrival_time_s", "<", upper)])
    counts = {key: {"pickup": 0, "dropoff": 0} for key in dataset["counts"]}
    for row in table.group_by(["platform_id", "parcel_type"]).aggregate([([], "count_all")]).to_pylist():
        counts[row["platform_id"]][row["parcel_type"]] = row["count_all"]
    return counts


def _station_grid(road, divisions: int) -> tuple[RegionIndex, StationIndex]:
    """Give each occupied cell a station at the road node closest to its centre."""
    coords = road._coordinates
    west_south = coords.min(axis=0)
    cell_size = np.ptp(coords, axis=0) / divisions
    offsets = (coords - west_south) / np.where(cell_size > 0, cell_size, 1.0)
    cells = np.minimum(offsets.astype(int), divisions - 1)
    groups = defaultdict(list)
    for index, cell in enumerate(cells):
        groups[tuple(cell)].append(index)
    regions, stations = [], []
    for i, (cell, indices) in enumerate(sorted(groups.items()), 1):
        center = west_south + (np.array(cell) + 0.5) * cell_size
        distances = (coords[indices] - center) * [road._longitude_scale, 1]
        node = road.node_ids[indices[np.argmin((distances ** 2).sum(axis=1))]]
        region = Region(region_id=f"R{i}", node_ids=frozenset(road.node_ids[j] for j in indices))
        regions.append(region)
        stations.append(Station(station_id=f"S{i}", region_id=region.region_id,
                                road_node_id=node, location=road.location(node)))
    return (RegionIndex(regions=regions, graph_node_ids=road.node_ids),
            StationIndex(stations=stations, road_network=road))


def _select(rows, config, settings):
    groups = defaultdict(list)
    for row in rows:
        groups[row["platform_id"], row["parcel_type"]].append(row)
    rng = random.Random(_partition_seed_for_split(config, DatasetSplit(settings.get("split", "test"))))
    selected = {}
    counts = {"pickup": [], "dropoff": []}
    for platform in config.platform_ids:
        selected[platform] = []
        for kind, totals in counts.items():
            candidates = groups[platform, kind]
            quota = settings.get(f"{kind}s_per_platform", "all")
            if quota != "all":
                quota = int(quota)
                if quota < 0:
                    raise ValueError(f"{kind}s_per_platform must be nonnegative or 'all'")
                if quota < len(candidates):
                    candidates = rng.sample(candidates, quota)
            totals.append(len(candidates))
            selected[platform].extend(candidates)
        if not selected[platform]:
            raise ValueError(f"{platform} has no tasks. Check the selected time window and quotas.")
    return selected, counts


def _parcel(row, regions, stations, deadline_s):
    node = row["road_node_id"]
    region = regions.region_id_for_node(node)
    pickup = row["parcel_type"] == "pickup"
    return Parcel(
        parcel_id=f"{row['platform_id']}:{row['order_id']}",
        origin_platform_id=row["platform_id"], parcel_type=ParcelType(row["parcel_type"]),
        road_node_id=node, region_id=region,
        location=GeoPoint(longitude_deg=row["longitude"], latitude_deg=row["latitude"]),
        arrival_time_s=row["arrival_time_s"],
        deadline_s=row["arrival_time_s"] + deadline_s if pickup else None,
        dispatch_station_id=None if pickup else stations.station_for_region(region).station_id,
        fare_amount=row["fare_amount"], capacity_units=row["capacity_units"],
    )


def _metadata(settings, path, network):
    if settings.get("dataset_schema") == "parcel-v2":
        return dict(schema="parcel-v2", timezone=settings["timezone"], seed=settings["seed"],
                    window_start="00:00", window_end="24:00",
                    max_distance_m=ExperimentConfig().dataset.max_map_match_distance_m)
    source = path / f"{settings['sources']['P1']}.parquet" if path.is_dir() else path
    metadata = json.loads(pq.read_schema(source).metadata[b"maps"])
    if network != Path(metadata["network_path"]):
        raise ValueError("Orders were matched to a different network. Reimport them for this network.")
    return metadata


def _match_city_parcels(rows, crs, road):
    from mpcs.core.TaskUtils import _gcj02_to_wgs84
    from mpcs.utils.Economics import haversine_distance

    points = []
    for row in rows:
        place = "origin" if row["parcel_type"] == "pickup" else "destination"
        point = GeoPoint(longitude_deg=row[f"{place}_lon"], latitude_deg=row[f"{place}_lat"])
        points.append(_gcj02_to_wgs84(point) if crs == "GCJ-02" else point)
    for row, point, node in zip(rows, points, road.nearest_node_ids(points), strict=True):
        row.update(longitude=point.longitude_deg, latitude=point.latitude_deg, road_node_id=node,
                   map_distance_m=round(haversine_distance(point, road.location(node), 6371008.8), 3))


def source_order_id(row):
    if "source_order_id" in row:
        return row["source_order_id"]
    if row["order_id"] == f"anon-{row['source']}-{row['source_row']}":
        return None
    return row["order_id"]


def prepare_external(settings: dict, *, order_sources=None):
    """Load the validated pair, sample per platform and initialize the shared fleet."""
    path = Path(settings["dataset_path"]).resolve()
    network = Path(settings["network_path"]).resolve()
    metadata = _metadata(settings, path, network)
    split = DatasetSplit(settings.get("split", "test"))
    sources = tuple(dict.fromkeys(settings.get("sources", {}).values())) or (path.name,)
    platforms = int(settings.get("platforms") or metadata["platforms"])
    if not settings.get("allocation") and platforms != metadata["platforms"]:
        raise ValueError(f"These orders require {platforms} platforms")
    first, last = window(metadata["window_start"], metadata["window_end"])
    start, end = window(settings.get("window_start", metadata["window_start"]),
                        settings.get("window_end", metadata["window_end"]))
    if start < first or end > last:
        raise ValueError("The selected time range exceeds the imported order window")
    config = ExperimentConfig(master_seed=int(settings.get("seed", metadata["seed"])))
    step = int(settings.get("step_size_s", config.simulation.step_size_s))
    deadline = int(settings.get("deadline_s", config.parcel.pickup_deadline_min_s))
    if min(step, deadline) <= 0:
        raise ValueError("Deadline and step size must be positive")
    config = replace(
        config,
        paths=replace(config.paths, dataset_root=path.parent, graph_path=network / "manifest.json"),
        simulation=replace(config.simulation, platform_num=platforms, step_size_s=step,
                           start_time_s=start, end_time_s=end + deadline, cpu_workers=1),
    )
    if settings.get("allocation"):
        from .allocation import allocated_orders

        selected = allocated_orders(settings)
        rows = [row for group in selected.values() for row in group]
        counts = {kind: [settings["sample_counts"][p][kind] for p in config.platform_ids]
                  for kind in ("pickup", "dropoff")}
    else:
        rows = pq.read_table(path, filters=[
            ("arrival_time_s", ">=", start), ("arrival_time_s", "<", end),
        ]).to_pylist()
        selected, counts = _select(rows, config, settings)
    capacity = int(settings.get("vehicle_capacity", config.ev.vehicle_capacity))
    road = load_road_network_artifact(network, source_cache_size=config.graph.shortest_path_source_cache_size)
    try:
        if metadata["schema"] == "parcel-v2":
            _match_city_parcels(rows, settings["order_crs"], road)
        regions, stations = _station_grid(road, config.stations.station_grid_parts - 1)
        count = len(regions.regions)
        config = replace(
            config,
            regions=replace(config.regions, region_count=count, generation_method="precomputed"),
            stations=replace(config.stations, station_count=count, reference_source_file=path.name,
                             generation_method="precomputed_region_centers", station_bounds_inset_ratio=0),
            privacy=replace(config.privacy, location_landmark_count=count),
            dataset=replace(
                config.dataset, name=settings.get("dataset", "external"), adapter="external",
                schema_name=metadata["schema"], validation_source_files=(), platform_source_files=(),
                train_source_files=sources if split == DatasetSplit.TRAIN else (),
                test_source_files=sources if split == DatasetSplit.TEST else (),
                source_crs="EPSG:4326", coordinate_transform="identity",
                road_parser=_read_manifest(network).parser_version, timezone=metadata["timezone"],
                max_map_match_distance_m=metadata["max_distance_m"], max_source_records=len(rows),
                pickup_count_per_platform=0, dropoff_count_per_platform=0,
                pickup_counts_per_platform=tuple(counts["pickup"]),
                dropoff_counts_per_platform=tuple(counts["dropoff"]),
                arrival_window_start_s=start, arrival_window_end_s=end,
            ),
            ev=replace(
                config.ev, vehicles_per_platform=int(settings.get("vehicles_per_platform", 2)),
                vehicle_capacity=capacity, dropoff_load_target=min(capacity, config.ev.dropoff_load_target),
                service_radius_km=float(settings.get("service_radius_km", config.ev.service_radius_km)),
                speed_km_per_s=float(settings.get("speed_km_per_s", config.ev.speed_km_per_s)),
            ),
            parcel=replace(
                config.parcel, pickup_deadline_min_s=deadline, pickup_deadline_max_s=deadline,
                fare_normalization_scale=max(config.parcel.fare_normalization_scale,
                                             max(row["fare_amount"] for row in rows)),
            ),
            auction=replace(config.auction, sharing_rate=float(settings.get("sharing_rate", config.auction.sharing_rate))),
            training=replace(config.training, max_steps_per_episode=ceil((end + deadline - start) / step)),
        )
        config.validate()
        parcels = {
            platform: [_parcel(row, regions, stations, deadline) for row in orders]
            for platform, orders in selected.items()
        }
        if order_sources is not None:
            for platform, tasks in parcels.items():
                for parcel, row in zip(tasks, selected[platform], strict=True):
                    order_sources[parcel.parcel_id] = {
                        "table": row.get("source_table"), "row": row["source_row"],
                        "date": row.get("source_date"), "file": row["source"],
                        "distance_m": row["map_distance_m"],
                        "order_id": source_order_id(row),
                    }
        vehicles = _generate_initial_vehicles(
            config=config, station_index=stations,
            region_task_counts_by_platform={
                p: Counter(parcel.region_id for parcel in tasks) for p, tasks in parcels.items()
            },
            fleet_seeds_by_platform=_fleet_seeds_for_split(config=config, split=split),
        )
        prepared = prepare_scenario(
            config, split, road_network=road, region_index=regions, station_index=stations,
            parcels_by_platform=parcels, vehicles_by_platform=vehicles,
            source_identity=f"{path.parent.name}/{network.parent.name}/{','.join(sources)}/{start}-{end}",
        )
        return config, prepared
    except Exception:
        road.close()
        raise
