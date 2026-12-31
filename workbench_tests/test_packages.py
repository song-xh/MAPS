"""A real public experiment exports a portable finding with two verified references."""

import json
import re
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

from fastapi.testclient import TestClient

from maps_workbench import assets, runs, worker
from maps_workbench.api import app
from maps_workbench.spec import ExperimentSpec, resolve
from maps_workbench.storage import database


def test_package_roundtrip(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    assets.initialize(tmp_path)
    runs.initialize(tmp_path)
    client = TestClient(app)
    spec = ExperimentSpec.model_validate_json(Path("examples/experiment.json").read_text())
    spec.seeds = [11]
    exp = runs.submit(tmp_path, spec.model_dump(), resolve(tmp_path, spec))
    for run in exp["runs"]:
        with database(tmp_path) as db:
            db.execute("UPDATE runs SET status='running' WHERE id=?", (run["id"],))
        worker.execute(tmp_path, run["id"])
    key = exp["runs"][0]["id"]
    data = client.get(f"/api/runs/{key}/profit").raise_for_status().json()
    assert len(data["groups"]) == 1
    match = data["patterns"]["first"][0]
    assert match["batch"] == 2
    parcel = match["parcel"]
    trial = {
        "batch": 2,
        "platform": data["parcels"][parcel]["origin"],
        "mode": "batch",
        "parcel_id": parcel,
    }
    references = []
    for run in exp["runs"]:
        result = client.post(f"/api/runs/{run['id']}/probes", json=trial).raise_for_status().json()
        references.append({"run_id": run["id"], "probe_id": result["id"]})
    body = {
        "title": "Joint results",
        "run_id": key,
        "tab": "probe",
        "notes": "First <comparison>",
        "probe": {"references": references, "parcel_id": parcel},
    }
    view = client.post(f"/api/experiments/{exp['id']}/views", json=body).raise_for_status().json()
    path = f"/api/views/{view['id']}/package.zip"
    package = client.get(path).raise_for_status()
    with ZipFile(BytesIO(package.content)) as archive:
        report = archive.read("index.html").decode()
        assert "First &lt;comparison&gt;" in report
        assert all(href in archive.namelist() for href in re.findall(r'href="([^"]+)"', report))
        assert not any(b"127.0.0.1" in archive.read(name) for name in archive.namelist())
        assert len(json.loads(archive.read("histories.json"))["histories"]) == 2
        assert all(r["probe_id"].encode() in archive.read("histories.html") for r in references)
        queries = json.loads(archive.read("queries.json"))["queries"]
        assert len(queries) == 4 and all(q["matched"] for q in queries)
        assert json.loads(archive.read("source.json"))["available"]
        assert {json.loads(line)["run"] for line in archive.read("events.jsonl").splitlines()} == set(
            view["run_ids"]
        )
        assert "raw" not in json.loads(archive.read("source.json"))
        new = tmp_path / "empty"
        assets.initialize(new)
        runs.initialize(new)
        parsed = ExperimentSpec.model_validate_json(archive.read("experiment.json"))
        assert resolve(new, parsed) == resolve(tmp_path, spec)
    body = {"title": "Only a batch", "run_id": key, "tab": "profit", "profit": {"focus": {"batch": 3}}}
    batch = client.post(f"/api/experiments/{exp['id']}/views", json=body).raise_for_status().json()
    with ZipFile(BytesIO(client.get(f"/api/views/{batch['id']}/package.zip").raise_for_status().content)) as archive:
        assert b"Batch 3" in archive.read("index.html")
        assert "source.json" not in archive.namelist()
        assert not json.loads(archive.read("queries.json"))["parcel_id"]
    group = data["groups"][0]["key"]
    body = {"title": "Simulation", "run_id": key, "tab": "simulation",
            "profit": {"baselines": {group: "mra"}}}
    sim = client.post(f"/api/experiments/{exp['id']}/views", json=body).raise_for_status().json()
    sim_path = f"/api/views/{sim['id']}/package.zip"
    with ZipFile(BytesIO(client.get(sim_path).raise_for_status().content)) as archive:
        assert b"<td>mra</td><td>" in archive.read("index.html")
        assert b"OP vs mra" in archive.read("ledger.html")
    ref = references[1]
    (tmp_path / "probes" / ref["run_id"] / (ref["probe_id"] + ".json")).unlink()
    with ZipFile(BytesIO(client.get(path).raise_for_status().content)) as archive:
        assert b"Unavailable probe" in archive.read("index.html")
        assert "histories.html" not in archive.namelist()
    client.delete("/api/runs/" + ref["run_id"]).raise_for_status()
    with ZipFile(BytesIO(client.get(sim_path).raise_for_status().content)) as archive:
        assert b"Unavailable baseline" in archive.read("index.html")
        assert b"OP vs greedy" not in archive.read("ledger.html")
