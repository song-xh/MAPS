"""Local registration and health checks for algorithm and model assets."""

import shutil
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from . import algorithms, assets
from .models import models, register_checkpoint
from .probe import probe
from .spec import ExperimentSpec, resolve
from .storage import home

router = APIRouter(prefix="/api")


class LocalFile(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    path: str = Field(min_length=1)
    name: str | None = None


class Checkpoint(LocalFile):
    algorithm: str = "ppo"
    source: str | None = None
    training_seed: int | None = Field(default=None, ge=0)
    dataset: str | None = None


@router.get("/models")
def list_models() -> list[dict]:
    return models(home())


@router.get("/mechanisms")
def list_mechanisms() -> list[dict]:
    return algorithms.mechanisms(home())


@router.get("/matchers")
def list_matchers() -> list[dict]:
    return algorithms.matchers(home())


@router.post("/models")
def register_model(request: Checkpoint) -> dict:
    path = Path(request.path)
    return register_checkpoint(home(), path, request.name or path.stem, algorithm=request.algorithm,
                               source=request.source, metadata={"training_seed": request.training_seed,
                                                               "dataset": request.dataset})


@router.post("/plugins")
def register_plugin(request: LocalFile) -> dict:
    root = home()
    source = Path(request.path).expanduser().resolve()
    if source.is_relative_to(root / "uploads"):
        raise ValueError("Use a trusted local file outside the upload directory")
    package = source.is_dir()
    if package:
        entry = next((p for p in (source / "plugin.py", source / "__init__.py") if p.is_file()), None)
        if entry is None:
            raise ValueError("A plugin directory needs plugin.py or __init__.py with register(runner)")
        if (root / "assets").is_relative_to(source):
            raise ValueError("Choose a plugin directory that does not contain the asset store")
    else:
        entry = source
        if not source.is_file():
            raise ValueError(f"Missing local file: {source}")
        if source.suffix != ".py":
            raise ValueError("Choose a trusted local .py module or plugin directory with register(runner)")
    name = request.name or (source.name if package else source.stem)
    key = uuid4().hex
    directory = root / "assets" / key
    directory.mkdir(parents=True)
    path = directory / entry.name
    try:
        if package:
            shutil.copytree(source, directory, dirs_exist_ok=True,
                            ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".git", ".venv"))
        else:
            shutil.copy2(source, path)
        data = {"path": str(path), "source": str(source)}
        data.update(probe("plugin", **data))
        previous = {item["id"] for item in assets.list_assets(root, "plugins") if item["name"] == name}
        for group, lookup in (("algorithms", algorithms.catalog), ("mechanisms", algorithms.mechanisms),
                              ("matchers", algorithms.matchers)):
            reserved = {item["id"] for item in lookup(root) if item.get("plugin_id") not in previous}
            if group == "algorithms":
                reserved.add("mixed")
            for item in data[group]:
                if item["id"] in reserved:
                    raise ValueError(f"{group} entry already registered: {item['id']}")
        return assets.register(root, "plugins", name, data, key=key)
    except Exception:
        shutil.rmtree(directory)
        raise


@router.post("/algorithms/dry-run")
def dry_run(spec: ExperimentSpec) -> dict:
    first = spec.model_copy(update={"seeds": spec.seeds[:1]})
    return probe("dry-run", runs=resolve(home(), first))
