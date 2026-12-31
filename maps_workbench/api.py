"""Local MAPS workbench API. Simulation sessions run in their own processes."""

import asyncio
import os
import shutil
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from uuid import uuid4

from fastapi import FastAPI, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool
from starlette.middleware.gzip import GZipMiddleware

from . import (
    algorithms,
    analysis,
    assets,
    contrasts,
    history_api,
    hub,
    import_jobs,
    lineage,
    mapping_templates,
    packages,
    probes,
    profit,
    replay,
    runs,
    study,
    training,
    training_api,
    trajectory,
)
from .spec import ExperimentSpec, resolve
from .storage import home


@asynccontextmanager
async def lifespan(app: FastAPI):
    root = home()
    assets.initialize(root)
    mapping_templates.initialize(root)
    runs.initialize(root)
    scheduler = runs.Scheduler(root, concurrency=int(os.getenv("MAPS_WORKERS", "1")))
    scheduler.start()
    try:
        yield
    finally:
        scheduler.stop()


app = FastAPI(title="MAPS Logistics Lab", lifespan=lifespan)
app.include_router(hub.router)
app.include_router(mapping_templates.router)
app.include_router(lineage.router)
app.include_router(analysis.router)
app.include_router(contrasts.router)
app.include_router(study.router)
app.include_router(training_api.router)
app.add_exception_handler(training.TrainingError, training_api.invalid)
app.include_router(probes.router)
app.include_router(trajectory.router)
app.include_router(profit.router)
app.include_router(packages.router)
history_api.register(app, home)
app.add_middleware(GZipMiddleware, minimum_size=4096, compresslevel=2)


@app.exception_handler(ValueError)
async def invalid(_request, exc):
    return JSONResponse({"detail": str(exc)}, status_code=422)


@app.exception_handler(FileNotFoundError)
async def missing(_request, exc):
    return JSONResponse({"detail": str(exc)}, status_code=404)


@app.post("/api/stop")
def stop():
    if not hasattr(app.state, "server"):
        raise HTTPException(409, "Stop the development server from its terminal.")
    app.state.server.should_exit = True
    return {"stopping": True}


@app.get("/api/datasets")
def datasets() -> list[dict]:
    entries = assets.list_assets(home(), "datasets")
    for item in entries:
        if item.get("schema") == "mapped-parcel-v2" and item["available"] and "suggestion" not in item:
            from .allocation import suggest

            try:
                item["suggestion"] = suggest(item)
            except (ValueError, OSError) as exc:
                item["warnings"] = [*item.get("warnings", []), str(exc)]
    return entries


@app.get("/api/networks")
def networks() -> list[dict]:
    return assets.list_assets(home(), "networks")


@app.get("/api/networks/{key}")
def network_detail(key: str) -> dict:
    return assets.network_detail(home(), key)


@app.get("/api/datasets/{key}")
def dataset_detail(key: str) -> dict:
    return assets.dataset_detail(home(), key)


@app.get("/api/datasets/{key}/days")
def dataset_days(key: str) -> list[dict]:
    return dataset_detail(key).get("days", [])


@app.get("/api/datasets/{key}/profile")
def dataset_profile(key: str) -> dict:
    return assets.dataset_profile(home(), key)


@app.post("/api/scenarios/availability")
def scenario_availability(scenario: dict) -> dict:
    from .allocation import availability

    return availability(home(), scenario)


@app.post("/api/scenarios/suggest")
def suggest_scenario(options: dict) -> dict:
    from .allocation import suggest

    dataset = assets.get_asset(home(), "datasets", options.get("dataset"))
    return dataset.get("suggestion") or suggest(dataset)


@app.get("/api/datasets/{key}/availability")
def availability(key: str, start: str, end: str) -> dict:
    from .external import available_orders

    dataset = assets.get_asset(home(), "datasets", key)
    if dataset["builtin"]:
        raise ValueError("Choose an imported dataset for exact window counts.")
    return available_orders(dataset, start, end)


@app.post("/api/uploads")
def upload(files: list[UploadFile]) -> list[str]:
    folder = home() / "uploads" / uuid4().hex
    folder.mkdir(parents=True)
    paths = []
    for item in files:
        path = folder / Path(item.filename).name
        with path.open("xb") as target:
            shutil.copyfileobj(item.file, target)
        paths.append(str(path))
    return paths


@app.post("/api/imports/networks/inspect")
def inspect_network_file(options: dict) -> dict:
    from .roads import inspect_network

    return inspect_network(options)


@app.post("/api/imports/network-candidates")
def network_candidates(options: dict) -> dict:
    from .roads import network_candidates

    return network_candidates(home(), options)


@app.post("/api/imports/inspect")
def inspect_files(options: dict, background: bool = False):
    from .order_sources import inspect_orders

    if background:
        return JSONResponse(import_jobs.start(home(), inspect_orders, options), status_code=202)
    return inspect_orders(options)


@app.get("/api/imports/{key}/progress")
def import_progress(key: str):
    return import_jobs.status(key)


@app.delete("/api/imports/{key}/progress")
def cancel_import(key: str):
    return import_jobs.cancel(key)


@app.post("/api/imports/{kind}/preview")
def preview(kind: Literal["datasets", "networks"], options: dict, background: bool = False):
    try:
        if kind == "datasets" and (
            options.get("schema") == "mapped-parcel-v2"
            or "groups" in options
            or options.get("format", "auto") in ("auto", "xlsx", "xls", "txt", "tsv")
        ):
            from .daily_import import preview_daily

            if background:
                return JSONResponse(import_jobs.start(home(), preview_daily, home(), options), status_code=202)
            return preview_daily(home(), options)
        return assets.preview_asset(home(), kind, options)
    except (KeyError, TypeError, OSError) as exc:
        raise ValueError(f"Cannot import {kind}: {exc}") from exc


@app.post("/api/imports/{key}/confirm")
def confirm(key: str) -> dict:
    return assets.confirm(home(), key)


@app.delete("/api/imports/{key}")
def discard_preview(key: str) -> dict:
    return {"discarded": assets.discard_preview(home(), key)}


@app.get("/api/assets/{key}/quality.json")
def quality_report(key: str, kind: str | None = None):
    path = assets.quality_file(home(), key, kind)
    if not path.is_file():
        raise HTTPException(404, "Quality report unavailable")
    return FileResponse(path, filename=f"quality-{key}.json")


@app.delete("/api/assets/{key}")
def remove(key: str):
    used = any(
        key in (s.get("dataset"), s.get("network"), s.get("model"), s.get("plugin_id"))
        or key in s.get("plugin_ids", [])
        for exp in runs.list_experiments(home(), include_deleted=True)
        for r in exp["runs"]
        for s in (r["settings"],)
    )
    if training.referenced(home(), key):
        raise ValueError("This version is referenced by a training job.")
    used = used or any(m.get('plugin_id') == key for m in assets.list_assets(home(), 'models'))
    assets.remove(home(), key, used)
    return {"removed": key}


@app.post("/api/sample")
def sample() -> dict:
    folder = Path(__file__).with_name("sample")
    network = preview(
        "networks",
        {"name": "Riverside streets", "format": "graphml", "paths": [str(folder / "network.graphml")]},
    )
    confirm(network["id"])
    orders = preview(
        "datasets",
        {
            "name": "Riverside parcels",
            "format": "csv",
            "paths": [str(folder / "orders.csv")],
            "network": network["id"],
            "window_start": "09:00",
            "window_end": "09:05",
        },
    )
    return confirm(orders["id"])


@app.get("/api/algorithms")
def methods() -> list[dict]:
    return algorithms.catalog(home())


@app.post("/api/experiments/parse")
def parse_spec(spec: ExperimentSpec) -> ExperimentSpec:
    """Expand optional CLI fields before editing the design in the workbench."""
    scenario = spec.scenario
    if scenario.dataset != "synthetic":
        from .allocation import plan

        dataset = assets.get_asset(home(), "datasets", scenario.dataset)
        resolved = plan(dataset, scenario)
        scenario.sources = resolved["sources"]
        scenario.allocation = resolved["allocation"]
    return spec


@app.post("/api/experiments/validate")
def validate(spec: ExperimentSpec) -> list[dict]:
    return resolve(home(), spec)


@app.post("/api/experiments", status_code=201)
def submit(spec: ExperimentSpec) -> dict:
    return runs.submit(home(), spec.model_dump(), resolve(home(), spec))


@app.get("/api/experiments")
def experiments() -> list[dict]:
    return runs.list_experiments(home())


@app.get("/api/experiments/{key}")
def experiment(key: str) -> dict:
    return runs.get_experiment(home(), key)


@app.get("/api/presets")
def presets() -> list[dict]:
    return replay.presets()


@app.get("/api/scenario-presets")
def scenario_presets() -> list[dict]:
    return replay.scenario_presets()


@app.get("/api/presets/{city}/preview")
def city_preview(city: str) -> dict:
    return replay.city_preview(city)


@app.get("/api/runs")
def history() -> list[dict]:
    return [run for exp in experiments() for run in exp["runs"]]


@app.get("/api/runs/{key}")
def status(key: str) -> dict:
    return runs.get_run(home(), key)


@app.post("/api/runs/{key}/cancel")
def cancel(key: str) -> dict:
    return runs.cancel(home(), key)


@app.post("/api/runs/{key}/repeat")
def repeat(key: str) -> dict:
    return runs.repeat(home(), key)


@app.get("/api/runs/{key}/shared")
def shared(key: str) -> dict:
    return replay.shared(home(), key)


@app.get("/api/runs/{key}/timeline")
def timeline(key: str) -> list[dict]:
    return replay.timeline(home(), key)


@app.get("/api/runs/{key}/chunks/{index}")
def frames(key: str, index: int) -> list[dict]:
    return replay.chunk(home(), key, index)


@app.get("/api/runs/{key}/receipt")
def receipt(key: str, parcel: str, batch: int) -> dict:
    return replay.receipt(home(), key, parcel, batch)


@app.get("/api/runs/{key}/artifacts/{name}")
def artifact(key: str, name: str):
    status(key)
    path = home() / "runs" / key / name
    if (
        name
        not in ("snapshot.json", "events.jsonl", "metrics.csv", "summary.json", "progress.json", "run.log")
        or not path.is_file()
    ):
        raise HTTPException(404, "Artifact unavailable")
    return FileResponse(path, filename=name)


@app.websocket("/api/runs/{key}/live")
async def live(ws: WebSocket, key: str):
    await ws.accept()
    previous = None
    try:
        while True:
            run = await run_in_threadpool(status, key)
            state = {k: run[k] for k in ("id", "progress", "status", "message", "frames", "cancel_requested")}
            if state != previous:
                if run["frames"]:
                    latest = await run_in_threadpool(frames, key, (run["frames"] - 1) // 10)
                    if latest:
                        state["record"] = latest[-1]["record"]
                await ws.send_json(state)
                previous = {k: v for k, v in state.items() if k != "record"}
            if run["status"] not in ("queued", "running"):
                await ws.close()
                return
            await asyncio.sleep(0.45)
    except WebSocketDisconnect:
        return
    except ValueError:
        await ws.close(code=1008)


bundle = Path(__file__).with_name("static")
if bundle.is_dir():
    app.mount("/", StaticFiles(directory=bundle, html=True), name="workbench")
