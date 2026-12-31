"""Local training jobs and their per-episode results."""

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, JSONResponse

from . import training
from .storage import home

router = APIRouter(prefix="/api/training")


def invalid(_request, exc: training.TrainingError):
    return JSONResponse({"detail": str(exc), "code": exc.code}, status_code=422)


@router.post("/validate")
def validate(spec: training.TrainingSpec) -> dict:
    validation, _ = training.resolve(home(), spec)
    return validation


@router.post("", status_code=201)
def submit(spec: training.TrainingSpec) -> dict:
    return training.submit(home(), spec)


@router.get("")
def jobs() -> list[dict]:
    return training.list_jobs(home())


@router.get("/{key}")
def job(key: str) -> dict:
    return training.get_job(home(), key)


@router.post("/{key}/cancel")
def cancel(key: str) -> dict:
    return training.cancel(home(), key)


@router.get("/{key}/metrics")
def metrics(key: str) -> list[dict]:
    return training.metrics(home(), key)


@router.get("/{key}/artifacts/{name}")
def artifact(key: str, name: str):
    job(key)
    path = home() / "training" / key / name
    if name not in {"snapshot.json", "run.log", "metrics.jsonl"} or not path.is_file():
        raise HTTPException(404, "Training artifact unavailable")
    return FileResponse(path, filename=name)
