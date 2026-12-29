"""Fixed workloads for the MAPS target-platform and MPCS joint protocols."""

import csv
import json

import pytest

from maps_demo.engine import run_comparison
from mpcs.cli import main


def test_target_window_and_replay():
    comparison = run_comparison({
        "dataset": "synthetic", "split": "test", "platforms": 4,
        "primary_platform": "P1", "seed": 11, "algorithms": ["greedy", "rl-capa"],
        "pickups_per_platform": 10, "dropoffs_per_platform": 0, "vehicles_per_platform": 2,
        "window_start": "00:00", "window_end": "00:01", "step_size_s": 30,
        "deadline_s": 60, "service_radius_km": 10.0, "sharing_rate": 0.3,
    })
    assert len(comparison["catalog"]) == 10
    assert all(parcel["origin"] == "P1" for parcel in comparison["catalog"].values())
    for name, mechanism, local, cross, profit in (
        ("greedy", "paper", 2, 2, 51.0045),
        ("rl-capa", "dapa", 5, 0, 74.95),
    ):
        run = comparison["runs"][name]
        assert run["meta"]["mechanism"] == mechanism
        summary = run["summary"]
        assert (summary["batch"], summary["time_s"], summary["total"]) == (2, 60, 10)
        assert (summary["local_count"], summary["cross_count"]) == (local, cross)
        assert summary["assignment_rate"] == (local + cross) / 10
        assert summary["profit"] == pytest.approx(profit, abs=1e-8)
        assert [step["stage"] for step in run["steps"]] == [
            "workload", "parcel", "local", "auction", "settlement",
        ] * 4
        assert run["batches"][-1]["assigned"] == 10


def test_joint_cli_reports(tmp_path):
    assert main([
        "run", "--dataset", "synthetic", "--split", "test", "--seed", "11",
        "--methods", "mra", "impgta", "--output", str(tmp_path), "--no-progress",
    ]) == 0
    for method, profit in (("mra", 59.85), ("impgta", 59.95)):
        directory = tmp_path / method
        summary = json.loads((directory / "summary.json").read_text(encoding="utf-8"))
        assert summary["assigned_pickups"] == summary["total_pickups"] == 4
        assert summary["operating_profit"] == pytest.approx(profit, abs=1e-8)
        assert sum(summary["profit_by_platform"].values()) == summary["operating_profit"]
        events = (directory / "events.jsonl").read_text(encoding="utf-8").splitlines()
        batches = [event for event in map(json.loads, events) if event["event"] == "batch"]
        with (directory / "metrics.csv").open(encoding="utf-8", newline="") as stream:
            rows = list(csv.DictReader(stream))
        progress = json.loads((directory / "progress.json").read_text(encoding="utf-8"))
        assert len(batches) == len(rows) == progress["batch"] == summary["batches"] == 6
        assert float(rows[-1]["profit"]) == batches[-1]["profit"] == summary["operating_profit"]
