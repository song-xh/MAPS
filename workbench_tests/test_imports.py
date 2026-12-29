import json
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import networkx as nx
import pyarrow as pa
import pyarrow.parquet as pq
import pytest
from fastapi.testclient import TestClient

from maps_workbench import assets, runs
from maps_workbench.api import app
from maps_workbench.engine import greedy_session
from maps_workbench.imports import import_dataset, import_network, prepare_external
from mpcs.core.RoadArtifact import load_road_network_artifact
from mpcs.experiments.Runner import run_episode

SAMPLE = Path(__file__).resolve().parents[1] / "maps_workbench" / "sample"


@pytest.fixture
def network(tmp_path):
    return import_network({"format": "graphml", "paths": [SAMPLE / "network.graphml"]}, tmp_path)


def test_sample_mpcs_greedy_and_reproducible_sampling(network, tmp_path):
    orders = import_dataset({
        "format": "csv", "paths": [SAMPLE / "orders.csv"], "network_path": network["path"],
        "window_start": "09:00", "window_end": "09:05",
    }, tmp_path)
    assert orders["valid_rows"] == 8
    assert orders["platform_map"] == {"North": "P1", "South": "P2"}
    assert orders["coverage"] == 1
    json.dumps([network, orders], allow_nan=False)
    settings = {"dataset_path": orders["path"], "network_path": network["path"], "seed": 45,
                "deadline_s": 120, "pickups_per_platform": "all", "dropoffs_per_platform": "all"}
    config, prepared = prepare_external(settings)
    with prepared.road_network as road:
        assert road.shortest_distance_m("a", "b") == 225
        assert road.shortest_distance_m("b", "a") > 225
        assert config.dataset.pickup_counts_per_platform == (3, 3)
        assert config.dataset.dropoff_counts_per_platform == (1, 1)
        assert len(prepared.station_index.stations) == config.regions.region_count
        for ds in prepared.task_partition.datasets.values():
            assert all(p.dispatch_station_id and p.deadline_s is None for p in ds.dropoff_parcels)
            assert all(p.deadline_s == p.arrival_time_s + 120 for p in ds.pickup_parcels)
        result, _ = run_episode(config, prepared, greedy_session, seed=45, method="greedy")
        assert result["total_pickups"] == 6
        assert result["assigned_pickups"] > 0

    def sampled():
        _, scenario = prepare_external({**settings, "pickups_per_platform": 1})
        with scenario.road_network:
            assert len(scenario.task_partition.manifest.entries) == 4
            return scenario.initial_vehicles, scenario.task_partition.manifest.entries

    assert sampled() == sampled()
    with pytest.raises(ValueError, match="different network"):
        prepare_external({**settings, "network_path": tmp_path / "other"})
    with pytest.raises(ValueError, match="exceeds"):
        prepare_external({**settings, "window_end": "10:00"})


def test_strong_component_and_compiled_roundtrip(tmp_path):
    graph = nx.MultiDiGraph(crs="EPSG:4326")
    for n in range(4):
        graph.add_node(str(n), lng=103.84 + 0.002 * n, lat=1.29)
    for i, j, distance in [(0, 1, 305), (0, 1, 245), (1, 0, 320), (1, 2, 180)]:
        graph.add_edge(str(i), str(j), metres=distance)
    source = tmp_path / "city.graphml"
    nx.write_graphml(graph, source)
    report = import_network({"format": "graphml", "paths": [source],
                             "mapping": {"x": "lng", "y": "lat", "length_m": "metres"}}, tmp_path)
    assert report["stats"]["isolated_nodes"] == 1
    assert report["stats"]["components"] == 3
    assert report["stats"]["excluded_nodes"] == 2
    assert report["node_count"] == 2 and report["directed"]
    destination = tmp_path / "copy"
    destination.mkdir()
    saved = import_network({"format": "compiled", "paths": [report["path"]]}, destination)
    with load_road_network_artifact(Path(saved["path"]), source_cache_size=2) as road:
        assert road.shortest_distance_m("0", "1") == 245
        assert road.shortest_distance_m("1", "0") == 320


@pytest.mark.parametrize(("old", "new", "reason"), [
    ("EPSG:4326", "EPSG:3857", "EPSG:4326"),
    ('key="l">225', 'key="l">0', "positive distance"),
    ('key="y">1.292', 'key="y">93', "latitude"),
])
def test_invalid_graph_coordinates_and_weights(tmp_path, old, new, reason):
    path = tmp_path / "bad.graphml"
    path.write_text((SAMPLE / "network.graphml").read_text().replace(old, new))
    with pytest.raises(ValueError, match=reason):
        import_network({"format": "graphml", "paths": [path]}, tmp_path)


def test_parquet_mapping_and_timezone(network, tmp_path):
    source = tmp_path / "input.parquet"
    table = pa.table({
        "id": ["01", "01"], "platform_id": ["alpha", "beta"], "parcel_type": ["pickup"] * 2,
        "arrival_time": [datetime.fromisoformat("2026-01-02T01:00:30+00:00")] * 2,
        "longitude": [103.84, 103.844], "latitude": [1.292, 1.288], "fare_amount": [20.5, 12.5],
    })
    pq.write_table(table, source)
    options = {"format": "parquet", "paths": [source], "network_path": network["path"],
               "window_start": "09:00", "window_end": "09:05", "timezone": "Asia/Shanghai"}
    with pytest.raises(ValueError, match="order_id"):
        import_dataset(options, tmp_path)
    data = import_dataset({**options, "mapping": {"order_id": "id"}}, tmp_path)
    assert data["preview"][0]["arrival_time_s"] == 32430
    assert data["preview"][1]["capacity_units"] == 1
    assert data["dates"] == ["2026-01-02"]
    _, prepared = prepare_external({"dataset_path": data["path"], "network_path": network["path"]})
    with prepared.road_network:
        assert set(prepared.source_audit.canonical_order_ids) == {"P1:01", "P2:01"}


def test_report_invalid_duplicate_unmatched_and_window(network, tmp_path):
    csv = tmp_path / "bad.csv"
    csv.write_text((SAMPLE / "orders.csv").read_text() +
                   "bad,North,pickup,25:00,103.84,1.290,12,1\n"
                   "bad2,North,pickup,09:02,103.84,91,12,1\n"
                   "bad3,North,pickup,09:02,103.84,1.290,-1,1\n"
                   "101,North,pickup,09:02,103.84,1.290,12,1\n"
                   "far,North,pickup,09:01,104.84,1.290,12,1\n"
                   "late,North,pickup,09:05,103.84,1.290,12,1\n")
    options = {"format": "csv", "paths": [csv], "network_path": network["path"],
               "window_start": "09:00", "window_end": "09:05"}
    with pytest.raises(ValueError, match="bad.csv:10: arrival_time"):
        import_dataset(options, tmp_path)
    options["invalid_rows"] = "filter"
    with pytest.raises(ValueError, match="max_distance_m"):
        import_dataset({**options, "unmatched": "reject"}, tmp_path)
    data = import_dataset(options, tmp_path)
    assert data["valid_rows"] == 8
    assert data["stats"]["invalid_rows"] == 3
    assert data["raw_rows"] == data["valid_rows"] + data["filtered_rows"] + data["duplicate_rows"]
    assert data["stats"]["outside_window"] == data["unmatched_rows"] == data["duplicate_rows"] == 1
    destination = tmp_path / "snap"
    destination.mkdir()
    snapped = import_dataset({**options, "unmatched": "snap"}, destination)
    assert snapped["valid_rows"] == 9 and snapped["stats"]["snapped_rows"] == 1


def test_haikou_daily_files_exclude_other_months_and_report_source_anomalies(network, tmp_path):
    paths = []
    for day in (8, 9):
        ts = int(datetime(2017, 5, day, 9, tzinfo=ZoneInfo("Asia/Shanghai")).timestamp())
        june = int(datetime(2017, 6, day, 9, tzinfo=ZoneInfo("Asia/Shanghai")).timestamp())
        path = tmp_path / f"order_201705{day:02d}"
        path.write_text("".join(f"{name},{t},{t-1},103.840,1.292,103.844,1.288\n" for name, t in
                                [("a", ts + 30), ("a", ts), ("", ts + 20), ("b", june)]))
        paths.append(path)
    data = import_dataset({"format": "haikou", "paths": paths, "network_path": network["path"],
                           "seed": 42, "crs": "EPSG:4326"}, tmp_path)
    assert data["dates"] == ["2017-05-08", "2017-05-09"]
    assert data["valid_rows"] == 4
    assert data["stats"]["outside_date"] == data["stats"]["anonymous_rows"] == 2
    assert data["stats"]["reversed_timestamps"] == 6
    assert data["duplicate_rows"] == 2
    assert data["preview"][0]["arrival_time_s"] == 32400
    for row in data["preview"]:
        assert 2 <= row["capacity_units"] <= 10
        if row["parcel_type"] == "pickup":
            assert row["road_node_id"] == "a" and 10 <= row["fare_amount"] <= 15
        else:
            assert row["road_node_id"] == "i" and row["fare_amount"] == 0


@pytest.fixture
def import_client(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    assets.initialize(tmp_path)
    runs.initialize(tmp_path)
    client = TestClient(app)
    yield client
    client.close()


def test_cancel_preview_preserves_source_and_reused_registration(import_client, tmp_path):
    source = tmp_path / "streets.graphml"
    source.write_bytes((SAMPLE / "network.graphml").read_bytes())
    options = {"format": "graphml", "paths": [str(source)]}
    route = "/api/imports/networks/preview"
    draft = import_client.post(route, json=options).json()
    draft_url = f"/api/imports/{draft['id']}"
    assert import_client.get(f"/api/assets/{draft['id']}/quality.json").status_code == 404
    assert import_client.delete(draft_url).json() == {"discarded": True}
    assert not Path(draft["path"]).parent.exists()
    assert import_client.post(draft_url + "/confirm").status_code == 422
    assert source.read_bytes() == (SAMPLE / "network.graphml").read_bytes()

    saved = import_client.post(route, json=options).json()
    assert saved["version"] == 1
    saved_url = f"/api/imports/{saved['id']}"
    assert import_client.post(saved_url + "/confirm").is_success
    assert import_client.get(f"/api/assets/{saved['id']}/quality.json").json() == saved
    reused = import_client.post(route, json=options).json()
    assert reused["registered"] and reused["reused"] and reused["id"] == saved["id"]
    assert import_client.delete(saved_url).json() == {"discarded": False}
    assert Path(saved["path"]).is_dir()


def test_only_registered_dataset_prevents_removing_network(import_client, tmp_path):
    sample = import_client.post("/api/sample").json()
    assert import_client.get(f"/api/assets/{sample['id']}/quality.json").json() == sample
    network = sample["network"]
    source = tmp_path / "draft.csv"
    source.write_bytes((SAMPLE / "orders.csv").read_bytes())
    draft = import_client.post("/api/imports/datasets/preview", json={
        "format": "csv", "paths": [str(source)], "network": network,
    }).json()
    network_url = f"/api/assets/{network}"
    assert import_client.delete(network_url).status_code == 422
    assert Path(draft["path"]).is_file()
    assert import_client.delete(f"/api/assets/{sample['id']}").is_success
    assert import_client.delete(network_url).is_success
    assert not Path(draft["path"]).parent.exists()
    assert import_client.post(f"/api/imports/{draft['id']}/confirm").status_code == 422
    assert source.read_bytes() == (SAMPLE / "orders.csv").read_bytes()


def test_preview_counts_match_run_and_empty_platform_stops_submission(import_client):
    asset = import_client.post("/api/sample").raise_for_status().json()
    scenario = {"dataset": asset["id"], "network": asset["network"], "platforms": 2,
                "window_start": "09:00", "window_end": "09:01", "vehicle_capacity": 12,
                "speed_kmh": 36, "pickups_per_platform": 10, "dropoffs_per_platform": "all"}
    url = f"/api/datasets/{asset['id']}/availability"
    counts = import_client.get(url, params={"start": "09:00", "end": "09:01"}).raise_for_status().json()
    assert counts == {"P1": {"pickup": 2, "dropoff": 1}, "P2": {"pickup": 1, "dropoff": 1}}
    assert import_client.get(url, params={"start": "08:59", "end": "09:01"}).status_code == 422
    data = import_client.post("/api/experiments/validate", json={"scenario": scenario}).raise_for_status()
    settings, = data.json()
    assert settings["sample_counts"] == counts
    config, prepared = prepare_external(settings)
    with prepared.road_network:
        assert config.ev.vehicle_capacity == 12 and config.ev.speed_km_per_s == 0.01
        assert config.dataset.pickup_counts_per_platform == (2, 1)
        assert config.dataset.dropoff_counts_per_platform == (1, 1)
    scenario.update(window_start="09:01", window_end="09:02")
    refused = import_client.post("/api/experiments", json={"scenario": scenario})
    assert refused.status_code == 422 and "P1" in refused.json()["detail"]
    assert import_client.get("/api/experiments").json() == []


@pytest.mark.parametrize("kind, label", [("networks", "GraphML"), ("datasets", "Parquet")])
def test_invalid_file_returns_format_and_filename(import_client, tmp_path, kind, label):
    sample = import_client.post("/api/sample").json()
    filename = f"broken.{label.lower()}"
    path = tmp_path / filename
    if kind == "networks":
        path.write_text((SAMPLE / "network.graphml").read_text().replace("103.840", "missing"))
    else:
        path.write_bytes(b"truncated")
    outputs = set((tmp_path / "assets").iterdir())
    result = import_client.post(f"/api/imports/{kind}/preview", json={
        "format": label.lower(), "paths": [str(path)], "network": sample["network"],
    })
    assert result.status_code == 422
    detail = result.json()["detail"]
    assert filename in detail and label in detail
    assert path.is_file() and set((tmp_path / "assets").iterdir()) == outputs
