"""Query the same published attempts through both readers and check the raw event boundary."""

import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from maps_workbench import runs, study, trajectory, worker
from maps_workbench.spec import ExperimentSpec


@pytest.fixture
def pair(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    runs.initialize(tmp_path)
    spec = ExperimentSpec(algorithms=["greedy", "mra"], seeds=[11],
                          scenario={"platforms": 2, "vehicles_per_platform": 2, "step_size_s": 10,
                                    "deadline_s": 180, "speed_kmh": 36})
    settings = [{**spec.scenario.model_dump(), **spec.profile.model_dump(), "params": {},
                 "speed_km_per_s": 0.01, "algorithm": method, "seed": 11} for method in spec.algorithms]
    keys = [r["id"] for r in runs.submit(tmp_path, spec.model_dump(), settings)["runs"]]
    for key in keys:
        with runs.database(tmp_path) as db:
            db.execute("UPDATE runs SET status='running' WHERE id=?", (key,))
        worker.execute(tmp_path, key)
        assert runs.get_run(tmp_path, key)["status"] == "succeeded"
    app = FastAPI()
    app.include_router(trajectory.router)
    with TestClient(app) as client:
        yield client, f"/api/runs/{keys[0]}/trajectory", keys, tmp_path / "runs" / keys[0]


def test_query_comparison_and_index_rebuild(pair):
    client, url, keys, folder = pair
    events = [json.loads(line) for line in (folder / "events.jsonl").read_text(encoding="utf-8").splitlines()]
    sale = next(e for e in events if e["type"] == "assignment")
    pid = sale["parcel_id"]
    options = {"parcel": pid, "start_s": 10, "end_s": 30, "platform": "P1"}
    data = client.get(url + "/compare", params=options).raise_for_status().json()
    assert data["run_ids"] == keys
    assert all(q["matched"] and not q["diagnostics"] for q in data["queries"])
    first, history, assignment, window = data["queries"]
    assert first["answer"]["first"] == client.get(url).json()["first"]
    assert first["scan"]["blocks_read"] == first["index"]["partitions_decoded"]
    assert first["reuse"]["bytes_read"] == 0
    assert history["index"]["write_bytes"] and not history["reuse"]["write_bytes"]
    assert history["reuse"]["blocks_read"] < history["scan"]["blocks_read"]
    assert any(r["assignment_id"] == sale["assignment_id"] and r["batch"] == sale["frame"]
               for r in assignment["answer"][keys[0]])
    assert window["reuse"]["partitions_decoded"] == len(keys)
    assert window["reuse"]["bytes_read"] == 0
    entry = window["answer"][keys[0]]
    assert [row["time_s"] for row in entry["entries"]] == [10, 20]
    assert entry["profit"] == pytest.approx(sum(e["delta_profit"] for e in events
                                                if e["type"] == "ledger_delta" and e["platform_id"] == "P1"
                                                and e["frame"] in (2, 3)))

    (folder / "index" / "locations.json.gz").unlink()
    query = {**options, "kind": "parcel"}
    rebuilt, = client.get(url + "/compare", params=query).json()["queries"]
    assert rebuilt["matched"] and rebuilt["index"]["write_bytes"] > 0
    assert rebuilt["answer"] == history["answer"]
    (folder / "frames-0001.json.gz").unlink()
    missing, = client.get(url + "/compare", params=query).json()["queries"]
    assert missing["matched"] and "replay blocks unavailable [1]" in missing["diagnostics"][0]


def test_point_read_and_independent_window_scan(pair):
    client, url, keys, folder = pair
    point = client.get(url + "/batch?decision_time_s=10").raise_for_status().json()
    assert point["stats"]["partitions_decoded"] == len(keys)
    assert point["summary"] == client.get(url + "/batch?decision_time_s=10&scan=true").json()["summary"]
    query = url + "/compare?kind=window"
    assert client.get(query).json()["queries"][0]["matched"]
    path = folder / "events.jsonl"
    events = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
    delta = next(e for e in events if e["type"] == "ledger_delta")
    delta["local_utility_amount"] += 1
    path.write_text("".join(json.dumps(e) + "\n" for e in events), encoding="utf-8")
    mismatch, = client.get(query).json()["queries"]
    assert not mismatch["matched"] and mismatch["diagnostics"]
    assert mismatch["answer"][keys[0]]["profit"] == pytest.approx(mismatch["index_answer"][keys[0]]["profit"] + 1)


def test_nine_questions_keep_references_and_reconcile_by_order(pair):
    client, url, keys, folder = pair
    events = [json.loads(row) for row in (folder / "events.jsonl").read_text(encoding="utf-8").splitlines()]
    assignment = next(e for e in events if e["type"] == "assignment")
    options = {"kind": "all", "parcel": assignment["parcel_id"], "courier": assignment["vehicle_id"],
               "baseline": keys[1], "platform": "P1"}
    queries = client.get(url + "/compare", params=options).raise_for_status().json()["queries"]
    assert len(queries) == 9 and all(q["matched"] and q["same_diagnostics"] for q in queries)
    diff = queries[-1]["answer"][keys[0]]
    assert diff["baseline"] == keys[1]
    p = diff["platforms"]["P1"]
    assert p["target"] == pytest.approx(sum(e["delta_profit"] for e in events
                                            if e["type"] == "ledger_delta" and e["platform_id"] == "P1"))
    assert diff["gap"] == pytest.approx(sum(r["gap"] for r in p["orders"]) + p["unattributed_gap"])
    assert abs(p["residual"]) < 1e-9
    first = queries[0]
    assert first["answer"]["first"] == client.get(url).json()["first"]
    assert first["scan"]["blocks_read"] == 2 * ((first["answer"]["frames"] + 9) // 10)
    (folder / "frames-0000.json.gz").unlink()
    incomplete, = client.get(url + "/compare?kind=first").raise_for_status().json()["queries"]
    assert incomplete["matched"] and "Missing blocks" in incomplete["answer"]["reason"]


def test_platform_gap_uses_the_current_group_baseline_before_the_saved_one(pair, tmp_path):
    client, url, keys, _ = pair
    run = runs.get_run(tmp_path, keys[0])
    group = study.group_id(run, {})
    saved = study.save_view(run["experiment_id"], study.ViewRequest(
        title="Compare to MRA", run_id=keys[0], profit={"baselines": {group: "mra"}},
    ))

    def gap(**options):
        response = client.get(url + "/compare", params={"kind": "platform_gap", "platform": "P1", **options})
        query, = response.raise_for_status().json()["queries"]
        assert query["matched"] and not query["diagnostics"]
        return query["answer"]

    original = gap(view=saved["id"])
    assert original[keys[0]]["baseline"] == keys[1]
    assert gap(baselines=json.dumps({group: "mra"})) == original
    changed = {"view": saved["id"], "baselines": json.dumps({group: "greedy"})}
    reverse = gap(**changed)
    assert reverse[keys[1]]["baseline"] == keys[0]
    assert reverse[keys[1]]["gap"] == pytest.approx(-original[keys[0]]["gap"])
    assert gap(**changed, baseline=keys[1]) == original
