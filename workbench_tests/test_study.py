"""A saved finding retains the exact attempts and question it cited."""

import pytest
from fastapi.testclient import TestClient

from maps_workbench import assets, runs
from maps_workbench.api import app


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    assets.initialize(tmp_path)
    runs.initialize(tmp_path)
    with_client = TestClient(app)
    yield with_client
    with_client.close()


def test_question_and_fixed_view_survive_history_changes(client):
    question = {"text": "Which parcels switch pools?", "factor": "Dispatch method"}
    exp = (
        client.post(
            "/api/experiments",
            json={"algorithms": ["greedy", "mra"], "question": question},
        )
        .raise_for_status()
        .json()
    )
    a, b = exp["runs"]
    for run in (a, b):
        client.post("/api/runs/" + run["id"] + "/cancel").raise_for_status()
    path = "/api/experiments/" + exp["id"]
    state = {"position": 3, "selection": {"kind": "parcel", "id": "P1:7"}}
    request = {"title": "Inspect auction", "run_id": a["id"], "replay": state}
    saved = client.post(path + "/views", json=request).raise_for_status().json()
    assert saved["run_ids"] == [a["id"], b["id"]]
    profit = client.post(path + "/views", json={
        "title": "Default baseline", "run_id": b["id"], "tab": "profit",
    }).raise_for_status().json()
    assert profit["profit"]["baselines"]["all_platform_evaluation||paper"] == "greedy"
    client.put(
        path + "/question", json={"text": "Which platforms benefit?"}
    ).raise_for_status()
    assert (
        client.get(path).json()["spec"]["question"]["text"]
        == "Which platforms benefit?"
    )
    client.post("/api/runs/" + a["id"] + "/repeat").raise_for_status()
    client.delete("/api/runs/" + b["id"]).raise_for_status()
    view = client.get("/api/views/" + saved["id"]).raise_for_status().json()
    assert view["question"]["text"] == question["text"]
    assert view["replay"] == state
    assert view["missing_runs"] == [b["id"]]
    assert view["run_ids"] == saved["run_ids"]
    assert set(client.get("/api/trash").json()[0]["views"]) == {"Inspect auction", "Default baseline"}
    client.post("/api/runs/" + b["id"] + "/restore").raise_for_status()
    assert client.get("/api/views/" + saved["id"]).json()["missing_runs"] == []
    assert client.get(path + "/views").json()[0]["title"] == "Default baseline"
    assert (
        client.get("/api/runs/" + a["id"] + "/artifacts/snapshot.json").json()["spec"][
            "question"
        ]["text"]
        == question["text"]
    )
    assert (
        client.post(
            path + "/views", json={**request, "pins": {"mra": a["id"]}}
        ).status_code
        == 422
    )


def test_successful_attempts_take_precedence_over_failure():
    from maps_workbench.study import select_runs

    exp = {
        "runs": [
            {"algorithm": "x", "seed": 11, "id": key, "status": status}
            for key, status in [
                ("old", "succeeded"),
                ("latest", "succeeded"),
                ("failed", "failed"),
            ]
        ]
    }
    assert select_runs(exp, 11)[0]["id"] == "latest"
    assert select_runs(exp, 11, {"x": "old"})[0]["id"] == "old"
    assert not select_runs(exp, 12)


def test_copied_preset_selection_can_be_saved(client, monkeypatch, tmp_path):
    import json
    from io import BytesIO
    from zipfile import ZipFile

    from maps_demo.engine import run_demo
    from maps_workbench import replay
    from maps_workbench.spec import ScenarioConfig

    key = "preset:latest:greedy"
    latest = tmp_path / "latest.json"
    settings = {**ScenarioConfig().model_dump(), "seed": 11, "algorithm": "greedy"}
    playback = run_demo(settings)
    latest.write_text(json.dumps(playback), encoding="utf8")
    monkeypatch.setattr(replay, "LATEST", latest)
    step = next(s for s in playback["steps"] if s["decisions"])
    pid = next(iter(step["decisions"]))
    body = {"title": "Archive", "run_id": key, "tab": "profit",
            "profit": {"selection": [key], "focus": {"parcel": pid, "batch": step["batch"]}}}
    saved = client.post("/api/experiments/preset:latest/views", json=body).raise_for_status().json()
    assert saved["run_ids"] == [key]
    assert client.get("/api/views/" + saved["id"]).json() == saved
    report = client.get(f"/api/views/{saved['id']}/package.zip").raise_for_status()
    with ZipFile(BytesIO(report.content)) as archive:
        history = json.loads(archive.read("archive.json"))[key]
        assert any(r["batch"] == step["batch"] and r["action"] == step["decisions"][pid] for r in history)
        assert "events.jsonl" not in archive.namelist()
        assert b"Archived parcel history" in archive.read("ledger.html")
