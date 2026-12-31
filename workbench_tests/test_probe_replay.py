"""Resume the exact pre-decision observations of a recorded execution."""

import gzip
import json

import pytest

from maps_workbench import assets, runs, worker
from maps_workbench.probe_replay import restore
from maps_workbench.spec import MIXED, TARGET, ExperimentSpec, resolve
from maps_workbench.storage import database


def record(root, method="greedy", **options):
    assets.initialize(root)
    runs.initialize(root)
    spec = ExperimentSpec(
        algorithms=[method], seeds=[11],
        scenario={"platforms": 2, "pickups_per_platform": 5, "step_size_s": 10},
        **options,
    )
    run, = runs.submit(root, spec.model_dump(), resolve(root, spec))["runs"]
    with database(root) as db:
        db.execute("UPDATE runs SET status='running' WHERE id=?", (run["id"],))
    worker.execute(root, run["id"])
    saved = runs.get_run(root, run["id"])
    assert saved["status"] == "succeeded", saved["error"]
    return saved


@pytest.mark.parametrize("method", ["greedy", "mra", "impgta", "rl-capa"])
def test_resume_real_observations_and_reproduce_a_frame(tmp_path, method):
    run = record(tmp_path, method)
    with restore(tmp_path, run, 6) as state:
        frame = state.verify_original()
        assert frame["decisions"] == state.recorded["decisions"]
        assert frame["record"]["profit"] == state.recorded["record"]["profit"]
        assert state.environment.current_time_s == state.recorded["decision_time_s"] == 50
        for platform, obs in state.observations.items():
            assert obs is state.environment.current_observations[platform]
            assert [o.frame.current_time_s for o in state.observation_history[platform]] == list(range(0, 50, 10))
        with state.fork() as branch:
            assert branch.observations == state.observations
            assert branch.prepared.road_network is not state.prepared.road_network
            assert branch.session is not state.session
            assert branch.step(branch.decide())["after"] == frame["after"]
        assert state.environment.current_time_s == 50


def test_same_vehicle_position_with_less_free_capacity_is_not_the_same_input(tmp_path):
    run = record(tmp_path)
    path = tmp_path / "runs" / run["id"] / "frames-0000.json.gz"
    frames = json.loads(gzip.decompress(path.read_bytes()))
    vehicle = next(iter(frames[0]["before"]["vehicles"].values()))
    vehicle["load"] += 1
    path.write_bytes(gzip.compress(json.dumps(frames).encode()))
    with pytest.raises(ValueError, match="Batch 1.*load"), restore(tmp_path, run, 1):
        pytest.fail("The vehicle position alone cannot establish equal capacity")


def test_legacy_recording_requires_decision_evidence(tmp_path):
    run = record(tmp_path)
    path = tmp_path / "runs" / run["id"] / "shared.json.gz"
    shared = json.loads(gzip.decompress(path.read_bytes()))
    del shared["meta"]["evidence_version"]
    path.write_bytes(gzip.compress(json.dumps(shared).encode()))
    with pytest.raises(ValueError, match="decision evidence"), restore(tmp_path, run, 1):
        pytest.fail("The legacy recording lacked decision evidence")


def test_changed_history_and_changed_settlement_are_localized(tmp_path):
    run = record(tmp_path)
    path = tmp_path / "runs" / run["id"] / "frames-0000.json.gz"
    frames = json.loads(gzip.decompress(path.read_bytes()))
    frame = next(f for f in frames if f["decisions"])
    batch = frame["batch"]
    parcel, action = next(iter(frame["decisions"].items()))
    frame["decisions"][parcel] = "WAIT" if action != "WAIT" else "LOCAL"
    path.write_bytes(gzip.compress(json.dumps(frames).encode()))
    with pytest.raises(ValueError, match=f"Batch {batch}.*decisions"), restore(tmp_path, run, batch + 1):
        pytest.fail("The earlier decision differed")
    frame["decisions"][parcel] = action
    frame["record"]["profit"] += 1
    path.write_bytes(gzip.compress(json.dumps(frames).encode()))
    with restore(tmp_path, run, batch) as state, pytest.raises(ValueError, match=f"Batch {batch}.*profit"):
        state.verify_original()


@pytest.mark.parametrize(("method", "profile"), [
    ("mixed", {"mode": MIXED, "platform_policies": {"P1": "rl-capa", "P2": "mra"},
               "local_matcher": "km", "cross_mechanism": "pool-random"}),
    ("ramcom", {"mode": TARGET, "primary_platform": "P2"}),
])
def test_resume_across_a_block_with_the_recorded_lineup(tmp_path, method, profile):
    run = record(tmp_path, method, profile=profile)
    with restore(tmp_path, run, 11) as state:
        frame = state.verify_original()
        assert frame["batch"] == 11
        assert frame["after"] == state.recorded["after"]
        assert len(state.observation_history["P2"]) == 10
