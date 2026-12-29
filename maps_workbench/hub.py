"""Local registration and health checks for algorithm and model assets."""

import shutil
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from . import algorithms, assets
from .models import inspect_model, models
from .probe import probe
from .spec import ExperimentSpec, resolve
from .storage import home

router = APIRouter(prefix="/api")


class LocalFile(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    path: str = Field(min_length=1)
    name: str | None = None


class Checkpoint(LocalFile):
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


def _register(kind, request):
    root = home()
    source = Path(request.path).expanduser().resolve()
    if not source.is_file():
        raise ValueError(f"Missing local file: {source}")
    if kind == "plugins" and source.suffix != ".py":
        raise ValueError("Choose a trusted local .py module with register(runner)")
    if (root / "uploads") in source.parents:
        raise ValueError("Use a trusted local file outside the upload directory")
    name = request.name or source.stem
    key = uuid4().hex
    directory = root / "assets" / key
    directory.mkdir(parents=True)
    path = directory / source.name
    try:
        shutil.copy2(source, path)
        data = {"path": str(path), "source": str(source)}
        if kind == "plugins":
            data.update(probe("plugin", **data))
            previous = {item["id"] for item in assets.list_assets(root, kind) if item["name"] == name}
            for group, lookup in (("algorithms", algorithms.catalog), ("mechanisms", algorithms.mechanisms),
                                  ("matchers", algorithms.matchers)):
                reserved = {item["id"] for item in lookup(root) if item.get("plugin_id") not in previous}
                if group == "algorithms":
                    reserved.add("mixed")
                for item in data[group]:
                    if item["id"] in reserved:
                        raise ValueError(f"{group} entry already registered: {item['id']}")
        else:
            data.update(inspect_model(path), framework="PyTorch", algorithm="ppo", algorithm_version="1",
                        source=request.source or str(source), training_seed=request.training_seed,
                        dataset=request.dataset, original_path=str(source))
        return assets.register(root, kind, name, data, key=key)
    except Exception:
        shutil.rmtree(directory)
        raise


@router.post("/models")
def register_model(request: Checkpoint) -> dict:
    return _register("models", request)


@router.post("/plugins")
def register_plugin(request: LocalFile) -> dict:
    return _register("plugins", request)


@router.post("/algorithms/dry-run")
def dry_run(spec: ExperimentSpec) -> dict:
    first = spec.model_copy(update={"seeds": spec.seeds[:1]})
    return probe("dry-run", runs=resolve(home(), first))
