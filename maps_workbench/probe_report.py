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
<style>
body{{max-width:1180px;margin:42px auto;padding:0 4%;font:14px/1.55 system-ui;color:#142941}}
h1{{letter-spacing:-.04em;margin:10px 0}}h2{{font-size:18px;margin:2em 0 .5em}}
header{{border-top:4px solid #7048bf;padding-top:14px}}b,summary{{color:#6337a6}}a{{color:#174fae}}
p{{max-width:105ch;color:#415675}}aside{{padding:10px 16px;background:#f4f0fe;border-radius:8px}}
section{{overflow:auto}}table{{border-collapse:collapse;width:100%;font-size:13px;font-variant-numeric:tabular-nums}}
td,th{{text-align:left;vertical-align:top;border-bottom:1px solid #dde3ed;padding:9px 10px}}
th{{color:#374b69;background:#f2f6fa}}td:first-child{{font-weight:600}}
td{{overflow-wrap:anywhere;min-width:70px}}summary{{cursor:pointer}}details{{padding:10px 0}}
pre{{white-space:pre-wrap;overflow-wrap:anywhere}}@media print{{table{{font-size:10px}}}}
</style><body><header><b>ISOLATED PROBE · EXCLUDED FROM RUN STATISTICS</b>
<h1>{title} · {_cell(data["platform"])} · Batch {data["batch"]}</h1>
<p>{_cell(data["experiment"])} · Seed {data["seed"]} · {clock} · {_cell(data["profile"])}</p>
<p><a href="{reopen}">Reopen this probe</a> · <a href="{recorded}">Open recorded batch</a></p></header>
<aside>Reference {_cell(data["algorithm"])} · {_cell(data["mechanism"])} · {_cell(run)}<br>
{description} Future order access is {"allowed for methods that require it" if data["allow_future"] else "disabled"}.
</aside>"""]
    if data["question"]:
        html.append(f'<p>{_cell(data["question"]["text"])}</p>')
    html.append(f'<p>Verified after {data["verification"]["prefix_frames"]} earlier batches · '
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
