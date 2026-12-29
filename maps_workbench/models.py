"""MPCS checkpoint metadata and platform compatibility for frozen inference."""

import json
from functools import lru_cache
from pathlib import Path

from . import assets
from .probe import probe
from .spec import ALL, MIXED


def models(root: Path) -> list[dict]:
    results = []
    for name, folder, mode in (("ppo-cli", "ppo-cli", ALL), ("mixed-cli", "mixed-cli/training", MIXED)):
        directory = Path("output", folder).resolve()
        path = directory / "checkpoints" / "episode-000002.pt"
        if not path.is_file():
            continue
        records = directory / "episodes.jsonl"
        if records.is_file():
            with records.open(encoding="utf-8") as stream:
                episode = json.loads(stream.readline())
            platforms = [episode["learner"]] if mode == MIXED else list(episode["profit_by_platform"])
        else:
            platforms = ["P1"] if mode == MIXED else ["P1", "P2"]
        results.append({
            "id": name, "name": f"{name} · episode 2", "version": 1, "builtin": True,
            "available": True, "mode": mode, "platform_ids": platforms,
            "framework": "PyTorch", "algorithm": "ppo", "algorithm_version": "1",
            "path": str(path), "source": str(path), "dataset": "synthetic",
        })
    for model in assets.list_assets(root, "models"):
        results.append({**model, "available": Path(model["path"]).is_file()})
    return results


@lru_cache(maxsize=32)
def _inspect(path, size, modified_ns):
    return probe("checkpoint", path=path)


def inspect_model(path: Path) -> dict:
    info = path.stat()
    return _inspect(str(path), info.st_size, info.st_mtime_ns)


def resolve_model(root: Path, settings: dict) -> dict:
    key = settings.get("model")
    if not key:
        raise ValueError("PPO requires a registered model checkpoint")
    model = next((item for item in models(root) if item["id"] == key), None)
    if not model or not model["available"]:
        raise ValueError(f"Model checkpoint is unavailable: {key}")
    metadata = inspect_model(Path(model["path"]))
    mixed = settings["mode"] == MIXED
    expected = ([settings["learner_platform"]] if mixed else
                [f"P{i+1}" for i in range(settings["platforms"])])
    if metadata["platform_ids"] != expected:
        found = ", ".join(metadata["platform_ids"])
        required = ", ".join(expected)
        raise ValueError(f"Checkpoint platforms ({found}) do not match required platforms ({required})")
    return {"model_path": model["path"], "model_version": model["version"], "model_source": model["source"],
            "model_builtin": model["builtin"],
            "model_schema_version": metadata["schema_version"], "model_platform_ids": expected}
