"""Single-run metrics and matched-seed comparisons within a saved experiment."""

import csv
import json
from html import escape
from io import StringIO
from math import sqrt
from pathlib import Path
from statistics import fmean, stdev
from typing import Literal

from fastapi import APIRouter
from fastapi.responses import Response

from . import replay, runs
from .analysis_facts import run_view
from .spec import TARGET
from .storage import home

router = APIRouter(prefix="/api")

COMPARE = ("profit", "assignment_rate", "bpt_s")


def metric_registry(mode):
    target = mode == TARGET
    timing = ("Target policy, local matching and auction time" if target else
              "Mean session-reported processing time across active platforms")
    denominator = "sampled target pickups" if target else "sampled pickups of the selected origins"
    registry = {
        "profit": ("Operating profit (OP)", "currency",
                   "Sum of local, origin, serving and drop-off ledger gains. Penalties excluded."),
        "assignment_rate": ("Assignment rate (AR)", "fraction",
                            f"Pickup assignments in the window / {denominator} across the full run. Zero for an empty sample."),
        "bpt_s": ("Batch processing time (BPT)", "s",
                  f"{timing}, averaged over nonempty frames. Full profile even when one platform is selected."),
        "minute_profit": ("Profit per minute", "currency", "Sum of ledger increments by decision minute."),
        "distance_km": ("Distance travelled", "km", "Sum of actual movement by the selected fleets."),
        "cost": ("Committed travel cost", "currency", "Frozen insertion cost of assignments served by each fleet."),
        "mean_wait_s": ("Mean wait", "s", "Mean time from arrival to assignment for pickups matched in the window."),
        "total": ("Sampled pickups", "parcels", "Valid pickups in the run catalog for the selected origins, including future arrivals."),
        "assigned": ("Assigned", "parcels", "Local plus cross-platform pickup commitments."),
        "local_count": ("Local assignments", "parcels", "Committed pickups served by their origin platform."),
        "cross_count": ("Cross-platform assignments", "parcels", "Committed pickups served by a different platform."),
        "collected": ("Collected", "parcels", "Pickups physically collected in the selected frames."),
        "unloaded": ("Unloaded", "parcels", "Collected pickups unloaded at a station."),
        "expired": ("Expired", "parcels", "Pickups entering the expired state."),
        "delivered": ("Delivered", "parcels", "Drop-offs delivered to recipients."),
        "active_batches": ("Active frames", "frames", "Decision frames with at least one action in the profile."),
    }
    aggregates = {"assignment_rate": "ratio", "bpt_s": "mean", "mean_wait_s": "mean",
                  "minute_profit": "sum by decision minute"}
    scopes = {"bpt_s": "evaluation profile", "active_batches": "evaluation profile",
              "profit": "platform ledger", "minute_profit": "platform ledger",
              "distance_km": "serving fleet", "cost": "serving fleet"}
    return {
        key: {"name": name, "unit": unit, "formula": formula, "version": "target.v1" if target else "joint.v1",
              "aggregation": aggregates.get(key, "sum"), "scope": scopes.get(key, "origin platform"),
              "window": "full sample" if key == "total" else "selected decision frames"}
        for key, (name, unit, formula) in registry.items()
    }


def _statistics(values):
    n = len(values)
    mean = fmean(values) if n else None
    if n < 2:
        return {"n": n, "mean": mean, "sd": None, "lower": None, "upper": None}
    from scipy.stats import t

    sd = stdev(values)
    radius = float(t.ppf(0.975, n-1)) * sd / sqrt(n)
    return {"n": n, "mean": mean, "sd": sd, "lower": mean-radius, "upper": mean+radius}


def comparison(experiment):
    """The experiment fixes the scenario and seed plan. Separate the realized mechanisms."""
    groups = {}
    for run in experiment["runs"]:
        settings = run["settings"]
        mode = settings["mode"]
        owner = settings["primary_platform"] if mode == TARGET else None
        mechanism = settings["cross_mechanism"]
        if mechanism == "pool-random":
            mechanism = "pool-random-fixed"
        profile = (mode, owner, mechanism)
        methods = groups.setdefault(profile, {})
        method = methods.setdefault(run["algorithm"], {
            "algorithm": run["algorithm"], "version": settings.get("algorithm_version"),
            "matcher": settings.get("local_matcher", run["algorithm"]),
            "future_orders": settings.get("future_orders", run["algorithm"] == "impgta"), "samples": {},
        })
        seed = run["seed"]
        samples = method["samples"]
        if run["status"] == "succeeded":
            samples[seed] = dict(id=run["id"], seed=seed, status="succeeded",
                                 **{k: run["summary"][k] for k in COMPARE})
        elif seed not in samples or samples[seed]["status"] != "succeeded":
            samples[seed] = {"id": run["id"], "seed": seed, "status": run["status"]}

    result = []
    for (mode, owner, mechanism), methods in groups.items():
        common = set.intersection(*(
            {s for s, item in m["samples"].items() if item["status"] == "succeeded"}
            for m in methods.values()
        ))
        baseline = next(iter(methods))
        reference = methods[baseline]["samples"]
        for method in methods.values():
            samples = method["samples"]
            paired = common if method["algorithm"] != baseline else set()
            for seed, row in samples.items():
                row["delta"] = {
                    k: row[k] - reference[seed][k] if seed in paired else None for k in COMPARE
                }
            method["statistics"] = {
                k: {**_statistics([samples[s][k] for s in sorted(common)]),
                    "delta": fmean(samples[s]["delta"][k] for s in paired) if paired else None}
                for k in COMPARE
            }
            method["samples"] = list(samples.values())
        result.append({"mode": mode, "owner": owner, "mechanism": mechanism,
                       "baseline": baseline, "seeds": sorted(common), "methods": list(methods.values())})
    return result


def analysis_data(root: Path, key: str, **filters):
    if key.startswith("preset:"):
        experiment = next((p for p in replay.presets() if p["id"] == key.rsplit(":", 1)[0]), None)
        if not experiment:
            raise ValueError("Unknown preset")
        for item in experiment["runs"]:
            _, legacy = replay._source(item["id"])
            for field in ("dataset", "split", "primary_platform"):
                item["settings"][field] = legacy["meta"][field]
    else:
        experiment = runs.get_experiment(root, runs.get_run(root, key)["experiment_id"])
    run = next((r for r in experiment["runs"] if r["id"] == key), None)
    if not run or run["status"] != "succeeded":
        raise ValueError("Analysis requires a completed run")
    settings = run["settings"]
    mode = settings["mode"]
    fields = ("dataset_name", "dataset_version", "network", "network_name", "network_version",
              "window_start", "window_end", "timezone", "step_size_s", "platforms",
              "pickups_per_platform", "dropoffs_per_platform", "sample_counts",
              "vehicles_per_platform", "vehicle_capacity", "speed_kmh", "service_radius_km",
              "deadline_s", "sharing_rate", "platform_policies", "sources", "platform_sources",
              "order_crs", "import_seed", "derivation", "algorithm_version", "local_matcher", "params",
              "policy_versions", "model", "model_version", "model_schema_version")
    profile = {k: settings[k] for k in fields if k in settings and settings[k] not in ({}, None)}
    if mode == TARGET:
        profile["primary_platform"] = settings["primary_platform"]
    return dict(
        experiment=experiment["name"], experiment_id=experiment["id"],
        run={"id": key, "algorithm": run["algorithm"], "seed": run["seed"], "mode": mode,
                 "dataset": settings["dataset"], "split": settings["split"],
                 "mechanism": settings["cross_mechanism"], "preset": run.get("preset", False)},
        profile=profile, registry=metric_registry(mode), comparison=comparison(experiment),
        **run_view(root, run, **filters),
    )


def _records(data):
    """Tabular views shared by the CSV and the standalone report."""
    yield "Metrics", [data["metrics"]]
    yield "Platforms", data["platforms"]
    for group in data["comparison"]:
        prefix = group["mechanism"]
        summary, samples = [], []
        for method in group["methods"]:
            for metric, stats in method["statistics"].items():
                summary.append(dict(algorithm=method["algorithm"], matcher=method["matcher"],
                                    future_orders=method["future_orders"], baseline=group["baseline"],
                                    metric=metric, **stats))
            for sample in method["samples"]:
                samples.append({"algorithm": method["algorithm"], "baseline": group["baseline"],
                                "paired": sample["seed"] in group["seeds"],
                                **{k: sample.get(k) for k in ("id", "seed", "status", *COMPARE)},
                                **{f"delta_{k}": v for k, v in sample["delta"].items()}})
        yield f"{prefix} · full run statistics", summary
        yield f"{prefix} · full runs by seed", samples
    yield "Assignment flows", data["flow"]
    parcels = data["parcels"]
    yield "Parcel activity", [dict(arrivals=parcels["arrivals"], **parcels.get("activity", {}))]
    yield "Evaluation profile", [
        {"parameter": key, "value": json.dumps(v) if isinstance(v, dict) else v}
        for key, v in data["profile"].items()
    ]
    yield "Metric definitions", [dict(metric=k, **item) for k, item in data["registry"].items()]
    yield "Profit by minute", data["minutes"]
    yield "Decision frames", data["timeline"]
    grid = parcels["density"]
    if grid:
        yield "Arrival density", [{"longitude": grid["longitude"][x], "latitude": grid["latitude"][y], "arrivals": n}
                                  for x, y, n in grid["cells"]]


def _csv(data):
    buf = StringIO(newline="")
    meta = {**data["window"], **data["filters"],
            **{f"run_{k}": v for k, v in data["run"].items()}}
    tables = list(_records(data))
    fields = dict.fromkeys(k for _, rows in tables for row in rows for k in row)
    writer = csv.DictWriter(buf, fieldnames=["section", *dict.fromkeys([*meta, *fields])])
    writer.writeheader()
    for section, rows in tables:
        for row in rows:
            writer.writerow(dict(section=section, **{**meta, **row}))
    return buf.getvalue()


def _html(data):
    def cell(value):
        if value is None:
            return "—"
        return escape(str(round(value, 8) if isinstance(value, float) else value))

    title = cell(data["experiment"])
    info = {**data["run"], **data["window"], **data["filters"], **data["reconciliation"]}
    report = [f"""<!doctype html><html lang="en"><meta charset="utf-8"><title>{title}</title>
<style>body{{font:14px/1.55 system-ui;color:#142337;margin:4vw}}h1{{font-size:30px}}h2{{margin-top:30px}}
div{{overflow:auto}}table{{border-collapse:collapse;font-variant-numeric:tabular-nums}}
th,td{{border-bottom:1px solid #dce3ea;padding:7px 12px;text-align:left}}
th{{background:#eef4ff;color:#225ce5}}p{{max-width:90ch;color:#475569}}</style>
<body><h1>{title}</h1><p>"""]
    report.append(" · ".join(f"{cell(k.replace('_', ' '))} = {cell(v)}" for k, v in info.items()
                             if v is not None and v != "" and v != []))
    report.append("""</p><p>Frame times are seconds since midnight. The analysis window includes its start
and excludes its end. Region and parcel type apply to parcel activity and arrival density.
Per-seed comparisons cover complete runs grouped by mechanism. Statistics use shared successful
seeds, sample standard deviation and two-sided 95% Student t intervals. Deltas subtract the group
baseline on the same seeds. Assignment rates are fractions and batch times use seconds.
A dash indicates unavailable data or the baseline itself.</p>""")
    for section, rows in _records(data):
        if not rows:
            continue
        if section == "Metrics":
            rows = [
                {"metric": data["registry"][key]["name"], "value": value, "unit": data["registry"][key]["unit"]}
                for key, value in rows[0].items()
            ]
        report.append(f"<h2>{cell(section)}</h2><div><table><tr>")
        report.extend(f"<th>{cell(k.replace('_', ' ').capitalize())}</th>" for k in rows[0])
        report.append("</tr>")
        for row in rows:
            report.append("<tr>" + "".join(f"<td>{cell(row[k])}</td>" for k in rows[0]) + "</tr>")
        report.append("</table></div>")
    return "".join(report) + "</body></html>"


@router.get("/runs/{key}/analysis")
@router.get("/runs/{key}/analysis.{format}")
def analysis(key: str, format: Literal["csv", "html", "json", "view"] = "view",
             start_s: int | None = None, end_s: int | None = None,
             platform: str = "", region: str = "", parcel_type: str = ""):
    data = analysis_data(home(), key, start_s=start_s, end_s=end_s, platform=platform,
                         region=region, parcel_type=parcel_type)
    if format == "view":
        return data
    mime, render = {
        "csv": ("text/csv", _csv), "json": ("application/json", json.dumps), "html": ("text/html", _html)
    }[format]
    name = f"maps-{key.replace(':', '-')}.{format}"
    return Response(render(data), media_type=mime, headers={"Content-Disposition": f'attachment; filename="{name}"'})
