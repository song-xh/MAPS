"""Rename experiments and manage the local recycle bin."""

from collections.abc import Callable
from pathlib import Path
from typing import Literal

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from . import runs


class Rename(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    name: str = Field(min_length=1)


class Batch(BaseModel):
    ids: list[str] = Field(min_length=1)


def register(app: FastAPI, root: Callable[[], Path]):
    @app.exception_handler(runs.HistoryConflict)
    async def conflict(_request, exc):
        return JSONResponse({"detail": str(exc)}, status_code=409)

    @app.patch("/api/experiments/{key}")
    def rename(key: str, change: Rename):
        return runs.rename_experiment(root(), key, change.name)

    @app.delete("/api/experiments/{key}")
    def trash_experiment(key: str):
        return runs.trash_experiments(root(), [key])

    @app.post("/api/experiments/trash")
    def trash_experiments(batch: Batch):
        return runs.trash_experiments(root(), batch.ids)

    @app.delete("/api/runs/{key}")
    def trash_run(key: str, include_experiment: bool = False):
        return runs.trash_run(root(), key, include_experiment)

    @app.get("/api/trash")
    def trash():
        return runs.list_trash(root())

    @app.post("/api/{kind}/{key}/restore")
    def restore(kind: Literal["experiments", "runs"], key: str):
        return runs.restore(root(), kind, key)

    @app.delete("/api/{kind}/{key}/purge")
    def purge(kind: Literal["experiments", "runs"], key: str, confirm: bool = False):
        return runs.purge(root(), kind, key, confirm)
