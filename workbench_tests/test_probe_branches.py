"""A short, verified intervention has its own history and never posts to a run."""

import gzip
import json
from time import monotonic, sleep

import pytest
from fastapi.testclient import TestClient

from maps_workbench import assets, probe_branch, probe_branches, probe_trial, runs, worker
from maps_workbench.api import app
from maps_workbench.probes import _design
from maps_workbench.spec import ExperimentSpec, resolve
from maps_workbench.storage import database


def record(root, **options):
    assets.initialize(root)
    runs.initialize(root)
    spec = ExperimentSpec(**options)
    exp = runs.submit(root, spec.model_dump(), resolve(root, spec))
    for run in exp["runs"]:
        with database(root) as db:
            db.execute("UPDATE runs SET status='running' WHERE id=?", (run["id"],))
        worker.execute(root, run["id"])
    return runs.get_experiment(root, exp["id"])["runs"]


def wait_for(client, path):
    deadline = monotonic() + 30
    while monotonic() < deadline:
        data = client.get(path).raise_for_status().json()
        if data["status"] != "running":
            return data
        sleep(0.1)
    pytest.fail("Branch did not reach a terminal state")


def test_public_branch_matches_the_isolated_batch_and_is_recycled(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    greedy, mra = record(tmp_path, algorithms=["greedy", "mra"],
                         parameters={"greedy": {"cross_mechanism": "pool-random"}})
    key = greedy["id"]
    api = f"/api/runs/{key}"
    url = api + "/probes/branches"
    client = TestClient(app)
    events = tmp_path / "runs" / key / "events.jsonl"
    original = events.read_bytes()
    profits = client.get(api + "/profit").json()
    body = {"batch": 2, "end_batch": 2, "platform": "P1", "mode": "policy", "replacement": mra["id"]}
    submission = client.post(url, json=body).raise_for_status().json()
    link = url + "/" + submission["id"]
    result = wait_for(client, link)
    assert result["status"] == "succeeded", result
    assert result["verification"] == {"matched": True, "prefix_frames": 1, "control_frames": 1}
    row, = result["timeline"]
    assert row["reference"]["delta"] == pytest.approx(269.95)
    assert row["branch"]["delta"] == pytest.approx(284.85)
    assert row["by_platform"] == pytest.approx({"P1": 19.4, "P2": 6, "P3": 0, "P4": -10.5})
    assert row["gap"] == pytest.approx(14.9)
    assert row["draw_changes"]
    query = api + "/trajectory/compare"
    isolated, = client.get(query, params={"kind": "window", "branch": result["id"]}).raise_for_status().json()["queries"]
    assert isolated["matched"] and isolated["answer"][key]["profit"] == pytest.approx(284.85)
    assert set(isolated["answer"]) == {key}
    assert client.get(query, params={"kind": "platform_gap", "branch": result["id"]}).status_code == 422
    assert client.get(query, params={"kind": "window", "branch": result["id"], "start_s": 9999}).status_code == 422
    parcel = next(pid for pid, name in result["labels"].items() if name == "P1 · #04")
    assert row["reference"]["decisions"][parcel] == "RELEASE"
    assert row["branch"]["decisions"][parcel] == "LOCAL"
    _, _, design = _design(tmp_path, key, None, None)
    isolated = probe_trial.evaluate(tmp_path, key, dict(body, mode="batch", allow_future=False, parcel_id=parcel),
                                    design["methods"])
    for side, trial in zip(("reference", "branch"), isolated["results"], strict=True):
        frame, = probe_branches.branch_frames(tmp_path, key, result["id"], reference=side == "reference")
        assert probe_trial._outcome(frame) == trial["outcome"]
    assert client.get(api + "/profit").json() == profits
    assert runs.get_experiment(tmp_path, greedy["experiment_id"])["runs"] == [greedy, mra]
    assert client.get(api + "/probes").json()["saved"] == []
    assert events.read_bytes() == original
    assert client.get(url).json()[0]["id"] == result["id"]
    assert client.post(url, json=dict(body, end_batch=1)).status_code == 422
    assert client.post(url, json=dict(body, replacement=key)).status_code == 422
    assert client.post(url, json=dict(body, replacement="impgta")).status_code == 422
    client.delete(api).raise_for_status()
    assert client.get(link).status_code == 404
    client.post(api + "/restore").raise_for_status()
    assert client.get(link).json() == result
    client.delete(api).raise_for_status()
    client.delete(api + "/purge?confirm=true").raise_for_status()
    assert not (tmp_path / "probes" / key).exists()


def test_courier_constraints_and_ten_batch_continuation(tmp_path):
    run, = record(tmp_path, scenario={"platforms": 2, "vehicles_per_platform": 4, "pickups_per_platform": 4,
                                      "step_size_s": 10, "deadline_s": 130})
    selected, = probe_branch.courier_choices(tmp_path, run["id"], 2, "P1")
    pid = selected["parcel_id"]
    candidate = next(v["vehicle_id"] for v in selected["vehicles"] if not v["reason"])
    trial = {"batch": 2, "end_batch": 11, "platform": "P1", "mode": "courier", "parcel_id": pid,
             "replacement": candidate}
    frames = []
    result = probe_branch.evaluate(tmp_path, run, trial, lambda *_: None, frames.append)
    assert result["verification"]["control_frames"] == 10
    assert result["summary"]["first_difference"] == 2
    row = result["timeline"][0]
    for side, expected in (("reference", selected["original"]), ("branch", candidate)):
        assignment = next(a for a in row[side]["assignments"] if a["parcel_id"] == pid)
        assert assignment["vehicle_id"] == expected
    assert row["reference"]["decisions"] == row["branch"]["decisions"]
    assert [f["batch"] for f in frames] == list(range(2, 12))
    assert frames[1]["before"] == frames[0]["after"]
    with pytest.raises(ValueError, match="different feasible"):
        probe_branch.evaluate(tmp_path, run, dict(trial, replacement=selected["original"]),
                              lambda *_: None, frames.append)


def test_mechanism_restored_and_control_rejects_late_drift(tmp_path):
    run, = record(tmp_path, parameters={"greedy": {"cross_mechanism": "pool-random"}},
                  scenario={"vehicles_per_platform": 1, "step_size_s": 10})
    key = run["id"]
    trial = {"batch": 2, "end_batch": 6, "platform": "P1", "mode": "mechanism", "parcel_id": None,
             "replacement": "paper"}
    frames = []
    result = probe_branch.evaluate(tmp_path, run, trial, lambda *_: None, frames.append)
    assert result["verification"]["control_frames"] == 5
    assert result["timeline"][0]["reference"]["decisions"] == frames[0]["decisions"]
    assert not any(e.get("kind") == "candidate_draw" for e in frames[0]["events"])
    assert any(e.get("kind") == "candidate_draw" for f in frames[1:] for e in f["events"])
    path = tmp_path / "runs" / key / "frames-0000.json.gz"
    stored = json.loads(gzip.decompress(path.read_bytes()))
    for index in (5, 0):
        stored[index]["record"]["profit"] += 1
        path.write_bytes(gzip.compress(json.dumps(stored).encode()))
        with pytest.raises(ValueError, match=f"Batch {index + 1}.*profit"):
            probe_branch.evaluate(tmp_path, run, trial, lambda *_: None, frames.append)


def test_cancel_before_preparation_and_failed_intervention(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    run, = record(tmp_path)
    key = run["id"]
    url = f"/api/runs/{key}/probes/branches"
    client = TestClient(app)
    body = {"batch": 2, "end_batch": 4, "platform": "P1", "mode": "courier",
            "parcel_id": "unknown", "replacement": "unknown"}
    with monkeypatch.context() as local:
        local.setattr(probe_branches.subprocess, "Popen", lambda *_: None)
        cancelled, failed = (client.post(url, json=body).raise_for_status().json()["id"] for _ in range(2))
    client.post(f"{url}/{cancelled}/cancel").raise_for_status()
    for branch_id in (cancelled, failed):
        probe_branches.execute(tmp_path, key, branch_id)
        with pytest.raises(ValueError, match="completed branch"):
            list(probe_branches.branch_frames(tmp_path, key, branch_id))
        response = client.get(f"/api/runs/{key}/trajectory/compare", params={"kind": "window", "branch": branch_id})
        assert response.status_code == 422 and "completed branch" in response.text
    assert client.get(f"{url}/{cancelled}").json()["status"] == "cancelled"
    result = client.get(f"{url}/{failed}").json()
    assert result["status"] == "failed" and "catalog" in result["error"]
    assert runs.get_run(tmp_path, key) == run
