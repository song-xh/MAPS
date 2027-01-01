"""Probe designs select recorded attempts, but never enter the experiment run queue."""

import json
from pathlib import Path
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Request
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from . import algorithms, probe_branches, probe_pair, study, trajectory
from .probe import probe
from .spec import MIXED, TARGET
from .storage import database, home, timestamp

router = APIRouter(prefix="/api/runs/{key}/probes")


class Boundary(BaseModel):
    model_config = ConfigDict(extra="forbid")
    batch: int = Field(ge=1)
    platform: str
    allow_future: bool = False


class Trial(Boundary):
    mode: Literal["pool", "batch", "mechanism"]
    parcel_id: str | None = None
    mechanism: str | None = None
    extra_methods: list[str] = []


class Branch(Boundary):
    mode: Literal["policy", "mechanism", "courier"]
    end_batch: int = Field(ge=1)
    parcel_id: str | None = None
    replacement: str = Field(min_length=1)


_HISTORY = {
    "rl-capa": "Rebuild the threshold and consecutive checks from the reference observations.",
    "impgta": "Seeded demand samples from the reference workload, including future arrivals.",
    "ramcom": "Seeded threshold from the full fare range, including future arrivals.",
    "ppo": "Frozen checkpoint. The actor uses the current observation and legal actions.",
    "mixed": "Replay the recorded platform policies and shared matcher together.",
}


def _method(name, versions, run=None, *, proposed=False):
    settings = run["settings"] if run else {}
    reason = None
    if run and run.get("preset"):
        reason = "This archive has no executable run snapshot. Start a new experiment to use Probe."
    elif not run and not proposed:
        reason = "No visible attempt for this method and seed."
    elif settings.get("plugin_ids") or settings.get("plugins"):
        reason = "The plugin has no contract for restoring its private history."
    elif run and run["status"] != "succeeded":
        reason = "This attempt has no completed trajectory."
    elif run and name != "mixed" and settings.get("algorithm_version") != versions.get(name):
        reason = "The recorded implementation version is unavailable."
    elif settings.get("model") and not Path(settings["model_path"]).is_file():
        reason = "The frozen checkpoint is missing."
    return {
        "algorithm": name, "run_id": run["id"] if run else None,
        "variant_id": settings.get("variant_id"), "variant_name": settings.get("variant_name"),
        "version": settings.get("algorithm_version", versions[name] if proposed else None),
        "supported": not reason, "reason": reason,
        "history": _HISTORY.get(name, "Current observation and fixed scenario inputs."),
        "future_orders": bool(settings.get("future_orders") or name in algorithms.FUTURE_ORDER_METHODS),
        "model": settings.get("model"), "model_version": settings.get("model_version"),
        "parameters": settings.get("params", {}),
    }


def _design(root, key, view, pins):
    exp = study.experiment_for(root, key, view)
    run = next(r for r in exp["runs"] if r["id"] == key)
    settings, method = run["settings"], run["algorithm"]
    selected = TypeAdapter(dict[str, str]).validate_json(pins) if pins else {}
    selected[study.method_id(run)] = key
    chosen = {study.method_id(r): r for r in study.select_runs(exp, run["seed"], selected)}
    names = exp.get("spec", {}).get("algorithms", list(chosen))
    builtins = [item for item in algorithms.catalog(root) if item["builtin"]]
    versions = {item["id"]: item["version"] for item in builtins}
    mode = settings["mode"]
    if settings.get("variant_id"):
        # A fleet or mechanism intervention is a different history, not a candidate pool policy.
        methods = [_method(method, versions, run)]
        if mode != MIXED:
            def changes_policy(factor):
                return factor in {"local_matcher", "model"} or factor.startswith("params.")

            for candidate in chosen.values():
                factor = candidate["settings"]["factor"]
                include_base = factor == "baseline" and changes_policy(settings["factor"])
                if candidate["id"] != key and (include_base or changes_policy(factor)):
                    methods.append(_method(method, versions, candidate))
    else:
        methods = [_method(name, versions, chosen.get(name)) for name in dict.fromkeys([method, *names])]
    platforms = ([settings["primary_platform"]] if mode == TARGET else
                 [f"P{i + 1}" for i in range(settings["platforms"])])
    mechanism = settings["cross_mechanism"]
    alternatives = [
        item["id"] for item in algorithms.mechanisms(root)
        if item["builtin"] and item["id"] != ("pool-random" if mechanism == "pool-random-fixed" else mechanism)
    ]
    extras = [
        _method(item["id"], versions, proposed=True) for item in builtins
        if item["id"] not in names and mode in item["modes"] and not item["needs_model"]
    ]
    reason = methods[0]["reason"]
    if not reason and not (root / "runs" / key / "snapshot.json").is_file():
        reason = "The reference snapshot is missing."
    return exp, run, {
        "run_id": key, "algorithm": method, "seed": run["seed"], "platforms": platforms,
        "frames": run["frames"], "reason": reason, "methods": methods, "extras": extras,
        "mechanism": mechanism, "mechanisms": alternatives, "profile": mode,
        "platform_policies": settings.get("platform_policies", {}) if mode == MIXED else {},
    }


def saved_probes(root, exp):
    visible = {r["id"] for r in exp["runs"]}
    with database(root) as db:
        return [
            json.loads(row["metadata"])
            for row in db.execute("""SELECT p.run_id,p.metadata FROM probes p JOIN visible_runs r
                                     ON r.id=p.run_id WHERE r.experiment_id=? ORDER BY p.rowid DESC""", (exp["id"],))
            if row["run_id"] in visible
        ]


@router.get("")
def options(key: str, view: str | None = None, pins: str | None = None):
    root = home()
    exp, _, design = _design(root, key, view, pins)
    return {**design, "saved": saved_probes(root, exp)}


def _boundary(design, trial):
    if design["reason"]:
        raise ValueError(design["reason"])
    if trial.batch > design["frames"] or trial.platform not in design["platforms"]:
        raise ValueError("Select a recorded batch and a platform in the reference scope.")
    if design["methods"][0]["future_orders"] and not trial.allow_future:
        raise ValueError("The reference requires future orders. Allow that input or choose a different reference.")


def _selection(design, trial):
    _boundary(design, trial)
    methods = design["methods"]
    if trial.mode == "mechanism":
        if trial.extra_methods or trial.mechanism not in design["mechanisms"]:
            raise ValueError("Select exactly one different cooperation mechanism and keep all policies fixed.")
        return methods[:1]
    if trial.mechanism:
        raise ValueError("Choose mechanism mode to change the cooperation mechanism.")
    extras = {m["algorithm"]: m for m in design["extras"]}
    if len(set(trial.extra_methods)) != len(trial.extra_methods) or set(trial.extra_methods) - extras.keys():
        raise ValueError("Select distinct additional policies outside the recorded methods.")
    return methods + [extras[name] for name in trial.extra_methods]


def _attach_recordings(root, exp, result, trial):
    """Join recorded facts only after the isolated process has finished."""
    rows = result["results"]
    ids = {item["run_id"] for item in rows}
    selected = [run for run in exp["runs"] if run["id"] in ids and run["status"] == "succeeded"]
    second = result["decision_time_s"]
    actual = trajectory.Trajectory(root, selected, False, at=second, trace=False)
    methods = {method["id"]: record for method, record in zip(actual.methods, actual.records)}
    parcels = [p["parcel_id"] for p in result["observation"]["waiting"]]
    if trial.parcel_id and trial.parcel_id not in parcels:
        parcels.append(trial.parcel_id)
    for item in rows:
        item["recorded"] = None
        if trial.mode == "mechanism" and not item["reference"]:
            continue
        record = methods.get(item["run_id"])
        if not record or not record.frame:
            continue
        frame = record.frame
        states = {
            pid: frame["before"]["parcels"][pid]["status"]
            for pid in parcels if pid in record.catalog and pid not in actual.conflicts
        }
        item["recorded"] = {
            "batch": frame["batch"], "decision_time_s": second, "states": states,
            "mechanism": record.meta.get("mechanism"),
            "actions": {p: frame["decisions"][p] for p in states if p in frame["decisions"]},
        }


@router.post("", status_code=201)
def create(key: str, trial: Trial, view: str | None = None, pins: str | None = None):
    root = home()
    exp, run, design = _design(root, key, view, pins)
    methods = _selection(design, trial)
    result = probe("decision", root=str(root), key=key, trial=trial.model_dump(), methods=methods)
    _attach_recordings(root, exp, result, trial)
    source = {k: run["settings"].get(k) for k in (
        "dataset", "dataset_version", "dataset_name", "network", "network_version", "split",
        "window_start", "window_end", "partition_seed", "sources", "step_size_s",
        "local_matcher", "policy_versions", "sharing_rate", "factor", "before", "after", "reposition",
    )}
    probe_id = uuid4().hex
    metadata = {"id": probe_id, "created_at": timestamp(), "experiment_id": exp["id"], "run_id": key,
                "algorithm": run["algorithm"], "seed": run["seed"], "batch": trial.batch, "mode": trial.mode,
                "platform": trial.platform, "parcel_id": trial.parcel_id}
    if run["settings"].get("variant_id"):
        metadata.update(variant_id=run["settings"]["variant_id"], variant_name=run["settings"]["variant_name"])
    data = {**metadata, "kind": "probe", "experiment": exp["name"], "question": exp.get("question"),
            "view": view, "profile": design["profile"], "mechanism": design["mechanism"], "source": source,
            "allow_future": trial.allow_future, "platform_policies": design["platform_policies"], **result}
    directory = root / "probes" / key
    with database(root) as db:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT 1 FROM visible_runs WHERE id=?", (key,)).fetchone():
            raise ValueError("The reference run is no longer available.")
        directory.mkdir(parents=True, exist_ok=True)
        (directory / f"{probe_id}.json").write_text(json.dumps(data, allow_nan=False), encoding="utf-8")
        db.execute("INSERT INTO probes VALUES (?,?,?)", (probe_id, key, json.dumps(metadata)))
    return data


@router.get("/branches")
def branches(key: str):
    return probe_branches.list_branches(home(), key)


@router.post("/branches/couriers")
def couriers(key: str, trial: Boundary, view: str | None = None, pins: str | None = None):
    root = home()
    _, _, design = _design(root, key, view, pins)
    _boundary(design, trial)
    return probe("couriers", root=str(root), key=key, batch=trial.batch, platform=trial.platform)


@router.post("/branches", status_code=202)
def start_branch(key: str, trial: Branch, view: str | None = None, pins: str | None = None):
    root = home()
    _, run, design = _design(root, key, view, pins)
    _boundary(design, trial)
    if not trial.batch <= trial.end_batch <= design["frames"]:
        raise ValueError("Choose an end batch from the intervention through the last recorded batch.")
    data = trial.model_dump()
    if trial.mode == "policy":
        methods = design["methods"][1:] + design["extras"]
        method = next((m for m in methods if (m["run_id"] or m["algorithm"]) == trial.replacement), None)
        if not method or method["algorithm"] == design["platform_policies"].get(trial.platform):
            raise ValueError("Select a different local policy.")
        if not method["supported"]:
            raise ValueError(method["reason"])
        if method["future_orders"] and not trial.allow_future:
            raise ValueError("This policy requires access to future orders.")
        data["method"] = method
    elif trial.mode == "mechanism":
        if trial.replacement not in design["mechanisms"]:
            raise ValueError("Select exactly one different cooperation mechanism and keep all policies fixed.")
    elif not trial.parcel_id:
        raise ValueError("Choose a local assignment.")
    return probe_branches.start(root, run, data)


@router.get("/branches/{branch_id}")
def branch(key: str, branch_id: str):
    return probe_branches.load_branch(home(), key, branch_id)


@router.post("/branches/{branch_id}/cancel")
def cancel_branch(key: str, branch_id: str):
    return probe_branches.cancel(home(), key, branch_id)


@router.get("/{probe_id}/histories")
def histories(key: str, probe_id: str, parcel: str, peer: str | None = None, view: str | None = None):
    root = home()
    exp = study.experiment_for(root, key, view)
    saved = exp.get("view", {}).get("probe")
    if (peer is None and saved and saved["parcel_id"] == parcel
            and saved["references"][0] == {"run_id": key, "probe_id": probe_id}):
        peer = saved["references"][1]["probe_id"]
    settings = {r["id"]: r["settings"] for r in exp["runs"]}
    first = probe_pair.load_probe(root, key, probe_id)
    methods = {m["run_id"] for m in first["results"] if m["supported"] and m["outcome"] and not m["reference"]}
    choices = []
    chosen = None
    for item in sorted(saved_probes(root, exp), key=lambda p: p["parcel_id"] != parcel):
        if (item["run_id"] not in methods or item["mode"] != "batch" or item["batch"] != first["batch"]
                or item["platform"] != first["platform"]):
            continue
        try:
            second = probe_pair.load_probe(root, item["run_id"], item["id"])
        except FileNotFoundError:
            if item["id"] == peer:
                raise
            continue
        pair = probe_pair.compare(first, second, parcel, settings)
        if pair:
            choices.append(item)
            if not chosen and (not peer or item["id"] == peer):
                del pair["first"]
                chosen = pair
    if peer and not chosen:
        raise ValueError("The selected second probe is unavailable or incompatible with this parcel.")
    return {"choices": choices, "pair": chosen}


@router.get("/{probe_id}/pair.html")
def report_pair(key: str, probe_id: str, peer_run: str, peer: str, parcel: str, view: str | None = None):
    from .probe_report import export_pair_html

    references = [{"run_id": key, "probe_id": probe_id}, {"run_id": peer_run, "probe_id": peer}]
    pair = probe_pair.load_pair(home(), references, parcel)
    saved = study.get_view(view) if view else None
    if saved and (saved.get("probe", {}).get("references") != references or saved["probe"]["parcel_id"] != parcel):
        saved = None
    name = f"maps-histories-{probe_id}-{peer}.html"
    return Response(export_pair_html(pair, saved), media_type="text/html",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/{probe_id}")
@router.get("/{probe_id}.{format}")
def read(request: Request, key: str, probe_id: str, format: Literal["csv", "html", "json", "view"] = "view"):
    data = probe_pair.load_probe(home(), key, probe_id)
    if format == "view":
        return data
    from .probe_report import export_csv, export_html

    if format == "html":
        mime, body = "text/html", export_html(data, str(request.base_url))
    elif format == "csv":
        mime, body = "text/csv", export_csv(data)
    else:
        mime, body = "application/json", json.dumps(data)
    name = f"maps-probe-{probe_id}.{format}"
    return Response(body, media_type=mime, headers={"Content-Disposition": f'attachment; filename="{name}"'})
