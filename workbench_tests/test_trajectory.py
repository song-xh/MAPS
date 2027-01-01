"""Compare the published decision trajectory with raw MPCS frames and events."""

import gzip
import json
import os
from dataclasses import replace
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from maps_demo.engine import prepare_demo
from maps_demo.presets import _write_gzip
from maps_workbench import assets, engine, replay, runs, trajectory, worker
from maps_workbench.spec import TARGET, ExperimentSpec
from mpcs.config import DatasetSplit
from mpcs.data.Adapters import prepare_scenario


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    runs.initialize(tmp_path)
    app = FastAPI()
    app.include_router(trajectory.router)
    with TestClient(app) as http:
        yield http


def _enqueue(root, *methods, speed=36):
    spec = ExperimentSpec(
        profile={"mode": TARGET}, algorithms=list(methods),
        scenario={"platforms": 2, "vehicles_per_platform": 1, "step_size_s": 10,
                  "deadline_s": 180, "speed_kmh": speed},
    )
    common = {**spec.scenario.model_dump(), **spec.profile.model_dump(), "seed": 11, "params": {},
              "speed_km_per_s": speed / 3600}
    rows = runs.submit(root, spec.model_dump(), [{**common, "algorithm": a} for a in methods])
    return [run["id"] for run in rows["runs"]]


def _execute(root, key):
    with runs.database(root) as db:
        db.execute("UPDATE runs SET status='running' WHERE id=?", (key,))
    worker.execute(root, key)
    run = runs.get_run(root, key)
    assert run["status"] == "succeeded", run["error"]


def test_compare_all_published_methods_by_time(tmp_path, client):
    keys = _enqueue(tmp_path, "greedy", "rl-capa", "mra", "impgta")
    _execute(tmp_path, keys[0])
    runs.cancel(tmp_path, keys[-1])
    url = f"/api/runs/{keys[0]}/trajectory"
    early = client.get(url).raise_for_status().json()
    assert early["provisional"] and early["first"] is None
    assert [cell["state"] for cell in early["timeline"][1]["cells"]] == [
        "available", "queued", "queued", "cancelled",
    ]
    for key in keys[1:3]:
        _execute(tmp_path, key)
    recorded = {}
    for key in keys[:3]:
        path = tmp_path / "runs" / key / "events.jsonl"
        for line in path.read_text(encoding="utf-8").splitlines():
            event = json.loads(line)
            if event["type"] == "decision" and event["origin_platform_id"] == "P1":
                recorded.setdefault((event["sim_time_s"], event["parcel_id"]), set()).add(event["action"])
    indexed = client.get(url).raise_for_status().json()
    assert indexed["stats"]["blocks_read"] == 0
    assert not indexed["provisional"] and indexed["first"]["decision_time_s"] == 10
    assert {(b["decision_time_s"], p) for b in indexed["timeline"] for p in b["divergences"]} == {
        k for k, values in recorded.items() if len(values) > 1
    }
    scanned = client.get(url, params={"scan": True}).raise_for_status().json()
    assert scanned["stats"]["blocks_read"] == 9
    assert indexed["timeline"] == scanned["timeline"]
    options = {"differences": True, "pair": ",".join((keys[0], keys[2]))}
    comparison = client.get(url, params=options).raise_for_status().json()
    assert len(comparison["methods"]) == 4
    assert comparison["methods"][3]["future_orders"]
    assert comparison["stats"]["built_blocks"] == 6
    assert client.get(url, params=options).json()["stats"]["blocks_read"] == 0
    assert comparison["timeline"] == client.get(url, params={**options, "scan": True}).json()["timeline"]
    with pytest.raises(ValueError, match="two selected"):
        client.get(url, params={"pair": keys[0] + ",absent"})
    for row in comparison["timeline"]:
        assert row["differences"]["pool"] == row["divergences"]
        assert set(row["differences"]) == {"pool", "assignment", "feasibility", "bid", "settlement", "outcome"}
    third = client.get(url + "/batch?decision_time_s=20").raise_for_status().json()
    assert [r["divergent"] for r in third["rows"]].count(True) == 2
    assert [cell["action"] for cell in third["rows"][0]["cells"]] == [
        "RELEASE", "WAIT", "RELEASE", None,
    ]
    fourth = client.get(url + "/batch?decision_time_s=30").raise_for_status().json()
    assert not any(r["divergent"] for r in fourth["rows"])
    retry = next(r for r in fourth["rows"] if r["cells"][0]["state"] == "cross_pool")
    assert retry["cells"][0]["action"] is None and retry["cells"][1]["action"] == "LOCAL"
    assert retry["state_diff"] and retry["pending"]

    # Only the prefix in the publication record is visible while a peer runs ahead.
    with runs.database(tmp_path) as db:
        db.execute("UPDATE runs SET status='running',frames=11 WHERE id=?", (keys[1],))
    live = client.get(url).raise_for_status().json()
    assert live["provisional"] and live["stats"]["tail_frames"] == 1
    assert live["timeline"][10]["cells"][1]["batch"] == 11
    assert live["timeline"][11]["cells"][1]["state"] == "unpublished"
    assert len(replay.chunk(tmp_path, keys[1], 1)) == 1
    live_batch = client.get(url + "/batch?decision_time_s=110").raise_for_status().json()
    assert live_batch["summary"] == live["timeline"][11]
    with runs.database(tmp_path) as db:
        db.execute("UPDATE runs SET frames=20 WHERE id=?", (keys[1],))
    more = client.get(url).raise_for_status().json()
    assert more["stats"]["tail_frames"] == 0 and more["timeline"][11] == indexed["timeline"][11]


def test_delayed_receipts_in_empty_batch_across_blocks(tmp_path, client, monkeypatch):
    def scenario(settings, _report):
        config, base = prepare_demo(settings)
        road = base.road_network
        vehicles = {
            p: [replace(v, current_road_node_id="n0", current_location=road.location("n0")) for v in vs]
            for p, vs in base.initial_vehicles.items()
        }
        parcels = [
            replace(parcel, arrival_time_s=0, deadline_s=180, road_node_id="n1", capacity_units=2,
                    location=road.location("n1"), region_id=base.region_index.region_id_for_node("n1"))
            for parcel in base.task_partition.datasets["P1"].pickup_parcels[:2]
        ]
        return config, prepare_scenario(
            config, DatasetSplit.TEST, road_network=road, region_index=base.region_index,
            station_index=base.station_index, parcels_by_platform={"P1": parcels, "P2": []},
            vehicles_by_platform=vehicles,
        )

    monkeypatch.setattr(engine, "prepare_demo", scenario)
    key, = _enqueue(tmp_path, "rl-capa", speed=4.5)
    _execute(tmp_path, key)
    directory = tmp_path / "runs" / key
    with gzip.open(directory / "frames-0000.json.gz") as stream:
        sale = json.load(stream)[5]
    assignment, = [e for e in sale["events"] if e["type"] == "assignment"]
    pid = assignment["parcel_id"]
    with gzip.open(directory / "frames-0001.json.gz") as stream:
        collection = json.load(stream)[2]
    assert collection["batch_parcels"] == []
    url = f"/api/runs/{key}/trajectory"
    rows = client.get(url + "/batch?decision_time_s=120").raise_for_status().json()["rows"]
    assert any(row["parcel_id"] == pid and not row["pending"] for row in rows)
    for second in (50, 120):
        params = {"decision_time_s": second, "parcel": pid}
        data = client.get(url + "/evidence", params=params).raise_for_status().json()
        assert data["stats"]["blocks_read"] == 1
        cell, = data["cells"]
        linked = [item for item in cell["trace"] if item["assignment_id"] == assignment["assignment_id"]]
        assert {item["batch"] for item in linked} >= {6, 13}
        receipt = next(hit for hit in linked if hit["batch"] == 13)
        assert not receipt["in_scope"]
        assert {"origin_receipt", "serving_receipt"} <= set(receipt["events"])
    assert cell["details"] == collection["details"][pid]
    assert replay.receipt(tmp_path, key, pid, 6) == {"batch": 13, "details": collection["details"][pid]}
    query = {"assignment_id": assignment["assignment_id"]}
    hits = client.get(url + "/assignment", params=query).raise_for_status().json()
    assert hits["stats"]["blocks_read"] == 0
    assert {(loc["block"], loc["batch"]) for loc in hits["locations"]} >= {(0, 6), (1, 13)}
    assert hits["locations"] == client.get(url + "/assignment", params={**query, "scan": True}).json()["locations"]
    track, = client.get(url + "/courier", params={"vehicle_id": assignment["vehicle_id"]}).json()["tracks"]
    point = next(p for p in track["points"] if p["batch"] == 13)
    assert pid in point["reserved"] and point["remaining"] == point["capacity"] - point["load"]
    source = next(a for a in point["assignments"] if a["parcel_id"] == pid)
    assert source["batch"] == 6 and source["assignment_id"] == assignment["assignment_id"]
    (directory / "index" / "part-0001.json.gz").unlink()
    rebuilt = client.get(url).raise_for_status().json()
    assert rebuilt["stats"]["built_blocks"] == rebuilt["stats"]["blocks_read"] == 1
    assert rebuilt["timeline"] == client.get(url + "?scan=true").json()["timeline"]


def test_timeline_reuses_only_current_sealed_partitions(tmp_path, client):
    key, = _enqueue(tmp_path, "greedy")
    _execute(tmp_path, key)
    directory = tmp_path / "runs" / key
    index = directory / "index"
    size = sum(path.stat().st_size for path in index.glob("*.gz"))
    url = f"/api/runs/{key}/trajectory"
    scanned = client.get(url + "?scan=true").raise_for_status().json()

    # A replacement from another process requires one file read.
    part = index / "part-0001.json.gz"
    stamp = part.stat().st_mtime_ns + 1_000_000_000
    os.utime(part, ns=(stamp, stamp))
    for expected in (part.stat().st_size, 0):
        data = client.get(url).raise_for_status().json()
        assert data["stats"]["index_bytes"] == size
        assert data["stats"]["index_read_bytes"] == data["stats"]["bytes_read"] == expected
        assert data["timeline"] == scanned["timeline"]

    source = directory / "frames-0000.json.gz"
    os.utime(source, ns=(stamp, stamp))
    rebuilt = client.get(url).raise_for_status().json()
    assert rebuilt["stats"]["blocks_read"] == rebuilt["stats"]["built_blocks"] == 1
    assert rebuilt["timeline"] == scanned["timeline"]


def test_archived_batch_only_reads_initial_and_requested_blocks(tmp_path, client, monkeypatch):
    key, = _enqueue(tmp_path, "greedy")
    _execute(tmp_path, key)
    source = tmp_path / "runs" / key
    monkeypatch.setattr(replay, "PRESET_ROOT", tmp_path / "presets")
    archive = replay.PRESET_ROOT / "shanghai"
    (archive / "greedy").mkdir(parents=True)
    shared = replay.shared(tmp_path, key)
    meta = shared.pop("meta")
    _write_gzip(archive / "shared.json.gz", shared)
    files = []
    batches = []
    for path in sorted(source.glob("frames-*.json.gz")):
        files.append("greedy/" + path.name)
        with gzip.open(path) as stream:
            frames = json.load(stream)
        for frame in frames:
            del frame["events"]
            batches.append(frame["record"])
        _write_gzip(archive / files[-1], frames)
    _write_gzip(archive / "manifest.json.gz", {"runs": {"greedy": {
        "files": files, "meta": meta, "summary": batches[-1], "batches": batches,
    }}})
    url = "/api/runs/preset:shanghai:greedy/trajectory"
    last = client.get(url + "/batch", params={"decision_time_s": batches[-1]["decision_time_s"]}).json()
    assert last["stats"]["blocks_read"] == 2
    assert last["summary"]["cells"][0]["batch"] == len(batches)
    full = client.get(url).raise_for_status().json()
    assert full["stats"]["built_blocks"] == 1
    assert full["timeline"] == client.get(url + "?scan=true").json()["timeline"]
    (archive / files[1]).unlink()
    missing = client.get(url).raise_for_status().json()
    assert missing["methods"][0]["coverage"] == "partial"
    assert missing["diagnostics"] and len(missing["timeline"]) == len(batches)
    cell, = missing["timeline"][10]["cells"]
    assert cell["state"] == "missing" and cell["batch"] is None
    assert cell["profit"] == batches[10]["profit"] and cell["actions"] is None


def test_assignment_change_with_identical_pool_actions(tmp_path, client):
    from maps_workbench.spec import resolve

    assets.initialize(tmp_path)
    spec = ExperimentSpec.model_validate_json(Path("examples/experiment.json").read_text())
    spec.seeds = [11]
    runs_by_method = runs.submit(tmp_path, spec.model_dump(), resolve(tmp_path, spec))["runs"]
    for run in runs_by_method:
        _execute(tmp_path, run["id"])
    url = "/api/runs/" + runs_by_method[0]["id"] + "/trajectory"
    data = client.get(url, params={"differences": True}).raise_for_status().json()
    row = data["timeline"][1]
    frames = [replay.chunk(tmp_path, run["id"], 0)[1] for run in runs_by_method]
    local = [{e["parcel_id"]: e["vehicle_id"] for e in f["events"]
              if e["type"] == "assignment" and e["serving_platform_id"] == e["origin_platform_id"]}
             for f in frames]
    pid = next(p for p in local[0] if p in local[1] and local[0][p] != local[1][p])
    assert pid not in row["divergences"] and pid in row["differences"]["assignment"]
    details = client.get(url + "/evidence", params={
        "decision_time_s": row["decision_time_s"], "parcel": pid, "differences": True,
    }).raise_for_status().json()
    assert "assignment" in details["differences"] and "pool" not in details["differences"]
    for cell, observed in zip(details["cells"], local):
        assert cell["dimensions"]["pool"] == "LOCAL"
        assert cell["dimensions"]["assignment"][0]["vehicle_id"] == observed[pid]
        assert any("dimensions" in item for item in cell["trace"])
