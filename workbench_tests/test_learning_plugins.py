"""Learning policies share one versioned contract for training and frozen evaluation."""

import json

import pytest
import torch
from fastapi.testclient import TestClient

from examples import tiny_policy
from maps_workbench import assets, runs, training_worker, worker
from maps_workbench.api import app
from maps_workbench.spec import ALL, MIXED
from maps_workbench.storage import database


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    assets.initialize(tmp_path)
    runs.initialize(tmp_path)
    return TestClient(app)


def test_catalog_and_inference_only_policy(client, tmp_path):
    methods = {m["id"]: m for m in client.get("/api/algorithms").json()}
    rules = {key for key, m in methods.items() if m["family"] == "heuristic"}
    assert len(rules) == 7 and "rl-capa" in rules
    assert all(not methods[k]["trainable"] and not methods[k]["needs_model"] for k in rules)
    assert methods["ppo"]["decision_points"] == ["pool"]
    assert methods["ppo"]["trainable"] and methods["ppo"]["framework"] == "PyTorch"
    assert set(methods["ppo"]["training_schema"]["properties"]) == {
        "learning_rate", "critic_learning_rate", "gamma", "clip_ratio", "entropy_coefficient",
    }
    plugin = tmp_path / "frozen.py"
    plugin.write_text(f'''
ALGORITHMS = {{"frozen": {{"modes": ["{ALL}"]}}}}

def register(runner):
    runner.register_learner("frozen", load_policy=lambda path, params: None,
                            inspect_checkpoint=lambda path: {{"schema_version": 1, "platform_ids": ["P1"]}})
''', encoding="utf-8")
    entry = client.post("/api/plugins", json={"path": str(plugin)}).raise_for_status().json()["algorithms"][0]
    assert entry["needs_model"] and not entry["trainable"] and entry["modes"] == [ALL]
    rejected = client.post("/api/training/validate", json={"algorithm": "frozen"})
    assert rejected.status_code == 422 and "trainable" in rejected.text
    rejected = client.post("/api/models", json={"path": str(plugin), "algorithm": "frozen"})
    assert rejected.status_code == 422 and "checkpoint mode" in rejected.text


@pytest.mark.parametrize("mixed", [False, True])
def test_train_register_and_run_tiny_policy(client, tmp_path, mixed):
    plugin = {"path": "examples/tiny_policy.py"}
    snapshot = client.post("/api/plugins", json=plugin).raise_for_status().json()
    item = snapshot["algorithms"][0]
    assert item["family"] == "deep_learning" and item["trainable"] and item["modes"] == [ALL, MIXED]
    scenario = {"platforms": 2, "pickups_per_platform": 6}
    profile = ({"mode": MIXED, "learner_platform": "P2", "local_matcher": "km",
                "platform_policies": {"P1": "mra", "P2": "tiny-pool"}} if mixed else {})
    spec = {"algorithm": "tiny-pool", "scenario": {**scenario, "split": "train"}, "evaluation": scenario,
            "profile": profile, "seed": 11, "episodes": 2, "parameters": {"learning_rate": 0.03}}
    invalid = client.post("/api/training/validate", json={**spec, "parameters": {"learning_rate": 0}})
    assert invalid.status_code == 422 and "learning_rate" in invalid.text
    key = client.post("/api/training", json=spec).raise_for_status().json()["id"]
    with database(tmp_path) as db:
        db.execute("UPDATE training SET status='running' WHERE id=?", (key,))
    training_worker.execute(tmp_path, key)
    job = client.get(f"/api/training/{key}").json()
    assert job["status"] == "succeeded", job["error"]
    metrics = client.get(f"/api/training/{key}/metrics").json()
    assert [r["episode"] for r in metrics] == [1, 2]
    assert any(r["actor_loss"] for r in metrics)
    model = next(m for m in client.get("/api/models").json() if m["id"] == job["model_id"])
    assert model["plugin_id"] == snapshot["id"] and model["algorithm_version"] == snapshot["version"]
    assert model["training_id"] == key and model["parameters"] == spec["parameters"]
    assert model["platform_ids"] == (["P2"] if mixed else ["P1", "P2"])
    weights = torch.load(model["path"], weights_only=True)["weights"]
    with torch.random.fork_rng(devices=[]):
        torch.manual_seed(spec["seed"])
        initial = tiny_policy._network().state_dict()
    assert not torch.equal(weights["0.weight"], initial["0.weight"])
    draft = job["draft"]
    assert client.post("/api/algorithms/dry-run", json=draft).raise_for_status().json()["ok"]
    method = "mixed" if mixed else "tiny-pool"
    field = "params.tiny-pool.local_threshold" if mixed else "params.local_threshold"
    variant = {"id": "release", "name": "Release all", "factor": field, "value": 1}
    threshold = {"local_threshold": 0}
    draft["parameters"][method] = {"tiny-pool": threshold} if mixed else threshold
    if mixed:
        bad_profile = {**profile, "platform_policies": {"P1": "ppo", "P2": "tiny-pool"}}
        invalid = client.post("/api/experiments/validate", json={**draft, "profile": bad_profile})
        assert invalid.status_code == 422 and "one learning policy" in invalid.text
    else:
        foreign = {**draft, "algorithms": ["ppo"], "models": {"ppo": model["id"]}, "parameters": {}}
        invalid = client.post("/api/experiments/validate", json=foreign)
        assert invalid.status_code == 422 and "tiny-pool version" in invalid.text
        other = client.post("/api/models", json={
            "path": model["path"], "name": model["name"], "algorithm": "tiny-pool",
        }).raise_for_status().json()
        assert other["version"] == 2
        control = {"id": "model", "name": "Second model", "factor": "model", "value": other["id"]}
        client.post("/api/experiments/validate", json={**draft, "variants": [control]}).raise_for_status()

    experiment = client.post("/api/experiments", json={**draft, "variants": [variant]}).raise_for_status().json()
    client.post("/api/plugins", json=plugin).raise_for_status()
    incompatible = client.post("/api/experiments/validate", json=draft)
    assert incompatible.status_code == 422 and "version 2" in incompatible.text
    for run, action in zip(experiment["runs"], ("LOCAL", "RELEASE"), strict=True):
        run_id = run["id"]
        with database(tmp_path) as db:
            db.execute("UPDATE runs SET status='running' WHERE id=?", (run_id,))
        worker.execute(tmp_path, run_id)
        assert runs.get_run(tmp_path, run_id)["status"] == "succeeded"
        events = (tmp_path / "runs" / run_id / "events.jsonl").read_text(encoding="utf-8")
        assert {e["action"] for e in map(json.loads, events.splitlines())
                if e["type"] == "decision" and e["origin_platform_id"] in model["platform_ids"]} == {action}
        probes = client.get(f"/api/runs/{run_id}/probes").raise_for_status().json()
        assert "plugin" in probes["reason"] and not probes["methods"][0]["supported"]
