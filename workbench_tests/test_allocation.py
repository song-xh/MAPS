from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from maps_workbench.api import app
from mpcs import arguments
from mpcs.experiments import Presets


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path / "workspace"))
    with TestClient(app) as api:
        yield api


def test_synthetic_availability_uses_requested_quotas(client):
    response = client.post("/api/scenarios/availability", json={
        "platforms": 2, "pickups_per_platform": 5, "dropoffs_per_platform": 1,
    })
    preview = response.raise_for_status().json()
    assert preview["available"] == preview["sampled"] == {
        "P1": {"pickup": 5, "dropoff": 1}, "P2": {"pickup": 5, "dropoff": 1},
    }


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


@pytest.fixture
def daily(client, tmp_path):
    sample = client.post("/api/sample").raise_for_status().json()
    path = tmp_path / "rides.csv"
    path.write_text(
        "order_id,platform_id,arrival_time,longitude,latitude,parcel_type,fare_amount,capacity_units\n"
        "1,East,2021-07-01 09:00:00,103.84,1.292,pickup,14,3\n"
        "1,West,2021-07-01 09:00:30,103.84,1.292,pickup,11,1\n"
        "2,West,2021-07-01 09:01:00,103.84,1.292,pickup,12,1\n"
        "3,West,2021-07-01 09:01:00,103.84,1.292,dropoff,0,1\n"
        "1,West,2021-07-02 09:00:00,103.84,1.292,pickup,15,2\n"
        "2,West,2021-07-02 09:01:30,103.84,1.292,dropoff,0,1\n")
    draft = client.post("/api/imports/datasets/preview", json={
        "paths": [str(path)], "format": "csv", "schema": "mapped-parcel-v2",
        "network": sample["network"],
    }).raise_for_status().json()
    dataset = client.post(f"/api/imports/{draft['id']}/confirm").raise_for_status().json()
    return dict(dataset=dataset["id"], network=sample["network"], platforms=2,
                sources={"P1": "2021-07-01", "P2": "2021-07-02"},
                window_start="09:00", window_end="09:02",
                pickups_per_platform="all", dropoffs_per_platform="all")


def test_original_owners_can_use_distinct_days(client, daily):
    preview = client.post("/api/scenarios/availability", json=daily)
    assert preview.status_code == 200, preview.text
    assert preview.json()["sampled"] == {
        "P1": {"pickup": 1, "dropoff": 0}, "P2": {"pickup": 1, "dropoff": 1},
    }
    experiment = client.post("/api/experiments", json={"scenario": daily}).raise_for_status().json()
    run, = experiment["runs"]
    assert run["settings"]["allocation"] == "original"
    path = f"/api/runs/{run['id']}"
    with client.websocket_connect(path + "/live") as ws:
        while (state := ws.receive_json())["status"] in {"queued", "running"}:
            pass
    assert state["status"] == "succeeded", client.get(path).json()["error"]
    profile = client.get(path + "/analysis").raise_for_status().json()["profile"]
    assert profile["allocation"] == "original"
    assert profile["sources"] == daily["sources"]
    assert profile["deduplication"]["g1"]["method"] == "order_id"
    assert profile["source_timezones"] == ["Asia/Shanghai"]
    assert "deduplication" in client.get(path + "/analysis.html").text
    catalog = client.get(path + "/shared").raise_for_status().json()["catalog"]
    assert sorted((row["origin"], row["fare"]) for row in catalog.values()) == [
        ("P1", 14), ("P2", 0), ("P2", 15)]


def test_shared_days_support_custom_platform_counts_and_default_preview(client, daily):
    scenario = {**daily, "platforms": 3, "allocation": "weighted", "weights": {"P1": 50, "P2": 50},
                "sources": {"P1": "2021-07-01", "P2": "2021-07-01", "P3": "2021-07-02"}}
    result = client.post("/api/experiments/validate", json={"scenario": scenario}).raise_for_status().json()
    assert result[0]["sample_counts"] == {
        "P1": {"pickup": 2, "dropoff": 1}, "P2": {"pickup": 1, "dropoff": 0},
        "P3": {"pickup": 1, "dropoff": 1},
    }
    url = f"/api/datasets/{daily['dataset']}/availability"
    counts = client.get(url, params={"start": "09:00", "end": "09:01"}).raise_for_status().json()
    assert counts == {"P1": {"pickup": 1, "dropoff": 0}, "P2": {"pickup": 1, "dropoff": 0}}


@pytest.fixture
def city(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path / "workspace"))
    monkeypatch.setattr(arguments, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(Presets, "_DATA_ROOT", tmp_path / "dataset")
    folder = tmp_path / "dataset/LaDe/Shanghai"
    graph = folder / "roadnetwork/osm_shanghai_drive.graphml"
    graph.parent.mkdir(parents=True)
    graph.write_bytes((Path(__file__).parents[1] / "maps_workbench/sample/network.graphml").read_bytes())
    sources = folder / "parcel_v2"
    sources.mkdir()
    for day in (19, 21, 25, 26):
        (sources / f"order_202606{day}").write_text(
            f"{day}a,1781823600,1781823600,103.840,1.292,103.844,1.288,0,10,2\n"
            f"{day}a,1781823601,1781823601,103.842,1.290,103.842,1.290,0,11,2\n"
            f"{day}a,1781823601,1781823610,103.842,1.290,103.842,1.290,0,11,2\n"
            f"{day}c,1781823602,1781823602,103.842,1.290,103.842,1.290,1,0,3\n"
            f"{day}a,1781823660,1781823660,103.842,1.290,103.842,1.290,0,12,2\n")
    with TestClient(app) as api:
        yield api


def test_repartition_builtin_order_files_through_worker(city):
    scenario = dict(dataset="shanghai", network="shanghai", platforms=2,
                    sources={"P1": "order_20260619", "P2": "order_20260619"}, allocation="weighted",
                    window_start="07:00", window_end="07:02", pickups_per_platform="all", dropoffs_per_platform="all")
    result = city.post("/api/scenarios/availability", json=scenario)
    assert result.status_code == 200, result.text
    assert result.json()["available"] == {
        "P1": {"pickup": 2, "dropoff": 1}, "P2": {"pickup": 1, "dropoff": 0},
    }
    experiment = city.post("/api/experiments", json={"scenario": scenario}).raise_for_status().json()
    run, = experiment["runs"]
    path = f"/api/runs/{run['id']}"
    with city.websocket_connect(path + "/live") as ws:
        while (state := ws.receive_json())["status"] in {"queued", "running"}:
            pass
    assert state["status"] == "succeeded", city.get(path).json()["error"]
    catalog = city.get(path + "/shared").raise_for_status().json()["catalog"]
    assert sorted((r["origin"], r["parcel_type"]) for r in catalog.values()) == [
        ("P1", "dropoff"), ("P1", "pickup"), ("P1", "pickup"), ("P2", "pickup")]
    assert sorted(row["fare"] for row in catalog.values()) == [0, 10, 11, 12]


def test_native_city_preview_uses_the_station_grid_and_clips_requested_counts(city):
    scenario = dict(dataset="shanghai", network="shanghai", platforms=4, window_start="07:00",
                    window_end="07:01", pickups_per_platform=10, dropoffs_per_platform="all")
    preview = city.post("/api/scenarios/availability", json=scenario).raise_for_status().json()
    assert preview["daily"]["P1"] == {"pickup": 2, "dropoff": 1}
    assert preview["available"]["P1"] == preview["sampled"]["P1"] == {"pickup": 1, "dropoff": 1}
    settings, = city.post("/api/experiments/validate", json={"scenario": scenario}).raise_for_status().json()
    assert not settings.get("dataset_path") and not settings["allocation"]
    assert settings["sample_counts"] == preview["sampled"]
    scenario.update(window_start="07:02", window_end="24:00")
    result = city.post("/api/experiments", json={"scenario": scenario})
    assert result.status_code == 422 and "P1" in result.json()["detail"]
