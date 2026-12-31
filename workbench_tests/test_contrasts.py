"""Single-factor differences across a fixed design and partially observed seeds."""

import csv
import json
from io import StringIO
from statistics import stdev

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from maps_workbench import assets, contrasts, runs, worker
from maps_workbench.spec import MIXED, ExperimentSpec, resolve


def execute(root, spec):
    assets.initialize(root)
    runs.initialize(root)
    exp = runs.submit(root, spec.model_dump(), resolve(root, spec))
    ids = {(r["seed"], r["settings"]["variant_id"]): r["id"] for r in exp["runs"]}
    for key in ids.values():
        with runs.database(root) as db:
            db.execute("UPDATE runs SET status='running' WHERE id=?", (key,))
        worker.execute(root, key)
        run = runs.get_run(root, key)
        assert run["status"] == "succeeded", run["error"]
    return ids


def test_controlled_seeds_and_exports(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    spec = ExperimentSpec(
        name="Supply & deadlines", seeds=[11, 42],
        scenario={"platforms": 2, "step_size_s": 10, "vehicles_per_platform": 2},
        variants=[
            {"id": "small", "name": "One courier", "factor": "vehicles_per_platform", "value": 1},
            {"id": "long", "name": "Longer window", "factor": "deadline_s", "value": 120},
        ],
    )
    ids = execute(tmp_path, spec)

    def events(key):
        path = tmp_path / "runs" / key / "events.jsonl"
        return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]

    app = FastAPI()
    app.include_router(contrasts.router)
    url = f"/api/runs/{ids[11, 'small']}/contrasts"
    with TestClient(app) as client:
        data = client.get(url).raise_for_status().json()
        supply, deadline = data["variants"]
        assert len(data["sources"]) == 6
        assert supply["kind"] == "Supply" and supply["stats"]["n"] == deadline["stats"]["n"] == 2
        assert [row["seed"] for row in supply["rows"]] == spec.seeds
        gaps = []
        for row in supply["rows"]:
            seed = row["seed"]
            left, right = [events(ids[seed, v]) for v in ("baseline", "small")]
            base, changed = [sum(e["delta_profit"] for e in stream if e["type"] == "ledger_delta")
                             for stream in (left, right)]
            gaps.append(changed - base)
            assert row["delta"]["profit"] == pytest.approx(gaps[-1])
            assert row["slope"] == pytest.approx(-gaps[-1])
            assert row["fleet_changed"]
            a, b = [{(e["frame"], e["parcel_id"]): e["vehicle_id"]
                     for e in stream if e["type"] == "assignment"} for stream in (left, right)]
            first = min(t for t in a.keys() | b.keys() if a.get(t) != b.get(t))
            match = row["first_match"]
            assert match["batch"] == first[0]
            pos = (match["batch"], match["parcel_id"])
            assert (match["before"], match["after"]) == (a.get(pos), b.get(pos))
        stats = supply["stats"]
        assert stats["sd"] == pytest.approx(stdev(gaps))
        assert stats["mean"] == pytest.approx(sum(gaps) / 2)
        assert stats["lower"] <= stats["mean"] <= stats["upper"]
        params = {"selection": json.dumps(list(data["sources"]))}
        assert client.get(url + ".json", params=params).json() == data
        csv_rows = list(csv.DictReader(StringIO(client.get(url + ".csv", params=params).text)))
        assert [float(r["delta_profit"]) for r in csv_rows if r["variant"] == "small"] == pytest.approx(gaps)
        report = client.get(url + ".html", params=params).text
        assert "Supply &amp; deadlines" in report and "/simulation?" in report and "pins=" in report

        runs.trash_run(tmp_path, ids[42, "small"], False)
        supply, deadline = client.get(url).raise_for_status().json()["variants"]
        assert supply["stats"]["n"] == 1 and deadline["stats"]["n"] == 2
        assert supply["stats"]["lower"] is None
        assert supply["rows"][1]["delta"] is None and supply["rows"][1]["reasons"]
        with pytest.raises(ValueError, match="cited run"):
            client.get(url + ".json", params=params)


def test_direction_and_unlimited_detour():
    stats = contrasts._paired_stats([-3.4, 0, 4.1])
    assert stats["sign_reversal"] and stats["n"] == 3
    assert not contrasts._paired_stats([0, -2])["sign_reversal"]
    assert contrasts._slope("params.max_detour_km", 0, 3, 9) is None
    assert contrasts._slope("reposition", False, True, 9) is None
    assert contrasts._slope("speed_kmh", 25, 30, 10) == 2


def test_mixed_controls_and_different_initial_fleet(tmp_path, monkeypatch):
    spec = ExperimentSpec(
        algorithms=["mixed"], scenario={"platforms": 2},
        profile={"mode": MIXED, "platform_policies": {"P1": "mra", "P2": "rl-capa"}},
        variants=[
            {"id": "lineup", "name": "One switch", "factor": "platform_policies.P2", "value": "impgta"},
            {"id": "share", "name": "Half", "factor": "sharing_rate", "value": 0.5},
        ],
    )
    ids = execute(tmp_path, spec)
    key = ids[11, "baseline"]
    data = contrasts.contrast_data(tmp_path, key)
    lineup, share = data["variants"]
    assert lineup["rows"][0]["changes"]["platform_policies.P2"] == ["rl-capa", "impgta"]
    assert share["kind"] == "Mechanism" and lineup["stats"]["n"] == share["stats"]["n"] == 1
    row, = share["rows"]
    first = row["first_payment"]
    assert first["batch"] == 4 and first["origin"] == "P1"
    assert first["before"] == pytest.approx(4.49775)
    assert first["after"] == pytest.approx(7.49625)
    gap = first["after"] - first["before"]
    assert row["delta"]["profit"] == pytest.approx(0)
    assert row["platforms"]["P1"]["delta"] == pytest.approx(-gap)
    assert row["platforms"]["P2"]["delta"] == pytest.approx(gap)
    exported = list(csv.DictReader(StringIO(contrasts.export_csv(data))))[1]
    assert float(exported["delta_profit_P2"]) == pytest.approx(gap)
    assert json.loads(exported["first_payment"]) == first
    html = contrasts.export_html(data, "http://testserver/")
    assert "First changed payment" in html and "batch=4&amp;stage=4" in html
    read = contrasts.frame_index.read_run

    def changed(root, run):
        index = read(root, run)
        if run["id"] == ids[11, "lineup"]:
            next(iter(index.initial.values()))["capacity"] += 1
        return index

    monkeypatch.setattr(contrasts.frame_index, "read_run", changed)
    lineup, share = contrasts.contrast_data(tmp_path, key)["variants"]
    assert lineup["rows"][0]["reasons"] == ["Different initial fleets"]
    assert lineup["stats"]["n"] == 0 and share["stats"]["n"] == 1


def test_movement_and_adjusted_delta(tmp_path):
    spec = ExperimentSpec(
        scenario=dict(platforms=2, vehicles_per_platform=5, step_size_s=20,
                      deadline_s=120, window_end="00:05", speed_kmh=7.2),
        variants=[dict(id="guide", name="Guide", factor="reposition", value=True)],
    )
    key = execute(tmp_path, spec)[11, "guide"]
    data = contrasts.contrast_data(tmp_path, key)
    guide, = data["variants"]
    row, = guide["rows"]
    path = tmp_path / "runs" / key / "events.jsonl"
    events = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
    moves = [e for e in events if e["type"] == "reposition"]
    assert moves[0]["frame"] == data["sources"][key]["first_reposition"]["frame"]
    cost = sum(e["cost_amount"] for e in moves)
    assert row["delta"]["reposition_cost"] == pytest.approx(cost)
    assert row["delta"]["reposition_km"] == pytest.approx(sum(e["distance_km"] for e in moves))
    assert guide["adjusted_stats"]["mean"] == pytest.approx(row["delta"]["profit"] - cost)
