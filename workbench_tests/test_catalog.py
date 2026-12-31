import json
import shutil
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq
import pytest
from fastapi.testclient import TestClient

from maps_workbench import assets
from maps_workbench.api import app
from maps_workbench.external import prepare_external
from maps_workbench.storage import database
from mpcs import arguments
from mpcs.core.RoadArtifact import load_road_network_artifact
from mpcs.experiments import Presets


@pytest.fixture
def catalog(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    with TestClient(app) as client:
        yield client


def test_builtin_inventory_survives_restart_without_loading_roads(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    with TestClient(app) as catalog:
        roads = {r["id"]: r for r in catalog.get("/api/networks").json()}
        datasets = {d["id"]: d for d in catalog.get("/api/datasets").json()}
        assert catalog.delete("/api/assets/chengdu").status_code == 422
    assert set(roads) == {"synthetic", "chengdu", "shanghai", "new_york"}
    assert datasets["shanghai16"]["network"] == datasets["shanghai"]["network"] == "shanghai"
    assert all(Path(d["path"]).is_absolute() for d in datasets.values() if d["available"] and d["sources"])
    assert all(r["builtin"] and r["origin"] == "builtin" for r in roads.values())
    assert not any(Path(r["path"]).exists() for r in roads.values())
    with TestClient(app) as reopened:
        assert reopened.get("/api/networks").json() == list(roads.values())
    with database(tmp_path) as db:
        entries = db.execute("SELECT kind, data FROM assets WHERE registered=1").fetchall()
    assert len(entries) == 8
    assert {(row["kind"], json.loads(row["data"])["id"]) for row in entries} == (
        {("networks", key) for key in roads} | {("datasets", key) for key in datasets}
    )


def test_generated_road_is_routable_and_accepts_external_orders(catalog, tmp_path):
    road = catalog.get("/api/networks/synthetic").json()
    assert road["segments"] and road["node_count"] == 2
    assert road["stats"]["retained_nodes"] == len(road["spatial_preview"])
    graph = Path(road["path"])
    with load_road_network_artifact(graph, source_cache_size=1) as network:
        assert network.shortest_distance_m("n0", "n1") == 100
    times = {f.name: f.stat().st_mtime_ns for f in graph.iterdir()}
    assert catalog.get("/api/assets/synthetic/quality.json?kind=networks").json() == road
    assert {f.name: f.stat().st_mtime_ns for f in graph.iterdir()} == times
    assert catalog.get("/api/networks").json()[0]["node_count"] == 2
    orders = tmp_path / "parcels.csv"
    orders.write_text("order_id,platform_id,parcel_type,arrival_time,longitude,latitude,fare_amount,capacity_units\n"
                      "a,P1,pickup,09:00,104,30.7,10,1\nb,P2,pickup,09:01,104.001,30.7,9,2\n")
    res = catalog.post("/api/imports/datasets/preview", json={
        "format": "csv", "paths": [str(orders)], "network": "synthetic",
    })
    assert res.status_code == 200, res.text
    imported = res.json()
    assert imported["origin"] == "user" and imported["coverage"] == 1
    key = imported["id"]
    assert catalog.post(f"/api/imports/{key}/confirm").json()["network"] == "synthetic"
    assert catalog.get(f"/api/datasets/{key}").json() == imported
    profile = catalog.get(f"/api/datasets/{key}/profile").raise_for_status().json()
    assert profile["hourly"][9]["pickup"] == 2
    assert profile["attributes"]["fare_amount"]["mean"] == 9.5
    assert profile["days"] == [{"date": "undated", "pickup": 2, "dropoff": 0, "valid_rows": 2}]
    assert catalog.get("/api/datasets/synthetic/profile").json()["stats"] == {}
    settings, = catalog.post("/api/experiments/validate", json={"scenario": {
        "dataset": key, "network": "synthetic", "platforms": 2, "window_start": "09:00", "window_end": "09:02",
    }}).raise_for_status().json()
    assert settings["network_path"] == road["path"]
    config, scenario = prepare_external(settings)
    with scenario.road_network:
        assert config.dataset.pickup_counts_per_platform == (1, 1)


def test_preset_daily_counts_and_native_road_are_distinct_reports(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path / "workbench"))
    monkeypatch.setattr(arguments, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(Presets, "_DATA_ROOT", tmp_path / "dataset")
    city = tmp_path / "dataset/LaDe/Shanghai"
    graph = city / "roadnetwork/osm_shanghai_drive.graphml"
    graph.parent.mkdir(parents=True)
    graph.write_bytes((Path(__file__).parents[1] / "maps_workbench/sample/network.graphml").read_bytes())
    sources = city / "parcel_v2"
    sources.mkdir()
    day = "a,1781798940,1781798940,103.84,1.292,103.84,1.292,0,10,2\n"
    later_end = "a,1781798940,1781799000,103.84,1.292,103.84,1.292,0,10,2\n"
    same_id_dropoff = "a,1781798940,1781798940,103.84,1.292,103.84,1.292,1,0,2\n"
    for date in (19, 21, 25, 26):
        (sources / f"order_202606{date}").write_text(day + day + later_end + same_id_dropoff)
    with TestClient(app) as c:
        data = c.get("/api/datasets/shanghai").json()
        assert data["raw_rows"] == 16 and data["valid_rows"] == 8
        assert data["stats"]["duplicate_rows"] == 8
        assert data["days"][0] == {"date": "order_20260619", "raw_rows": 4, "valid_rows": 2, "pickup": 1, "dropoff": 1}
        assert c.get("/api/datasets/shanghai/days").json() == data["days"]
        assert c.get("/api/assets/shanghai/quality.json?kind=datasets").json() == data
        report = tmp_path / "workbench/builtins/datasets/shanghai/quality.json"
        report.write_text(json.dumps({k: v for k, v in data.items() if k != "profile"}))
        profile = c.get("/api/datasets/shanghai/profile").raise_for_status().json()
        assert sum(h["total"] for h in profile["hourly"]) == 8
        assert profile["hourly"][(1781798940 // 3600 + 8) % 24]["pickup"] == 4
        assert profile["attributes"]["fare_amount"]["mean"] == 5
        assert "map_distance_m" not in profile["attributes"]
        assert json.loads(report.read_text(encoding="utf-8"))["profile"] == data["profile"]
        assert not (tmp_path / "workbench/builtins/networks/shanghai/network").exists()
        road = c.get("/api/networks/shanghai").json()
        assert road["node_count"] == 9 and not road["directed"]
        assert road["parser"] == "osm-shanghai-v1"
        assert c.get("/api/assets/shanghai/quality.json?kind=networks").json() == road
        assert c.get("/api/networks/new_york").status_code == 404
    (sources / "order_20260619").write_text(day)
    with TestClient(app) as c:
        assert c.get("/api/datasets/shanghai").json()["valid_rows"] == 7


def test_daily_profile_from_stored_partitions_is_cached(catalog, tmp_path, monkeypatch):
    path = tmp_path / "days"
    path.mkdir()
    days = ["2017-05-08", "2017-05-09"]
    for date in days:
        pq.write_table(pa.table({
            "arrival_time_s": [3600, 7200], "parcel_type": ["pickup", "dropoff"],
            "fare_amount": [10, 0], "capacity_units": [2, 3], "map_distance_m": [0., 72.],
        }), path / f"{date}.parquet")
    item = assets.register(tmp_path, "datasets", "Daily", {
        "schema": "mapped-parcel-v2", "path": str(path), "sources": days, "stats": {"valid_rows": 4},
        "generated": {"fare_amount": 2}, "days": [{"date": day, "valid_rows": 2} for day in days],
    })
    url = f"/api/datasets/{item['id']}"
    profile = catalog.get(url + "/profile").raise_for_status().json()
    assert profile["hourly"][1]["pickup"] == profile["hourly"][2]["dropoff"] == 2
    assert profile["attributes"]["fare_amount"] == {"min": 0, "max": 10, "mean": 5, "generated": 2}
    assert profile["attributes"]["map_distance_m"]["mean"] == 36
    assert profile["accepted_by_group"] == {}
    monkeypatch.setattr(pq, "ParquetFile", lambda _: pytest.fail("Cached profile reread the orders"))
    assert catalog.get(url + "/profile").json() == profile
    assert catalog.get(url).json() == item


def test_busy_import_stays_registered_until_retry(catalog, monkeypatch):
    sample = catalog.post("/api/sample").json()
    key = sample["id"]
    path = f"/api/assets/{key}"

    def busy(_path):
        raise PermissionError("File in use")

    with monkeypatch.context() as patch:
        patch.setattr(shutil, "rmtree", busy)
        denied = catalog.delete(path)
        assert denied.status_code == 422 and "retry" in denied.json()["detail"]
    assert catalog.get(f"/api/datasets/{key}").json() == sample
    assert catalog.delete(path).status_code == 200
    assert key not in {item["id"] for item in catalog.get("/api/datasets").json()}
    assert not Path(sample["path"]).exists()


def test_missing_compiled_network_is_unavailable_for_matching(catalog, tmp_path):
    key = catalog.post("/api/sample").json()["network"]
    road = catalog.get(f"/api/networks/{key}").json()
    Path(road["path"]).rename(tmp_path / "moved")
    listing = {r["id"]: r for r in catalog.get("/api/networks").json()}
    assert listing[key]["available"] is False
    assert catalog.get(f"/api/networks/{key}").status_code == 404
