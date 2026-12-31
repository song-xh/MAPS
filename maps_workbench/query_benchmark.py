"""Measure scans, first builds and fresh-process index reads on isolated workspace copies."""

import argparse
import json
import shutil
import sqlite3
from concurrent.futures import ProcessPoolExecutor
from contextlib import closing
from multiprocessing import get_context
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory

from . import study
from .query_evidence import KINDS, measure
from .storage import home


def _copy(source, root, selected):
    with (
        closing(sqlite3.connect((source / "maps.sqlite").as_uri() + "?mode=ro", uri=True)) as db,
        closing(sqlite3.connect(root / "maps.sqlite")) as target,
    ):
        db.backup(target)
    for run in selected:
        folder = Path("runs") / run["id"]
        (root / folder).mkdir(parents=True)
        for path in (source / folder).iterdir():
            if path.name in ("shared.json.gz", "events.jsonl", "metrics.csv") or path.match("frames-*.json.gz"):
                shutil.copyfile(path, root / folder / path.name)


def _open_twice(root, experiment, selected, kind, options):
    return [measure(root, experiment, selected, kind, False, **options) for _ in range(2)]


def benchmark(source, run_id, repetitions=3, view=None, **options):
    experiment = study.experiment_for(source, run_id, view)
    current = next(r for r in experiment["runs"] if r["id"] == run_id)
    selected = study.select_runs(experiment, current["seed"], {study.method_id(current): run_id})
    if any(r["status"] != "succeeded" or r.get("preset") for r in selected):
        raise ValueError("Choose completed workbench runs for the isolated benchmark.")
    samples = {kind: [] for kind in KINDS}
    for _ in range(repetitions):
        with ProcessPoolExecutor(max_workers=1, mp_context=get_context("spawn")) as fresh:
            for kind in KINDS:
                with TemporaryDirectory() as temp:
                    root = Path(temp)
                    _copy(source, root, selected)
                    scan = measure(root, experiment, selected, kind, True, **options)
                    if kind == "first" and not options.get("parcel"):
                        if not scan[0]["first"]:
                            raise ValueError("Supply --parcel for a seed with no pool divergence.")
                        options["parcel"] = scan[0]["first"]["parcel_id"]
                    build = measure(root, experiment, selected, kind, False, **options)
                    opened, reuse = fresh.submit(_open_twice, root, experiment, selected, kind, options).result()
                    size = sum(p.stat().st_size for p in root.glob("runs/*/index/*"))
                    samples[kind].append({
                        "matched": scan[0] == build[0] == opened[0] == reuse[0],
                        "diagnostics": sorted(set(scan[1] + build[1] + opened[1] + reuse[1])),
                        "added_bytes": size, "scan": scan[2], "build": build[2], "open": opened[2], "reuse": reuse[2],
                    })
    medians = {kind: {mode: median(row[mode]["query_ms"] for row in rows)
                      for mode in ("scan", "build", "open", "reuse")} for kind, rows in samples.items()}
    return {"run_ids": [r["id"] for r in selected], **options, "samples": samples, "median_ms": medians}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_id")
    parser.add_argument("--view")
    parser.add_argument("--parcel")
    parser.add_argument("--start-s", type=int)
    parser.add_argument("--end-s", type=int)
    parser.add_argument("--platform", default="")
    parser.add_argument("--repetitions", type=int, default=3)
    print(json.dumps(benchmark(home(), **vars(parser.parse_args())), indent=2))
