import pytest
from fastapi.testclient import TestClient

from maps_workbench.api import app


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path / "workspace"))
    with TestClient(app) as api:
        yield api


@pytest.fixture
def shared_source(client):
    sample = client.post("/api/sample").raise_for_status().json()
    return {
        "dataset": sample["id"], "network": sample["network"], "platforms": 2,
        "sources": {"P1": "North", "P2": "North"}, "allocation": "weighted",
        "weights": {"P1": 60, "P2": 40}, "window_start": "09:00", "window_end": "09:05",
        "pickups_per_platform": "all", "dropoffs_per_platform": "all",
    }


def test_shared_source_is_partitioned_before_window_and_quotas(client, shared_source):
    def preview(**changes):
        return client.post("/api/scenarios/availability", json={
            **shared_source, **changes,
        }).raise_for_status().json()

    whole = preview(pickups_per_platform=1)
    assert whole["available"] == whole["daily"] == {
        "P1": {"pickup": 2, "dropoff": 1}, "P2": {"pickup": 1, "dropoff": 0},
    }
    assert whole["sampled"]["P1"] == {"pickup": 1, "dropoff": 1}
    assert not whole["errors"]
    first, second = preview(window_end="09:01"), preview(window_start="09:01")
    assert first["daily"] == second["daily"] == whole["daily"]
    for platform in ("P1", "P2"):
        for kind in ("pickup", "dropoff"):
            assert (first["available"][platform][kind] + second["available"][platform][kind]
                    == whole["daily"][platform][kind])
    assert len(second["errors"]) == 1


def test_execution_uses_the_previewed_partition_across_seeds(client, shared_source):
    preview = client.post("/api/scenarios/availability", json=shared_source).raise_for_status().json()
    data = client.post("/api/experiments", json={"scenario": shared_source, "seeds": [11, 12]})
    assert data.status_code == 201, data.text
    catalogs = []
    for run in data.json()["runs"]:
        assert run["settings"]["sample_counts"] == preview["sampled"]
        path = f"/api/runs/{run['id']}"
        with client.websocket_connect(path + "/live") as ws:
            while (state := ws.receive_json())["status"] in {"queued", "running"}:
                pass
        assert state["status"] == "succeeded", client.get(path).json()["error"]
        catalog = client.get(path + "/shared").raise_for_status().json()["catalog"]
        assert sorted(key.split(":", 1)[1] for key in catalog) == ["101", "102", "103", "104"]
        assert sorted(item["origin"] for item in catalog.values()) == ["P1", "P1", "P1", "P2"]
        catalogs.append(catalog)
    assert catalogs[0] == catalogs[1]


def test_invalid_shares_and_sources_are_rejected_before_enqueue(client, shared_source):
    for update in [
        {"weights": {"P1": 60, "P2": 30}},
        {"weights": {"P1": 100}},
        {"weights": {"P3": 100}},
        {"sources": {"P1": "North"}},
        {"sources": {"P1": "North", "P2": "East"}},
        {"window_end": "09:06"},
    ]:
        scenario = {**shared_source, **update}
        assert client.post("/api/scenarios/availability", json=scenario).status_code == 422
        assert client.post("/api/experiments", json={"scenario": scenario}).status_code == 422
    empty = {**shared_source, "window_start": "09:01"}
    preview = client.post("/api/scenarios/availability", json=empty).raise_for_status().json()
    refused = client.post("/api/experiments", json={"scenario": empty})
    assert refused.status_code == 422 and refused.json()["detail"] == preview["errors"][0]
    assert not client.get("/api/experiments").json()
