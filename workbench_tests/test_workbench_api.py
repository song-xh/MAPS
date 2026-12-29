"""The live monitor and saved replay must refer to the same physical frames."""

import pytest
from fastapi.testclient import TestClient

from maps_workbench.api import app


def test_import_design_stream_reconnect_and_read_back(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    with TestClient(app) as client:
        invalid = client.post("/api/experiments/parse", json={"seeds": [11, 11]})
        assert invalid.status_code == 422
        parsed = client.post("/api/experiments/parse", json={"scenario": {"step_size_s": 10}})
        draft = parsed.raise_for_status().json()
        assert draft["profile"]["mode"] == "all_platform_evaluation"
        assert draft["seeds"] == [11] and draft["algorithms"] == ["greedy"]
        assert client.get("/api/experiments").json() == []

        experiment = client.post("/api/experiments", json=draft).raise_for_status().json()
        key = experiment["runs"][0]["id"]
        path = f"/api/runs/{key}"
        with client.websocket_connect(path + "/live") as ws:
            first = ws.receive_json()
            assert first["id"] == key
        with client.websocket_connect(path + "/live") as ws:
            state = ws.receive_json()
            while state["status"] in ("queued", "running"):
                state = ws.receive_json()
        run = client.get(path).raise_for_status().json()
        assert state["status"] == run["status"] == "succeeded", run["error"]
        assert state["frames"] == run["frames"] == state["record"]["batch"] > 10
        timeline = client.get(path + "/timeline").raise_for_status().json()
        assert len(timeline) == run["frames"]
        assert timeline[-1]["profit"] == pytest.approx(run["summary"]["profit"])
        block = client.get(path + "/chunks/1").raise_for_status().json()
        assert block[0]["batch"] == timeline[10]["batch"] == 11
        assert block[-1]["record"] == state["record"]
        assert client.get(path + "/artifacts/snapshot.json").json()["spec"] == draft
        assert client.get(path + "/analysis").json()["reconciliation"]["status"] == "matched"
