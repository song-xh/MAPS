"""Exercise controlled designs through the same protocol used by the workbench and CLI."""

import pytest
from fastapi.testclient import TestClient

from maps_workbench import assets, runs
from maps_workbench.api import app
from maps_workbench.engine import simulate
from maps_workbench.spec import MIXED, ExperimentSpec, resolve


@pytest.fixture
def root(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    assets.initialize(tmp_path)
    runs.initialize(tmp_path)
    return tmp_path


def change(factor="params.max_detour_km", value=0.01, key="short"):
    return {"id": key, "name": key.title(), "factor": factor, "value": value}


def play(settings):
    frames = []
    simulate(settings, lambda *_: None, frames.append, lambda *_: None)
    return frames


def test_a_parameter_is_an_independent_run_per_seed_and_changes_the_real_policy(root):
    client = TestClient(app)
    spec = {"seeds": [11, 42], "variants": [change()]}
    response = client.post("/api/experiments", json=spec)
    assert response.status_code == 201, response.text
    design = response.json()
    assert len(design["runs"]) == 4
    results = {(r["settings"]["variant_id"], r["seed"]): r for r in design["runs"]}
    assert set(results) == {("baseline", 11), ("baseline", 42), ("short", 11), ("short", 42)}
    baseline, short = [results[k, 11]["settings"] for k in ("baseline", "short")]
    assert baseline["params"]["max_detour_km"] == short["before"] == 0
    assert short["after"] == short["params"]["max_detour_km"] == 0.01
    left, right = play(baseline), play(short)
    assert left[0]["before"] == right[0]["before"]
    assert any(a["decisions"] != b["decisions"] for a, b in zip(left, right))


def test_variants_remain_distinct_in_replay_repeat_and_saved_evidence(root):
    from maps_workbench import worker
    from maps_workbench.storage import database

    client = TestClient(app)
    changes = [change(), change("deadline_s", 120, "long"), change("cross_mechanism", "pool-random", "pool")]
    experiment = client.post("/api/experiments", json={"variants": changes}).raise_for_status().json()
    for run in experiment["runs"]:
        with database(root) as db:
            db.execute("UPDATE runs SET status='running' WHERE id=?", (run["id"],))
        worker.execute(root, run["id"])
        assert runs.get_run(root, run["id"])["status"] == "succeeded"
    key = experiment["runs"][1]["id"]
    path = "/api/runs/" + key
    repeat = client.post(path + "/repeat").raise_for_status().json()
    assert repeat["settings"]["variant_id"] == "short"
    timeline = client.get(path + "/trajectory").raise_for_status().json()
    assert [m["variant_id"] for m in timeline["methods"]] == ["baseline", "short", "long", "pool"]
    assert timeline["methods"][1]["id"] == key and len(timeline["methods"][1]["history"]) == 2
    assert timeline["first"] is not None
    assert timeline["diagnostics"] == []
    assert timeline["methods"][2]["factor"] == "deadline_s"
    saved = client.post("/api/experiments/" + experiment["id"] + "/views",
                        json={"run_id": key, "tab": "contrasts", "title": "One change per run"}).raise_for_status()
    assert len(saved.json()["run_ids"]) == 4
    comparison = client.get(path + "/trajectory/compare", params={
        "view": saved.json()["id"], "kind": "platform_gap", "end_s": 60,
    }).raise_for_status().json()
    query, = comparison["queries"]
    assert query["matched"] and query["answer"][key]["baseline"] == experiment["runs"][0]["id"]
    assert experiment["runs"][3]["id"] not in query["answer"]
    for group in client.get(path + "/analysis").raise_for_status().json()["comparison"]:
        assert len(group["methods"]) == 1
    ledger = client.get(path + "/profit", params={"filters": '{"divergent":true}'}).raise_for_status().json()
    assert ledger["variant_name"] == "Short"
    assert timeline["first"]["parcel_id"] in ledger["parcels"]
    assert len(ledger["groups"]) == len(ledger["groups"][0]["methods"]) == 1
    trial = {"batch": timeline["first"]["decision_time_s"] // 30 + 1,
             "platform": timeline["first"]["parcel_id"].split(":")[0], "mode": "pool"}
    probe = client.post(path + "/probes", json=trial).raise_for_status().json()
    assert [row["variant_id"] for row in probe["results"]] == ["short", "baseline"]
    assert probe["results"][0]["actions"] != probe["results"][1]["actions"]


def test_controls_do_not_accumulate_and_mixed_keeps_the_other_platform(root):
    changes = [change("speed_kmh", 72, "speed"), change("vehicles_per_platform", 4, "fleet"),
               change("platform_policies.P2", "localsum", "lineup"), change("local_matcher", "km", "km"),
               change("cross_mechanism", "regional-fixed", "fixed"), change("reposition", True, "guide")]
    spec = ExperimentSpec(algorithms=["mixed"], scenario={"platforms": 2, "speed_kmh": 36},
                          profile={"mode": MIXED, "platform_policies": {"P1": "mra", "P2": "rl-capa"}},
                          variants=changes)
    base, speed, fleet, lineup, matcher, fixed, guide = resolve(root, spec)
    assert speed["speed_km_per_s"] == 0.02
    assert fleet["speed_km_per_s"] == 0.01 and fleet["vehicles_per_platform"] == 4
    assert lineup["platform_policies"] == {"P1": "mra", "P2": "localsum"}
    assert lineup["vehicles_per_platform"] == 2
    assert matcher["local_matcher"] == "km" and matcher["platform_policies"] == base["platform_policies"]
    assert fixed["cross_mechanism"] == "regional-fixed" and fixed["local_matcher"] == "greedy"
    assert guide["reposition"] and guide["cross_mechanism"] == "paper"
    assert play(lineup)[0]["before"] == play(base)[0]["before"]


def test_preflight_rejects_noops_duplicates_and_uncontrolled_inputs(root):
    client = TestClient(app)
    for changes in ([change(value=0)], [change("params.cross_mechanism", "pool-random")],
                    [change("deadline_s", -1)], [change("dataset", "xyz")], [change(), change(key="other")],
                    [change(key="baseline")], [change("model", "unknown")]):
        response = client.post("/api/experiments", json={"variants": changes})
        assert response.status_code == 422, changes
    assert not client.get("/api/experiments").json()


def test_checkpoint_control_preserves_frozen_models(root):
    import torch

    from maps_workbench import hub
    from mpcs.algorithms.PPOTraining import PPOTrainer
    from mpcs.core.Domain import ParcelAction
    from mpcs.experiments.Presets import dataset_preset

    models = []
    for action in (ParcelAction.RELEASE, ParcelAction.WAIT):
        checkpoint = root / f"policy-{action.name}.pt"
        config = dataset_preset("synthetic", output_root=root, platform_count=2)
        trainer = PPOTrainer(config)
        with torch.no_grad():
            for agent in trainer.agents.values():
                agent.actor[-1].bias[action] = 5
        trainer.save_checkpoint(checkpoint)
        models.append(hub.register_model(hub.Checkpoint(path=str(checkpoint)))["id"])
    spec = ExperimentSpec(algorithms=["ppo"], scenario={"platforms": 2, "pickups_per_platform": 2,
                                                       "step_size_s": 10, "deadline_s": 120},
                          models={"ppo": models[0]}, variants=[change("model", models[1], "actor")])
    a, b = resolve(root, spec)
    assert (b["before"], b["after"]) == tuple(models)
    assert a["model_path"] != b["model_path"]
    assert a["local_matcher"] == b["local_matcher"] == "greedy"
    left, right = play(a), play(b)
    assert left[0]["before"] == right[0]["before"]
    assert any("RELEASE" in f["decisions"].values() for f in left)
    assert any("WAIT" in f["decisions"].values() for f in right)
    assert any(x["decisions"] != y["decisions"] for x, y in zip(left, right))
