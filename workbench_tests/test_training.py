"""Training isolation, local worker lifecycle and held-out evaluation."""

import json
import time

import pytest
from fastapi.testclient import TestClient

from maps_workbench import assets, runs, training, training_worker
from maps_workbench.api import app
from maps_workbench.spec import MIXED, ExperimentSpec, resolve
from maps_workbench.storage import database


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    monkeypatch.setenv("MAPS_WORKERS", "1")
    assets.initialize(tmp_path)
    runs.initialize(tmp_path)
    return tmp_path


@pytest.fixture
def client(workspace):
    with TestClient(app) as api:
        yield api


def design(**scenario):
    base = {"platforms": 2, "pickups_per_platform": 3, **scenario}
    return {"name": "Two platforms", "algorithm": "ppo", "episodes": 2, "seed": 13,
            "scenario": {**base, "split": "train"}, "evaluation": {**base, "split": "test"}}


def wait_for(client, path, status):
    deadline = time.monotonic() + 75
    while time.monotonic() < deadline:
        item = client.get(path).raise_for_status().json()
        if item["status"] == status:
            return item
        assert item["status"] in {"queued", "running"}, item.get("error") or item["message"]
        time.sleep(0.1)
    pytest.fail(f"Timed out waiting for {status}: {item['message']}")


def test_joint_ppo_persists_losses_and_runs_held_out_draft(client, workspace):
    payload = {**design(), "parameters": {"learning_rate": 0.001}, "profile": {"local_matcher": "km"}}
    preview = client.post("/api/training/validate", json=payload).raise_for_status().json()
    assert preview["min_episodes"] == 2 and preview["scenario"]["sample_counts"]["P1"]["pickup"] == 3
    assert preview["parameters"]["learning_rate"] == 0.001
    job = client.post("/api/training", json=payload).raise_for_status().json()
    path = "/api/training/" + job["id"]
    done = wait_for(client, path, "succeeded")
    assert client.get("/api/training").json() == [done]
    assert done["progress"] == 100 and done["episode"] == 2
    assert done["created_at"] <= done["started_at"] <= done["finished_at"]
    assert not client.get("/api/experiments").json()
    metrics = client.get(path + "/metrics").raise_for_status().json()
    assert [(m["learner"], m["seed"]) for m in metrics] == [("P1", 14), ("P2", 15)]
    assert all({"actor_loss", "critic_loss", "operating_profit", "assignment_rate", "reward"} <= m.keys()
               for m in metrics)
    assert [json.loads(row) for row in client.get(path + "/artifacts/metrics.jsonl").text.splitlines()] == metrics
    snapshot = client.get(path + "/artifacts/snapshot.json").raise_for_status().json()
    assert snapshot["settings"]["split"] == "train" and "evaluation" not in snapshot["settings"]
    model = assets.get_asset(workspace, "models", done["model_id"])
    assert model["training_id"] == job["id"] and model["platform_ids"] == ["P1", "P2"]
    assert client.delete("/api/assets/" + model["id"]).status_code == 422
    draft = done["draft"]
    assert draft["scenario"]["split"] == "test" and draft["models"] == {"ppo": model["id"]}
    run, = client.post("/api/experiments", json=draft).raise_for_status().json()["runs"]
    assert run["settings"]["local_matcher"] == "km"
    result = wait_for(client, "/api/runs/" + run["id"], "succeeded")
    assert result["summary"]["split"] == "test" and result["summary"]["total_pickups"] == 6


def test_imported_windows_and_mixed_learner_use_separate_orders(client, workspace):
    sample = client.post("/api/sample").raise_for_status().json()
    payload = design(dataset=sample["id"], network=sample["network"], window_start="09:00", window_end="09:05")
    invalid = client.post("/api/training", json=payload)
    assert invalid.status_code == 422 and invalid.json()["code"] == "training_overlap"
    payload["scenario"]["window_end"] = "09:02"
    payload["evaluation"]["window_start"] = "09:02"
    payload["episodes"] = 1
    payload["profile"] = {"mode": MIXED, "learner_platform": "P2", "platform_policies": {"P1": "mra", "P2": "ppo"},
                          "local_matcher": "km", "cross_mechanism": "regional-fixed"}
    job = client.post("/api/training", json=payload).raise_for_status().json()
    path = "/api/training/" + job["id"]
    done = wait_for(client, path, "succeeded")
    preview = done["validation"]
    assert preview["scenario"]["sample_counts"]["P1"]["pickup"] == 2
    assert preview["evaluation"]["sample_counts"]["P1"]["pickup"] == 1
    assert client.get(path + "/metrics").json()[0]["learner"] == "P2"
    assert assets.get_asset(workspace, "datasets", sample["id"])["splits"] == ["test"]
    assert client.delete("/api/assets/" + sample["id"]).status_code == 422
    model = assets.get_asset(workspace, "models", done["model_id"])
    assert model["platform_ids"] == ["P2"]
    draft = ExperimentSpec.model_validate(done["draft"])
    settings, = resolve(workspace, draft)
    assert settings["model"] == model["id"] and settings["algorithm"] == "mixed"
    assert settings["window_start"] == "09:02"
    assert settings["platform_policies"] == payload["profile"]["platform_policies"]
    assert settings["local_matcher"] == "km" and settings["cross_mechanism"] == "regional-fixed"


def test_daily_roles_are_checked_across_platforms_and_used_by_the_engine(client, workspace):
    from maps_workbench.engine import prepare_run

    sample = client.post("/api/sample").raise_for_status().json()
    path = workspace / "days.csv"
    path.write_text(
        "order_id,platform_id,arrival_time,longitude,latitude,parcel_type,fare_amount,capacity_units\n"
        "1,East,2021-07-01 09:00:00,103.84,1.292,pickup,14,3\n"
        "2,West,2021-07-01 09:00:30,103.84,1.292,pickup,11,1\n"
        "3,East,2021-07-02 09:00:00,103.84,1.292,pickup,15,2\n"
        "4,West,2021-07-02 09:01:30,103.84,1.292,pickup,16,1\n")
    data = client.post("/api/imports/datasets/preview", json={
        "paths": [str(path)], "format": "csv", "schema": "mapped-parcel-v2", "network": sample["network"],
    }).raise_for_status().json()
    client.post(f"/api/imports/{data['id']}/confirm").raise_for_status()
    payload = design(dataset=data["id"], network=sample["network"], window_start="09:00", window_end="09:02")
    day1, day2 = data["sources"]
    payload["scenario"]["sources"] = {"P1": day1, "P2": day2}
    payload["evaluation"]["sources"] = {"P1": day2, "P2": day1}
    assert client.post("/api/training/validate", json=payload).json()["code"] == "training_overlap"
    payload["scenario"]["sources"] = {"P1": day1, "P2": day1}
    payload["evaluation"]["sources"] = {"P1": day2, "P2": day2}
    preview, settings = training.resolve(workspace, training.TrainingSpec(**payload))
    assert preview["evaluation"]["sources"] == payload["evaluation"]["sources"]
    config, prepared = prepare_run(settings)
    try:
        assert prepared.dataset_split.value == "train"
        assert config.dataset.train_source_files == (day1,)
        assert not config.dataset.test_source_files
        assert {p.fare_amount for p in prepared.task_partition.manifest.entries} == {11, 14}
    finally:
        prepared.road_network.close()
    payload["evaluation"]["window_end"] = "09:01"
    invalid = client.post("/api/training/validate", json=payload)
    assert invalid.status_code == 422 and "P2" in invalid.text
    assert not client.get("/api/training").json()


def test_invalid_training_requests_are_rejected_before_scheduling(client):
    invalid = [
        {**design(), "episodes": 1},
        {**design(), "parameters": {"gamma": 1.1}},
        {**design(), "algorithm": "greedy"},
        {**design(), "evaluation": {"platforms": 3}},
        {**design(), "scenario": {"platforms": 2, "split": "test"}},
        design(pickups_per_platform=0, dropoffs_per_platform=1),
        design(dataset="shanghai", network="shanghai"),
        design(dataset="chengdu", network="chengdu", sources={"P1": "test", "P2": "test"}),
        {**design(), "profile": {"mode": MIXED, "platform_policies": {"P1": "ppo", "P2": "ppo"}}},
    ]
    for payload in invalid:
        assert client.post("/api/training", json=payload).status_code == 422
    assert not client.get("/api/training").json()


def test_training_and_runs_share_one_slot_and_support_cancellation(client):
    first = client.post("/api/training", json=design()).raise_for_status().json()
    path = "/api/training/" + first["id"]
    wait_for(client, path, "running")
    run, = client.post("/api/experiments", json={}).raise_for_status().json()["runs"]
    queued = client.post("/api/training", json=design()).raise_for_status().json()
    assert client.post(f"/api/training/{queued['id']}/cancel").json()["status"] == "cancelled"
    assert client.get("/api/runs/" + run["id"]).json()["status"] == "queued"
    assert client.post(path + "/cancel").json()["cancel_requested"]
    stopped = wait_for(client, path, "cancelled")
    assert not stopped["model_id"] and not stopped["draft"]
    wait_for(client, "/api/runs/" + run["id"], "succeeded")


def test_failed_training_retains_partial_metrics_and_diagnostics(workspace, monkeypatch):
    job = training.submit(workspace, training.TrainingSpec(**design()))
    with database(workspace) as db:
        db.execute("UPDATE training SET status='running' WHERE id=?", (job["id"],))

    def fail(settings, spec, recorder):
        recorder.record({"episode": 1, "loss": 0.6})
        raise RuntimeError("Trainer stopped")

    monkeypatch.setattr(training_worker, "_train", fail)
    training_worker.execute(workspace, job["id"])
    failed = training.get_job(workspace, job["id"])
    assert failed["status"] == "failed" and failed["episode"] == 1
    assert failed["model_id"] is None and failed["draft"] is None
    assert "Trainer stopped" in failed["error"]
    assert "Traceback" in (workspace / "training" / job["id"] / "run.log").read_text(encoding="utf-8")
    assert training.metrics(workspace, job["id"]) == [{"episode": 1, "loss": 0.6}]
    assert not assets.list_assets(workspace, "models")


def test_running_ppo_cancellation_stops_at_frame_boundary(workspace, monkeypatch):
    job = training.submit(workspace, training.TrainingSpec(**design()))
    with database(workspace) as db:
        db.execute("UPDATE training SET status='running' WHERE id=?", (job["id"],))
    report = training_worker.Recorder.batch

    def stop_on_first_batch(recorder, episode, batch, steps):
        assert (episode, batch) == (1, 1)
        training.cancel(workspace, job["id"])
        report(recorder, episode, batch, steps)

    monkeypatch.setattr(training_worker.Recorder, "batch", stop_on_first_batch)
    training_worker.execute(workspace, job["id"])
    stopped = training.get_job(workspace, job["id"])
    assert stopped["status"] == "cancelled" and stopped["episode"] == 0
    assert not stopped["model_id"] and not training.metrics(workspace, job["id"])
