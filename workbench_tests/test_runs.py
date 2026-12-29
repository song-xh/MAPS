"""Local queue, subprocess lifecycle, and persisted replay contracts."""

import csv
import gzip
import json
import time
from pathlib import Path

import pytest

from maps_workbench import assets, runs, worker
from maps_workbench.spec import ExperimentSpec, resolve
from maps_workbench.storage import database


@pytest.fixture
def workspace(tmp_path):
    assets.initialize(tmp_path)
    runs.initialize(tmp_path)
    return tmp_path


def submit(root, **options):
    spec = ExperimentSpec(**options)
    return runs.submit(root, spec.model_dump(), resolve(root, spec))


def wait_for(root, key, *statuses):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        run = runs.get_run(root, key)
        if run["status"] in statuses:
            return run
        assert run["status"] in ("queued", "running"), run["error"] or run["message"]
        time.sleep(0.05)
    pytest.fail(f"Timed out waiting for {key}: {run['message']}")


def test_saved_greedy_run_and_reproduction(workspace):
    experiment = submit(workspace, scenario={"step_size_s": 10})
    original = experiment["runs"][0]
    directory = workspace / "runs" / original["id"]
    snapshot = (directory / "snapshot.json").read_text(encoding="utf-8")
    assert json.loads(snapshot)["environment"]["python"]
    assert json.loads(snapshot)["settings"] == original["settings"]
    scheduler = runs.Scheduler(workspace).start()
    try:
        completed = wait_for(workspace, original["id"], "succeeded")
        retry = runs.repeat(workspace, completed["id"])
        result = wait_for(workspace, retry["id"], "succeeded")
    finally:
        scheduler.stop()
    assert completed["progress"] == 100
    assert result["id"] != completed["id"] == result["repeat_of"]
    assert result["settings"] == completed["settings"]
    for field in ("assigned_pickups", "operating_profit", "profit_by_platform"):
        assert completed["summary"][field] == result["summary"][field]
    assert (directory / "snapshot.json").read_text(encoding="utf-8") == snapshot
    assert json.loads((directory / "summary.json").read_text()) == completed["summary"]
    assert json.loads((directory / "progress.json").read_text())["status"] == "succeeded"
    with gzip.open(directory / "shared.json.gz") as stream:
        assert set(json.load(stream)) == {"meta", "catalog", "geography"}
    frames = []
    for path in sorted(directory.glob("frames-*.json.gz")):
        with gzip.open(path) as stream:
            chunk = json.load(stream)
        assert 1 <= len(chunk) <= 10
        frames.extend(chunk)
    events = [json.loads(line) for line in (directory / "events.jsonl").read_text().splitlines()]
    assert events == [event for frame in frames for event in frame["events"]]
    assert events and all("stage" in event and "frame" in event for event in events)
    with (directory / "metrics.csv").open(encoding="utf-8", newline="") as stream:
        metrics = list(csv.DictReader(stream))
    assert len(metrics) == len(frames) == completed["frames"] > 10
    assert json.loads(metrics[-1]["profit_by_platform"]) == frames[-1]["record"]["profit_by_platform"]
    assert runs.list_experiments(workspace)[0]["runs"] == [completed, result]


def test_cli_checkpoint_snapshot_survives_training_output_replacement(workspace):
    source = workspace / "episode.pt"
    source.write_bytes(b"episode 2")
    methods = [{"algorithm": "ppo", "model": "ppo-cli", "model_builtin": True,
                "model_path": str(source), "seed": seed} for seed in (11, 17)]
    first, second = runs.submit(workspace, {"name": "PPO"}, methods)["runs"]
    source.write_bytes(b"episode 3")
    repeated = runs.repeat(workspace, first["id"])
    path = first["settings"]["model_path"]
    assert path == second["settings"]["model_path"] == repeated["settings"]["model_path"]
    assert Path(path).read_bytes() == b"episode 2"


def test_shared_slot_and_cancellation(workspace):
    experiment = submit(workspace, seeds=[11, 13])
    first, second = experiment["runs"]
    schedulers = [runs.Scheduler(workspace).start() for _ in range(2)]
    try:
        wait_for(workspace, first["id"], "running")
        assert runs.get_run(workspace, second["id"])["status"] == "queued"
        assert runs.cancel(workspace, second["id"])["status"] == "cancelled"
        assert runs.cancel(workspace, first["id"])["cancel_requested"]
        wait_for(workspace, first["id"], "cancelled")
    finally:
        for scheduler in schedulers:
            scheduler.stop()
    result = runs.get_experiment(workspace, experiment["id"])
    assert [item["status"] for item in result["runs"]] == ["cancelled", "cancelled"]
    assert result["runs"][1]["started_at"] is None


def test_reclaim_slot_after_process_exit(workspace):
    first, second = submit(workspace, seeds=[3, 4])["runs"]
    scheduler = runs.Scheduler(workspace)
    scheduler._tick()
    child = scheduler._children[first["id"]]
    child.terminate()
    child.wait(timeout=10)
    replacement = runs.Scheduler(workspace).start()
    try:
        failed = wait_for(workspace, first["id"], "failed")
        assert "Worker exited" in failed["error"]
        wait_for(workspace, second["id"], "succeeded")
    finally:
        replacement.stop()


def test_failed_run_retains_live_frame_and_traceback(workspace, monkeypatch):
    from maps_workbench import engine

    run = submit(workspace)["runs"][0]
    key = run["id"]
    directory = workspace / "runs" / key
    with database(workspace) as db:
        db.execute("UPDATE runs SET status='running' WHERE id=?", (key,))

    def fail_after_frame(settings, on_start, on_frame, progress):
        on_start({}, {}, {})
        on_frame({"batch": 1, "record": {"batch": 1}, "events": []})
        progress(25, "First frame")
        assert runs.get_run(workspace, key)["frames"] == 1
        with gzip.open(directory / "frames-0000.json.gz") as stream:
            assert json.load(stream)[0]["batch"] == 1
        raise RuntimeError("policy stopped")

    monkeypatch.setattr(engine, "simulate", fail_after_frame)
    worker.execute(workspace, key)
    failed = runs.get_run(workspace, key)
    assert failed["status"] == "failed"
    assert failed["summary"] is None
    assert failed["frames"] == 1
    assert "RuntimeError: policy stopped" in failed["error"]
    assert "Traceback" in (directory / "run.log").read_text(encoding="utf-8")
    assert runs.repeat(workspace, key)["status"] == "queued"
    assert runs.get_run(workspace, key) == failed
