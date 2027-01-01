"""Research questions, explicit replay references and method selection."""

import json
from pathlib import Path
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter
from pydantic import BaseModel, Field

from . import algorithms, probe_pair, replay, runs
from .spec import TARGET, ResearchQuestion
from .storage import database, home, timestamp
from .variants import SUPPLY_FACTORS, same_orders

router = APIRouter(prefix="/api")


def group_key(run):
    settings = run["settings"]
    mode = settings["mode"]
    mechanism = settings["cross_mechanism"]
    return (
        mode,
        settings["primary_platform"] if mode == TARGET else None,
        "pool-random-fixed" if mechanism == "pool-random" else mechanism,
    )


def future_orders(run):
    return run["settings"].get("future_orders", run["algorithm"] in algorithms.FUTURE_ORDER_METHODS)


def group_id(run, experiment):
    key = "|".join(field or "" for field in group_key(run))
    if experiment.get("view", {}).get("legacy_scope"):
        return key
    return key + ("|future" if future_orders(run) else "")


def baselines(experiment, selected, requested=None):
    """Keep a cited baseline even while its last attempt is in the recycle bin."""
    saved = experiment.get("view", {}).get("profit", {}).get("baselines", {})
    groups = {}
    for run in selected:
        groups.setdefault(group_id(run, experiment), []).append(run["algorithm"])
    result = {}
    for key, methods in groups.items():
        choice = (requested or {}).get(key)
        result[key] = choice if choice in methods else saved.get(key, methods[0])
    return result


def method_id(run):
    return run.get("settings", {}).get("variant_id", run["algorithm"])


def method_order(experiment, fallback):
    spec = experiment.get("spec", {})
    if spec.get("variants"):
        return ["baseline", *(v["id"] for v in spec["variants"])]
    return spec.get("algorithms", fallback)


def select_runs(experiment, seed, pins=None):
    """Keep method order, favouring a successful attempt over a newer failure."""
    chosen = {}
    pins = pins or {}
    for run in experiment["runs"]:
        if run["seed"] != seed:
            continue
        method = method_id(run)
        if method in pins and run["id"] != pins[method]:
            continue
        if (
            run["status"] == "succeeded"
            or chosen.get(method, {}).get("status") != "succeeded"
        ):
            chosen[method] = run
    if pins.keys() - chosen.keys():
        raise ValueError(
            "The selected attempt is unavailable for this method and seed."
        )
    order = method_order(experiment, chosen)
    return [chosen[m] for m in order if m in chosen]


def input_differences(root, runs, records=None):
    """Check the observed starting conditions of one seed, including old replays."""
    if len(runs) < 2:
        return []
    differences = []
    settings = [r["settings"] for r in runs]
    for key in (
        "seed",
        "dataset",
        "dataset_version",
        "network",
        "network_version",
        "window_start",
        "window_end",
        "step_size_s",
        "deadline_s",
        "service_radius_km",
        "sharing_rate",
        "vehicle_capacity",
        "speed_kmh",
        "partition_seed",
        "allocation",
        "sources",
        "split",
    ):
        controls = [s.get(key) for s in settings if s.get("factor") != key]
        if any(value != controls[0] for value in controls[1:]):
            differences.append(f"Different {key.replace('_', ' ')}")
    if records is None:
        from .frame_index import read_run

        records = [read_run(root, run, initial_only=True) for run in runs]
    shifts = [s["after"] - s["before"] if s.get("factor") == "deadline_s" else 0 for s in settings]
    if not all(r.catalog for r in records):
        differences.append("Order catalog unavailable")
    elif any(not same_orders(records[0].catalog, r.catalog, offset - shifts[0])
             for r, offset in zip(records[1:], shifts[1:])):
        differences.append("Different sampled orders")
    fleets = [r.initial for r, s in zip(records, settings) if s.get("factor") not in SUPPLY_FACTORS]
    if not all(r.initial for r in records):
        differences.append("Initial fleet unavailable")
    elif any(fleet != fleets[0] for fleet in fleets[1:]):
        differences.append("Different initial fleets")
    return differences


def _preset(key):
    exp = next((p for p in replay.presets() if p["id"] == key), None)
    if not exp:
        raise ValueError("Unknown preset")
    for run in exp["runs"]:
        _, source = replay._source(run["id"])
        for field in ("dataset", "split", "primary_platform"):
            run["settings"][field] = source["meta"][field]
    return exp


def _experiment(root, key):
    return _preset(key) if key.startswith("preset:") else runs.get_experiment(root, key)


def investigation_scope(view):
    scope = view.get("scope", {})
    profit = view["profit"]
    filters = profit.get("filters", {})
    focus = {}
    if view["tab"] == "analysis":
        filters = profit.get("overview", {}).get(view["run_id"], {})
    elif view["tab"] in ("profit", "probe"):
        focus = profit.get("focus") or {}
    elif view["tab"] == "simulation":
        replay = view["replay"]
        selection = replay.get("selection") or {}
        if selection.get("kind") == "parcel":
            focus = {"batch": replay.get("physical_batch"), "parcel": selection["id"]}
    if "filters" in scope:
        filters = {k: v for k, v in filters.items() if k not in ("start_s", "end_s", "platform")}
        filters.update(scope["filters"])
    else:
        filters = dict(filters)
    if view["tab"] == "analysis":
        filters = {k: filters[k] for k in ("start_s", "end_s", "platform") if k in filters}
    for field in ("start_s", "end_s"):
        if filters.get(field) is not None:
            filters[field] = int(filters[field])
    return {**scope, "filters": filters, "focus": scope.get("focus", focus) or {},
            "roles": {"profit": "recipient", "assignment_rate": "origin"}}


def _read_view(root, db, row, exp):
    if not row or row["experiment_id"] != exp["id"]:
        raise ValueError("Saved evidence is unavailable for this experiment.")
    contents = json.loads(row["contents"])
    visible = {r["id"] for r in exp["runs"]}
    references = contents.get("probe", {}).get("references", [])
    return {
        "id": row["id"],
        "created_at": row["created_at"],
        "experiment_id": exp["id"],
        **contents,
        "legacy_scope": "scope" not in contents or contents.get("legacy_scope", False),
        "scope": investigation_scope(contents),
        "missing_runs": [key for key in contents["run_ids"] if key not in visible],
        "missing_probes": [ref["probe_id"] for ref in references if not probe_pair.probe_path(root, db, **ref)],
    }


def experiment_for(root: Path, run_id: str, view: str | None = None):
    key = (
        run_id.rsplit(":", 1)[0]
        if run_id.startswith("preset:")
        else runs.get_run(root, run_id)["experiment_id"]
    )
    exp = _experiment(root, key)
    exp["question"] = exp.get("spec", {}).get("question")
    if view:
        with database(root) as db:
            saved = _read_view(
                root, db,
                db.execute(
                    "SELECT * FROM research_views WHERE id=?", (view,)
                ).fetchone(),
                exp,
            )
        exp["runs"] = [r for r in exp["runs"] if r["id"] in saved["run_ids"]]
        exp.update(
            question=saved["question"], missing_runs=saved["missing_runs"], view=saved
        )
    if not any(r["id"] == run_id for r in exp["runs"]):
        raise ValueError("This run is unavailable in the selected evidence.")
    return exp


@router.put("/experiments/{key}/question")
def edit_question(key: str, question: ResearchQuestion):
    root = home()
    with database(root) as db:
        updated = db.execute(
            """UPDATE experiments SET spec=json_set(spec,'$.question',json(?))
            WHERE id=? AND id IN (SELECT experiment_id FROM visible_runs)""",
            (question.model_dump_json(), key),
        )
        if not updated.rowcount:
            raise ValueError("Experiment not found")
    return runs.get_experiment(root, key)


class ProbeReference(BaseModel):
    run_id: str
    probe_id: str


class ProbeSelection(BaseModel):
    references: tuple[ProbeReference, ProbeReference]
    parcel_id: str


class ViewRequest(BaseModel):
    title: str = Field(min_length=1)
    notes: str = ""
    run_id: str
    tab: Literal["simulation", "analysis", "compare", "profit", "contrasts", "probe"] = "simulation"
    probe: ProbeSelection | None = None
    replay: dict = {}
    map_state: dict = {}
    profit: dict = {}
    scope: dict = {}
    pins: dict[str, str] = {}
    view: str | None = None


@router.post("/experiments/{key}/views", status_code=201)
def save_view(key: str, body: ViewRequest):
    root = home()
    exp = experiment_for(root, body.run_id, body.view)
    if exp["id"] != key:
        raise ValueError("Run and experiment do not match")
    current = next(r for r in exp["runs"] if r["id"] == body.run_id)
    cited = body.profit.get("selection") if body.tab == "profit" else None
    if cited and not body.view and not exp.get("spec", {}).get("variants"):
        if body.run_id not in cited or set(cited) - {r["id"] for r in exp["runs"]}:
            raise ValueError("Some report runs are no longer available.")
        exp["runs"] = [r for r in exp["runs"] if r["id"] in cited]
    pins = {**body.scope.get("pins", {}), **body.pins, method_id(current): current["id"]}
    contents = body.model_dump(exclude={"view", "pins", "probe"})
    if exp.get("view", {}).get("legacy_scope"):
        contents["legacy_scope"] = True
    if body.tab == "probe" and (not body.probe or body.probe.references[0].run_id != body.run_id):
        raise ValueError("Select two probes with the displayed run as the first reference.")
    if body.probe:
        probe = body.probe.model_dump(mode="json")
        pair = probe_pair.load_pair(root, **probe)
        first = pair["first"]
        if first["experiment_id"] != key or first["seed"] != current["seed"]:
            raise ValueError("Select histories from the displayed experiment and seed.")
        for row in pair["rows"]:
            method = row["method"]
            name = method.get("variant_id") or method["algorithm"]
            if pins.setdefault(name, method["run_id"]) != method["run_id"]:
                raise ValueError("The selected attempt differs from the cited trial history.")
        probe.update(scope=pair["scope"], **{k: first[k] for k in (
            "batch", "platform", "decision_time_s", "mode", "allow_future",
        )})
        contents["probe"] = probe
    if body.tab == "probe":
        contents["replay"].update(
            follow=False, physical_batch=first["batch"], position=(first["batch"] - 1) * 5 + 1,
            platform=first["platform"], decision_time_s=first["decision_time_s"],
            selection={"kind": "parcel", "id": probe["parcel_id"]},
        )
        contents["profit"].update(
            seed=first["seed"], focus={"batch": first["batch"], "parcel": probe["parcel_id"]}, top=0, page=0,
        )
        contents["scope"]["focus"] = contents["profit"]["focus"]
    selected = [
        r
        for seed in dict.fromkeys(r["seed"] for r in exp["runs"])
        for r in select_runs(exp, seed, pins if seed == current["seed"] else None)
    ]
    scope = investigation_scope(contents)
    scope["pins"] = {method_id(r): r["id"] for r in selected if r["seed"] == current["seed"]}
    contents["scope"] = scope
    contents["profit"].update(
        filters=scope["filters"], focus=scope["focus"], selection=[r["id"] for r in selected],
        baselines=baselines(exp, selected, body.profit.get("baselines")),
    )
    contents.update({
        "question": exp["question"],
        "seed": current["seed"],
        "run_ids": [r["id"] for r in selected],
        "attempts": [
            {
                "id": r["id"],
                "method": r["settings"].get("variant_name", r["algorithm"]),
                "seed": r["seed"],
                "status": r["status"],
                "frames": r["frames"],
            }
            for r in selected
        ],
    })
    key_id = uuid4().hex
    with database(root) as db:
        db.execute(
            "INSERT INTO research_views VALUES (?,?,?,?)",
            (key_id, key, timestamp(), json.dumps(contents)),
        )
    return get_view(key_id)


@router.get("/views/{view_id}")
def get_view(view_id: str):
    root = home()
    with database(root) as db:
        row = db.execute(
            "SELECT * FROM research_views WHERE id=?", (view_id,)
        ).fetchone()
        if not row:
            raise ValueError("Saved evidence not found")
        return _read_view(root, db, row, _experiment(root, row["experiment_id"]))


@router.get("/experiments/{key}/views")
def views(key: str):
    root = home()
    exp = _experiment(root, key)
    with database(root) as db:
        return [
            _read_view(root, db, row, exp)
            for row in db.execute(
                "SELECT * FROM research_views WHERE experiment_id=? ORDER BY rowid DESC",
                (key,),
            )
        ]
