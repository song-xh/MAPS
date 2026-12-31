"""MPCS checkpoint metadata and platform compatibility for frozen inference."""

import json
import shutil
from functools import lru_cache
from pathlib import Path
from uuid import uuid4

from . import algorithms, assets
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
def _inspect(path, size, modified_ns, algorithm, plugin_path, plugin_source):
    return probe("checkpoint", path=path, algorithm=algorithm,
                 plugin_path=plugin_path, plugin_source=plugin_source)


def inspect_model(root, path: Path, learner: dict) -> dict:
    plugin = assets.get_asset(root, "plugins", learner["plugin_id"]) if learner.get("plugin_id") else {}
    info = path.stat()
    metadata = _inspect(str(path), info.st_size, info.st_mtime_ns, learner["id"],
                        plugin.get("path"), plugin.get("source"))
    if metadata["mode"] not in learner["modes"]:
        raise ValueError(f"{learner['name']} does not support checkpoint mode {metadata['mode']}")
    return metadata


def _check_platforms(metadata, settings):
    expected = ([settings["learner_platform"]] if settings["mode"] == MIXED else
                [f"P{i+1}" for i in range(settings["platforms"])])
    if metadata["platform_ids"] != expected:
        found = ", ".join(metadata["platform_ids"])
        required = ", ".join(expected)
        raise ValueError(f"Checkpoint platforms ({found}) do not match required platforms ({required})")


def register_checkpoint(root: Path, path: Path, name: str, *, algorithm: str, source=None,
                        metadata=None, settings=None, check_cancelled=None) -> dict:
    """Inspect a private copy with the implementation selected at training time."""
    path = Path(path).expanduser().resolve()
    if path.is_relative_to(root / "uploads"):
        raise ValueError("Use a trusted local file outside the upload directory")
    if not path.is_file():
        raise ValueError(f"Missing local file: {path}")
    plugin_id = settings.get("learner_plugin_id") if settings else None
    if plugin_id:
        plugin = assets.get_asset(root, "plugins", plugin_id)
        methods = [{**m, "version": plugin["version"], "plugin_id": plugin_id} for m in plugin["algorithms"]]
    else:
        methods = algorithms.catalog(root)
    learner = next((m for m in methods if m["id"] == algorithm and m["needs_model"]), None)
    if not learner:
        raise ValueError(f"Select a registered model-based algorithm: {algorithm}")
    key = uuid4().hex
    directory = root / "assets" / key
    directory.mkdir(parents=True)
    try:
        target = directory / path.name
        shutil.copy2(path, target)
        inspected = inspect_model(root, target, learner)
        if settings:
            _check_platforms(inspected, settings)
        data = {**(metadata or {}), **inspected, "path": str(target), "original_path": str(path),
                "source": source or str(path), "algorithm": algorithm, "algorithm_version": learner["version"],
                "framework": learner["framework"]}
        if learner.get("plugin_id"):
            data["plugin_id"] = learner["plugin_id"]
        if check_cancelled:
            check_cancelled()
        return assets.register(root, "models", name, data, key=key)
    except Exception:
        shutil.rmtree(directory)
        raise


def resolve_model(root: Path, settings: dict, learner: dict) -> dict:
    key = settings.get("model")
    if not key:
        raise ValueError(f"{learner['name']} requires a registered model checkpoint")
    model = next((item for item in models(root) if item["id"] == key), None)
    if not model or not model["available"]:
        raise ValueError(f"Model checkpoint is unavailable: {key}")
    if (model["algorithm"] != learner["id"] or model["algorithm_version"] != learner["version"]
            or model.get("plugin_id") != learner.get("plugin_id")):
        raise ValueError(f"Checkpoint requires {model['algorithm']} version {model['algorithm_version']}. "
                         f"Select a model for {learner['id']} version {learner['version']}.")
    metadata = inspect_model(root, Path(model["path"]), learner)
    _check_platforms(metadata, settings)
    return {"model_path": model["path"], "model_version": model["version"], "model_source": model["source"],
            "model_builtin": model["builtin"], "model_parameters": metadata["parameters"],
            "model_schema_version": metadata["schema_version"], "model_platform_ids": metadata["platform_ids"]}
