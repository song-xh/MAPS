"""Profit differences between selected methods in a single experiment."""

import json
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Request
from fastapi.responses import Response
from pydantic import BaseModel

from . import analysis, decision_finder, study, trajectory
from .profit_facts import ledger, scope
from .storage import home

router = APIRouter(prefix="/api")


class Filters(BaseModel):
    start_s: int | None = None
    end_s: int | None = None
    platform: str = ""
    parcel_type: str = ""
    region: str = ""
    status: str = ""
    divergent: bool = False


def _source(root: Path, run):
    snapshot = root / "runs" / run["id"] / "snapshot.json"
    environment = json.loads(snapshot.read_text(encoding="utf-8"))["environment"] if snapshot.exists() else {}
    keys = ("dataset", "dataset_name", "dataset_version", "network", "network_version", "split", "sources",
            "allocation", "partition_seed", "window_start", "window_end", "step_size_s", "mode",
            "primary_platform", "local_matcher", "future_orders", "cross_mechanism", "algorithm_version",
            "params", "model", "model_version", "policy_versions", "platform_policies",
            "variant_id", "variant_name", "factor", "before", "after", "reposition")
    return dict(id=run["id"], algorithm=run["algorithm"], seed=run["seed"], status=run["status"],
                code_revision=environment.get("code_revision"), dirty=environment.get("dirty"),
                **{k: run["settings"].get(k) for k in keys})


def _differences(result, reference):
    def delta(value, base):
        return value - base if value is not None and base is not None else None

    result["gap"] = delta(result["profit"], reference.get("profit"))
    for key in ("residual", "unattributed"):
        result[key + "_gap"] = delta(result[key], reference.get(key))
    rows = {r["platform"]: r for r in reference.get("platforms", [])}
    for row in result["platforms"]:
        row["gap"] = delta(row["profit"], rows.get(row["platform"], {}).get("profit"))
    timeline = {p["time_s"]: p for p in reference.get("timeline", [])}
    for point in result["timeline"]:
        base = timeline.get(point["time_s"], {})
        point["gap"] = delta(point["profit"], base.get("profit"))
        point["batch_gap"] = delta(point["delta"], base.get("delta"))
    for pid, row in result["orders"].items():
        row["gap"] = delta(row["profit"], reference.get("orders", {}).get(pid, {}).get("profit"))


def _cohort(facts, filters, divergences):
    catalog = {}
    for fact in facts.values():
        for pid, parcel in fact["catalog"].items():
            current = {"parcel_id": pid, "origin": parcel["origin"], "label": parcel["label"],
                       "parcel_type": parcel.get("parcel_type", "pickup"), "region": parcel.get("region"),
                       **{k: parcel.get(k) for k in ("arrival_s", "road_node_id", "fare", "capacity_units", "deadline_s")}}
            prior = catalog.setdefault(pid, current)
            if any(prior[k] != value for k, value in current.items() if k != "label"):
                prior["identity_conflict"] = True
    options = {k: sorted({p[k] for p in catalog.values() if p[k]}) for k in ("region", "parcel_type")}
    options["platform"] = list(dict.fromkeys(p for f in facts.values() for p in f["platforms"]))
    options["status"] = sorted({o["status"] for f in facts.values() for o in f["orders"].values()})
    selected = {}
    for pid, parcel in catalog.items():
        parcel.setdefault("identity_conflict", False)
        if filters["divergent"] and pid not in divergences:
            continue
        if any(filters[k] and filters[k] != parcel[k] for k in ("region", "parcel_type")):
            continue
        if filters["status"] and not any(f["orders"].get(pid, {}).get("status") == filters["status"]
                                         for f in facts.values()):
            continue
        selected[pid] = parcel
    return options, selected, len(catalog)


def profit_data(root, key, view=None, pins=None, baselines=None, filters=None, focus=None, selection=None, lens=None):
    experiment = study.experiment_for(root, key, view)
    saved = experiment.get("view", {}).get("scope", {})
    if filters is None:
        filters = saved.get("filters")
    if focus is None:
        focus = saved.get("focus")
    if lens is None:
        lens = experiment.get("view", {}).get("profit", {}).get("lens")
    if selection and not view:
        if key not in selection or set(selection) - {r["id"] for r in experiment["runs"]}:
            raise ValueError("A cited run is unavailable. Check the recycle bin before reopening this report.")
        experiment["runs"] = [r for r in experiment["runs"] if r["id"] in selection]
    current = next(r for r in experiment["runs"] if r["id"] == key)
    seed = current["seed"]
    selected, references = analysis.run_samples(experiment, current, pins)
    groups = analysis.comparison(experiment, root, baselines, selected)
    runs = [r for r in selected if r["seed"] == seed]
    trajectories = [r for r in references if r["seed"] == seed]
    succeeded = [r for r in runs if r["status"] == "succeeded"]
    if not succeeded:
        raise ValueError("This seed has no completed runs to analyse.")
    facts = {r["algorithm"]: ledger(root, r) for r in succeeded}
    sample = next(iter(facts.values()))
    first, limit, step = (sample[k] for k in ("first_s", "limit_s", "step_s"))
    filters = Filters.model_validate(filters or {}).model_dump()
    if filters["start_s"] is None:
        filters["start_s"] = first
    if filters["end_s"] is None:
        filters["end_s"] = limit
    start, end = filters["start_s"], filters["end_s"]
    if not first <= start < end <= limit or (start-first) % step or (end != limit and (end-first) % step):
        raise ValueError("Choose a nonempty interval of decision frames inside the evaluation window.")
    divergences = set()
    if filters["divergent"]:
        divergences = {pid for row in trajectory.navigator(root, trajectories)["timeline"] for pid in row["divergences"]}
    options, parcels, size = _cohort(facts, filters, divergences)
    decisions = []
    if focus and focus.get("batch") and focus.get("parcel") in parcels:
        second = first + (focus["batch"] - 1) * step
        decisions = trajectory.pool_evidence(root, experiment, trajectories, second, focus["parcel"])
    if filters["platform"] and filters["platform"] not in options["platform"]:
        raise ValueError("This platform is outside the evaluation scope.")
    restricted = any(filters[k] for k in ("region", "parcel_type", "status", "divergent"))
    for group in groups:
        reference = {}
        for method in group["methods"]:
            algorithm = method["algorithm"]
            if algorithm not in facts:
                continue
            result = scope(facts[algorithm], parcels, filters, restricted)
            result["run_id"] = next(r["id"] for r in succeeded if r["algorithm"] == algorithm)
            method["scope"] = result
            if group["baseline"] == algorithm and seed in group["seeds"]:
                reference = result
        for method in group["methods"]:
            if "scope" in method:
                _differences(method["scope"], reference if method["algorithm"] != group["baseline"] else {})
    spec = experiment.get("spec", {})
    return {"experiment": experiment["name"], "experiment_id": experiment["id"], "run_id": key,
                "seed": seed, "seeds": spec.get("seeds") or sorted({r["seed"] for r in selected}),
                "view": view, "question": experiment.get("question"), "notes": experiment.get("view", {}).get("notes"),
                "missing_runs": experiment.get("missing_runs", []), "focus": focus or {}, "decisions": decisions,
                "lens": lens,
                "missing_methods": [a for a in spec.get("algorithms", []) if a not in {r["algorithm"] for r in runs}],
                "registry": analysis.metric_registry(current["settings"]["mode"]), "groups": groups,
                "options": options, "filters": filters, "restricted": restricted, "parcels": parcels, "sample_size": size,
                "sources": [_source(root, r) for r in references],
                "variant_name": current["settings"].get("variant_name"),
                "window": {"first_s": first, "limit_s": limit, "step_s": step}}


@router.get("/runs/{key}/profit")
@router.get("/runs/{key}/profit.{format}")
def profit(request: Request, key: str, format: Literal["csv", "html", "json", "view"] = "view",
           view: str | None = None, pins: str = "{}", baselines: str = "{}",
           filters: str | None = None, focus: str | None = None, selection: str = "[]", lens: str | None = None):
    data = profit_data(home(), key, view, json.loads(pins), json.loads(baselines),
                       json.loads(filters) if filters else None, json.loads(focus) if focus else None,
                       json.loads(selection), json.loads(lens) if lens else None)
    if format in ("json", "view"):
        data["patterns"] = decision_finder.patterns(data)
    if format == "view":
        return data
    from .profit_report import export_csv, export_html

    mime, content = {
        "csv": ("text/csv", export_csv), "json": ("application/json", json.dumps),
        "html": ("text/html", lambda d: export_html(d, str(request.base_url))),
    }[format]
    name = f"maps-profit-{key.replace(':', '-')}.{format}"
    return Response(content(data), media_type=mime, headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/runs/{key}/verified-agreements")
def verified_agreements(key: str, view: str | None = None, pins: str = "{}"):
    root = home()
    experiment = study.experiment_for(root, key, view)
    current = next(r for r in experiment["runs"] if r["id"] == key)
    _, selected = analysis.run_samples(experiment, current, json.loads(pins))
    return decision_finder.agreements(root, experiment, [r for r in selected if r["seed"] == current["seed"]])
