"""A real public experiment exports a portable finding with two verified references."""

import json
import re
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

from fastapi.testclient import TestClient

from maps_workbench import assets, packages, runs, worker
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
    pid = next(pid for pid, p in data["parcels"].items() if p["label"] == "P1 · #10")
    assert any(r["parcel"] == pid and r["batch"] == 3 for r in data["patterns"]["handoff"])
    assert any(r["parcel"] == pid for r in data["patterns"]["assignment"])
    for method, platform, batch in zip(data["groups"][0]["methods"], ("P2", "P4"), (3, 4)):
        order = method["scope"]["orders"][pid]
        assert order["batch"] == batch and order["serving"] == platform
        assert order["payment"] == 4.5 and order["profit"] == 15
        assert [row["amount"] for row in order["all_credits"]] == [10.5, 4.5]
        assert {e["type"] for e in order["events"]} >= {"valid_bids", "origin_receipt", "serving_receipt"}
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


def test_analysis_window_and_implicit_profit_reference(tmp_path, monkeypatch):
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
    first, second = [r["id"] for r in exp["runs"]]
    path = f"/api/experiments/{exp['id']}/views"
    request = {"title": "Compare earnings", "run_id": second, "tab": "profit"}
    saved = client.post(path, json=request).raise_for_status().json()
    params = {"start_s": 30, "end_s": 60, "platform": "P1"}
    overview = {first: {"platform": "P2"}, second: {k: str(v) for k, v in params.items()}}
    selected = {"kind": "parcel", "id": "stale"}
    view = client.post(path, json=dict(request, tab="analysis", replay={"selection": selected},
                                       profit={"overview": overview})).raise_for_status().json()
    assert view["scope"]["filters"] == params
    assert view["scope"]["pins"] == {"greedy": first, "mra": second}
    assert not view["profit"]["focus"]
    report = client.get(f"/api/views/{view['id']}/package.zip").raise_for_status()
    with ZipFile(BytesIO(report.content)) as archive:
        queries = json.loads(archive.read("queries.json"))
        assert queries["ledger_window"] == params
        assert queries["parcel_id"] is None and "source.json" not in archive.namelist()
        expected = client.get(f"/api/runs/{second}/analysis", params=params).json()["metrics"]["profit"]
        assert str(expected) in archive.read("ledger.html").decode()
    scoped = client.get(f"/api/runs/{second}/profit", params={"view": view["id"]}).json()
    assert scoped["groups"][0]["methods"][1]["scope"]["profit"] == expected
    client.delete("/api/runs/" + first).raise_for_status()
    url = f"/api/runs/{second}/profit"
    group, = client.get(url, params={"view": saved["id"]}).json()["groups"]
    assert group["baseline"] == "greedy" and not group["seeds"]
    assert group["methods"][0]["scope"]["gap"] is None
    report = client.get(f"/api/views/{saved['id']}/package.zip").raise_for_status()
    with ZipFile(BytesIO(report.content)) as archive:
        assert b"Unavailable baseline" in archive.read("index.html")
    client.post("/api/runs/" + first + "/restore").raise_for_status()
    group, = client.get(url, params={"view": saved["id"]}).json()["groups"]
    assert group["baseline"] == "greedy" and group["seeds"] == [11]


def test_deadline_package_retains_selected_ledger_and_queries_only_shared_time(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    assets.initialize(tmp_path)
    runs.initialize(tmp_path)
    client = TestClient(app)
    spec = ExperimentSpec(
        scenario={"platforms": 2, "pickups_per_platform": 3, "deadline_s": 60},
        variants=[{"id": "long", "name": "More time", "factor": "deadline_s", "value": 120}],
    )
    exp = runs.submit(tmp_path, spec.model_dump(), resolve(tmp_path, spec))
    for run in exp["runs"]:
        with database(tmp_path) as db:
            db.execute("UPDATE runs SET status='running' WHERE id=?", (run["id"],))
        worker.execute(tmp_path, run["id"])
    key = next(r["id"] for r in exp["runs"] if r["settings"]["variant_id"] == "long")

    def package(start):
        body = {"title": "More time", "run_id": key, "tab": "profit",
                "profit": {"filters": {"start_s": start, "platform": "P1"}}}
        view = client.post(f"/api/experiments/{exp['id']}/views", json=body).raise_for_status().json()
        response = client.get(f"/api/views/{view['id']}/package.zip").raise_for_status()
        return ZipFile(BytesIO(response.content))

    with package(30) as archive:
        costs = json.loads(archive.read("queries.json"))
        assert costs["ledger_window"] == {"start_s": 30, "end_s": 180, "platform": "P1"}
        assert costs["query_window"] == {"start_s": 30, "end_s": 120, "platform": "P1"}
        result = next(q for q in costs["queries"] if q["kind"] == "window")
        assert result["matched"] and len(result["answer"]) == 2
        assert {r["end_s"] for r in result["answer"].values()} == {120}
        assert "00:00:30–00:03:00" in archive.read("ledger.html").decode()
        assert b"[00:00:30, 00:02:00)" in archive.read("index.html")
    with package(120) as archive:
        costs = json.loads(archive.read("queries.json"))
        assert costs["query_window"] is None and costs["common_end_s"] == 120
        assert [q["kind"] for q in costs["queries"]] == ["first"]
        assert b"Window query omitted" in archive.read("index.html")
        assert "00:02:00–00:03:00" in archive.read("ledger.html").decode()


def test_mixed_package_identifies_local_components_and_policy_variants(tmp_path):
    assets.initialize(tmp_path)
    spec = ExperimentSpec(
        scenario={"platforms": 2},
        profile={"mode": "custom_mixed_policy", "platform_policies": {"P1": "mra", "P2": "mra"},
                 "local_matcher": "city_match", "cross_mechanism": "city_auction"},
        algorithms=["mixed"],
        variants=[{"id": "custom", "name": "Custom", "factor": "platform_policies.P2", "value": "city_policy"}],
    )
    assert set(packages._requirements(tmp_path, spec.model_dump())) == {
        "Local matcher · city_match", "Cooperation mechanism · city_auction", "Local policy · city_policy",
    }
