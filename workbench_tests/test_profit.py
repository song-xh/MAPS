"""Inspect selected OP, postings and exports against real event lines."""

import csv
import json
from io import StringIO
from statistics import stdev

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from maps_workbench import profit, runs, worker
from maps_workbench.spec import ExperimentSpec


def test_agreements_use_ordered_pair_even_after_more_trials(tmp_path, monkeypatch):
    from maps_workbench import decision_finder, probe_pair

    def trial(run, trial_id, choice):
        return {
            "id": trial_id, "run_id": run, "mode": "batch", "batch": 2, "platform": "P1", "algorithm": run,
            "source": {}, "verification": {"matched": True, "prefix_frames": 1}, "mechanism": "paper",
            "allow_future": False, "decision_time_s": 30, "platform_policies": {},
            "observation": {"waiting": [{"parcel_id": "parcel"}]},
            "results": [
                {"run_id": method, "algorithm": method, "supported": True, "future_orders": False,
                 "outcome": {"end_s": 60, "delta": 0}, "actions": [{"parcel_id": "parcel", "action": choice}],
                 "recorded": {"decision_time_s": 30, "mechanism": "paper", "actions": {"parcel": action}}}
                for method, action in (("a", "LOCAL"), ("b", "RELEASE"))
            ],
        }

    saved = [trial("a", "new", "LOCAL"), trial("b", "second", "RELEASE"), trial("a", "first", "LOCAL")]
    monkeypatch.setattr(decision_finder, "saved_probes", lambda *_: saved)
    monkeypatch.setattr(probe_pair, "load_probe", lambda _, run, pid: next(p for p in saved if p["id"] == pid))
    refs = [{"run_id": "a", "probe_id": "first"}, {"run_id": "b", "probe_id": "second"}]
    exp = {"view": {"probe": {"references": refs, "parcel_id": "parcel"}}}
    methods = [{"id": run, "settings": {}} for run in ("a", "b")]
    item, = decision_finder.agreements(tmp_path, exp, methods)
    assert [item["probe"], item["peer"]] == ["first", "second"]
    assert [item["run"], item["peer_run"]] == ["a", "b"]
    latest, = decision_finder.agreements(tmp_path, {}, methods)
    assert [latest["probe"], latest["peer"]] == ["new", "second"]
    saved.pop()
    assert not decision_finder.agreements(tmp_path, exp, methods)


@pytest.fixture
def pair(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    runs.initialize(tmp_path)
    spec = ExperimentSpec(name="A & B", algorithms=["greedy", "mra"], seeds=[11, 42],
                          scenario={"platforms": 2, "vehicles_per_platform": 2, "step_size_s": 10,
                                    "deadline_s": 180, "speed_kmh": 36})
    settings = [{**spec.scenario.model_dump(), **spec.profile.model_dump(), "params": {},
                 "speed_km_per_s": 0.01, "algorithm": method, "seed": seed}
                for seed in spec.seeds for method in spec.algorithms]
    rows = runs.submit(tmp_path, spec.model_dump(), settings)["runs"]
    for row in rows:
        with runs.database(tmp_path) as db:
            db.execute("UPDATE runs SET status='running' WHERE id=?", (row["id"],))
        worker.execute(tmp_path, row["id"])
        run = runs.get_run(tmp_path, row["id"])
        assert run["status"] == "succeeded", run["error"]
    app = FastAPI()
    app.include_router(profit.router)
    with TestClient(app) as client:
        yield client, f"/api/runs/{rows[0]['id']}/profit", [
            tmp_path / "runs" / r["id"] / "events.jsonl" for r in rows
        ]


def test_paired_ledger_and_report(pair):
    client, url, paths = pair
    events = [[json.loads(line) for line in p.read_text(encoding="utf-8").splitlines()] for p in paths]
    values = [sum(e["delta_profit"] for e in run if e["type"] == "ledger_delta") for run in events]
    gaps = [values[i+1] - values[i] for i in (0, 2)]
    group, = client.get(url).raise_for_status().json()["groups"]
    assert group["seeds"] == [11, 42]
    first, second = group["methods"]
    assert second["differences"]["profit"]["sd"] == pytest.approx(stdev(gaps))
    assert [s["delta"]["profit"] for s in second["samples"]] == pytest.approx(gaps)
    assert second["scope"]["timeline"][-1]["gap"] == pytest.approx(gaps[0])
    assert second["scope"]["residual_gap"] == pytest.approx(0)
    assert second["scope"]["unattributed_gap"] == 0
    for i, method in enumerate((first, second)):
        result = method["scope"]
        assert result["diagnostics"] == []
        assert sum(row["profit"] for row in result["orders"].values()) == pytest.approx(values[i])
        for pid, order in result["orders"].items():
            for credit in order["credits"]:
                assert events[i][credit["line"]-1]["parcel_id"] == pid
                assert events[i][credit["ledger_line"]-1]["platform_id"] == credit["platform"]

    params = {"baselines": json.dumps({group["key"]: "mra"}),
              "filters": json.dumps({"platform": "P1", "start_s": 0, "end_s": 30})}
    data = client.get(url, params=params).json()
    flipped = data["groups"][0]["methods"][0]
    assert flipped["differences"]["profit"]["mean"] == pytest.approx(-sum(gaps) / 2)
    expected = sum(e["delta_profit"] for e in events[0] if e["type"] == "ledger_delta"
                   and e["platform_id"] == "P1" and e["frame"] <= 3)
    assert flipped["scope"]["profit"] == pytest.approx(expected)
    overview = flipped["scope"]["batch_overview"]
    assert len(overview) == len(first["scope"]["timeline"])
    assert sum(p["delta"] for p in overview[:3]) == pytest.approx(expected)
    assert data == client.get(url + ".json", params=params).json()
    rows = csv.DictReader(StringIO(client.get(url + ".csv", params=params).text))
    amount = next(row for row in rows if row["section"].startswith("Selected OP"))
    assert float(amount["profit"]) == pytest.approx(expected)
    report = client.get(url + ".html", params=params).text
    assert "A &amp; B" in report and "/profit?" in report and "restore=" in report and "/simulation?" in report
    assert str(flipped["scope"]["profit"]) in report
    pair_ids = {"base": second["scope"]["run_id"], "target": first["scope"]["run_id"]}
    chart = client.get(url + ".html", params={"lens": json.dumps(pair_ids)}).raise_for_status().text
    assert "greedy − mra" in chart and f"{-gaps[0]:+.4f}" in chart
    assert all(key in chart for key in ("Order waterfall", "Platform contributions", "Cumulative OP", "Serving"))
    cross = next(e for e in events[0] if e["type"] == "assignment"
                 and e["origin_platform_id"] != e["serving_platform_id"])
    params = {"filters": json.dumps({"platform": cross["serving_platform_id"]})}
    service = client.get(url, params=params).json()["groups"][0]["methods"][0]["scope"]
    order = service["orders"][cross["parcel_id"]]
    assert order["fare"] == cross["frozen_fare_amount"] and order["travel_cost"] == cross["frozen_travel_cost_amount"]
    assert order["profit"] == pytest.approx(cross["cross_serving_utility_amount"])
    assert [c["in_scope"] for c in order["all_credits"]] == [False, True]
    assert {c["platform"] for c in order["all_credits"]} == {cross["origin_platform_id"], cross["serving_platform_id"]}
    assert any(item["assignment_id"] == cross["assignment_id"] for edge in service["flow"] for item in edge["orders"])
    assert service["reposition_cost"] == 0

    # A focused report must carry the same per-method decisions offline.
    decision = next(e for e in events[0] if e["type"] == "decision")
    batch, pid = decision["frame"], decision["parcel_id"]
    focus = {"focus": json.dumps({"batch": batch, "parcel": pid})}
    evidence = client.get(url + ".json", params=focus).raise_for_status().json()["decisions"]
    assert [row["method"] for row in evidence] == ["greedy", "mra"]
    for row, stream in zip(evidence, events[:2]):
        facts = [e for e in stream if e["frame"] == batch and e.get("parcel_id") == pid]
        assert row["action"] == next(e["action"] for e in facts if e["type"] == "decision")
        assert row["reason"] == next(e["reason"] for e in facts if e.get("kind") == "pool_rule")
    csv_rows = csv.DictReader(StringIO(client.get(url + ".csv", params=focus).text))
    assert [r["reason"] for r in csv_rows if r["section"].startswith("Pool actions")] == [
        item["reason"] for item in evidence
    ]
    html = client.get(url + ".html", params=focus).text
    assert html.index("Pool actions") < html.index("Selected OP ·")
    assert evidence[0]["reason"] in html and "stage=1" in html

    actions = {}
    for run in events[:2]:
        for e in run:
            if e["type"] == "decision":
                actions.setdefault((e["frame"], e["parcel_id"]), set()).add(e["action"])
    divergent = client.get(url, params={"filters": json.dumps({"divergent": True})}).json()
    assert set(divergent["parcels"]) == {pid for (_, pid), choices in actions.items() if len(choices) > 1}

    lines = paths[0].read_text(encoding="utf-8").splitlines()
    missing = next(e for e in events[0] if e["type"] == "item_economic_attribution" and e["action"] == "LOCAL")
    lines.pop(events[0].index(missing))
    paths[0].write_text("\n".join(lines), encoding="utf-8")
    incomplete = client.get(url).json()["groups"][0]["methods"][0]["scope"]
    assert incomplete["orders"][missing["parcel_id"]]["profit"] is None
    assert incomplete["diagnostics"] and any(e["differences"] for e in incomplete["entries"])
    assert incomplete["unattributed"] == 0

    paths[1].with_name("shared.json.gz").unlink()
    missing = client.get(url).raise_for_status().json()["groups"][0]
    assert missing["seeds"] == [42]
    assert "Order catalog unavailable" in missing["excluded"][0]["reasons"]
    scope = missing["methods"][1]["scope"]
    assert scope["orders"] == {} and scope["gap"] is None
    assert scope["unattributed"] == pytest.approx(values[1])
