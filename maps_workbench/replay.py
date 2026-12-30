"""Read a workbench run, a city preset, or the previous Dash replay by frame block."""

import csv
import gzip
import json
from functools import lru_cache
from pathlib import Path

from maps_demo.presets import CHUNK_FRAMES, PRESET_ROOT, PRESETS, preset_settings

from . import runs
from .spec import TARGET, EvaluationProfile, ExperimentSpec, ScenarioConfig

LATEST = PRESET_ROOT.parent / "maps-demo" / "latest.json"


@lru_cache(maxsize=3)
def _manifest(path: Path, modified: int) -> dict:
    if path == LATEST:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if "runs" not in raw:
            return {**raw, "runs": {raw["meta"]["algorithm"]: raw}}
        return raw
    with gzip.open(path) as source:
        return json.load(source)


def _entry(name: str) -> dict:
    if name not in {*PRESETS, "latest"}:
        raise ValueError("Unknown replay")
    path = LATEST if name == "latest" else PRESET_ROOT / name / "manifest.json.gz"
    return _manifest(path, path.stat().st_mtime_ns)


def _source(key: str) -> tuple[str, dict]:
    _, name, method = key.split(":", 2)
    run = _entry(name)["runs"].get(method)
    if not run:
        raise ValueError("Unknown replay method")
    return name, run


def scenario_presets() -> list[dict]:
    """Offer the fixed city designs even when the recorded comparison is absent."""
    result = []
    for name, preset in PRESETS.items():
        try:
            manifest = _entry(name)
        except FileNotFoundError:
            manifest = {}
        settings = manifest.get("settings") or preset_settings(name)
        scenario = {k: settings[k] for k in ScenarioConfig.model_fields if k in settings}
        scenario["network"] = name
        spec = ExperimentSpec(
            name=preset["label"],
            scenario=ScenarioConfig.model_validate(scenario),
            profile=EvaluationProfile(mode=TARGET, primary_platform=settings["primary_platform"]),
            algorithms=settings["algorithms"],
            seeds=[settings["seed"]],
        )
        directory = PRESET_ROOT / name
        saved = manifest.get("runs", {})
        complete = (
            set(saved) == set(spec.algorithms)
            and (directory / "shared.json.gz").is_file()
            and all((directory / part).is_file() for run in saved.values() for part in run["files"])
        )
        result.append({
            "spec": spec.model_dump(),
            "counts": manifest.get("counts"),
            "replay_id": f"preset:{name}:{spec.algorithms[0]}" if complete else None,
        })
    return result


def presets() -> list[dict]:
    result = []
    for name in (*PRESETS, "latest"):
        try:
            entry = _entry(name)
        except FileNotFoundError:
            continue
        items = []
        for method, run in entry["runs"].items():
            meta = run["meta"]
            settings = {
                **meta["settings"],
                "algorithm": method,
                "mode": "target_platform_demo",
                "cross_mechanism": meta["mechanism"],
                "algorithm_version": "legacy",
            }
            items.append(
                {
                    "id": f"preset:{name}:{method}",
                    "algorithm": method,
                    "seed": meta["seed"],
                    "settings": settings,
                    "status": "succeeded",
                    "frames": run.get("frame_count", len(run["batches"])),
                    "progress": 100,
                    "summary": run["summary"],
                    "message": "Saved replay",
                    "preset": True,
                }
            )
        result.append(
            {
                "id": f"preset:{name}",
                "name": PRESETS[name]["label"] if name in PRESETS else "Latest Dash replay",
                "runs": items,
                "preset": True,
            }
        )
    return result


@lru_cache(maxsize=2)
def city_preview(name: str) -> dict:
    """Keep the city overview light. The player reads the full-resolution road layer."""
    if name not in PRESETS:
        raise ValueError("Unknown city")
    import numpy as np

    with gzip.open(PRESET_ROOT / name / "shared.json.gz") as stream:
        data = json.load(stream)
    points = np.array([p["point"] for p in data["catalog"].values()])
    center = np.median(points, axis=0)
    roads = np.array(data["geography"]["segments"])
    visible = roads[(np.abs(roads[:, :2] - center) < [0.14, 0.09]).all(axis=1)]
    return {
        "segments": visible.round(5).tolist(),
        "center": center.tolist(),
        "spatial_preview": points[:: max(1, len(points) // 260)].tolist(),
    }


def shared(root: Path, key: str) -> dict:
    if key.startswith("preset:"):
        name, run = _source(key)
        if name == "latest":
            entry = _entry(name)
            return {k: entry[k] for k in ("catalog", "geography")} | {"meta": run["meta"]}
        path = PRESET_ROOT / name / "shared.json.gz"
    else:
        runs.get_run(root, key)
        path = root / "runs" / key / "shared.json.gz"
    with gzip.open(path) as stream:
        result = json.load(stream)
    if key.startswith("preset:"):
        result["meta"] = {**run["meta"], "source": "replay"}
    return result


def timeline(root: Path, key: str) -> list[dict]:
    """Read the per-frame ledger without loading vehicle and auction details."""
    if key.startswith("preset:"):
        _, run = _source(key)
        return [
            {k: row[k] for k in ("batch", "decision_time_s", "time_s", "profit")} for row in run["batches"]
        ]
    count = runs.get_run(root, key)["frames"]
    if not count:
        return []
    with (root / "runs" / key / "metrics.csv").open(encoding="utf-8", newline="") as stream:
        return [
            {
                "batch": int(row["batch"]),
                "decision_time_s": int(row["decision_time_s"]),
                "time_s": int(row["time_s"]),
                "profit": float(row["profit"]),
            }
            for row in csv.DictReader(stream)
            if int(row["batch"]) <= count
        ]


def chunk(root: Path, key: str, index: int) -> list[dict]:
    if index < 0:
        raise ValueError("Chunk index must be nonnegative")
    if key.startswith("preset:"):
        name, run = _source(key)
        if name == "latest":
            frames = []
            for i in range(index * CHUNK_FRAMES, min((index + 1) * CHUNK_FRAMES, len(run["batches"]))):
                before, after = run["steps"][5 * i], run["steps"][5 * i + 4]
                frames.append(
                    {
                        **{
                            k: v for k, v in before.items() if k not in ("metrics", "state", "stage", "index")
                        },
                        "before": before["state"],
                        "after": after["state"],
                        "prior_metrics": before["metrics"],
                        "record": after["metrics"],
                    }
                )
            return frames
        if index >= len(run["files"]):
            return []
        path = PRESET_ROOT / name / run["files"][index]
    else:
        if index * CHUNK_FRAMES >= runs.get_run(root, key)["frames"]:
            return []
        path = root / "runs" / key / f"frames-{index:04d}.json.gz"
    return json.loads(gzip.decompress(path.read_bytes()))


def receipt(root: Path, key: str, parcel: str, batch: int) -> dict:
    """Find the actual collection frame, including across preset chunk boundaries."""
    if key.startswith("preset:"):
        _, run = _source(key)
        count = run.get("frame_count", len(run["batches"]))
    else:
        count = runs.get_run(root, key)["frames"]
    for index in range((batch - 1) // CHUNK_FRAMES, (count + CHUNK_FRAMES - 1) // CHUNK_FRAMES):
        for frame in chunk(root, key, index):
            if frame["batch"] < batch:
                continue
            detail = frame["details"].get(parcel, {})
            if detail.get("origin_receipt") or detail.get("serving_receipt"):
                return {"batch": frame["batch"], "details": detail}
            if frame["after"]["parcels"].get(parcel, {}).get("status") in (
                "expired",
                "unloaded",
                "collected",
            ):
                return {"batch": frame["batch"], "details": detail}
    return {"batch": None}
