"""Portable, read-only evidence for one saved finding."""

import json
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile

from fastapi import APIRouter, Response

from . import (
    algorithms,
    contrasts,
    lineage,
    package_report,
    probe_pair,
    probe_report,
    profit,
    profit_report,
    query_decisions,
    query_evidence,
    study,
)
from .spec import MIXED
from .storage import home

router = APIRouter(prefix="/api")


def _requirements(root, spec):
    if not spec:
        return ["Archived playback only. No executable design is available."]
    scenario = spec["scenario"]
    needs = []
    for field in ("dataset", "network"):
        if scenario[field] != "synthetic":
            needs.append(f"Registered {field} · {scenario[field]}")
    methods = set(spec["algorithms"])
    profile = spec["profile"]
    variants = spec.get("variants", [])
    if profile["mode"] == MIXED:
        methods = set(profile["platform_policies"].values())
        methods.update(v["value"] for v in variants if v["factor"].startswith("platform_policies."))
        for field, label, catalog in (
            ("local_matcher", "Local matcher", algorithms.matchers),
            ("cross_mechanism", "Cooperation mechanism", algorithms.mechanisms),
        ):
            components = {profile[field]} | {v["value"] for v in variants if v["factor"] == field}
            builtins = {item["id"] for item in catalog(root) if item["builtin"]}
            needs += [f"{label} · {name}" for name in sorted(components - builtins)]
    installed = {a["id"] for a in algorithms.catalog(root) if a["builtin"]}
    needs += [f"Local policy · {name}" for name in sorted(methods - installed)]
    models = set(spec.get("models", {}).values())
    models.update(v["value"] for v in variants if v["factor"] == "model")
    needs += [f"Registered model · {model}" for model in sorted(models)]
    return needs


def _selected_events(root, runs, parcel):
    """Keep the original order events and the ledger entries for its posting frames."""
    for run in runs:
        path = root / "runs" / run["id"] / "events.jsonl"
        if not path.is_file():
            continue
        entries, postings = [], set()
        with path.open(encoding="utf-8") as stream:
            for line, raw in enumerate(stream, 1):
                event = json.loads(raw)
                if event.get("parcel_id") == parcel:
                    if event["type"] in ("assignment", "item_economic_attribution") or (
                        event.get("event_type") == "dropoff_delivered"
                    ):
                        postings.add(event["frame"])
                elif event["type"] != "ledger_delta":
                    continue
                entries.append((line, event))
        for line, event in entries:
            if event["type"] != "ledger_delta" or event["frame"] in postings:
                yield {"run": run["id"], "line": line, "event": event}


def _write_json(archive, name, data):
    archive.writestr(name, json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False))


def _write_pair(root, archive, view):
    probe = view["probe"]
    pair = probe_pair.load_pair(root, probe["references"], probe["parcel_id"])
    archive.writestr("histories.html", probe_report.export_pair_html(pair, view))
    _write_json(
        archive,
        "histories.json",
        {
            **{k: pair[k] for k in ("rows", "scope", "agree", "same_inputs", "parcel_id")},
            "histories": [
                {
                    k: pair[side][k]
                    for k in (
                        "id",
                        "run_id",
                        "seed",
                        "batch",
                        "platform",
                        "verification",
                        "mechanism",
                        "allow_future",
                        "observation",
                    )
                }
                for side in ("first", "second")
            ],
        },
    )


def build_package(root, view):
    """Export the pinned attempts. An absent reference must never resolve to a later retry."""
    key = view["run_id"]
    exp = study.experiment_for(root, key, view["id"])
    available = {r["id"]: r for r in exp["runs"] if r["status"] == "succeeded"}
    selected = [
        available[rid]
        for rid in view["run_ids"]
        if rid in available and available[rid]["seed"] == view["seed"]
    ]
    if key not in available:
        raise ValueError("Select a completed reference run to export this finding.")
    spec = exp.get("spec") if not exp.get("preset") else None
    if spec:
        spec = {**spec, "question": view.get("question")}
    needs = _requirements(root, spec)
    options = study.investigation_scope(view)
    focus = options["focus"]
    data = profit.profit_data(
        root,
        key,
        view["id"],
        baselines=view["profit"].get("baselines"),
        filters=options.get("filters"),
        focus=focus,
    )
    window = data["filters"]
    kinds = query_evidence.KINDS if focus.get("parcel") else ("first", "window")
    common_end = None
    if exp.get("preset"):
        # Legacy city archives lack the event stream for a full ledger check.
        kinds = ()
    else:
        # Deadline variants share arrivals but can finish at different times.
        common_end = min(r["summary"]["analysis_end_s"] for r in selected)
        if window["start_s"] >= common_end:
            kinds = tuple(kind for kind in kinds if kind != "window")
    end = min(window["end_s"], common_end) if "window" in kinds else None
    costs = query_evidence.compare_queries(
        root,
        exp,
        selected,
        parcel=focus.get("parcel"),
        start_s=window["start_s"],
        end_s=end,
        platform=window["platform"],
        kinds=kinds,
    )
    costs["ledger_window"] = {k: window[k] for k in ("start_s", "end_s", "platform")}
    costs["common_end_s"] = common_end
    costs["query_window"] = {**costs["ledger_window"], "end_s": end} if end is not None else None
    notes = [f"Unavailable run · {rid}" for rid in view["missing_runs"]]
    if view.get("legacy_scope"):
        notes.append("Earlier finding. Only explicitly stored selections can be recovered.")
    notes += [f"Unavailable probe · {pid}" for pid in view.get("missing_probes", [])]
    if not kinds:
        notes.append("Archive playback. Use Compare reads in Simulation to inspect selected replay frames.")
    for group in data["groups"]:
        if group["baseline"] not in {m["algorithm"] for m in group["methods"]}:
            notes.append(f"Unavailable baseline · {group['baseline']}. Differences are omitted.")
    pid = focus.get("parcel")
    costs["parcel_id"] = pid
    buffer = BytesIO()
    with ZipFile(buffer, "w", compression=ZIP_DEFLATED) as archive:
        _write_json(archive, "finding.json", view)
        _write_json(archive, "runs.json", data["sources"])
        if spec:
            _write_json(archive, "experiment.json", spec)
        if spec and spec.get("variants"):
            conditions = contrasts.contrast_data(root, key, view["id"])
            archive.writestr("variants.csv", contrasts.export_csv(conditions))
        if view.get("probe") and not view.get("missing_probes"):
            _write_pair(root, archive, view)
        if pid:
            evidence = lineage.order_lineage(root, key, pid)
            # A portable reference identifies the source row without copying the input record.
            evidence.pop("raw", None)
            _write_json(archive, "source.json", evidence)
            if not evidence["available"]:
                notes.append(evidence["reason"])
            if exp.get("preset"):
                history, diagnostics, _ = query_decisions.measure(root, exp, selected, "chain", False, parcel=pid)
                _write_json(archive, "archive.json", history)
                data["archived"] = history
                notes.extend(diagnostics)
            else:
                with archive.open("events.jsonl", "w") as stream:
                    for item in _selected_events(root, selected, pid):
                        stream.write((json.dumps(item, ensure_ascii=False) + "\n").encode("utf8"))
        _write_json(archive, "queries.json", costs)
        archive.writestr("ledger.csv", profit_report.export_csv(data))
        archive.writestr("ledger.html", profit_report.export_html(data, None))
        archive.writestr(
            "index.html", package_report.render(view, data, costs, notes, needs, archive.namelist())
        )
    return buffer.getvalue()


@router.get("/views/{view_id}/package.zip")
def download(view_id: str):
    view = study.get_view(view_id)
    content = build_package(home(), view)
    return Response(
        content,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="maps-evidence-{view_id[:10]}.zip"'},
    )
