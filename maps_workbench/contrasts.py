"""Pair each intervention with its own baseline observations, one seed at a time."""

import csv
import json
from html import escape
from io import StringIO
from typing import Literal
from urllib.parse import urlencode

from fastapi import APIRouter, Request
from fastapi.responses import Response

from . import analysis, frame_index, replay, study
from .storage import home
from .trajectory import ACTIONS
from .variants import same_orders

router = APIRouter(prefix="/api")

KINDS = {
    "speed_kmh": "Supply",
    "vehicle_capacity": "Supply",
    "vehicles_per_platform": "Supply",
    "cross_mechanism": "Mechanism",
    "sharing_rate": "Mechanism",
    "deadline_s": "Deadline",
    "reposition": "Repositioning",
    "platform_policies": "Lineup",
    "model": "Model",
}
METRICS = ("profit", "assigned", "expired", "reposition_km", "reposition_cost", "profit_less_reposition")


def _paired_stats(gaps):
    positive = sum(g > 1e-9 for g in gaps)
    negative = sum(g < -1e-9 for g in gaps)
    return dict(
        **analysis._statistics(gaps),
        positive=positive,
        negative=negative,
        ties=len(gaps) - positive - negative,
        sign_reversal=bool(positive and negative),
    )


def _slope(factor, before, after, gap):
    if type(before) not in (int, float) or type(after) not in (int, float) or before == after:
        return None
    if factor == "params.max_detour_km" and 0 in (before, after):
        return None
    return gap / (after - before)


def _source(run):
    summary = run["summary"] or {}
    settings = run["settings"]
    metrics = {}
    if run["status"] == "succeeded":
        metrics = {k: summary[k] for k in ("profit", "assigned", "expired")}
        for k in ("reposition_km", "reposition_cost"):
            metrics[k] = summary[k] if settings["reposition"] else 0
        metrics["profit_less_reposition"] = metrics["profit"] - metrics["reposition_cost"]
    return {
        "id": run["id"],
        "seed": run["seed"],
        "settings": settings,
        "status": run["status"],
        "metrics": metrics,
        "analysis_end_s": summary.get("analysis_end_s"),
        "profit_by_platform": summary.get("profit_by_platform", {}),
        "first_reposition": summary.get("first_reposition"),
    }


def _differences(left, right, prefix=""):
    for key in sorted(left.keys() | right.keys()):
        a, b = left.get(key), right.get(key)
        if a == b:
            continue
        if isinstance(a, dict) and isinstance(b, dict):
            yield from _differences(a, b, prefix + key + ".")
        else:
            yield prefix + key, [a, b]


def _settings_changes(a, b):
    metadata = {"variant_id", "variant_name", "factor", "before", "after"}
    return {k: v for k, v in _differences(a, b) if k not in metadata}


def _unexpected(changes, factor):
    derived = {
        "speed_kmh": ("speed_km_per_s",),
        "cross_mechanism": ("params.cross_mechanism", "mechanism_version", "plugins", "plugin_ids"),
        "local_matcher": ("params.local_matcher", "matcher_version", "plugins", "plugin_ids"),
    }
    allowed = {factor, *derived.get(factor, ())}
    if factor == "model":
        allowed.update(k for k in changes if k.startswith("model_"))
    if factor.startswith("platform_policies."):
        allowed.update(("future_orders", "plugins", "plugin_ids"))
        for policy in changes.get(factor, ()):
            allowed.update(("params." + policy, "policy_versions." + policy))
    return sorted(changes.keys() - allowed)


def _controls(row, design, base, trial):
    reasons, changes = row["reasons"], row["changes"]
    factor = design["factor"]
    if changes.get(factor) != [design["before"], design["after"]]:
        reasons.append("Recorded settings differ from the declared intervention")
    for key in _unexpected(changes, factor):
        reasons.append("Different " + key.replace("_", " "))
    shift = design["after"] - design["before"] if factor == "deadline_s" else 0
    if not base.meta or not trial.meta:
        reasons.append("Order catalog unavailable")
    elif not same_orders(base.catalog, trial.catalog, shift):
        reasons.append("Different sampled orders")
    if not base.initial or not trial.initial:
        reasons.append("Initial fleet unavailable")
    else:
        row["fleet_changed"] = base.initial != trial.initial
        if row["fleet_changed"] and design["kind"] != "Supply":
            reasons.append("Different initial fleets")


def _first_changes(root, row, base, trial):
    """Look only at common decision times and distinguish an action from a commitment."""
    limit = min(index.meta["analysis_end_s"] for index in (base, trial))
    block, chunks = None, None
    for second in sorted(base.batches.keys() & trial.batches.keys()):
        if second >= limit:
            break
        left, right = base.batches[second], trial.batches[second]
        a, b = left["items"], right["items"]
        for pid in sorted(
            a.keys() | b.keys(),
            key=lambda k: (
                base.catalog[k]["origin"],
                base.catalog[k]["arrival_s"],
                base.catalog[k]["label"],
                k,
            ),
        ):
            items = (a.get(pid, {}), b.get(pid, {}))
            spot = {
                "batch": left["batch"],
                "decision_time_s": second,
                "parcel_id": pid,
                "label": base.catalog[pid]["label"],
            }
            x, y = (item.get("action") for item in items)
            if not row["first_divergence"] and x in ACTIONS and y in ACTIONS and x != y:
                row["first_divergence"] = dict(**spot, before=x, after=y)
            x, y = (
                item["after"]["vehicle_id"] if "assignment" in item.get("events", ()) else None
                for item in items
            )
            if not row["first_match"] and x != y:
                row["first_match"] = dict(
                    **spot, before=x, after=y, assignment_ids=[item.get("assignment_id") for item in items]
                )
            origin = base.catalog[pid]["origin"]
            if (
                x
                and y
                and not row["first_payment"]
                and all(i["after"]["serving_platform"] != origin for i in items)
            ):
                # Only shared cross-platform commitments need the full settlement evidence.
                index, offset = divmod(left["batch"] - 1, replay.CHUNK_FRAMES)
                if block != index:
                    block = index
                    chunks = [
                        replay.published_chunk(root, row[key], block, len(record.batches))
                        for key, record in (("baseline_id", base), ("run_id", trial))
                    ]
                payments = []
                for chunk, item in zip(chunks, items):
                    events = chunk[offset]["events"]
                    payments.append(
                        next(
                            events[i]["cross_payment_amount"]
                            for i in item["offsets"]
                            if events[i]["type"] == "assignment"
                        )
                    )
                if None not in payments and abs(payments[1] - payments[0]) > 1e-9:
                    row["first_payment"] = dict(
                        **spot,
                        before=payments[0],
                        after=payments[1],
                        origin=origin,
                        serving=[i["after"]["serving_platform"] for i in items],
                        assignment_ids=[i["assignment_id"] for i in items],
                    )
            if row["first_match"] and row["first_divergence"] and row["first_payment"]:
                return


def _pair(root, seed, design, base, trial, left, right):
    row = {
        "seed": seed,
        "baseline_id": base and base["id"],
        "run_id": trial and trial["id"],
        "reasons": [],
        "delta": None,
        "slope": None,
        "fleet_changed": None,
        "changes": {},
        "first_match": None,
        "first_divergence": None,
        "first_payment": None,
        "platforms": {},
        "replay_complete": False,
    }
    for source, name in ((base, "Baseline"), (trial, design["name"])):
        if not source or source["status"] != "succeeded":
            row["reasons"].append(name + " " + (source["status"] if source else "missing"))
    if base and trial:
        row["changes"] = _settings_changes(base["settings"], trial["settings"])
    if not row["reasons"]:
        _controls(row, design, left, right)
    if not row["reasons"]:
        row["delta"] = {k: trial["metrics"][k] - base["metrics"][k] for k in METRICS}
        for platform, before in base["profit_by_platform"].items():
            after = trial["profit_by_platform"][platform]
            row["platforms"][platform] = {"before": before, "after": after, "delta": after - before}
        row["slope"] = _slope(design["factor"], design["before"], design["after"], row["delta"]["profit"])
        row["replay_complete"] = not (left.missing or right.missing)
        if row["replay_complete"]:
            _first_changes(root, row, left, right)
    return row


def contrast_data(root, key, view=None, pins=None, selection=None):
    exp = study.experiment_for(root, key, view)
    spec = exp["spec"]
    if not spec.get("variants"):
        raise ValueError("Choose an experiment with controlled variants.")
    if selection:
        if key not in selection or set(selection) - {r["id"] for r in exp["runs"]}:
            raise ValueError(
                "A cited run is unavailable. Check the recycle bin before reopening this report."
            )
        exp["runs"] = [r for r in exp["runs"] if r["id"] in selection]
    current = next(r for r in exp["runs"] if r["id"] == key)
    pins = {**(pins or {}), current["settings"]["variant_id"]: key}
    selected = analysis.selected_samples(exp, current["seed"], pins)
    sources = {r["id"]: _source(r) for r in selected}
    settings = {r["settings"]["variant_id"]: r["settings"] for r in selected}
    designs = []
    for variant in spec["variants"]:
        factor = variant["factor"]
        config = settings.get(variant["id"], {})
        before = config.get("before")
        if not config and "baseline" in settings:
            before = settings["baseline"]
            for path in factor.split("."):
                before = before[path]
        designs.append(
            dict(
                **variant,
                kind=KINDS.get(factor.split(".")[0], "Policy"),
                before=before,
                after=config.get("after", variant["value"]),
                rows=[],
            )
        )

    def read(run):
        if not run:
            return None, None
        index = frame_index.read_run(root, run) if run["status"] == "succeeded" else None
        return sources[run["id"]], index

    for seed in spec["seeds"]:
        by_variant = {r["settings"]["variant_id"]: r for r in selected if r["seed"] == seed}
        base, left = read(by_variant.get("baseline"))
        for design in designs:
            trial, right = read(by_variant.get(design["id"]))
            design["rows"].append(_pair(root, seed, design, base, trial, left, right))
    for design in designs:
        design["stats"] = _paired_stats([r["delta"]["profit"] for r in design["rows"] if r["delta"]])
        if design["factor"] == "reposition":
            design["adjusted_stats"] = _paired_stats(
                [r["delta"]["profit_less_reposition"] for r in design["rows"] if r["delta"]]
            )
    return {
        "experiment": exp["name"],
        "experiment_id": exp["id"],
        "spec": spec,
        "run_id": key,
        "view": view,
        "variants": designs,
        "sources": sources,
    }


def _csv_rows(data):
    for design in data["variants"]:
        for row in design["rows"]:
            record = {
                "experiment_id": data["experiment_id"],
                "variant": design["id"],
                "name": design["name"],
                "kind": design["kind"],
                "factor": design["factor"],
                "before": design["before"],
                "after": design["after"],
                "seed": row["seed"],
                "baseline_id": row["baseline_id"],
                "run_id": row["run_id"],
                "excluded": " · ".join(row["reasons"]),
                "fleet_changed": row["fleet_changed"],
                "replay_complete": row["replay_complete"],
            }
            for name, key in (("baseline", "baseline_id"), ("variant", "run_id")):
                source = data["sources"].get(row[key], {})
                record[name + "_status"] = source.get("status", "missing")
                record[name + "_end_s"] = source.get("analysis_end_s")
                for metric in METRICS:
                    record[name + "_" + metric] = source.get("metrics", {}).get(metric)
            for metric in METRICS:
                record["delta_" + metric] = (row["delta"] or {}).get(metric)
            record["slope"] = row["slope"]
            record.update({"op_" + key: value for key, value in design["stats"].items()})
            record.update(
                {"adjusted_" + key: design.get("adjusted_stats", {}).get(key) for key in design["stats"]}
            )
            for platform, amounts in row["platforms"].items():
                for name, field in (("baseline", "before"), ("variant", "after"), ("delta", "delta")):
                    record[name + "_profit_" + platform] = amounts[field]
            for name in ("first_divergence", "first_match", "first_payment", "changes"):
                record[name] = json.dumps(row[name]) if row[name] else ""
            movement = data["sources"].get(row["run_id"], {}).get("first_reposition")
            record["first_reposition"] = json.dumps(movement) if movement else ""
            yield record


def export_csv(data):
    buffer = StringIO(newline="")
    rows = list(_csv_rows(data))
    writer = csv.DictWriter(buffer, fieldnames=dict.fromkeys(k for row in rows for k in row))
    writer.writeheader()
    writer.writerows(rows)
    return buffer.getvalue()


def export_html(data, url):
    def cell(value):
        if isinstance(value, float):
            return "0.0000" if abs(value) < 1e-9 else f"{value:.8f}".rstrip("0").rstrip(".")
        return "—" if value is None else escape(str(value))

    def details(name, value):
        return f"<details><summary>{cell(name)}</summary><pre>{cell(json.dumps(value, indent=2))}</pre></details>"

    def replay(row, key, text, batch=1, stage=1, parcel=None):
        pins = {
            r["settings"]["variant_id"]: r["id"]
            for r in data["sources"].values()
            if r["seed"] == row["seed"]
        }
        params = {"pins": json.dumps(pins), "batch": batch, "stage": stage}
        if data["view"]:
            params["view"] = data["view"]
        if parcel:
            params["parcel"] = parcel
        href = f"{url}#runs/{key}/simulation?{urlencode(params)}"
        return f'<a href="{escape(href)}">{cell(text)}</a>'

    title = cell(data["experiment"])
    html = [
        f"""<!doctype html><html lang="en"><meta charset="utf-8"><title>{title}</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><style>
body{{font:14px/1.55 system-ui;color:#162943;margin:4vw auto;padding:0 4vw;max-width:1160px}}
h1,h2{{margin-bottom:0}}h2{{margin-top:34px}}p{{margin:6px 0 14px;color:#455875}}
table{{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}}
th,td{{padding:9px;border-bottom:1px solid #dee5ee;text-align:left}}
div{{overflow:auto}}pre{{white-space:pre-wrap;overflow-wrap:anywhere;background:#f5f7fb;padding:12px}}
th{{background:#eef4ff}}summary,a{{color:#2452ad;cursor:pointer}}details{{margin-top:12px}}
</style><body><h1>{title}</h1><p>MAPS · Controlled variants</p>
<p>Changes subtract the baseline for the same seed. The 95% Student t interval covers the mean
paired OP difference. Slopes divide that difference per seed by the change in a numeric factor.
Categorical settings and unlimited detours have no slope. First differences cover shared decision
times. OP uses each run’s evaluation cutoff. Repositioning cost is reported separately from OP.</p>"""
    ]
    for design in data["variants"]:
        stats = design["stats"]
        direction = "Sign reversal" if stats["sign_reversal"] else "No sign reversal observed"
        html.append(
            f"<h2>{cell(design['name'])} · {cell(design['kind'])}</h2>"
            f"<p>{cell(design['factor'])} · {cell(design['before'])} → {cell(design['after'])}</p>"
            f"<b>Paired seeds {stats['n']} / {len(design['rows'])} · Mean Δ OP {cell(stats['mean'])}"
            f" · 95% CI [{cell(stats['lower'])}, {cell(stats['upper'])}] · {direction}</b>"
            "<div><table><tr><th>Seed</th><th>Baseline OP</th><th>Variant OP</th><th>Δ OP</th>"
            "<th>Slope</th><th>First pool difference</th><th>First changed match</th></tr>"
        )
        for row in design["rows"]:
            html.append(f"<tr><td>{row['seed']}</td>")
            for key in (row["baseline_id"], row["run_id"]):
                source = data["sources"].get(key, {})
                value = (
                    replay(row, key, source["metrics"]["profit"])
                    if source.get("metrics")
                    else cell(source.get("status", "missing"))
                )
                html.append(f"<td>{value}</td>")
            html.append(f"<td>{cell((row['delta'] or {}).get('profit'))}</td><td>{cell(row['slope'])}</td>")
            for field, stage in (("first_divergence", 1), ("first_match", 4)):
                spot = row[field]
                text = "None" if row["replay_complete"] else "Unavailable"
                if spot:
                    label = f"Batch {spot['batch']} · {spot['label']}"
                    text = replay(row, row["run_id"], label, spot["batch"], stage, spot["parcel_id"])
                    text += f"<br>{cell(spot['before'])} → {cell(spot['after'])}"
                html.append(f"<td>{text}</td>")
            html.append('</tr><tr><td></td><td colspan="6">')
            if row["reasons"]:
                html.append("Excluded · " + cell(" · ".join(row["reasons"])))
            else:
                trial = data["sources"][row["run_id"]]
                initial = "changed" if row["fleet_changed"] else "unchanged"
                delta = row["delta"]
                html.append(
                    f"Initial fleet {initial} · Δ assigned {delta['assigned']} · Δ expired {delta['expired']}"
                )
                payment = row["first_payment"]
                if payment:
                    title = f"First changed payment · Batch {payment['batch']} · {payment['label']}"
                    html.append(
                        " · " + replay(row, row["run_id"], title, payment["batch"], 4, payment["parcel_id"])
                    )
                    html.append(f" · {cell(payment['before'])} → {cell(payment['after'])}")
                if design["factor"] == "reposition":
                    html.append(
                        f" · Empty travel {delta['reposition_km']} km · Cost {delta['reposition_cost']}"
                        f" · Δ OP less cost {cell(delta['profit_less_reposition'])}"
                    )
                first = trial["first_reposition"]
                if first:
                    html.append(
                        " · "
                        + replay(
                            row, row["run_id"], f"First move · batch {first['frame']}", first["frame"], 4
                        )
                    )
                html.append(
                    "<table><tr><th>Platform</th><th>Baseline OP</th><th>Variant OP</th><th>Δ OP</th></tr>"
                )
                for platform, amounts in row["platforms"].items():
                    html.append(
                        f"<tr><td>{cell(platform)}</td><td>{cell(amounts['before'])}</td>"
                        f"<td>{cell(amounts['after'])}</td><td>{cell(amounts['delta'])}</td></tr>"
                    )
                html.append("</table>")
            html.append(details("Effective changes and evidence", row) + "</td></tr>")
        html.append("</table></div>")
        if "adjusted_stats" in design:
            adjusted = design["adjusted_stats"]
            html.append(
                f"<p>Mean Δ OP less repositioning cost {cell(adjusted['mean'])} · "
                f"95% CI [{cell(adjusted['lower'])}, {cell(adjusted['upper'])}]</p>"
            )
    html.extend(
        [
            details("Original configuration", data["spec"]),
            details("Selected runs and effective settings", data["sources"]),
            "</body></html>",
        ]
    )
    return "".join(html)


@router.get("/runs/{key}/contrasts")
@router.get("/runs/{key}/contrasts.{format}")
def contrasts(
    request: Request,
    key: str,
    format: Literal["view", "json", "csv", "html"] = "view",
    view: str | None = None,
    pins: str = "{}",
    selection: str = "[]",
):
    data = contrast_data(home(), key, view, json.loads(pins), json.loads(selection))
    if format == "view":
        return data
    mime, render = {
        "csv": ("text/csv", export_csv),
        "json": ("application/json", json.dumps),
        "html": ("text/html", lambda d: export_html(d, str(request.base_url))),
    }[format]
    return Response(
        render(data),
        media_type=mime,
        headers={"Content-Disposition": f'attachment; filename="maps-contrasts-{key}.{format}"'},
    )
