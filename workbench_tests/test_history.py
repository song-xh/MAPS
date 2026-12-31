"""Research history is managed through the same HTTP interface as the workbench."""

import pytest
from fastapi.testclient import TestClient

from maps_workbench import assets, runs
from maps_workbench.api import app


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    assets.initialize(tmp_path)
    runs.initialize(tmp_path)
    http = TestClient(app)
    yield http
    http.close()


def test_rename_updates_design_and_keeps_original_snapshot(client):
    original = client.post("/api/experiments", json={"name": "Study A"}).raise_for_status().json()
    path = "/api/experiments/" + original["id"]
    result = client.patch(path, json={"name": "  Fleet comparison  "}).raise_for_status().json()
    assert result["name"] == result["spec"]["name"] == "Fleet comparison"
    assert client.patch(path, json={"name": "  "}).status_code == 422
    assert client.get("/api/experiments").json() == [result]
    snapshot = "/api/runs/" + original["runs"][0]["id"] + "/artifacts/snapshot.json"
    assert client.get(snapshot).json()["spec"]["name"] == "Study A"


def cancel_runs(http, experiment):
    for run in experiment["runs"]:
        http.post(f"/api/runs/{run['id']}/cancel").raise_for_status()


def test_batch_trash_requires_terminal_runs_and_survives_reopening(client):
    first, second = [client.post("/api/experiments", json={"name": name}).json() for name in ("A", "B")]
    cancel_runs(client, first)
    ids = [first["id"], second["id"]]
    path = "/api/experiments/trash"
    assert client.post(path, json={"ids": ids}).status_code == 409
    assert [e["id"] for e in client.get("/api/experiments").json()] == ids[::-1]
    assert client.get("/api/trash").json() == []
    cancel_runs(client, second)
    client.post(path, json={"ids": ids}).raise_for_status()
    with TestClient(app) as reopened:
        assert reopened.get("/api/experiments").json() == reopened.get("/api/runs").json() == []
        assert {x["id"] for x in reopened.get("/api/trash").json()} == set(ids)
        run_path = "/api/runs/" + first["runs"][0]["id"]
        assert not reopened.get(run_path + "/artifacts/snapshot.json").is_success
        assert not reopened.post(run_path + "/repeat").is_success
        reopened.post(f"/api/experiments/{ids[0]}/restore").raise_for_status()
        assert [e["id"] for e in reopened.get("/api/experiments").json()] == ids[:1]
        assert reopened.get(run_path + "/artifacts/snapshot.json").json()["spec"]["name"] == "A"


def test_independent_run_restore_and_explicit_last_run_deletion(client):
    exp = client.post("/api/experiments", json={"seeds": [11, 17]}).raise_for_status().json()
    first, last = exp["runs"]
    run_path = "/api/runs/" + first["id"]
    last_path = "/api/runs/" + last["id"]
    exp_path = "/api/experiments/" + exp["id"]
    assert client.delete(run_path).status_code == 409
    cancel_runs(client, exp)
    client.delete(run_path).raise_for_status()
    assert [r["id"] for r in client.get(exp_path).json()["runs"]] == [last["id"]]
    client.delete(exp_path).raise_for_status()
    assert {x["id"] for x in client.get("/api/trash").json()} == {first["id"], exp["id"]}
    client.post(exp_path + "/restore").raise_for_status()
    assert [r["id"] for r in client.get(exp_path).json()["runs"]] == [last["id"]]
    assert client.delete(last_path).status_code == 409
    client.delete(last_path + "?include_experiment=true").raise_for_status()
    assert not client.get("/api/experiments").json()
    assert all(item["experiment_hidden"] for item in client.get("/api/trash").json())
    client.post(last_path + "/restore").raise_for_status()
    assert [r["id"] for r in client.get(exp_path).json()["runs"]] == [last["id"]]
    client.post(run_path + "/restore").raise_for_status()
    assert [r["id"] for r in client.get(exp_path).json()["runs"]] == [first["id"], last["id"]]


def test_purge_preserves_separately_trashed_runs_and_referenced_assets(client, tmp_path):
    asset = client.post("/api/sample").raise_for_status().json()
    scenario = {"dataset": asset["id"], "network": asset["network"], "platforms": 2,
                "window_start": "09:00", "window_end": "09:01"}
    exp = client.post("/api/experiments", json={"scenario": scenario, "seeds": [11, 17]}).raise_for_status().json()
    cancel_runs(client, exp)
    first, second = [r["id"] for r in exp["runs"]]
    run_path = "/api/runs/" + first
    exp_path = "/api/experiments/" + exp["id"]
    asset_path = "/api/assets/" + asset["id"]
    assert client.delete(exp_path + "/purge?confirm=true").status_code == 409
    client.delete(run_path).raise_for_status()
    client.delete(exp_path).raise_for_status()
    assert client.delete(asset_path).status_code == 422
    assert client.delete(exp_path + "/purge").status_code == 409
    assert (tmp_path / "runs" / second / "snapshot.json").is_file()
    client.delete(exp_path + "/purge?confirm=true").raise_for_status()
    assert not (tmp_path / "runs" / second).exists()
    assert (tmp_path / "runs" / first / "snapshot.json").is_file()
    assert client.delete(asset_path).status_code == 422
    client.post(run_path + "/restore").raise_for_status()
    assert client.get(exp_path).json()["runs"][0]["id"] == first
    client.delete(run_path + "?include_experiment=true").raise_for_status()
    client.delete(run_path + "/purge?confirm=true").raise_for_status()
    assert not (tmp_path / "runs" / first).exists()
    assert client.get("/api/trash").json() == []
    assert client.get("/api/experiments").json() == []
    assert client.get("/api/datasets/" + asset["id"]).is_success
    client.delete(asset_path).raise_for_status()
