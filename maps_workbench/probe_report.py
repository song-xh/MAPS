"""Standalone exports of a saved decision probe. Reading a report runs no simulations."""

import csv
import json
from html import escape
from io import StringIO
from urllib.parse import urlencode


def _text(value):
    if value is None:
        return ""
    return json.dumps(value, ensure_ascii=False) if isinstance(value, (dict, list)) else str(value)


def _records(data):
    yield "Verification", data["verification"]
    for key, value in data["observation"].items():
        if key == "demand":
            for region in value["regions"]:
                yield "Recent demand", {"start_s": value["start_s"], "end_s": value["end_s"], **region}
        elif isinstance(value, list):
            for item in value:
                yield key, item if isinstance(item, dict) else {"parcel_id": item}
        elif value:
            yield key, {"queues": value}
    for item in data["results"]:
        common = {"method": item["algorithm"], "source_run": item["run_id"], "reference": item["reference"],
                  "variant_id": item.get("variant_id"), "variant_name": item.get("variant_name"),
                  "mechanism": item["mechanism"]}
        yield "Method", {**common, **{k: item[k] for k in (
            "version", "parameters", "model", "model_version", "history", "future_orders", "supported", "reason"
        )}}
        actual = item["recorded"]
        if actual:
            for pid, status in actual["states"].items():
                yield "Recorded trajectory", {**common, "parcel_id": pid, "recorded_state": status,
                                              "recorded_mechanism": actual["mechanism"],
                                              "recorded_action": actual["actions"].get(pid)}
        for action in item["actions"]:
            yield "Decision", {**common, **action}
        outcome = item["outcome"]
        if outcome:
            yield "Immediate OP", {**common, "end_s": outcome["end_s"], "delta": outcome["delta"]}
            for platform, gain in outcome["by_platform"].items():
                yield "Platform", {**common, "earning_platform": platform, "platform_op": gain}
            for assignment in outcome["assignments"]:
                yield "Assignment", {**common, **assignment}
            for pid in outcome["unfinished"]:
                yield "Unfinished", {**common, "parcel_id": pid}
            for event in outcome["events"]:
                yield "Event", {**common, "event": event}


def export_csv(data):
    buf = StringIO(newline="")
    records = list(_records(data))
    meta = {k: data[k] for k in ("kind", "run_id", "seed", "mode", "profile", "batch",
                                 "decision_time_s", "platform", "allow_future")}
    meta["probe_id"] = data["id"]
    fields = dict.fromkeys(k for _, row in records for k in row if k not in meta)
    writer = csv.DictWriter(buf, fieldnames=["section", *meta, *fields])
    writer.writeheader()
    for section, row in records:
        writer.writerow({"section": section, **meta, **{k: _text(v) for k, v in row.items()}})
    return buf.getvalue()


def _cell(value):
    return escape(_text(value)) or "—"


def _table(head, rows):
    if not rows:
        return "<p>No records in this batch.</p>"
    header = "".join(f"<th>{_cell(v)}</th>" for v in head)
    body = "".join("<tr>" + "".join(f"<td>{_cell(v)}</td>" for v in row) + "</tr>" for row in rows)
    return f"<section><table><thead><tr>{header}</tr></thead><tbody>{body}</tbody></table></section>"


_STYLE = """<style>
body{max-width:1180px;margin:42px auto;padding:0 4%;font:14px/1.55 system-ui;color:#142941}
h1{letter-spacing:-.04em;margin:10px 0}h2{font-size:18px;margin:2em 0 .5em}
header{border-top:4px solid #7048bf;padding-top:14px}b,summary{color:#6337a6}a{color:#174fae}
p{max-width:105ch;color:#415675}aside{padding:10px 16px;background:#f4f0fe;border-radius:8px}
section{overflow:auto}table{border-collapse:collapse;width:100%;font-size:13px;font-variant-numeric:tabular-nums}
td,th{text-align:left;vertical-align:top;border-bottom:1px solid #dde3ed;padding:9px 10px}
th{color:#374b69;background:#f2f6fa}td:first-child{font-weight:600}
td{overflow-wrap:anywhere;min-width:70px}summary{cursor:pointer}details{padding:10px 0}
pre{white-space:pre-wrap;overflow-wrap:anywhere}@media print{table{font-size:10px}}
</style>"""


def export_html(data, base):
    run = data["run_id"]
    query = {"batch": data["batch"], "platform": data["platform"], "decision_time_s": data["decision_time_s"]}
    if data["view"]:
        query["view"] = data["view"]
    if data["parcel_id"]:
        query["parcel"] = data["parcel_id"]
    path = base + "#runs/" + run
    reopen = escape(path + "/probe?" + urlencode({**query, "probe": data["id"]}))
    recorded = escape(path + "/simulation?" + urlencode({**query, "stage": 1}))
    mode = data["mode"]
    title = {"pool": "Pool decisions", "batch": "One batch · local policy",
             "mechanism": "One batch · global mechanism"}[mode]
    obs = data["observation"]
    results = data["results"]
    time = data["decision_time_s"]
    clock = f"{time // 3600:02}:{time // 60 % 60:02}:{time % 60:02}"
    policy = "Only the selected platform's pool policy changed." if data["platform_policies"] else (
        "The selected platform uses each method's paired local matcher. The global mechanism stays fixed."
    )
    description = {
        "pool": "The clock stays fixed. No assignment or settlement takes place.",
        "batch": policy,
        "mechanism": "All platforms retain their recorded decisions. Only the global cooperation mechanism changes.",
    }[mode]
    html = [f"""<!doctype html><html lang="en"><meta charset="utf-8"><title>Probe · {title}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
{_STYLE}<body><header><b>ISOLATED PROBE · EXCLUDED FROM RUN STATISTICS</b>
<h1>{title} · {_cell(data["platform"])} · Batch {data["batch"]}</h1>
<p>{_cell(data["experiment"])} · Seed {data["seed"]} · {clock} · {_cell(data["profile"])}</p>
<p><a href="{reopen}">Reopen this probe</a> · <a href="{recorded}">Open recorded batch</a></p></header>
<aside>Reference {_cell(data["algorithm"])} · {_cell(data["mechanism"])} · {_cell(run)}<br>
{description} Future order access is {"allowed for methods that require it" if data["allow_future"] else "disabled"}.
</aside>"""]
    if data["question"]:
        html.append(f'<p>{_cell(data["question"]["text"])}</p>')
    count = data["verification"]["prefix_frames"]
    html.append(f'<p>Verified after {count} earlier {"batch" if count == 1 else "batches"} · '
                f'{_cell(" · ".join(data["verification"]["checks"]))}</p>')
    labels = {item["parcel_id"]: item["label"] for item in obs["waiting"]}
    names = [m["mechanism"] if mode == "mechanism" else m.get("variant_name") or m["algorithm"] for m in results]
    names[0] += " (reference)"
    actions = [{a["parcel_id"]: a["action"] for a in item["actions"]} for item in results]
    html.append("<h2>Pool decisions</h2>")
    html.append(_table(["Waiting pickup", *names], [
        [label, *(a.get(pid) for a in actions)] for pid, label in labels.items()
    ]))
    if mode != "mechanism" and labels:
        rows = []
        for name, item, choices in zip(names, results, actions):
            actual = item["recorded"]
            if actual:
                for pid, label in labels.items():
                    rows.append([name, label, actual["states"].get(pid), actual["actions"].get(pid), choices.get(pid)])
        html.append("<h2>Recorded trajectories and probe actions</h2>"
                    "<p>Recorded actions use each run’s own earlier history. Probe actions use the reference history. "
                    "A dash means there is no available action.</p>")
        html.append(_table(["Method", "Parcel", "Recorded opening state", "Recorded action", "Probe action"], rows))
    if mode != "pool":
        html.append("<h2>Immediate earnings</h2><p>Each branch ends after one physical step. "
                    "An outstanding service can resolve in a later batch. These amounts cover only this step.</p>")
        reference = results[0]["outcome"]
        platforms = list(reference["by_platform"])
        rows = []
        for name, item in zip(names, results):
            outcome = item["outcome"]
            if outcome:
                rows.append([name, f'{outcome["delta"]:.4f}', f'{outcome["delta"] - reference["delta"]:+.4f}',
                             *(f'{outcome["by_platform"][p]:.4f}' for p in platforms),
                             len(outcome["assignments"]), len(outcome["unfinished"])])
        html.append(_table(["Branch", "OP", "vs reference", *platforms, "Assigned", "Unfinished"], rows))
        html.append("<h2>Assignments and payments</h2><p>A cross-platform payment transfers earnings "
                    "from the origin to the serving platform. It cancels out in their combined OP.</p>")
        html.append(_table(["Branch", "Parcel", "Origin", "Serving", "Courier", "Payment"], [
            [name, labels.get(a["parcel_id"], a["parcel_id"]), a["origin"], a["serving"], a["vehicle_id"],
             None if a["payment"] is None else f'{a["payment"]:.8f}']
            for name, item in zip(names, results) if item["outcome"]
            for a in item["outcome"]["assignments"]
        ]))
    html.append("<h2>Methods and input permissions</h2>")
    html.append(_table(["Branch", "Version", "Model", "Future orders", "History or unavailable reason"], [
        [name, item["version"], item["model"], item["future_orders"], item["reason"] or item["history"]]
        for name, item in zip(names, results)
    ]))
    html.append("<h2>Decision evidence</h2>")
    html.append(_table(["Branch", "Parcel", "Action", "Reason", "Recorded inputs"], [
        [name, labels[a["parcel_id"]], a["action"], a["reason"], a["evidence"]]
        for name, item in zip(names, results) for a in item["actions"]
    ]))
    html.append("<h2>Opening observation</h2>")
    html.append(_table(["Courier", "Road node", "Remaining capacity", "Route"], [
        [v["id"], v["node"], f'{v["remaining"]} / {v["capacity"]}', " → ".join(v["route"])]
        for v in obs["fleet"]
    ]))
    html.append(f'<p>Shared pool · {_cell(obs["shared"])}</p>')
    demand = obs["demand"]
    html.append("<h2>Recent demand</h2><p>Distinct observed arrivals in up to ten minutes, divided by "
                "one plus the number of idle couriers in the region. This display leaves dispatch unchanged.</p>")
    html.append(_table(["Region", "Arrivals", "Idle couriers", "Ratio"], [
        [r["region"], r["arrivals"], r["idle"], f'{r["ratio"]:.2f}'] for r in demand["regions"]
    ]))
    html.append(f'<details><summary>Full probe record and event details</summary>'
                f'<pre>{escape(json.dumps(data, indent=2, ensure_ascii=False))}</pre></details></body></html>')
    return "".join(html)


def export_pair_html(pair, view=None):
    """A standalone report of the comparison selected in the history table."""
    from .algorithms import _builtins

    names = {method["id"]: method["name"] for method in _builtins()}

    def name(method):
        return method.get("variant_name") or names.get(method["algorithm"], method["algorithm"])

    a, b = pair["first"], pair["second"]
    parcel, rows = pair["parcel_id"], pair["rows"]
    order = next(p for p in a["observation"]["waiting"] if p["parcel_id"] == parcel)
    question = view["question"] if view else a["question"]
    title = _cell(view["title"]) if view else "Actions by reference history"
    policy = ("Only the selected platform’s pool policy changes. The local matcher stays fixed."
              if pair["scope"] == "pool_policy" else
              "The selected platform uses each method’s pool policy and its paired local matcher.")
    action = "differ" if rows[0]["recorded"] != rows[1]["recorded"] else "agree"
    result = "agree within each history" if pair["agree"] else "differ in at least one history"
    time = a["decision_time_s"]
    clock = f"{time // 3600:02}:{time // 60 % 60:02}:{time % 60:02}"
    html = [f"""<!doctype html><html lang="en"><meta charset="utf-8"><title>{title}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
{_STYLE}<body><header><b>MAPS · TWO VERIFIED HISTORIES</b>
<h1>{title}</h1><p>{_cell(a["experiment"])} · Seed {a["seed"]} · Batch {a["batch"]} · {clock}
· {_cell(a["platform"])} · {_cell(order["label"])} · {_cell(parcel)}</p></header>"""]
    if question:
        html.append(f'<p><b>Question</b> · {_cell(question["text"])}</p>')
    html.append(f"""<aside>{_cell(name(a))} and {_cell(name(b))} {action} on their own runs.
Their pool actions {result} for this parcel.<br>
Both histories reproduced {a["verification"]["prefix_frames"]} prior {"batch" if a["verification"]["prefix_frames"] == 1 else "batches"} and the original batch.</aside>""")
    if view and view.get("notes"):
        html.append(f'<p><b>Interpretation</b> · {_cell(view["notes"])}</p>')
    html.append("<h2>Actions by reference history</h2>")
    if pair["same_inputs"]:
        html.append("<p>Both histories have the same recorded opening observation.</p>")
    html.append('<div><table><thead><tr><th>Fixed history</th>')
    html.extend(f'<th>{_cell(name(row["method"]))}</th>' for row in rows)
    html.append('</tr></thead><tbody>')
    for history, field in ((a, "first"), (b, "second")):
        html.append(f'<tr><th>{_cell(name(history))}</th>')
        for row in rows:
            original = history["run_id"] == row["method"]["run_id"]
            style = ' style="box-shadow:inset 0 0 0 2px #22648b"' if original else ""
            label = "<br><b>Original batch</b>" if original else ""
            html.append(f'<td{style}>Parcel · {_cell(row[field])}<br>Batch OP · {row[field + "_op"]:.4f}{label}</td>')
        html.append('</tr>')
    html.append('</tbody></table></div>')
    html.append(f"""<p>{policy} Other platforms and the cooperation mechanism stay fixed.
Future order access is {"allowed for methods that require it" if a["allow_future"] else "disabled"}.
Each OP value covers the whole batch under one reference history. Later receipts and full-run effects
are outside this step. Isolated probes are excluded from run statistics.</p>""")
    html.append("<h2>Reference order and verification</h2>")
    html.append(_table(["History", "Run ID", "Probe ID", "Mechanism", "Prior batches", "Matched checks"], [
        [name(p), p["run_id"], p["id"], p["mechanism"], p["verification"]["prefix_frames"],
         " · ".join(p["verification"]["checks"])] for p in (a, b)
    ]))
    html.append(_table(["Pickup", "Node", "Arrival (s)", "Deadline (s)", "Fare", "Capacity units"], [
        [order[k] for k in ("label", "node", "arrival_s", "deadline_s", "fare", "capacity_units")]
    ]))
    html.append("<h2>One-batch ledger</h2>")
    branches = [(name(p), m) for p in (a, b) for m in p["results"] if m["outcome"]]
    platforms = list(a["results"][0]["outcome"]["by_platform"])
    html.append(_table(["History", "Method", "Batch OP", *platforms, "Assigned", "Unfinished"], [
        [history, name(m), f'{m["outcome"]["delta"]:.4f}',
         *(f'{m["outcome"]["by_platform"][platform]:.4f}' for platform in platforms),
         len(m["outcome"]["assignments"]), len(m["outcome"]["unfinished"])]
        for history, m in branches
    ]))
    html.append("<h2>Assignments and payments</h2>")
    html.append(_table(["History", "Method", "Parcel", "Assignment", "Origin", "Serving", "Courier", "Payment"], [
        [history, name(m), item["parcel_id"], item["assignment_id"], item["origin"], item["serving"],
         item["vehicle_id"], None if item["payment"] is None else f'{item["payment"]:.8f}']
        for history, m in branches for item in m["outcome"]["assignments"]
    ]))
    html.append("<h2>Courier inputs before the decision</h2>")
    fleet = []
    for probe in (a, b):
        assigned = {x["vehicle_id"] for x in probe["results"][0]["outcome"]["assignments"]
                    if x["parcel_id"] == parcel}
        for v in probe["observation"]["fleet"]:
            fleet.append([v["id"], name(probe), v["node"], f'{v["remaining"]} / {v["capacity"]}', len(v["route"]),
                          len(v["onboard"]), v["leg_remaining_km"], "Yes" if v["id"] in assigned else ""])
    html.append(_table(["Courier", "History", "Node", "Free / capacity", "Stops", "Onboard", "Leg left (km)",
                        "Assigned this pickup in original trial"], sorted(fleet, key=lambda row: row[0])))
    html.append("<h2>Methods and decision evidence</h2>")
    evidence = []
    for p in (a, b):
        for method in p["results"]:
            choice = next((x for x in method["actions"] if x["parcel_id"] == parcel), {})
            evidence.append([name(p), name(method), method["run_id"], method["version"], method["future_orders"],
                             choice.get("action"), method["reason"] or choice.get("reason"), choice.get("evidence")])
    html.append(_table(["History", "Method", "Run ID", "Version", "Future orders required", "Action",
                        "Reason", "Inputs"], evidence))
    html.append("</body></html>")
    return "".join(html)
