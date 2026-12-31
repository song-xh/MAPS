"""Probes inspect a real decision without becoming observations in the experiment."""

import csv
import json
from io import StringIO

import pytest
from fastapi.testclient import TestClient

from maps_workbench import assets, runs, worker
from maps_workbench.api import app
from maps_workbench.spec import ExperimentSpec, resolve
from maps_workbench.storage import database


@pytest.fixture
def case(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    assets.initialize(tmp_path)
    runs.initialize(tmp_path)
    spec = ExperimentSpec(
        algorithms=["greedy", "rl-capa", "mra", "impgta"],
        scenario={"platforms": 2, "vehicles_per_platform": 1, "pickups_per_platform": 7,
                  "step_size_s": 10, "deadline_s": 130},
    )
    exp = runs.submit(tmp_path, spec.model_dump(), resolve(tmp_path, spec))
    for run in exp["runs"]:
        with database(tmp_path) as db:
            db.execute("UPDATE runs SET status='running' WHERE id=?", (run["id"],))
        worker.execute(tmp_path, run["id"])
        assert runs.get_run(tmp_path, run["id"])["status"] == "succeeded"
    key = exp["runs"][0]["id"]
    events = tmp_path / "runs" / key / "events.jsonl"
    source = [json.loads(line) for line in events.read_text().splitlines()]
    decision = next(e for e in source if e["type"] == "decision" and e["frame"] > 1)
    body = {"batch": decision["frame"], "parcel_id": decision["parcel_id"],
            "platform": decision["origin_platform_id"]}
    with TestClient(app, raise_server_exceptions=True) as client:
        yield client, f"/api/runs/{key}", body, events, source


def test_probe_has_its_own_history_and_does_not_post_ledger_entries(case):
    client, path, body, log, events = case
    url = path + "/probes"
    original = log.read_bytes()
    before = client.get(path + "/profit").raise_for_status().json()
    options = client.get(url).raise_for_status().json()
    assert not options["saved"] and not options["reason"]
    assert [m["algorithm"] for m in options["methods"]] == ["greedy", "rl-capa", "mra", "impgta"]
    data = client.post(url, json=dict(**body, mode="pool", extra_methods=["localsum"])).raise_for_status().json()
    assert data["verification"]["matched"] and data["mode"] == "pool"
    assert data["verification"]["prefix_frames"] == body["batch"] - 1
    demand = data["observation"]["demand"]
    observed = {e["parcel_id"] for e in events if e["type"] == "decision" and e["frame"] <= body["batch"]
                and e["origin_platform_id"] == body["platform"]}
    assert demand["end_s"] == data["decision_time_s"]
    assert sum(r["arrivals"] for r in demand["regions"]) == len(observed)
    expected = {e["parcel_id"]: e["action"] for e in events if e["type"] == "decision"
                and e["frame"] == body["batch"] and e["origin_platform_id"] == body["platform"]}
    assert {p["parcel_id"] for p in data["observation"]["waiting"]} == set(expected)
    assert {p["parcel_id"]: p["action"] for p in data["results"][0]["actions"]} == expected
    assert all(r["outcome"] is None for r in data["results"])
    for row in data["results"]:
        if row["algorithm"] == "impgta":
            assert "future" in row["reason"].lower() and not row["actions"]
        else:
            assert row["supported"]
            assert {p["parcel_id"] for p in row["actions"]} == set(expected)
    assert data["results"][-1]["algorithm"] == "localsum"
    assert data["results"][-1]["run_id"] is None
    assert data["results"][0]["recorded"]["actions"] == expected
    assert data["results"][-1]["recorded"] is None
    assert client.get(url).json()["saved"][0]["id"] == data["id"]
    link = url + "/" + data["id"]
    assert client.get(link).json() == data == client.get(link + ".json").json()
    assert "Pool decisions" in client.get(link + ".html").text
    rows = list(csv.DictReader(StringIO(client.get(link + ".csv").text)))
    assert any(r["action"] == expected[body["parcel_id"]] for r in rows if r["parcel_id"] == body["parcel_id"])
    assert len(client.get("/api/runs").json()) == 4
    assert client.get(path + "/profit").json() == before
    assert log.read_bytes() == original
    assert client.post(url, json=dict(**body, mode="pool", extra_methods=["greedy"])).status_code == 422
    assert client.post(url, json=dict(**body, mode="pool", mechanism="paper")).status_code == 422
    assert client.post(url, json=dict(body, mode="pool", batch=999)).status_code == 422
    assert client.post(url, json=dict(body, mode="pool", platform="P3")).status_code == 422
    client.delete(path).raise_for_status()
    assert client.get(link).status_code == 404
    assert client.get("/api/trash").json()[0]["probe_count"] == 1
    client.post(path + "/restore").raise_for_status()
    assert client.get(link).json() == data
    client.delete(path).raise_for_status()
    client.delete(path + "/purge?confirm=true").raise_for_status()
    assert client.get(link).status_code == 404
    assert not (log.parents[2] / "probes" / data["run_id"]).exists()


def test_isolated_steps_reproduce_the_original_and_change_one_factor(case):
    client, path, body, log, events = case
    original = log.read_bytes()
    url = path + "/probes"
    frame = body["batch"]
    expected = sum(e["delta_profit"] for e in events if e["frame"] == frame and e["type"] == "ledger_delta")
    data = client.post(url, json=dict(**body, mode="batch", allow_future=True)).raise_for_status().json()
    control, *alternatives = data["results"]
    assert control["reference"] and control["outcome"]["delta"] == pytest.approx(expected)
    assert len(alternatives) == 3
    for row in alternatives:
        assert row["supported"] and not row["reference"]
        assert row["mechanism"] == control["mechanism"]
        result = row["outcome"]
        assert result["end_s"] == data["decision_time_s"] + 10
        assert sum(result["by_platform"].values()) == pytest.approx(result["delta"])
        def other_actions(stream):
            return [(e["parcel_id"], e["action"]) for e in stream if e["frame"] == frame
                    and e["type"] == "decision" and e["origin_platform_id"] != body["platform"]]
        assert other_actions(result["events"]) == other_actions(events)
    reply = client.post(url, json=dict(**body, mode="mechanism", mechanism="pool-random"))
    control, changed = reply.raise_for_status().json()["results"]
    assert control["actions"] == changed["actions"]
    assert control["algorithm"] == changed["algorithm"] == "greedy"
    assert changed["mechanism"] != control["mechanism"]
    assert changed["recorded"] is None
    report = client.get(url + "/" + reply.json()["id"] + ".html").raise_for_status().text
    table = report.split("<h2>Assignments and payments</h2>")[1].split("<h2>")[0]
    for row in (control, changed):
        for assignment in row["outcome"]["assignments"]:
            assert assignment["vehicle_id"] in table
            if assignment["payment"] is not None:
                assert f'{assignment["payment"]:.8f}' in table
    assert log.read_bytes() == original
    assert len(client.get(url).json()["saved"]) == 2
    assert client.get(path + "/profit").json()["groups"][0]["seeds"] == [11]
