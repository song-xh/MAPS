"""Compare indexed evidence to the original event and vehicle records."""

import json
from pathlib import Path

from maps_workbench import assets, query_decisions, runs, worker
from maps_workbench.spec import ExperimentSpec, resolve


def _publish(root, spec):
    assets.initialize(root)
    runs.initialize(root)
    experiment = runs.submit(root, spec.model_dump(), resolve(root, spec))
    for run in experiment["runs"]:
        with runs.database(root) as db:
            db.execute("UPDATE runs SET status='running' WHERE id=?", (run["id"],))
        worker.execute(root, run["id"])
    return runs.get_experiment(root, experiment["id"])


def _compare(root, experiment, kind, **kwargs):
    raw, built, reused = [
        query_decisions.measure(root, experiment, experiment["runs"], kind, scan, **kwargs)
        for scan in (True, False, False)
    ]
    assert raw[:2] == built[:2] == reused[:2]
    assert reused[2]["write_bytes"] == 0
    return reused


def test_public_handoff_and_earlier_assignment(tmp_path):
    spec = ExperimentSpec.model_validate_json(Path("examples/experiment.json").read_text())
    spec.seeds = [11]
    exp = _publish(tmp_path, spec)
    a, b = [r["id"] for r in exp["runs"]]
    changed, notes, stats = _compare(tmp_path, exp, "change")
    assert changed["batch"] == 2 and "assignment" in changed["dimensions"]
    assert not notes and not stats["blocks_read"]
    cases, notes, _ = _compare(tmp_path, exp, "handoff")
    assert not notes
    item = next(row for row in cases if row["parcel_id"].endswith("af9ba0c88108c788"))
    assert item["batch"] == 3 and item["action"] == "RELEASE"
    assert (item["runs"][a]["serving"], item["runs"][a]["batch"]) == ("P2", 3)
    assert (item["runs"][b]["serving"], item["runs"][b]["batch"]) == ("P4", 4)
    pid = item["parcel_id"]
    change, _, _ = _compare(tmp_path, exp, "change", parcel=pid)
    assert change["batch"] == 3
    chain, notes, _ = _compare(tmp_path, exp, "chain", parcel=pid)
    assert not notes
    for key in (a, b):
        path = tmp_path / "runs" / key / "events.jsonl"
        original = [e for e in map(json.loads, path.read_text().splitlines()) if e.get("parcel_id") == pid]
        assert [event for row in chain[key] for event in row["events"]] == original
        assert any(row["assignment_id"] == item["runs"][key]["assignment_id"] for row in chain[key])
    assert _compare(tmp_path, exp, "change", parcel="absent")[0] is None


def test_cross_block_courier_and_missing_publication(tmp_path):
    spec = ExperimentSpec(algorithms=["greedy", "mra"], seeds=[11],
                          scenario={"platforms": 2, "step_size_s": 10, "deadline_s": 180, "speed_kmh": 36})
    exp = _publish(tmp_path, spec)
    first = exp["runs"][0]["id"]
    directory = tmp_path / "runs" / first
    events = list(map(json.loads, (directory / "events.jsonl").read_text().splitlines()))
    courier = next(e["vehicle_id"] for e in events if e["type"] == "assignment")
    results, notes, stats = _compare(tmp_path, exp, "courier", courier=courier)
    assert not notes and not stats["blocks_read"]
    assert len(results[first]) == exp["runs"][0]["frames"]
    assignments = {(e["frame"], e["assignment_id"]) for e in events if e["type"] == "assignment"}
    occupied = [item for row in results[first] for item in row["assignments"]]
    assert occupied and all((item["batch"], item["assignment_id"]) in assignments for item in occupied)
    (directory / "frames-0000.json.gz").unlink()
    _, notes, _ = _compare(tmp_path, exp, "change")
    assert any("replay blocks unavailable [0]" in note for note in notes)
