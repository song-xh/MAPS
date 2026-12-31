"""MPCS observer equivalence, replay evidence and settlement timing."""

from dataclasses import replace
from math import fsum

import pytest

from maps_demo.engine import prepare_demo, run_demo, steps_from_frame
from maps_workbench.engine import simulate
from maps_workbench.spec import ALL, TARGET, EvaluationProfile, ScenarioConfig
from mpcs.config import DatasetSplit
from mpcs.data.Adapters import prepare_scenario
from mpcs.experiments.Runner import builtin_algorithms, run_episode


def settings(algorithm, mode=ALL, **scenario):
    return {
        **ScenarioConfig(**scenario).model_dump(), **EvaluationProfile(mode=mode).model_dump(),
        "seed": 11, "algorithm": algorithm, "params": {},
    }


def test_joint_frames_reconcile_pickup_count_and_ledger():
    frames, starts = [], []
    summary = simulate(settings("greedy", dropoffs_per_platform=1),
                       lambda *args: starts.append(args), frames.append, lambda *_: None)
    (meta, catalog, geography), = starts
    assert len(frames) == meta["frame_count"] == summary["batches"]
    assert len(catalog) == 44 and summary["total_pickups"] == 40
    assert geography["segments"]
    assert frames[0]["after"] == frames[1]["before"]
    events = [e for frame in frames for e in frame["events"]]
    assignments = [e for e in events if e["type"] == "assignment"]
    assert len(assignments) == summary["assigned_pickups"]
    assert {e["origin_platform_id"] for e in assignments} == set(meta["platforms"])
    assert any(e["type"] == "local_options" for e in events)
    assert any(e["type"] == "awards" for e in events)
    award = next(e for e in events if e["type"] == "awards" and e["valid_bidder_count"] >= 2)
    details = frames[award["frame"] - 1]["details"][award["parcel_id"]]
    verified = {e["platform_id"] for e in details["evidence"]
                if e["kind"] == "bid_validation" and e.get("feasible")}
    assert award["winner"] in verified
    assert {e["platform"] for e in details["valid_bids"]} <= verified
    assert any(e["type"] == "decision_evidence" and e["kind"] == "pool_rule"
               and e["fare_rank"] == 1 for e in events)
    assert any(e["type"] == "distance" and e["distance_km"] > 0 for e in events)
    for platform, profit in summary["profit_by_platform"].items():
        assert profit == pytest.approx(fsum(
            e["delta_profit"] for e in events if e["type"] == "ledger_delta" and e["platform_id"] == platform
        ))


@pytest.mark.parametrize("method", ["mra", "impgta"])
def test_observation_preserves_single_random_cross_selection(method):
    selected = settings(method)
    config, prepared = prepare_demo(selected)
    try:
        direct, _ = run_episode(
            config, prepared, lambda *args: builtin_algorithms().create(method, *args),
            seed=11, method=method,
        )
    finally:
        prepared.road_network.close()
    frames = []
    replay = simulate(selected, lambda *_: None, frames.append, lambda *_: None)
    assert direct["cross_assignments"] > 0
    assignments = [e for f in frames for e in f["events"] if e["type"] == "assignment" and e["cross_economic_terms"]]
    assert {e["economics_contract_version"] for e in assignments} == {"fixed-share-v1"}
    for item in assignments:
        evidence = frames[item["frame"] - 1]["details"][item["parcel_id"]]["evidence"]
        draw, = [e for e in evidence if e["kind"] == "candidate_draw"]
        assert draw["vehicle_id"] == item["vehicle_id"]
        assert draw["platform_id"] == item["serving_platform_id"]
        terms = item["cross_economic_terms"]
        assert terms["payment_amount"] == pytest.approx(terms["fare_amount"] * selected["sharing_rate"])
    for field in ("profit_by_platform", "local_assignments", "cross_assignments", "assignment_rate"):
        assert replay[field] == direct[field]


def test_receipt_after_assignment_in_empty_batch():
    selected = settings("rl-capa", TARGET, platforms=2, vehicles_per_platform=1,
                        step_size_s=10, deadline_s=180)
    config, base = prepare_demo({**selected, "speed_km_per_s": 0.002})
    road = base.road_network
    try:
        # Two pickups exceed one courier's capacity. The partner drives 100 m in five frames.
        vehicles = {
            p: [replace(v, current_road_node_id="n0", current_location=road.location("n0")) for v in vs]
            for p, vs in base.initial_vehicles.items()
        }
        parcels = [
            replace(parcel, arrival_time_s=0, deadline_s=180, road_node_id="n1", capacity_units=2,
                    location=road.location("n1"), region_id=base.region_index.region_id_for_node("n1"))
            for parcel in base.task_partition.datasets["P1"].pickup_parcels[:2]
        ]
        prepared = prepare_scenario(
            config, DatasetSplit.TEST, road_network=road, region_index=base.region_index,
            station_index=base.station_index, parcels_by_platform={"P1": parcels, "P2": []},
            vehicles_by_platform=vehicles,
        )
        frames = []
        run = run_demo(selected, scenario=(config, prepared), on_start=lambda *_: None,
                       batch_sink=frames.append)
    finally:
        road.close()
    assignment, = [e for e in frames[5]["events"] if e["type"] == "assignment"]
    assert any(e["kind"] == "pool_rule" and e["stage"] == "parcel"
               for e in frames[5]["details"][assignment["parcel_id"]]["evidence"])
    later = frames[9]
    assert not later["batch_parcels"]
    receipts = [e for e in later["events"] if e["type"] in {"origin_receipt", "serving_receipt"}]
    assert len(receipts) == 2
    assert {e["assignment_id"] for e in receipts} == {assignment["assignment_id"]}
    assert later["details"][assignment["parcel_id"]]["origin_receipt"]["assignment_frame"] == 6
    assert later["record"]["profit"] == frames[5]["record"]["profit"]
    from maps_demo.app import _batch_detail

    run["steps"] = steps_from_frame(later)
    assert "Pickup receipts" in str(_batch_detail(run, 4))
