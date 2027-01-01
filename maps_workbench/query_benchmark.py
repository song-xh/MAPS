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
from .query_evidence import EXTENDED, measure
from .storage import home


SCALES = ((2, 2, 96), (4, 2, 96), (8, 2, 96), (2, 4, 96), (2, 2, 300), (2, 2, 600))


def publish_scale(root, platforms, methods, frames):
    """Run sparse synthetic episodes at a fixed ten-second physical step."""
    from . import assets, runs, worker
    from .spec import ExperimentSpec, resolve

    assets.initialize(root)
    runs.initialize(root)
    minutes = frames // 6 - 1
    spec = ExperimentSpec(
        name=f"{platforms} platforms · {methods} methods · {frames} batches",
        scenario={"platforms": platforms, "vehicles_per_platform": 2, "pickups_per_platform": 10,
                  "speed_kmh": 72, "step_size_s": 10, "deadline_s": 60,
                  "window_end": f"{minutes // 60:02}:{minutes % 60:02}"},
        algorithms=["greedy", "mra", "impgta", "rl-capa"][:methods],
        parameters={"greedy": {"cross_mechanism": "pool-random"}},
        seeds=[11],
    )
    experiment = runs.submit(root, spec.model_dump(), resolve(root, spec))
    for run in experiment["runs"]:
        with runs.database(root) as db:
            db.execute("UPDATE runs SET status='running' WHERE id=?", (run["id"],))
        worker.execute(root, run["id"])
        finished = runs.get_run(root, run["id"])
        if finished["status"] != "succeeded" or finished["frames"] != frames:
            raise ValueError(f'{spec.name}, {run["algorithm"]}: {finished["message"]}')
    key = experiment["runs"][0]["id"]
    with (root / "runs" / key / "events.jsonl").open(encoding="utf-8") as stream:
        parcel = next(e["parcel_id"] for e in map(json.loads, stream)
                      if e["type"] == "assignment" and e["origin_platform_id"] == "P1")
    return key, parcel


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


def benchmark(source, run_id, repetitions=3, view=None, kinds=EXTENDED, methods=None, **options):
    if repetitions < 1:
        raise ValueError("Choose at least one trial.")
    experiment = study.experiment_for(source, run_id, view)
    current = next(r for r in experiment["runs"] if r["id"] == run_id)
    selected = study.select_runs(experiment, current["seed"], {study.method_id(current): run_id})
    if methods:
        selected = [r for r in selected if study.method_id(r) in methods]
        if {study.method_id(r) for r in selected} != set(methods):
            raise ValueError("Choose available methods in this experiment.")
        experiment = {**experiment, "runs": selected, "spec": {**experiment["spec"], "algorithms": methods}}
    if any(r["status"] != "succeeded" or r.get("preset") for r in selected):
        raise ValueError("Choose completed workbench runs for the isolated benchmark.")
    samples = {kind: [] for kind in kinds}
    options.setdefault("courier", "P1-Courier0001")
    for trial in range(repetitions):
        with ProcessPoolExecutor(max_workers=1, mp_context=get_context("spawn")) as fresh:
            for kind in kinds:
                with TemporaryDirectory() as temp:
                    root = Path(temp)
                    _copy(source, root, selected)
                    if kind in ("parcel", "assignment", "chain") and not options.get("parcel"):
                        raise ValueError("Supply --parcel for a seed with no pool divergence.")
                    order = ("build", "scan") if trial % 2 else ("scan", "build")
                    reads = {mode: measure(root, experiment, selected, kind, mode == "scan", **options)
                             for mode in order}
                    scan, build = reads["scan"], reads["build"]
                    if scan[:2] != build[:2]:
                        raise ValueError(f"{kind}: indexed answer or diagnostics differ from the scan.")
                    opened, reuse = fresh.submit(_open_twice, root, experiment, selected, kind, options).result()
                    if not scan[:2] == opened[:2] == reuse[:2]:
                        raise ValueError(f"{kind}: opening or reusing the index changed the answer or diagnostics.")
                    if kind == "first" and not options.get("parcel") and scan[0]["first"]:
                        options["parcel"] = scan[0]["first"]["parcel_id"]
                    size = sum(p.stat().st_size for p in root.glob("runs/*/index/*"))
                    samples[kind].append({
                        "matched": True, "diagnostics": scan[1], "order": [*order, "open", "reuse"],
                        "added_bytes": size, "scan": scan[2], "build": build[2], "open": opened[2], "reuse": reuse[2],
                    })
    durations = {kind: {mode: [row[mode]["query_ms"] for row in rows]
                        for mode in ("scan", "build", "open", "reuse")} for kind, rows in samples.items()}
    return {
        "run_ids": [r["id"] for r in selected],
        "methods": [study.method_id(r) for r in selected],
        "frames": [r["frames"] for r in selected],
        "platforms": current["settings"]["platforms"],
        **options,
        "samples": samples,
        "median_ms": {k: {m: median(v) for m, v in values.items()} for k, values in durations.items()},
        "range_ms": {k: {m: [min(v), max(v)] for m, v in values.items()} for k, values in durations.items()},
    }


def scale_benchmarks(repetitions=3):
    """Vary one factor at a time. Check all nine queries, then repeat representative paths."""
    results = []
    for case in SCALES:
        with TemporaryDirectory() as temp:
            root = Path(temp)
            key, parcel = publish_scale(root, *case)
            result = benchmark(root, key, repetitions=1, parcel=parcel)
            result["repeated"] = benchmark(root, key, repetitions=repetitions, parcel=parcel,
                                           kinds=("first", "assignment", "courier", "platform_gap"))
            results.append(result)
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_id", nargs="?")
    parser.add_argument("--scales", action="store_true", help="Measure the six synthetic scale cases.")
    parser.add_argument("--view")
    parser.add_argument("--parcel")
    parser.add_argument("--courier", default="P1-Courier0001")
    parser.add_argument("--methods", nargs="+", help="Limit the comparison to the named methods.")
    parser.add_argument("--start-s", type=int)
    parser.add_argument("--end-s", type=int)
    parser.add_argument("--platform", default="")
    parser.add_argument("--repetitions", type=int, default=3)
    args = vars(parser.parse_args())
    if args.pop("scales"):
        result = scale_benchmarks(args["repetitions"])
    elif args["run_id"]:
        result = benchmark(home(), **args)
    else:
        parser.error("Provide a completed run ID or --scales.")
    print(json.dumps(result, indent=2))
