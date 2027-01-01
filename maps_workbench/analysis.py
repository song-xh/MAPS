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

from . import study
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


def selected_samples(experiment, seed=None, pins=None):
    seeds = experiment.get("spec", {}).get("seeds") or sorted({r["seed"] for r in experiment["runs"]})
    return [r for s in seeds for r in study.select_runs(experiment, s, pins if s == seed else None)]


def run_samples(experiment, run, pins=None):
    """Return samples for the selected condition and all attempts cited by its decision matrix."""
    key = study.method_id(run)
    selected = selected_samples(experiment, run["seed"], {**(pins or {}), key: run["id"]})
    if run["settings"].get("variant_id"):
        return [r for r in selected if study.method_id(r) == key], selected
    return selected, selected


def comparison(experiment, root=None, baselines=None, selected=None):
    """Pair the selected runs once per seed, before estimating any difference."""
    groups, by_id = {}, {}
    if experiment.get("spec", {}).get("variants") and selected is None:
        return []
    if selected is None:
        selected = selected_samples(experiment)
    references = study.baselines(experiment, selected, baselines)
    for run in selected:
        settings = run["settings"]
        by_id[run["id"]] = run
        group = (study.group_id(run, experiment), *study.group_key(run))
        methods = groups.setdefault(group, {})
        method = methods.setdefault(run["algorithm"], {
            "algorithm": run["algorithm"], "version": settings.get("algorithm_version"),
            "matcher": settings.get("local_matcher", run["algorithm"]),
            "future_orders": study.future_orders(run), "samples": {},
        })
        seed = run["seed"]
        samples = method["samples"]
        if run["status"] == "succeeded":
            samples[seed] = dict(id=run["id"], seed=seed, status="succeeded",
                                 **{k: run["summary"][k] for k in COMPARE})
        else:
            samples[seed] = {"id": run["id"], "seed": seed, "status": run["status"]}

    result = []
    for (key, mode, owner, mechanism), methods in groups.items():
        access = {m["future_orders"] for m in methods.values()}
        common = set.intersection(*(
            {s for s, item in m["samples"].items() if item["status"] == "succeeded"}
            for m in methods.values()
        ))
        excluded = [
            {"seed": seed, "reasons": [
                f"{name} · {m['samples'].get(seed, {}).get('status', 'missing')}"
                for name, m in methods.items() if m["samples"].get(seed, {}).get("status") != "succeeded"
            ]}
            for seed in sorted({r["seed"] for r in selected} - common)
        ]
        if root is not None and len(methods) > 1:
            for seed in sorted(common):
                rows = [by_id[m["samples"][seed]["id"]] for m in methods.values()]
                reasons = study.input_differences(root, rows)
                if reasons:
                    common.remove(seed)
                    excluded.append({"seed": seed, "reasons": reasons})
        baseline = references[key]
        reference = methods.get(baseline, {}).get("samples")
        if reference is None:
            common.clear()
        for method in methods.values():
            samples = method["samples"]
            paired = common if method["algorithm"] != baseline else set()
            for seed, row in samples.items():
                row["delta"] = {
                    k: row[k] - reference[seed][k] if seed in paired else None for k in COMPARE
                }
            method["differences"] = {
                k: _statistics([samples[s]["delta"][k] for s in sorted(paired)]) for k in COMPARE
            }
            method["statistics"] = {
                k: {**_statistics([samples[s][k] for s in sorted(common)]),
                    "delta": method["differences"][k]["mean"]} for k in COMPARE
            }
            method["samples"] = list(samples.values())
        result.append({"key": key, "mode": mode, "owner": owner, "mechanism": mechanism, "excluded": excluded,
                       "future_orders": access.pop() if len(access) == 1 else None,
                       "baseline": baseline, "seeds": sorted(common), "methods": list(methods.values())})
    return result


def analysis_data(root: Path, key: str, view=None, pins=None, baselines=None, **filters):
    experiment = study.experiment_for(root, key, view)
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
              "allocation", "partition_seed", "weights", "source_timezones", "deduplication",
              "generated", "max_distance_m",
              "order_crs", "import_seed", "derivation", "algorithm_version", "local_matcher", "params",
              "policy_versions", "model", "model_version", "model_schema_version",
              "variant_id", "variant_name", "factor", "before", "after", "reposition")
    profile = {k: settings[k] for k in fields if k in settings and settings[k] not in ({}, None)}
    if mode == TARGET:
        profile["primary_platform"] = settings["primary_platform"]
    samples, _ = run_samples(experiment, run, pins)
    return dict(
        experiment=experiment["name"], experiment_id=experiment["id"],
        run={"id": key, "algorithm": run["algorithm"], "seed": run["seed"], "mode": mode,
                 "dataset": settings["dataset"], "split": settings["split"],
                 "mechanism": settings["cross_mechanism"], "preset": run.get("preset", False)},
        profile=profile, registry=metric_registry(mode), view=view,
        comparison=comparison(experiment, root, baselines, samples),
        **run_view(root, run, **filters),
    )


def access_label(group):
    if group["future_orders"] is None:
        return " · Mixed order access (original comparison)"
    return " · Future orders" if group["future_orders"] else ""


def _records(data):
    """Tabular views shared by the CSV and the standalone report."""
    yield "Metrics", [data["metrics"]]
    yield "Platforms", data["platforms"]
    for group in data["comparison"]:
        prefix = group["mechanism"] + access_label(group)
        summary, samples, differences = [], [], []
        for method in group["methods"]:
            for metric, stats in method["statistics"].items():
                summary.append(dict(algorithm=method["algorithm"], matcher=method["matcher"],
                                    future_orders=method["future_orders"], baseline=group["baseline"],
                                    metric=metric, **stats))
                if method["algorithm"] != group["baseline"]:
                    differences.append(dict(algorithm=method["algorithm"], baseline=group["baseline"],
                                            metric=metric, **method["differences"][metric]))
            for sample in method["samples"]:
                samples.append({"algorithm": method["algorithm"], "baseline": group["baseline"],
                                "paired": sample["seed"] in group["seeds"],
                                **{k: sample.get(k) for k in ("id", "seed", "status", *COMPARE)},
                                **{f"delta_{k}": v for k, v in sample["delta"].items()}})
        yield f"{prefix} · full run statistics", summary
        yield f"{prefix} · paired differences", differences
        yield f"{prefix} · excluded seeds", [
            {"seed": row["seed"], "reason": " · ".join(row["reasons"])} for row in group["excluded"]
        ]
        yield f"{prefix} · full runs by seed", samples
    yield "Assignment flows", [{k: v for k, v in edge.items() if k != "orders"} for edge in data["flow"]]
    yield "Assignments", [{"origin": edge["origin"], "serving": edge["serving"], **order}
                          for edge in data["flow"] for order in edge["orders"]]
    parcels = data["parcels"]
    yield "Parcel activity", [dict(arrivals=parcels["arrivals"], **parcels.get("activity", {}))]
    yield "Evaluation profile", [
        {"parameter": key, "value": json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list)) else v}
        for key, v in data["profile"].items()
    ]
    yield "Metric definitions", [dict(metric=k, **item) for k, item in data["registry"].items()]
    yield "Profit by minute", data["minutes"]
    yield "Decision frames", data["timeline"]
    grid = parcels["density"]
    if grid:
        yield "Arrival density", [
            {"longitude": grid["longitude"][item["x"]], "latitude": grid["latitude"][item["y"]],
             "arrivals": item["count"], "bounds": item["bounds"], "representative": item["representative"]}
            for item in grid["bins"]
        ]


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


def _comparison_html(group):
    seeds = group["seeds"]
    heading = (f'<h3>{escape(group["mechanism"])} · {escape(group["mode"].replace("_", " "))}'
               + (f' · {escape(group["owner"])}' if group["owner"] else "")
               + access_label(group) + "</h3>")
    if not seeds:
        return heading + "<p>No successful seeds shared by every method in this group.</p>"

    def number(value, metric):
        scale, unit = {"profit": (1, ""), "assignment_rate": (100, "%"), "bpt_s": (1000, " ms")}[metric]
        result = f'{value["mean"] * scale:.2f}{unit}'
        if value["delta"] is not None:
            change = " pp" if metric == "assignment_rate" else unit
            result += f' <small>({value["delta"] * scale:+.2f}{change})</small>'
        return result

    html = [heading, f'<p>Baseline <b>{escape(group["baseline"])}</b> · Matched seeds (n = {len(seeds)}) '
            + ", ".join(map(str, seeds)) + "</p>",
            ("<div><table><thead><tr><th>Method</th><th>Mean OP</th><th>Mean AR</th>"
             "<th>Mean BPT</th><th>OP by seed</th></tr></thead><tbody>")]
    for method in group["methods"]:
        row = "".join(f'<td>{number(method["statistics"][k], k)}</td>' for k in COMPARE)
        samples = {s["seed"]: s for s in method["samples"]}
        profits = []
        for seed in seeds:
            sample = samples[seed]
            delta = sample["delta"]["profit"]
            change = f" <small>({delta:+.2f})</small>" if delta is not None else ""
            profits.append(f'<span>{seed} · {sample["profit"]:.2f}{change}</span>')
        html.append(f'<tr><td>{escape(method["algorithm"])}</td>{row}<td>{" ".join(profits)}</td></tr>')
    return "".join(html) + "</tbody></table></div>"


def _html(data):
    def cell(value):
        if value is None:
            return "—"
        return escape(str(round(value, 8) if isinstance(value, float) else value))

    title = cell(data["experiment"])
    info = {**data["run"], **data["window"], **data["filters"], **data["reconciliation"]}
    run = data["run"]
    dataset = data["profile"].get("dataset_name", run["dataset"])
    report = [f"""<!doctype html><html lang="en"><meta charset="utf-8"><title>{title}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{{font:14px/1.55 system-ui;color:#142337;margin:4vw auto;padding:0 4vw;max-width:1160px}}
h1{{font-size:30px;margin-bottom:0}}h2{{margin-top:30px}}h3{{font-size:15px;margin-bottom:4px}}
div{{overflow:auto}}table{{border-collapse:collapse;font-variant-numeric:tabular-nums;width:100%}}
th,td{{border-bottom:1px solid #dce3ea;padding:7px 12px;text-align:left}}
small{{color:#2251be;font-size:13px}}span{{margin-right:12px;display:inline-block}}
th{{background:#eef4ff;color:#2251be}}p{{max-width:100ch;color:#475569;overflow-wrap:anywhere}}
summary{{cursor:pointer;color:#2251be}}@media print{{div{{overflow:visible}}td{{overflow-wrap:anywhere}}
table{{table-layout:fixed;font-size:10px}}th,td{{padding:3px;overflow-wrap:anywhere}}}}</style>
<body><h1>{title}</h1><p>{cell(dataset)} · MAPS experiment report</p><h2>Full run comparison</h2>"""]
    report.extend(_comparison_html(group) for group in data["comparison"])
    report.append("""<p>Operating profit (OP), assignment rate (AR) and batch processing time (BPT)
use the selected successful runs per shared seed. Parentheses show changes from the baseline.
AR changes use percentage points (pp). Small samples can give wide confidence intervals.</p>""")
    window = data["window"]
    def clock(seconds):
        return f"{seconds // 3600:02d}:{seconds // 60 % 60:02d}:{seconds % 60:02d}"

    scope = [f'{clock(window["start_s"])}–{clock(window["end_s"])}']
    scope.extend(f'{k.replace("_", " ")} {cell(v)}' for k, v in data["filters"].items() if v)
    report.append(f'<h2>Selected run · {cell(run["algorithm"])} · Seed {cell(run["seed"])}</h2>'
                  f'<p>{" · ".join(scope)} · Ledger reconciliation · {cell(data["reconciliation"]["status"])}</p>'
                  '<details><summary>Run ID, filters and reconciliation</summary><p>')
    report.append(" · ".join(f"{cell(k.replace('_', ' '))} = {cell(v)}" for k, v in info.items()
                             if v is not None and v != "" and v != []))
    report.append("""</p></details><p>Frame times are seconds since midnight. The analysis window includes its start
and excludes its end. Region and parcel type apply to parcel activity and arrival density.
Per-seed comparisons cover complete runs grouped by mechanism. Statistics use shared successful
seeds, sample standard deviation and two-sided 95% Student t intervals. Deltas subtract the group
baseline on the same seeds. The detailed tables below use fractions for rates and seconds for times.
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


@router.get("/runs/{key}/analysis/cell")
def cell_orders(key: str, x: int, y: int, start_s: int | None = None, end_s: int | None = None,
                view: str | None = None, platform: str = "", region: str = "", parcel_type: str = ""):
    root = home()
    experiment = study.experiment_for(root, key, view)
    run = next(r for r in experiment["runs"] if r["id"] == key)
    return run_view(root, run, start_s, end_s, platform, region, parcel_type, cell=(x, y))


@router.get("/runs/{key}/analysis")
@router.get("/runs/{key}/analysis.{format}")
def analysis(key: str, format: Literal["csv", "html", "json", "view"] = "view",
             start_s: int | None = None, end_s: int | None = None,
             view: str | None = None, pins: str = "{}", baselines: str = "{}",
             platform: str = "", region: str = "", parcel_type: str = ""):
    data = analysis_data(home(), key, view=view, pins=json.loads(pins), baselines=json.loads(baselines),
                         start_s=start_s, end_s=end_s, platform=platform,
                         region=region, parcel_type=parcel_type, include_overview=format == "view")
    if format == "view":
        return data
    mime, render = {
        "csv": ("text/csv", _csv), "json": ("application/json", json.dumps), "html": ("text/html", _html)
    }[format]
    name = f"maps-{key.replace(':', '-')}.{format}"
    return Response(render(data), media_type=mime, headers={"Content-Disposition": f'attachment; filename="{name}"'})
