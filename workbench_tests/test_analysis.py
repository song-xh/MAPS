"""Check event accounting, profile boundaries and the exported analysis views."""

import csv
import json
from io import StringIO

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from maps_workbench import analysis, replay, runs, worker
from maps_workbench.spec import ALL, TARGET, EvaluationProfile, ScenarioConfig


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    runs.initialize(tmp_path)
    app = FastAPI()
    app.include_router(analysis.router)
    with TestClient(app) as http:
        yield http


def _complete(root, mode):
    settings = {**ScenarioConfig(dropoffs_per_platform=1).model_dump(),
                **EvaluationProfile(mode=mode).model_dump(), "algorithm": "greedy", "seed": 11}
    row = runs.submit(root, {"name": "Ledger & arrivals"}, [settings])["runs"][0]
    with runs.database(root) as db:
        db.execute("UPDATE runs SET status='running' WHERE id=?", (row["id"],))
    worker.execute(root, row["id"])
    result = runs.get_run(root, row["id"])
    assert result["status"] == "succeeded", result["error"]
    return result


@pytest.mark.parametrize("mode", [ALL, TARGET])
def test_engine_events_and_profile_window(tmp_path, client, mode):
    run = _complete(tmp_path, mode)
    summary = run["summary"]
    path = f"/api/runs/{run['id']}/analysis"
    data = client.get(path).raise_for_status().json()
    assert data["platform_order"] == ["P1", "P2", "P3", "P4"]
    assert data["platform_ids"] == (["P1"] if mode == TARGET else data["platform_order"])
    assert data["reconciliation"]["status"] == "matched"
    assert sum(row["profit"] for row in data["minutes"]) == pytest.approx(summary["profit"])
    assert sum(link["count"] for link in data["flow"]) == summary["assigned"]
    assert all(len(link["orders"]) == link["count"] for link in data["flow"])
    assert sum(item["count"] for item in data["parcels"]["density"]["bins"]) == data["parcels"]["arrivals"]
    assert data["metrics"]["total"] == (10 if mode == TARGET else 40)
    assert data["window"]["end_s"] == (60 if mode == TARGET else 120)
    assert data["metrics"]["bpt_s"] == pytest.approx(summary["bpt_s"])
    assert sum(row["profit"] for row in data["platforms"]) == pytest.approx(data["metrics"]["profit"])
    assert sum(frame["assigned"] for frame in data["timeline"]) == summary["assigned"]
    assert "batch_overview" not in data
    last = client.get(path, params={"start_s": data["timeline"][-1]["time_s"]}).raise_for_status().json()
    assert last["batch_overview"] == data["timeline"]
    assert len(last["timeline"]) == 1
    assert last["metrics"]["profit"] == pytest.approx(data["timeline"][-1]["delta"])
    if mode == ALL:
        assert data["metrics"]["distance_km"] > 0
        assert data["metrics"]["delivered"] > 0
        region = data["parcels"]["regions"][0]
        partial = client.get(path, params={"region": region, "parcel_type": "dropoff"}).json()
        assert partial["parcels"]["activity"]["collected"] == 0
        assert partial["metrics"] == data["metrics"]
    (tmp_path / "runs" / run["id"] / "events.jsonl").write_text("", encoding="utf-8")
    assert client.get(path).json()["reconciliation"]["status"] == "mismatch"


def test_same_filtered_metrics_in_downloads(tmp_path, client):
    run = _complete(tmp_path, ALL)
    path = f"/api/runs/{run['id']}/analysis"
    params = {"platform": "P1", "start_s": 30, "end_s": 60}
    data = client.get(path, params=params).raise_for_status().json()
    assert len(data["timeline"]) == len(data["platforms"]) == 1
    assert data["metrics"]["total"] == 10
    assert all(link["origin"] == "P1" for link in data["flow"])
    for cell in data["parcels"]["density"]["bins"]:
        coordinates = {"x": cell["x"], "y": cell["y"]}
        members = client.get(path + "/cell", params={**params, **coordinates}).raise_for_status().json()["orders"]
        assert len(members) == cell["count"] and members[0]["parcel_id"] == cell["representative"]
        west, south, east, north = cell["bounds"]
        assert all(west <= item["point"][0] <= east and south <= item["point"][1] <= north for item in members)
        assert all(item["origin"] == "P1" and 30 <= item["arrival_s"] < 60 for item in members)
    platform = client.get(path, params={"platform": "P1"}).raise_for_status().json()
    assert data.pop("batch_overview") == platform["timeline"]
    assert data["metrics"]["profit"] == pytest.approx(platform["timeline"][1]["delta"])
    assert data["metrics"]["assigned"] == platform["timeline"][1]["assigned"]
    assert data == client.get(path + ".json", params=params).json()
    rows = csv.DictReader(StringIO(client.get(path + ".csv", params=params).text))
    metrics = next(rows)
    for k in ("profit", "assignment_rate", "bpt_s", "distance_km"):
        assert float(metrics[k]) == pytest.approx(data["metrics"][k])
    assert metrics["platform"] == "P1" and metrics["run_id"] == run["id"]
    assert [r["time_s"] for r in rows if r["section"] == "Decision frames"] == ["30"]
    report = client.get(path + ".html", params=params).text
    assert "Ledger &amp; arrivals" in report and run["id"] in report
    assert "00:00:30–00:01:00 · platform P1" in report
    assert "Matched seeds (n = 1) 11" in report
    assert f'{run["summary"]["assignment_rate"] * 100:.2f}%' in report


def test_latest_without_explicit_start(tmp_path, client, monkeypatch):
    from maps_demo.engine import run_demo

    settings = {**ScenarioConfig().model_dump(), "seed": 11, "algorithm": "greedy"}
    run = run_demo(settings)
    run["meta"]["settings"].pop("window_start")
    latest = tmp_path / "latest.json"
    latest.write_text(json.dumps(run), encoding="utf-8")
    monkeypatch.setattr(replay, "LATEST", latest)
    data = client.get("/api/runs/preset:latest:greedy/analysis").raise_for_status().json()
    assert data["window"]["first_s"] == run["batches"][0]["decision_time_s"]
    assert data["metrics"]["profit"] == pytest.approx(run["summary"]["profit"])
    assert data["metrics"]["distance_km"] is None
    assert sum(frame["assigned"] for frame in data["timeline"]) == data["metrics"]["assigned"]


def test_collocated_arrivals_keep_their_exact_bounds():
    from maps_workbench.analysis_facts import _density

    arrivals = {"a": [110, 20], "b": [110, 20]}
    grid = _density(arrivals)
    assert grid["cells"] == [[0, 0, 2]]
    assert grid["bins"][0]["bounds"] == [110, 20, 110, 20]
    assert _density(arrivals, (0, 0)) == ["a", "b"]
    assert _density(arrivals, (1, 0)) == []


def test_shared_seeds_and_independent_mechanisms():
    def sample(method, seed, value, mechanism="paper"):
        return {"id": f"{method}/{seed}", "algorithm": method, "seed": seed,
                    "settings": {"mode": ALL, "cross_mechanism": mechanism},
                    "status": "succeeded" if value is not None else "failed",
                    "summary": {"profit": value, "bpt_s": (value or 0) / 1000,
                                "assignment_rate": (value or 0) / 100}}

    paper, fixed, pool = analysis.comparison({"runs": [
        sample("a", 1, 3), sample("a", 1, 5), sample("a", 2, 7), sample("a", 3, 90),
        sample("b", 1, 2), sample("b", 2, 6), sample("b", 3, None),
        sample("c", 3, 0, "regional-fixed"),
        sample("greedy", 3, 3, "pool-random"), sample("mra", 3, 9, "pool-random-fixed"),
    ]})
    assert paper["seeds"] == [1, 2]
    assert paper["baseline"] == "a"
    second = paper["methods"][1]
    assert second["statistics"]["profit"]["delta"] == -2
    assert [s["delta"]["profit"] for s in second["samples"]] == [-3, -1, None]
    report = analysis._comparison_html(paper)
    assert "Matched seeds (n = 2) 1, 2" in report
    assert "(-2.00 pp)" in report and "(-2.00 ms)" in report
    assert "(-3.00)" in report and "(-1.00)" in report and "90.00" not in report
    assert "No successful seeds" in analysis._comparison_html({**paper, "seeds": []})
    stats = paper["methods"][0]["statistics"]["profit"]
    assert stats["delta"] is None
    assert stats["mean"] == 6 and stats["n"] == 2
    assert stats["sd"] == pytest.approx(2**0.5)
    assert stats["upper"] == pytest.approx(6 + 12.706205)
    assert fixed["seeds"] == [3]
    assert [m["algorithm"] for m in pool["methods"]] == ["greedy", "mra"]
    assert fixed["methods"][0]["statistics"]["profit"] == {
        "n": 1, "mean": 0, "sd": None, "lower": None, "upper": None, "delta": None
    }
    observed, future = analysis.comparison({"runs": [
        sample("a", 1, 3), sample("a", 2, 7), sample("ramcom", 1, 9), sample("impgta", 1, 7),
    ]})
    assert observed["seeds"] == [1, 2] and not observed["future_orders"]
    assert future["future_orders"] and future["baseline"] == "ramcom"
    assert future["methods"][1]["differences"]["profit"]["mean"] == -2

    saved = {"legacy_scope": True, "profit": {"baselines": {paper["key"]: "impgta"}}}
    mixed, = analysis.comparison({"view": saved, "runs": [
        sample("greedy", 1, 3), sample("impgta", 1, 7),
    ]})
    assert mixed["baseline"] == "impgta" and mixed["seeds"] == [1]
    assert mixed["methods"][0]["differences"]["profit"]["mean"] == -4
    assert mixed["future_orders"] is None and "Mixed order access" in analysis._comparison_html(mixed)
