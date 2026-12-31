"""Idle travel toward recently observed pickups on the directed road network."""

from __future__ import annotations

from bisect import bisect_left
from collections import Counter, defaultdict
from dataclasses import dataclass, field, replace
from itertools import chain
from math import isfinite

from mpcs.core.Domain import ParcelDecisionObservation, VehicleStatus
from mpcs.core.GraphUtils import RegionIndex


HISTORY_S = 600
UPDATE_S = 200
_DISTANCE_TOLERANCE_KM = 1e-12


def recent_pickups(pickups, now):
    """Each pickup counts once, including deferred decisions and both window endpoints."""
    return {p.parcel_id: p for p in pickups if now - HISTORY_S <= p.arrival_time_s <= now}


def _idle(vehicle):
    return vehicle.status is VehicleStatus.IDLE and not vehicle.route_stops and not vehicle.load_count


def idle_supply(regions, vehicles):
    return Counter(regions.region_id_for_node_or_none(v.current_road_node_id)
                   for v in vehicles if _idle(v))


def demand_regions(pickups, idle):
    arrivals = Counter(p.region_id for p in pickups)
    rows = [{"region": region, "arrivals": count, "idle": idle[region], "ratio": count / (1 + idle[region])}
            for region, count in arrivals.items()]
    return sorted(rows, key=lambda r: (-r["ratio"], -r["arrivals"], r["region"]))


@dataclass(frozen=True, slots=True)
class RepositionMove:
    platform_id: str
    vehicle_id: str
    target_region: str
    target_node: str
    distance_km: float


@dataclass(frozen=True, slots=True)
class _Path:
    region: str
    nodes: tuple[str, ...]
    distances_km: tuple[float, ...]
    travelled_km: float = 0.0

    def advance(self, road, vehicle, duration_s):
        end = min(self.distances_km[-1], self.travelled_km + vehicle.speed_km_per_s * duration_s)
        index = bisect_left(self.distances_km, end - _DISTANCE_TOLERANCE_KM, lo=1)
        if self.distances_km[index] - end <= _DISTANCE_TOLERANCE_KM:
            end = self.distances_km[index]
        node = self.nodes[index]
        point = road.location(node)
        remaining = self.distances_km[index] - end
        if remaining:
            edge = self.distances_km[index] - self.distances_km[index - 1]
            point = point.interpolate(road.location(self.nodes[index - 1]), remaining / edge)
        moved = replace(vehicle, current_location=point, current_road_node_id=node,
                        edge_remaining_km=remaining)
        move = RepositionMove(vehicle.platform_id, vehicle.vehicle_id, self.region,
                              self.nodes[-1], end - self.travelled_km)
        onward = replace(self, travelled_km=end) if end < self.distances_km[-1] else None
        return moved, move, onward


def _assign(road, regions, idle, pickups, paths):
    """Reserve supply in rank order at the nearest reachable pickup in the chosen region."""
    supply = idle_supply(regions, idle)
    nodes = defaultdict(set)
    for pickup in pickups:
        nodes[pickup.region_id].add(pickup.road_node_id)
    for vehicle in idle:
        if vehicle.vehicle_id in paths:
            continue
        start = vehicle.current_road_node_id
        for row in demand_regions(pickups, supply):
            region = row["region"]
            distance, target = min((road.shortest_distance_m(start, node), node)
                                   for node in nodes[region])
            if not isfinite(distance):
                continue
            if distance > 0:
                path = road.shortest_path(start, target)
                lengths = road.shortest_distances_m(start, path)
                paths[vehicle.vehicle_id] = _Path(region, path, tuple(d / 1000 for d in lengths))
                supply[regions.region_id_for_node_or_none(start)] -= 1
                supply[region] += 1
            break


@dataclass(frozen=True, slots=True)
class Reposition:
    """Episode state. Only the committed step publishes its history and remaining paths."""

    regions: RegionIndex
    next_update_s: int
    history: dict[str, dict[str, ParcelDecisionObservation]] = field(default_factory=dict)
    paths: dict[str, _Path] = field(default_factory=dict)

    def advance(self, road, observations, runtime, start_s, end_s):
        history = {}
        paths = {}
        moves = []
        refresh = start_s >= self.next_update_s
        for platform, observation in observations.items():
            previous = self.history.get(platform, {})
            seen = recent_pickups(chain(previous.values(), observation.waiting_pickups), start_s)
            history[platform] = seen
            # Settlement has already installed local and cross-platform assignments.
            idle = [runtime[v.vehicle_id].snapshot for v in observation.vehicles
                    if _idle(runtime[v.vehicle_id].snapshot)]
            active = {v.vehicle_id: self.paths[v.vehicle_id] for v in idle if v.vehicle_id in self.paths}
            if refresh and seen:
                _assign(road, self.regions, idle, seen.values(), active)
            for vehicle in idle:
                key = vehicle.vehicle_id
                if key in active:
                    moved, move, onward = active[key].advance(road, vehicle, end_s - start_s)
                    runtime[key] = replace(runtime[key], snapshot=moved)
                    moves.append(move)
                    if onward:
                        paths[key] = onward
        next_update = self.next_update_s + UPDATE_S if refresh else self.next_update_s
        return Reposition(self.regions, next_update, history, paths), tuple(moves)
