"""Physical travel, eligibility and replay for the recent-demand intervention."""

from dataclasses import replace
from functools import partial
from math import fsum

import networkx as nx
import pytest

from maps_demo.engine import prepare_demo, run_prepared_replay
from maps_workbench import algorithms, assets, runs, worker
from maps_workbench.probe_replay import restore
from maps_workbench.spec import EvaluationProfile, ExperimentSpec, ScenarioConfig, resolve
from maps_workbench.storage import database
from mpcs.config import DatasetSplit
from mpcs.core.GraphUtils import RegionIndex, RoadNetwork, StationIndex
from mpcs.core.Reposition import recent_pickups
from mpcs.data.Adapters import prepare_scenario


@pytest.fixture
def directed():
    settings = {
        **ScenarioConfig(platforms=2, vehicles_per_platform=1, step_size_s=20, deadline_s=120,
                         window_end="00:04", speed_kmh=7.2).model_dump(),
        **EvaluationProfile().model_dump(), "algorithm": "greedy", "params": {}, "seed": 11,
        "speed_km_per_s": 0.002, "reposition": True,
    }
    config, base = prepare_demo(settings)
    base.road_network.close()
    graph = nx.DiGraph()
    for i in range(3):
        graph.add_node(f"n{i}", x=104 + 0.001 * i, y=30.7)
    graph.add_edge("n0", "n1", length_m=100)
    graph.add_edge("n1", "n0", length_m=150)
    graph.add_edge("n2", "n1", length_m=50)
    with RoadNetwork(graph, source_cache_size=3) as road:
        regions = RegionIndex(graph_node_ids=road.node_ids, regions=[
            replace(r, node_ids=r.node_ids | {"n2"}) if "n0" in r.node_ids else r
            for r in base.region_index.regions
        ])
        stations = StationIndex(stations=base.station_index.stations, road_network=road)
        vehicles = {p: [replace(v, current_road_node_id="n0", current_location=road.location("n0"))
                        for v in fleet] for p, fleet in base.initial_vehicles.items()}
        # The most popular region has three pickups at an unreachable node.
        orders = [replace(p, road_node_id=node, region_id=regions.region_id_for_node(node),
                          location=road.location(node), capacity_units=1,
                          arrival_time_s=220 if node == "n0" else 0,
                          deadline_s=340 if node == "n0" else 30)
                  for p, node in zip(base.task_partition.datasets["P1"].pickup_parcels,
                                     ("n2", "n2", "n2", "n1", "n0"))]
        prepared = prepare_scenario(
            config, DatasetSplit.TEST, road_network=road, region_index=regions, station_index=stations,
            parcels_by_platform={"P1": orders, "P2": []}, vehicles_by_platform=vehicles,
        )
        yield settings, config, prepared


def test_demand_counts_a_waiting_pickup_once_within_the_observed_window(directed):
    _, _, prepared = directed
    orders = prepared.task_partition.datasets["P1"].pickup_parcels
    assert len(recent_pickups(orders + orders, 200)) == 4
    assert len(recent_pickups(orders, 600)) == 5
    assert len(recent_pickups(orders, 601)) == 1


def test_empty_travel_stops_at_the_target_with_unused_time(directed):
    settings, config, base = directed
    prepared = prepare_scenario(
        config, DatasetSplit.TEST, road_network=base.road_network, region_index=base.region_index,
        station_index=base.station_index, vehicles_by_platform=base.initial_vehicles,
        parcels_by_platform={"P1": base.task_partition.datasets["P1"].pickup_parcels[:-1], "P2": []},
    )
    frames = []
    result = run_prepared_replay(
        settings, config, prepared, factory=partial(algorithms.make_session, settings),
        batch_sink=frames.append, progress=None, on_start=None,
    )
    moves = [e for f in frames for e in f["events"] if e["type"] == "reposition"]
    assert [e["distance_km"] for e in moves] == pytest.approx([0.04, 0.04, 0.02])
    assert result["summary"]["reposition_km"] == pytest.approx(0.1)
    assert frames[-1]["after"]["vehicles"][moves[0]["vehicle_id"]]["point"] == [104.001, 30.7]


def test_assignment_interrupts_guidance_and_finishes_the_directed_edge(directed):
    settings, config, prepared = directed
    frames = []
    result = run_prepared_replay(
        settings, config, prepared, factory=partial(algorithms.make_session, settings),
        batch_sink=frames.append, progress=None, on_start=None,
    )
    events = [event for frame in frames for event in frame["events"]]
    move, = [e for e in events if e["type"] == "reposition"]
    assert (move["frame"], move["sim_time_s"], move["platform_id"], move["target_node"]) == (11, 200, "P1", "n1")
    assert move["distance_km"] == pytest.approx(0.04)
    assert move["cost_amount"] == pytest.approx(0.04 * config.reward.travel_cost_per_km)
    assert result["summary"]["reposition_cost"] == move["cost_amount"]
    assert result["summary"]["reposition_km"] == move["distance_km"]
    key = move["vehicle_id"]
    assert frames[10]["after"]["vehicles"][key]["point"][0] == pytest.approx(104.0004, abs=1e-8)
    assert frames[11]["after"]["vehicles"][key]["point"][0] == pytest.approx(104.0008, abs=1e-8)
    # The courier must finish 60 m before taking the 150 m return edge to n0.
    option, = [e for e in events if e["type"] == "local_options"]
    assert option["frame"] == 12 and option["extra_km"] == pytest.approx(0.21)
    collected, = [e for e in events if e.get("event_type") == "pickup_collected" and e["type"] == "dynamics"]
    assert option["eta_s"] == pytest.approx(325)
    assert collected["sim_time_s"] == pytest.approx(option["eta_s"])
    assert fsum(e["distance_km"] for e in events if e["type"] == "distance") == pytest.approx(0.25)
    assert result["summary"]["profit"] == pytest.approx(fsum(
        e["delta_profit"] for e in events if e["type"] == "ledger_delta"
    ))


def test_intervention_replays_from_the_same_prefix(tmp_path):
    assets.initialize(tmp_path)
    runs.initialize(tmp_path)
    spec = ExperimentSpec(
        seeds=[11], scenario=dict(platforms=2, vehicles_per_platform=5, step_size_s=20,
                                  deadline_s=120, window_end="00:05", speed_kmh=7.2),
        variants=[dict(id="guide", name="Guide", factor="reposition", value=True)],
    )
    _, guide = runs.submit(tmp_path, spec.model_dump(), resolve(tmp_path, spec))["runs"]
    with database(tmp_path) as db:
        db.execute("UPDATE runs SET status='running' WHERE id=?", (guide["id"],))
    worker.execute(tmp_path, guide["id"])
    run = runs.get_run(tmp_path, guide["id"])
    assert run["status"] == "succeeded", run["error"]
    first = run["summary"]["first_reposition"]
    assert first["frame"] == 11
    with restore(tmp_path, run, 12) as state:
        assert state.verify_original()["after"] == state.recorded["after"]
