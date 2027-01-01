"""Run one MPCS episode and capture the facts needed for a stage replay."""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import asdict, replace
from functools import lru_cache
from math import ceil, fsum, isfinite
from pathlib import Path
from time import perf_counter
from typing import Any

from maps_demo.geography import prepared_geography
from maps_demo.evidence import collect as collect_evidence
from maps_demo.capa import CAPAAuctioneer, CAPABidder, FIRST_LAYER_SHARE
from maps_demo.ramcom import RamCOMAuctioneer, RamCOMBidder, RamCOMLocalMatcher, RamCOMPolicy
from mpcs.algorithms.baseline.Framework import BaselineLocalMatcher, build_baseline_components
from mpcs.algorithms.baseline.Greedy import GreedyParcelPolicy, build_neutral_greedy_context
from mpcs.config import DatasetSplit, PlatformSourceFiles
from mpcs.core.Domain import ParcelAction, ParcelDecision, PlatformActionBatch
from mpcs.core.Framework import Environment
from mpcs.core.LocalMatching import build_local_matchers
from mpcs.core.TaskUtils import (
    ParcelType, _claim_seen_id, _disk_seen_ids, _iter_canonical_orders,
    _order_in_region_bounds, _runtime_parcel_id, read_canonical_orders,
)
from mpcs.data.Adapters import (
    _build_order_station_grid, _load_parcel_road_network, prepare_environment_split,
)
from mpcs.experiments.Presets import dataset_preset
from mpcs.experiments.Runner import builtin_algorithms, builtin_cross_mechanisms, run_episode
from mpcs.utils.Economics import haversine_distance, platform_profit_breakdown, platform_profit_total, travel_cost

STAGES = ("workload", "parcel", "local", "auction", "settlement")
POLICIES = ("rl-capa", "impgta", "mra", "greedy", "ramcom")


def clock_time(seconds: int | float) -> str:
    minutes = int(seconds) // 60
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def parse_clock(value: str) -> int:
    try:
        hour, minute = (int(part) for part in value.split(":"))
    except (AttributeError, ValueError) as error:
        raise ValueError("Time must use HH:MM") from error
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        raise ValueError("Time must be within one day")
    return hour * 3600 + minute * 60


def source_options(dataset: str) -> list[str]:
    if dataset == "synthetic":
        return []
    preset = dataset_preset(dataset, output_root=Path("output/maps-demo"))
    return sorted(path.name for path in preset.paths.dataset_root.glob("order_*"))


def _selected_sources(config: Any, split: DatasetSplit, selected: dict[str, str]) -> Any:
    if len(set(selected.values())) != len(selected):
        raise ValueError("Each platform must select a different order date")
    available = set(source_options(config.dataset.name))
    if set(selected) != set(config.platform_ids) or not set(selected.values()) <= available:
        raise ValueError("Select one available order date for every platform")
    used = set(selected.values())
    alternatives = [source for source in source_options(config.dataset.name) if source not in used]
    roles = {}
    for role in DatasetSplit:
        if role is split:
            roles[role] = tuple(selected[platform] for platform in config.platform_ids)
        elif config.dataset.name == "chengdu":
            original = config.dataset.source_files_for(role)
            free = [source for source in original if source not in used]
            free += [source for source in alternatives if source not in free]
            roles[role] = tuple(free[:len(config.platform_ids)])
            used.update(roles[role])
            alternatives = [source for source in alternatives if source not in used]
        else:
            roles[role] = tuple(f"unused-{role.value}-{index}" for index in range(1, len(config.platform_ids) + 1))
    mappings = tuple(PlatformSourceFiles(
        platform_id=platform,
        train_source_files=(roles[DatasetSplit.TRAIN][index],),
        validation_source_files=(roles[DatasetSplit.VALIDATION][index],),
        test_source_files=(roles[DatasetSplit.TEST][index],),
    ) for index, platform in enumerate(config.platform_ids))
    return replace(
        config.dataset,
        train_source_files=roles[DatasetSplit.TRAIN],
        validation_source_files=roles[DatasetSplit.VALIDATION],
        test_source_files=roles[DatasetSplit.TEST],
        platform_source_files=mappings,
    )


def build_config(settings: dict[str, Any]):
    """Apply the controls that affect this demo to a validated MPCS preset."""
    dataset = settings["dataset"]
    platforms = int(settings["platforms"])
    config = dataset_preset(
        dataset,
        output_root=Path("output/maps-demo").resolve(),
        platform_count=platforms if dataset == "synthetic" else None,
    )
    step_size = int(settings["step_size_s"])
    split = DatasetSplit(settings.get("split", "test"))
    start = parse_clock(settings["window_start"]) if "window_start" in settings else config.dataset.arrival_window_start_s
    end = config.dataset.arrival_window_end_s
    if "window_end" in settings:
        end = 86400 if settings["window_end"] == "24:00" else parse_clock(settings["window_end"])
    if start >= end:
        raise ValueError("Arrival window end must follow its start")
    deadline = int(settings.get("deadline_s", config.parcel.pickup_deadline_min_s))
    dataset_config = config.dataset
    if dataset != "synthetic" and settings.get("sources"):
        dataset_config = _selected_sources(config, split, settings["sources"])
    pickups = settings.get("pickups_per_platform", 3)
    dropoffs = settings.get("dropoffs_per_platform", 1)
    if settings.get("sample_counts"):
        counts = settings["sample_counts"]
        pickup_counts = tuple(counts[p]["pickup"] for p in config.platform_ids)
        dropoff_counts = tuple(counts[p]["dropoff"] for p in config.platform_ids)
        pickups = dropoffs = 0
    elif pickups == "all" or dropoffs == "all":
        counts = available_orders(settings)
        if pickups == "all":
            pickup_counts = tuple(counts[p]["pickup"] for p in config.platform_ids)
            pickups = 0
        else:
            pickup_counts = None
        if dropoffs == "all":
            dropoff_counts = tuple(counts[p]["dropoff"] for p in config.platform_ids)
            dropoffs = 0
        else:
            dropoff_counts = None
    else:
        pickup_counts = dropoff_counts = None
    capacity = int(settings.get("vehicle_capacity", config.ev.vehicle_capacity))
    config = replace(
        config,
        dataset=replace(
            dataset_config,
            pickup_count_per_platform=int(pickups),
            dropoff_count_per_platform=int(dropoffs),
            pickup_counts_per_platform=pickup_counts,
            dropoff_counts_per_platform=dropoff_counts,
            arrival_window_start_s=start,
            arrival_window_end_s=end,
        ),
        ev=replace(
            config.ev,
            vehicles_per_platform=int(settings["vehicles_per_platform"]),
            vehicle_capacity=capacity,
            dropoff_load_target=min(capacity, config.ev.dropoff_load_target),
            speed_km_per_s=float(settings.get("speed_km_per_s", config.ev.speed_km_per_s)),
            service_radius_km=float(settings.get("service_radius_km", config.ev.service_radius_km)),
        ),
        parcel=replace(
            config.parcel,
            pickup_deadline_min_s=deadline,
            pickup_deadline_max_s=deadline,
        ),
        master_seed=int(settings["seed"]),
        auction=replace(
            config.auction,
            sharing_rate=float(settings.get("sharing_rate", config.auction.sharing_rate)),
        ),
        simulation=replace(config.simulation, start_time_s=start, end_time_s=end + deadline,
                           step_size_s=step_size, cpu_workers=1),
        training=replace(
            config.training,
            max_steps_per_episode=ceil((end + deadline - start) / step_size),
        ),
    )
    config.validate()
    return config


@lru_cache(maxsize=3)
def _count_region(dataset: str):
    config = dataset_preset(dataset, output_root=Path("output/maps-demo"))
    road, _ = _load_parcel_road_network(config, road_artifact_dir=None)
    try:
        reference = read_canonical_orders(
            (config.paths.dataset_root / config.stations.reference_source_file,),
            replace(config.dataset, arrival_window_start_s=0, arrival_window_end_s=86400),
        )
        points = tuple(point for order in reference for point in (order.pickup_location, order.dropoff_location))
        region, _, _ = _build_order_station_grid(config, road, points)
        return region
    finally:
        road.close()


@lru_cache(maxsize=16)
def _available_real(dataset: str, split_name: str, names: tuple[str, ...], start: int, end: int):
    config = dataset_preset(dataset, output_root=Path("output/maps-demo"))
    region = _count_region(dataset)
    window = replace(config.dataset, arrival_window_start_s=start, arrival_window_end_s=end)
    result = {}
    with _disk_seen_ids() as seen:
        for index, source in enumerate(names, start=1):
            counts = {"pickup": 0, "dropoff": 0}
            for order in _iter_canonical_orders((config.paths.dataset_root / source,), window):
                if not _claim_seen_id(seen, "semantic_ids", order.semantic_order_id):
                    continue
                if not _claim_seen_id(seen, "canonical_ids", order.canonical_order_id):
                    continue
                if not _order_in_region_bounds(order, region):
                    continue
                for parcel_type in ParcelType:
                    if order.parcel_type is None or order.parcel_type is parcel_type:
                        counts[parcel_type.value] += 1
            result[f"P{index}"] = counts
    return result


def available_orders(settings: dict[str, Any]) -> dict[str, dict[str, int]]:
    dataset = settings["dataset"]
    platforms = [f"P{i}" for i in range(1, int(settings["platforms"]) + 1)]
    if dataset == "synthetic":
        return {p: {"pickup": int(settings["pickups_per_platform"]),
                    "dropoff": int(settings["dropoffs_per_platform"])} for p in platforms}
    config = dataset_preset(dataset, output_root=Path("output/maps-demo"))
    split = DatasetSplit(settings.get("split", "test"))
    sources = settings.get("sources") or {
        p: config.dataset.source_files_for_platform(p, split)[0] for p in platforms
    }
    _selected_sources(config, split, sources)
    names = tuple(sources[p] for p in platforms)
    start = parse_clock(settings["window_start"])
    end = parse_clock(settings["window_end"])
    if start >= end:
        raise ValueError("Arrival window end must follow its start")
    return _available_real(dataset, split.value, names, start, end)


def _point(point: Any) -> list[float]:
    return [float(point.longitude_deg), float(point.latitude_deg)]


def _vehicle_display(vehicle: Any, road: Any, path_cache: dict) -> tuple[list[float], list[list[float]]]:
    def path(start: str, end: str) -> tuple[list[list[float]], list[float]]:
        key = (start, end)
        if key not in path_cache:
            nodes = road.shortest_path(start, end) or (start,)
            path_cache[key] = (
                [_point(road.location(node)) for node in nodes],
                [road.shortest_distance_m(left, right) for left, right in zip(nodes, nodes[1:])],
            )
        return path_cache[key]

    stops = [stop.road_node_id for stop in vehicle.route_stops]
    if not stops:
        return _point(vehicle.current_location), []
    segment, edge_lengths = path(vehicle.current_road_node_id, stops[0])
    if vehicle.edge_remaining_km:
        point = _point(vehicle.current_location)
        remaining = [point, *segment]
    elif vehicle.active_leg_target_stop_id is None:
        point = _point(vehicle.current_location)
        remaining = segment
    else:
        progress_m = max(0.0, road.shortest_distance_m(vehicle.current_road_node_id, stops[0])
                         - vehicle.active_leg_remaining_distance_km * 1000.0)
        remaining = segment
        point = segment[0]
        for index, edge_m in enumerate(edge_lengths):
            start, end = segment[index:index + 2]
            if progress_m <= edge_m or index == len(segment) - 2:
                fraction = min(1.0, max(0.0, progress_m / edge_m)) if edge_m else 0.0
                point = [start[0] + (end[0] - start[0]) * fraction,
                         start[1] + (end[1] - start[1]) * fraction]
                remaining = [point, *segment[index + 1:]]
                break
            progress_m -= edge_m
    navigation = list(remaining)
    for start, end in zip(stops, stops[1:]):
        navigation.extend(path(start, end)[0][1:])
    return point, navigation


def _world_snapshot(environment: Environment, road: Any, path_cache: dict,
                    primary: str | None) -> dict[str, Any]:
    # The demo is a trusted spectator of the single local simulation.
    world = environment._world
    assert world is not None
    return {
        "parcels": {
            parcel_id: {
                "status": lifecycle.status.value,
                "serving_platform": lifecycle.serving_platform_id,
                "vehicle_id": lifecycle.vehicle_id,
            }
            for parcel_id, lifecycle in world.lifecycles_by_parcel_id.items()
            if primary is None or (lifecycle.parcel_type.value == "pickup"
                                   and lifecycle.origin_platform_id == primary)
        },
        "vehicles": {
            vehicle_id: {
                "platform": vehicle.platform_id,
                "point": display[0], "navigation": display[1],
                "status": vehicle.status.value,
                "load": vehicle.load_count,
                "capacity": vehicle.max_capacity,
                "route_version": vehicle.route_version,
                "route": [stop.road_node_id for stop in vehicle.route_stops],
            }
            for vehicle_id, vehicle in world.vehicles_by_id.items()
            for display in (_vehicle_display(vehicle, road, path_cache),)
        },
    }


class _RecordingPlanning:
    def __init__(self, delegate: Any, trace: dict[str, Any]):
        self.delegate = delegate
        self.trace = trace
        self.platform_id = delegate.platform_id

    def _capture(self, options: Any) -> Any:
        if self.trace["primary"] in (None, self.platform_id):
            for option in options:
                self.trace["local_options"].append({
                    "parcel_id": option.parcel_id,
                    "vehicle_id": option.vehicle_id,
                    "extra_km": float(option.extra_distance_km),
                    "eta_s": float(option.projected_pickup_time_s),
                })
        return options

    def feasible_insertions(self, parcel: Any, state: Any) -> Any:
        return self._capture(self.delegate.feasible_insertions(parcel, state))

    def all_feasible_insertions(self, parcel: Any, state: Any) -> Any:
        return self._capture(self.delegate.all_feasible_insertions(parcel, state))


class _RecordingMatcher:
    def __init__(self, delegate: Any, trace: dict[str, Any]):
        self.delegate = delegate
        self.trace = trace
        self.platform_id = delegate.platform_id

    def plan(self, actions: Any, state: Any, planning: Any) -> Any:
        started = perf_counter()
        proposals = self.delegate.plan(actions, state, _RecordingPlanning(planning, self.trace))
        if self.trace["primary"] in (None, self.platform_id):
            self.trace["timing_s"]["local"] += perf_counter() - started
            for proposal in proposals:
                self.trace["proposal_tokens"][proposal.proposal_token] = (proposal.parcel_id, proposal.vehicle_id)
                self.trace["local_matches"].append({
                    "parcel_id": proposal.parcel_id,
                    "platform": proposal.platform_id,
                    "vehicle_id": proposal.vehicle_id,
                    "extra_km": float(proposal.insertion.extra_distance_km),
                    "eta_s": float(proposal.insertion.projected_pickup_time_s),
                })
        return proposals


class _RecordingSanitizer:
    def __init__(self, delegate: Any, trace: dict[str, Any]):
        self.delegate = delegate
        self.trace = trace
        self.platform_id = delegate.platform_id

    def sanitize(self, view: Any) -> Any:
        descriptors = self.delegate.sanitize(view)
        if descriptors:
            self.trace["tokens"][descriptors[0].parcel_token] = view.parcels[0].parcel_id
            self.trace["auction_attempts"].append({
                "token": descriptors[0].parcel_token,
                "platform": view.platform_id,
            })
        return descriptors


class _RecordingBidder:
    def __init__(self, delegate: Any, trace: dict[str, Any]):
        self.delegate = delegate
        self.trace = trace
        self.platform_id = delegate.platform_id
        self.cross_selection_mode = getattr(delegate, "cross_selection_mode", "auction")

    def build_intents(self, snapshot: Any, state: Any) -> Any:
        started = perf_counter()
        bundles = self.delegate.build_intents(snapshot, state)
        self.trace["timing_s"]["auction"] += perf_counter() - started
        if hasattr(self.delegate, "last_courier_bids"):
            self.trace["courier_bids"].extend(self.delegate.last_courier_bids)
        for bundle in bundles:
            self.trace["intent_candidates"].append({
                "token": bundle.server_payload.parcel_token,
                "platform": bundle.server_payload.bidder_platform_id,
                "vehicle_ids": list(bundle.private_receipt.private_candidate_vehicle_ids),
            })
        return bundles


class _NoBidder:
    def __init__(self, platform_id: str, selection_mode: str):
        self.platform_id = platform_id
        self.cross_selection_mode = selection_mode

    def build_intents(self, _snapshot: Any, _state: Any) -> tuple:
        return ()


class _RecordingAuctioneer:
    def __init__(self, delegate: Any, trace: dict[str, Any]):
        self.delegate = delegate
        self.trace = trace

    def settle(self, lots: Any, intents: Any, quality: Any) -> Any:
        started = perf_counter()
        awards = self.delegate.settle(lots, intents, quality)
        self.trace["timing_s"]["auction"] += perf_counter() - started
        if hasattr(self.delegate, "last_bids"):
            self.trace["platform_bids"].extend(self.delegate.last_bids)
            self.trace["valid_bids"].extend(
                bid for bid in self.delegate.last_bids if bid["valid"]
            )
        else:
            for intent in intents:
                bid = intent.server_payload
                self.trace["valid_bids"].append({
                    "token": bid.parcel_token,
                    "platform": bid.bidder_platform_id,
                    "amount": float(bid.frozen_offer_amount), "valid": True,
                })
        for award in awards:
            self.trace["awards"].append({
                "token": award.parcel_token,
                "winner": award.winner_platform_id,
                "winner_bid": float(award.winner_bid_amount),
                "payment": float(award.payment_amount),
                "valid_bidder_count": award.valid_bidder_count,
                "pricing_rule": award.pricing_rule,
            })
        return awards


def _empty_trace() -> dict[str, Any]:
    return {
        "local_options": [], "local_matches": [], "auction_attempts": [],
        "courier_bids": [], "tokens": {}, "proposal_tokens": {},
        "intent_candidates": [], "platform_bids": [], "valid_bids": [], "awards": [],
        "timing_s": {"local": 0.0, "auction": 0.0}, "primary": "",
    }


def _trace_for_frame(trace: dict[str, Any], result: Any) -> dict[str, Any]:
    tokens = trace["tokens"]
    details: dict[str, dict[str, Any]] = {}
    for name in ("local_options", "local_matches", "auction_attempts", "courier_bids", "intent_candidates", "platform_bids", "valid_bids", "awards"):
        for entry in trace[name]:
            parcel_id = entry.get("parcel_id") or tokens.get(entry.get("token"))
            if parcel_id is None:
                continue
            value = {key: item for key, item in entry.items() if key != "token"}
            details.setdefault(parcel_id, {}).setdefault(name, []).append(value)
    serving = {
        receipt.assignment_id: receipt
        for platform_result in result.platform_results.values()
        for receipt in platform_result.serving_assignment_receipts
    }
    for platform_result in result.platform_results.values():
        for outcome in platform_result.decision_outcomes:
            details.setdefault(outcome.parcel_id, {})["outcome"] = outcome.outcome_code.value
        for receipt in platform_result.origin_assignment_receipts:
            details.setdefault(receipt.parcel_id, {})["origin_receipt"] = {
                "utility": float(receipt.origin_utility_amount),
                "payment": None if receipt.cooperation_fee_amount is None else float(receipt.cooperation_fee_amount),
                "assignment_id": receipt.assignment_id,
                "time_s": receipt.committed_time_s, "outcome": receipt.outcome_code.value,
            }
            peer = serving.get(receipt.assignment_id)
            if peer:
                details[receipt.parcel_id]["serving_receipt"] = {
                    "assignment_id": peer.assignment_id, "time_s": peer.committed_time_s,
                    "platform": peer.serving_platform_id, "vehicle_id": peer.vehicle_id,
                    "utility": float(peer.winner_utility_amount), "payment": float(peer.cooperation_fee_amount),
                }
        for item in platform_result.item_economic_attributions:
            details.setdefault(item.parcel_id, {}).update(
                item_utility=float(item.raw_item_economic_reward_amount),
                assignment_id=item.assignment_id, assigned_time_s=item.committed_time_s,
            )
    return details


def steps_from_frame(frame: dict[str, Any]) -> list[dict[str, Any]]:
    """Rebuild the five display stages from one recorded decision batch."""
    return [{
        "index": (frame["batch"] - 1) * len(STAGES) + index,
        "batch": frame["batch"], "stage": stage,
        "decision_time_s": frame["decision_time_s"], "time_s": frame["time_s"],
        "state": frame["after"] if stage == "settlement" else frame["before"],
        "batch_parcels": frame["batch_parcels"],
        "thresholds": frame["thresholds"], "decisions": frame["decisions"],
        "details": frame["details"],
        "metrics": frame["record"] if stage == "settlement" else frame["prior_metrics"],
    } for index, stage in enumerate(STAGES)]


def _catalog(prepared: Any, primary: str | None) -> dict[str, dict[str, Any]]:
    catalog = {}
    for platform_id, dataset in prepared.task_partition.datasets.items():
        if primary is not None and platform_id != primary:
            continue
        parcels = dataset.pickup_parcels
        if primary is None:
            parcels += dataset.dropoff_parcels
        for number, parcel in enumerate(parcels, start=1):
            catalog[parcel.parcel_id] = {
                "label": f"{platform_id} · #{number:02d}",
                "origin": parcel.origin_platform_id,
                "parcel_type": parcel.parcel_type.value, "capacity_units": parcel.capacity_units,
                "road_node_id": parcel.road_node_id, "station_id": parcel.dispatch_station_id,
                "point": _point(parcel.location),
                "arrival_s": parcel.arrival_time_s,
                "deadline_s": parcel.deadline_s,
                "fare": float(parcel.fare_amount),
                "region": parcel.region_id,
            }
    return catalog


class _DemoStageReporter:
    def __init__(self, notify):
        self.notify = notify
        self.completed = 0

    @contextmanager
    def stage(self, stage_id: str, **_details):
        labels = {
            "graph_load": "Loading road network", "region_build": "Building station grid",
            "station_build": "Preparing stations", "dataset_parse": "Sampling orders",
            "platform_partition": "Building parcels", "fleet_init": "Initializing vehicles",
        }
        self.notify(min(58, self.completed * 10), labels.get(stage_id, stage_id))
        facts = {}
        yield facts
        self.completed += 1
        self.notify(min(60, self.completed * 10), labels.get(stage_id, stage_id) + " complete")


class _TargetSession:
    """Run the selected policy on its origin platform and keep partners local."""

    def __init__(self, config, prepared, seed, primary, policy, catalog, tokens):
        self.primary = primary
        self.batch_processing_time_s_by_platform = dict.fromkeys(config.platform_ids, 0.0)
        session = None
        registry = builtin_algorithms()
        if policy in {"rl-capa", "impgta", "mra"}:
            session = registry.create_pool_policy(policy, config, prepared, seed)
        elif policy == "greedy":
            greedy = GreedyParcelPolicy(
                platform_id=primary, road_network=prepared.road_network,
                greedy_config=config.greedy, routing_config=config.routing,
                travel_cost_per_km=config.reward.travel_cost_per_km,
            )
        else:
            ramcom = RamCOMPolicy(primary, config, prepared.road_network,
                                 (item["fare"] for item in catalog.values() if item["origin"] == primary), seed)
        if policy in {"impgta", "mra"}:
            kwargs = dict(build_baseline_components(policy, config, prepared, random_seed=seed).environment_kwargs())
        else:
            kwargs = dict(builtin_cross_mechanisms()["paper"](config, prepared, seed))
        matchers = dict(build_local_matchers(config.platform_ids, "greedy"))
        if session is not None:
            matchers[primary] = session.local_matchers[primary]
        elif policy == "greedy":
            matchers[primary] = greedy
        elif policy == "ramcom":
            matchers[primary] = RamCOMLocalMatcher(primary, seed)
        kwargs["local_matchers"] = matchers
        capa = policy == "rl-capa"
        if capa:
            parcels = {
                parcel.parcel_id: parcel
                for dataset in prepared.task_partition.datasets.values()
                for parcel in dataset.pickup_parcels
            }
            kwargs["cross_bidders"] = {
                platform: CAPABidder(platform, primary, parcels, tokens,
                                     prepared.road_network, prepared.station_index,
                                     config.auction.sharing_rate)
                for platform in config.platform_ids
            }
            kwargs["auctioneer"] = CAPAAuctioneer(config.auction.sharing_rate, config.platform_ids)
        if policy == "ramcom":
            parcels = {parcel.parcel_id: parcel for data in prepared.task_partition.datasets.values()
                       for parcel in data.pickup_parcels}
            offers = {}
            kwargs["cross_bidders"] = {
                platform: RamCOMBidder(platform, primary, parcels, tokens,
                                      prepared.road_network, offers)
                for platform in config.platform_ids
            }
            kwargs["auctioneer"] = RamCOMAuctioneer(offers, seed)
        if policy not in {"rl-capa", "ramcom"}:
            kwargs["cross_bidders"] = dict(kwargs["cross_bidders"])
            partner = next(platform for platform in config.platform_ids if platform != primary)
            mode = getattr(kwargs["cross_bidders"][partner], "cross_selection_mode", "auction")
            kwargs["cross_bidders"][primary] = _NoBidder(primary, mode)
        self.services = kwargs
        self.policy = policy
        self.session = session
        if policy == "greedy":
            self.greedy = greedy
        elif policy == "ramcom":
            self.ramcom = ramcom

    def environment_kwargs(self):
        return self.services

    def decide(self, platform_id, observation, config):
        if platform_id != self.primary:
            return PlatformActionBatch(
                frame=observation.frame, platform_id=platform_id,
                decisions=tuple(
                    ParcelDecision(parcel_id=parcel.parcel_id, action=ParcelAction.LOCAL)
                    for parcel in observation.waiting_pickups
                ),
            )
        started = perf_counter()
        if self.session is not None:
            action = self.session.decide(platform_id, observation, config)
        elif self.policy == "greedy":
            action = self.greedy.decide(build_neutral_greedy_context(observation=observation, config=config))
        else:
            action = self.ramcom.decide(observation)
        self.batch_processing_time_s_by_platform[platform_id] = perf_counter() - started
        return action


def _frame_events(frame, initial, facts, actions, result, assignments, reward):
    """Keep engine times and ledger deltas separate from the display stages."""
    events = []
    batch = frame["batch"]
    decision_time = frame["decision_time_s"]
    end_time = frame["time_s"]

    def emit(event_type, stage, sim_time_s, /, **fields):
        events.append(dict(type=event_type, stage=stage, frame=batch, sim_time_s=sim_time_s, **fields))

    def transitions(source, stage):
        for event in source.lifecycle:
            value = asdict(event)
            if event.serving_platform_id and event.parcel_id in assignments:
                value["assignment_id"] = assignments[event.parcel_id][0]
            emit("lifecycle", stage, event.event_time_s, **value)
        for event in source.dynamics:
            value = asdict(event)
            value["platform_id"] = frame["after"]["vehicles"][event.vehicle_id]["platform"]
            if event.event_type.value == "dropoff_delivered":
                value["dropoff_operational_utility_amount"] = reward.dropoff_operational_utility_amount
            if event.parcel_id in assignments:
                value["assignment_id"] = assignments[event.parcel_id][0]
            emit("dynamics", stage, event.event_time_s, **value)

    if initial is not None:
        transitions(initial, "workload")
    for platform, action in actions.items():
        for decision in action.decisions:
            emit("decision", "parcel", decision_time, origin_platform_id=platform,
                 parcel_id=decision.parcel_id, action=decision.action.name)
    for parcel_id, values in frame["details"].items():
        for fact in values.get("evidence", ()):
            stage = fact["stage"]
            emit("decision_evidence", stage, decision_time, parcel_id=parcel_id,
                 **{k: v for k, v in fact.items() if k != "stage"})
        for key in ("local_options", "local_matches", "auction_attempts", "intent_candidates",
                    "courier_bids", "platform_bids", "valid_bids", "awards"):
            for entry in values.get(key, ()):
                emit(key, "local" if key.startswith("local_") else "auction", decision_time,
                     **{**entry, "parcel_id": parcel_id})
    for item in facts.assignments:
        assignments[item.parcel_id] = (item.assignment_id, batch)
        emit("assignment", "settlement", item.committed_time_s, **asdict(item))
    for move in facts.reposition:
        emit("reposition", "settlement", decision_time, **asdict(move),
             cost_amount=travel_cost(move.distance_km, reward.travel_cost_per_km))
    transitions(facts, "settlement")
    for vehicle_id, distance in facts.distance_km_by_vehicle.items():
        emit("distance", "settlement", end_time, vehicle_id=vehicle_id,
             platform_id=frame["after"]["vehicles"][vehicle_id]["platform"], distance_km=distance)
    parcels = {
        receipt.assignment_id: receipt.parcel_id
        for platform in result.platform_results.values()
        for receipt in platform.origin_assignment_receipts
    }
    for platform_id, platform in result.platform_results.items():
        for item in platform.decision_outcomes:
            emit("outcome", "settlement", decision_time, **{**asdict(item), "action": item.action.name})
        for item in platform.item_economic_attributions:
            emit("item_economic_attribution", "settlement", item.committed_time_s,
                 **{**asdict(item), "action": item.action.name})
        for item in platform.origin_assignment_receipts:
            assignment_frame = assignments[item.parcel_id][1]
            emit("origin_receipt", "settlement", item.committed_time_s, **asdict(item),
                 origin_platform_id=platform_id, assignment_frame=assignment_frame)
            if item.parcel_id in frame["details"]:
                frame["details"][item.parcel_id]["origin_receipt"]["assignment_frame"] = assignment_frame
        for item in platform.serving_assignment_receipts:
            emit("serving_receipt", "settlement", item.committed_time_s, **asdict(item),
                 parcel_id=parcels[item.assignment_id])
        for item in platform.release_resolutions:
            emit("release_resolution", "settlement", item.resolved_time_s, **asdict(item))
        delta = platform.ledger_delta
        emit("ledger_delta", "settlement", end_time, **asdict(delta),
             delta_profit=platform_profit_total(platform_profit_breakdown(delta)))
    emit("batch_timing", "settlement", end_time, bpt_s=frame["record"]["bpt_s"],
         has_target_batch=frame["record"]["has_target_batch"])
    return events


class _ReplayObserver:
    """Record one frame per physical step for the demo and workbench."""

    def __init__(self, config, prepared, primary, meta, catalog, geography,
                 on_start, batch_sink, progress):
        self.config = config
        self.primary = primary
        self.platforms = (primary,) if primary else config.platform_ids
        self.road = prepared.road_network
        self.path_cache = {}
        self.assignments = {}
        self.meta = meta
        self.catalog = catalog
        self.geography = geography
        self.on_start = on_start
        self.batch_sink = batch_sink
        self.progress = progress
        self.steps = []
        self.batches = []
        self.reposition = meta["settings"].get("reposition", False)
        self.reposition_km = 0.0
        self.first_reposition = None
        self.trace = _empty_trace()
        self.trace["primary"] = primary
        self.pickups = {
            platform: tuple(item.parcel_id for item in prepared.task_partition.datasets[platform].pickup_parcels)
            for platform in self.platforms
        }

    def instrument(self, services):
        kwargs = dict(services)
        kwargs["reposition"] = self.reposition
        if "local_matcher" in kwargs:
            self.matchers = build_local_matchers(self.config.platform_ids, kwargs.pop("local_matcher"))
        else:
            self.matchers = kwargs["local_matchers"]
        kwargs["local_matchers"] = {
            platform: _RecordingMatcher(matcher, self.trace) for platform, matcher in self.matchers.items()
        }
        kwargs["release_sanitizers"] = {
            platform: _RecordingSanitizer(sanitizer, self.trace)
            for platform, sanitizer in kwargs["release_sanitizers"].items()
        }
        kwargs["cross_bidders"] = {
            platform: _RecordingBidder(bidder, self.trace)
            for platform, bidder in kwargs["cross_bidders"].items()
        }
        kwargs["auctioneer"] = _RecordingAuctioneer(kwargs["auctioneer"], self.trace)
        self.services = kwargs
        return kwargs

    def on_reset(self, environment):
        self.before = _world_snapshot(environment, self.road, self.path_cache, self.primary)
        self.initial = environment.last_events
        if self.on_start is not None:
            self.on_start(self.meta, self.catalog, self.geography)

    @property
    def batch_parcels(self):
        return [pid for pid, state in self.before["parcels"].items()
                if state["status"] in {"waiting", "cross_pool", "public_this_step"}]

    def _local_evidence(self):
        thresholds = {}
        checks = {}
        for platform in self.platforms:
            matcher = self.matchers[platform]
            if isinstance(matcher, GreedyParcelPolicy):
                self.trace["local_options"].extend(matcher.last_candidate_pairs)
            elif isinstance(matcher, BaselineLocalMatcher):
                algorithm = matcher._algorithm
                if algorithm.method.value == "rl-capa":
                    self.trace["local_options"].extend(algorithm.last_candidate_pairs)
                    thresholds[platform] = algorithm.last_threshold if isfinite(algorithm.last_threshold) else None
                    checks.update(algorithm.last_no_local_checks)
        if self.primary and self.meta["algorithm"] == "ramcom":
            thresholds[self.primary] = self.session.ramcom.threshold
        return thresholds, checks

    def _record(self, after, metrics, actions, batch, decision_time, end_time, mean_bpt):
        archive = {}
        breakdowns = {}
        totals = {}
        all_states = []
        for platform, parcel_ids in self.pickups.items():
            own = [after["parcels"][pid] for pid in parcel_ids]
            all_states.extend(own)
            matched = [state for state in own if state["serving_platform"]]
            ledger = metrics.platform_profit_breakdowns[platform].to_dict()
            breakdowns[platform] = ledger
            totals[platform] = float(metrics.ledger_totals_by_platform[platform])
            choices = actions[platform].decisions
            archive[platform] = {
                "total": len(own),
                "pending": sum(state["status"] in {"waiting", "cross_pool", "public_this_step"} for state in own),
                "local_processed": sum(item.action is ParcelAction.LOCAL for item in choices),
                "cross_processed": sum(item.action is ParcelAction.RELEASE for item in choices),
                "matched": len(matched),
                "local_matched": sum(state["serving_platform"] == platform for state in matched),
                "cross_matched": sum(state["serving_platform"] != platform for state in matched),
                "profit": totals[platform], "local_profit": ledger["local_utility_amount"],
                "cross_profit": ledger["origin_cross_utility_amount"],
                "serving_profit": ledger["serving_cross_utility_amount"],
                "dropoff_profit": ledger["dropoff_operational_utility_amount"],
            }
        active = any(actions[platform].decisions for platform in self.platforms)
        if self.primary:
            mean_bpt = (self.session.batch_processing_time_s_by_platform[self.primary]
                        + fsum(self.trace["timing_s"].values()))
        return {
            "batch": batch, "decision_time_s": decision_time, "time_s": end_time,
            "waiting": sum(item["pending"] for item in archive.values()),
            "assigned": sum(item["matched"] for item in archive.values()),
            "expired": sum(state["status"] == "expired" for state in all_states),
            "total": len(all_states),
            "collected": sum(state["status"] in {"collected", "unloaded"} for state in all_states),
            "unloaded": sum(state["status"] == "unloaded" for state in all_states),
            "local_count": sum(item["local_matched"] for item in archive.values()),
            "cross_count": sum(item["cross_matched"] for item in archive.values()),
            "profit": fsum(totals.values()), "profit_by_platform": totals,
            "bpt_s": mean_bpt if active else 0.0, "has_target_batch": active,
            "platform_archive": archive, "ledger_breakdown_by_platform": breakdowns,
        }

    def on_frame(self, environment, actions, result, record):
        batch = record["batch"]
        decision_time = result.frame.current_time_s
        after = _world_snapshot(environment, self.road, self.path_cache, self.primary)
        thresholds, checks = self._local_evidence()
        details = {pid: value for pid, value in _trace_for_frame(self.trace, result).items()
                   if pid in self.catalog}
        for parcel_id, count in checks.items():
            details.setdefault(parcel_id, {})["no_local_checks"] = count
        collect_evidence(details, environment.last_events, actions, self.matchers, thresholds,
                         self.catalog, self.trace["proposal_tokens"], self.meta["algorithm"] == "ramcom",
                         getattr(self.session, "decision_evidence", {}))
        current = self._record(after, environment.metrics, actions, batch, decision_time,
                               environment.current_time_s, record["mean_bpt_s"])
        frame = {
            "batch": batch, "decision_time_s": decision_time, "time_s": current["time_s"],
            "before": self.before, "after": after,
            "batch_parcels": self.batch_parcels,
            "thresholds": thresholds, "details": details,
            "decisions": {decision.parcel_id: decision.action.name for platform in self.platforms
                          for decision in actions[platform].decisions},
            "record": current,
            "prior_metrics": self.batches[-1] if self.batches else _initial_record(current, self.before),
        }
        frame["events"] = _frame_events(frame, self.initial, environment.last_events,
                                        actions, result, self.assignments, self.config.reward)
        if self.reposition and decision_time < self.meta["analysis_end_s"]:
            for move in environment.last_events.reposition:
                if move.platform_id in self.platforms:
                    self.reposition_km += move.distance_km
                    if self.first_reposition is None:
                        self.first_reposition = {
                            "frame": batch, "sim_time_s": decision_time,
                            "vehicle_id": move.vehicle_id, "platform_id": move.platform_id,
                            "target_region": move.target_region, "target_node": move.target_node,
                        }
        self.initial = None
        self.batches.append(current)
        if self.batch_sink:
            self.batch_sink(frame)
        else:
            self.steps.extend(steps_from_frame(frame))
        self.before = after
        for value in self.trace.values():
            if isinstance(value, (list, dict)):
                value.clear()
        self.trace["timing_s"].update(local=0.0, auction=0.0)
        if self.progress:
            total = self.meta["frame_count"]
            self.progress(60 + 35 * min(batch, total) / total, f"Simulating frame {batch} / {total}")

    def replay(self):
        included = [item for item in self.batches if item["decision_time_s"] < self.meta["analysis_end_s"]]
        final = included[-1]
        timings = [item["bpt_s"] for item in included if item["has_target_batch"]]
        travel = {}
        if self.reposition:
            travel = {
                "reposition_km": self.reposition_km,
                "reposition_cost": travel_cost(self.reposition_km, self.config.reward.travel_cost_per_km),
                "first_reposition": self.first_reposition,
            }
        return {
            "meta": self.meta, "catalog": self.catalog, "geography": self.geography,
            "steps": self.steps, "batches": self.batches,
            "summary": {
                **final,
                **travel,
                "assignment_rate": final["assigned"] / final["total"] if final["total"] else 0.0,
                "bpt_s": fsum(timings) / len(timings) if timings else 0.0,
                "ledger_breakdown": final["ledger_breakdown_by_platform"],
                "flow_step_index": final["batch"] * len(STAGES) - 1,
            },
        }


def _initial_record(record, before):
    archive = {}
    for platform, values in record["platform_archive"].items():
        archive[platform] = {**dict.fromkeys(values, 0), "total": values["total"]}
    return {
        **dict.fromkeys(record, 0), "total": record["total"],
        "time_s": record["decision_time_s"], "decision_time_s": record["decision_time_s"],
        "waiting": sum(state["status"] == "waiting" for state in before["parcels"].values()),
        "platform_archive": archive, "profit_by_platform": dict.fromkeys(archive, 0.0),
        "ledger_breakdown_by_platform": {p: dict.fromkeys(values, 0.0)
                                         for p, values in record["ledger_breakdown_by_platform"].items()},
    }


def replay_components(settings, config, prepared, *, factory, batch_sink,
                      geography=None, on_start=None, progress=None):
    """Bind the session and its evidence collector to the same replay trace."""
    seed = int(settings["seed"])
    policy = settings["algorithm"]
    target = factory is None
    primary = settings.get("primary_platform", config.platform_ids[0]) if target else None
    if target:
        if primary not in config.platform_ids or policy not in POLICIES:
            raise ValueError("Select one target platform and supported algorithm")
        if policy == "rl-capa" and config.auction.sharing_rate > 1.0 - FIRST_LAYER_SHARE:
            raise ValueError("DAPA requires cooperation sharing rate ≤ 0.7 (μ1 = 0.3)")
        matcher = policy
        mechanism = {"rl-capa": "dapa", "ramcom": "ramcom", "greedy": "paper"}.get(policy, "pool-random-fixed")
    else:
        matcher = settings.get("local_matcher")
        mechanism = settings.get("cross_mechanism")
    simulation = config.simulation
    meta = {
        "dataset": settings["dataset"], "split": prepared.dataset_split.value, "seed": seed,
        "analysis_end_s": config.dataset.arrival_window_end_s if target else simulation.end_time_s,
        "frame_count": ceil((simulation.end_time_s - simulation.start_time_s) / simulation.step_size_s),
        "platforms": list(config.platform_ids), "algorithm": policy, "matcher": matcher,
        "mechanism": mechanism, "primary_platform": primary,
        "mode": "target_platform_demo" if target else settings["mode"],
        "settings": settings, "source": "computed", "evidence_version": 1,
    }
    catalog = _catalog(prepared, primary)
    if on_start and prepared.adapter_name != "external":
        meta["order_sources"] = {
            pid: {
                "file": entry.source_partition, "order_id": entry.raw_order_id,
                "distance_m": round(haversine_distance(
                    entry.location, prepared.road_network.location(entry.road_node_id), 6371008.8,
                ), 3),
            }
            for entry in prepared.task_partition.manifest.entries
            if (pid := _runtime_parcel_id(entry)) in catalog
        }
        if settings["dataset"] != "synthetic":
            meta["source_crs"] = config.dataset.source_crs
            meta["source_timezone"] = config.dataset.timezone
        meta["sample_seed"] = str(prepared.partition_seed)
    observer = _ReplayObserver(config, prepared, primary, meta, catalog, geography,
                               on_start, batch_sink, progress)

    def create(current, isolated, run_seed):
        if target:
            session = _TargetSession(current, isolated, run_seed, primary, policy, catalog, observer.trace["tokens"])
        else:
            session = factory(current, isolated, run_seed)
        observer.session = session
        return session

    return create, observer


def run_prepared_replay(settings, config, prepared, *, factory, on_start, batch_sink, progress):
    """Record the same physical frame loop as CLI evaluation and training."""
    create, observer = replay_components(
        settings, config, prepared, factory=factory, batch_sink=batch_sink,
        geography=prepared_geography(prepared, config), on_start=on_start, progress=progress,
    )
    run_episode(config, prepared, create, seed=observer.meta["seed"],
                method=settings["algorithm"], observer=observer)
    if progress:
        progress(98, "Preparing replay")
    return observer.replay()


def prepare_demo(settings, progress=None):
    config = build_config(settings)
    if progress:
        progress(0, "Preparing scenario")
    prepared = prepare_environment_split(
        config, DatasetSplit(settings.get("split", "test")),
        stage_reporter=_DemoStageReporter(progress) if progress else None,
        station_reference_source_file=(config.stations.reference_source_file
                                       if settings["dataset"] != "synthetic" else None),
    )
    return config, prepared


def run_demo(settings: dict[str, Any], progress=None, batch_sink=None, *,
             scenario=None, on_start=None) -> dict[str, Any]:
    """Compute one selected episode and serialize its actual process."""
    config, prepared = scenario if scenario is not None else prepare_demo(settings, progress)
    try:
        return run_prepared_replay(settings, config, prepared, factory=None, on_start=on_start,
                                   batch_sink=batch_sink, progress=progress)
    finally:
        if scenario is None:
            prepared.road_network.close()


def run_comparison(settings: dict[str, Any], progress=None) -> dict[str, Any]:
    """Run selected target algorithms against identical sampled input and seed."""
    algorithms = settings["algorithms"]
    if not algorithms or len(set(algorithms)) != len(algorithms) or any(
        name not in POLICIES for name in algorithms
    ):
        raise ValueError("Select one or more distinct supported algorithms")
    result = {"settings": settings, "runs": {}, "geography": None, "catalog": None}
    for index, algorithm in enumerate(algorithms):
        selected = {**settings, "algorithm": algorithm}
        def report(percent, label):
            if progress:
                progress(100 * (index + percent / 100) / len(algorithms),
                         f"{algorithm.upper()} {index + 1}/{len(algorithms)} · {label}")
        run = run_demo(selected, progress=report)
        if index == 0:
            result["geography"] = run["geography"]
            result["catalog"] = run["catalog"]
        del run["geography"], run["catalog"]
        result["runs"][algorithm] = run
    return result
