"""Standalone evidence tables from the same scoped credits used by the workbench."""

import csv
import json
from html import escape
from io import StringIO
from urllib.parse import urlencode

from .profit_charts import comparison_charts


def _text(value):
    return json.dumps(value, ensure_ascii=False) if isinstance(value, (dict, list)) else value


def _tables(data):
    if data["decisions"]:
        parcel = data["parcels"][data["focus"]["parcel"]]
        second = data["decisions"][0]["decision_time_s"]
        yield f'Pool actions · {parcel["label"]} · {_clock(second)}', data["decisions"]
    yield "Research question", [data["question"]] if data["question"] else []
    if data.get("archived"):
        history = []
        for run_id, rows in data["archived"].items():
            for row in rows:
                detail = row.get("details", {})
                award = next(iter(detail.get("awards", ())), {})
                history.append({
                    "run_id": run_id, "parcel_id": data["focus"]["parcel"], "batch": row["batch"],
                    "decision_time_s": row["decision_time_s"], "action": row.get("action"),
                    "outcome": detail.get("outcome"), "winner": award.get("winner"),
                    "payment": award.get("payment"), "origin_credit": detail.get("item_utility"),
                    "assignment_id": row["assignment_id"], "origin_receipt": detail.get("origin_receipt"),
                    "serving_receipt": detail.get("serving_receipt"),
                })
        yield "Archived parcel history", history
    yield "Selection", [dict(**data["filters"], **data["window"], focus=data["focus"], lens=data.get("lens"),
                             missing_methods=data["missing_methods"], missing_runs=data["missing_runs"])]
    for group in data["groups"]:
        stats, samples, summaries, platforms, parcels, credits, timeline, entries, events, flows = ([] for _ in range(10))
        name = f'{group["mechanism"]} · {group["mode"].replace("_", " ")}'
        if group["owner"]:
            name += f' · {group["owner"]}'
        if group["future_orders"]:
            name += " · Future orders"
        for method in group["methods"]:
            meta = {"method": method["algorithm"], "baseline": group["baseline"]}
            for metric, values in method["differences"].items():
                if method["algorithm"] != group["baseline"]:
                    stats.append(dict(**meta, metric=metric, **values))
            for sample in method["samples"]:
                samples.append(dict(**meta, seed=sample["seed"], status=sample["status"], run_id=sample["id"],
                                    paired=sample["seed"] in group["seeds"],
                                    **{k: sample.get(k) for k in sample["delta"]},
                                    **{"delta_" + k: v for k, v in sample["delta"].items()}))
            if "scope" not in method:
                continue
            result = method["scope"]
            meta["run_id"] = result["run_id"]
            fields = ("profit", "gap", "ledger", "attributed", "unattributed", "ledger_total", "summary_gap",
                      "unattributed_gap", "residual", "residual_gap", "reposition_cost", "diagnostics")
            summaries.append(dict(**meta, **{k: result[k] for k in fields}))
            flows.extend({**meta, "origin": edge["origin"], "serving": edge["serving"], **item}
                         for edge in result["flow"] for item in edge["orders"])
            platforms.extend({**meta, **row} for row in result["platforms"])
            timeline.extend({**meta, **row} for row in result["timeline"])
            entries.extend({**meta, **row} for row in result["entries"])
            for pid, row in result["orders"].items():
                parcel = data["parcels"][pid]
                parcels.append({**meta, **parcel, **{k: row[k] for k in (
                    "status", "serving", "vehicle_id", "batch", "profit", "gap", "assignment_id", "payment",
                    "travel_cost", "contract")}})
                keys = {**meta, "label": parcel["label"], "parcel_id": pid, "assignment_id": row["assignment_id"]}
                credits.extend({**keys, **credit} for credit in row["all_credits"])
                for e in row["events"]:
                    events.append({**keys, "batch": e["frame"], "event": e["type"], "event_time_s": e["sim_time_s"],
                                   "line": e["line"], "record": e})
        for title, rows in (
            ("Selected OP", summaries), ("Platform ledger", platforms), ("Order contributions", parcels),
            ("Order credits", credits), ("Assignment flows", flows), ("Decision batches", timeline),
            ("Paired differences", stats),
            ("Full runs", samples), ("Excluded seeds", group["excluded"]), ("Ledger entries", entries),
            ("Order events", events),
        ):
            if rows:
                yield f"{title} · {name}", rows
    yield "Run versions", data["sources"]
    yield "Metric definitions", [dict(metric=k, **data["registry"][k]) for k in ("profit", "assignment_rate", "bpt_s")]


def export_csv(data):
    buf = StringIO(newline="")
    tables = list(_tables(data))
    meta = {"experiment_id": data["experiment_id"], "view": data["view"], "selected_seed": data["seed"],
                "notes": data["notes"], "filters": _text(data["filters"]), "metric_version": data["registry"]["profit"]["version"]}
    fields = dict.fromkeys(k for _, rows in tables for row in rows for k in row)
    writer = csv.DictWriter(buf, fieldnames=["section", *meta, *fields])
    writer.writeheader()
    for section, rows in tables:
        for row in rows:
            writer.writerow(dict(section=section, **meta, **{k: _text(v) for k, v in row.items()}))
    return buf.getvalue()


def _cell(value):
    return "—" if value is None else escape(str(_text(value)))


def _clock(second):
    return f"{second // 3600:02d}:{second // 60 % 60:02d}:{second % 60:02d}"


def _sample_table(group):
    values = []
    for method in group["methods"]:
        if method["algorithm"] == group["baseline"]:
            continue
        samples = [s for s in method["samples"] if s["delta"]["profit"] is not None]
        if not samples:
            continue
        changes = [s["delta"]["profit"] for s in samples]
        note = " · Sign reversal" if min(changes) < 0 < max(changes) else ""
        cells = " · ".join(f'Seed {s["seed"]} <b>{s["delta"]["profit"]:+.4f}</b>' for s in samples)
        values.append(f'<p>{_cell(method["algorithm"])} · {cells} · Mean '
                      f'<b>{method["differences"]["profit"]["mean"]:+.4f}</b> (n = {len(samples)}){note}</p>')
    if not values:
        return ""
    return f'<h3>Full runs vs {_cell(group["baseline"])}</h3>' + "".join(values)


def export_html(data, base_url):
    params = {"view": data["view"]} if data["view"] else {}
    params["pins"] = _text({r.get("variant_id") or r["algorithm"]: r["id"]
                            for r in data["sources"] if r["seed"] == data["seed"]})
    state = {"filters": data["filters"], "baselines": {g["key"]: g["baseline"] for g in data["groups"]},
                 "focus": data["focus"], "lens": data.get("lens")}
    if not data["view"]:
        state["selection"] = [r["id"] for r in data["sources"]]
    link = f'{base_url}#runs/{data["run_id"]}/profit?' + urlencode({**params, "restore": _text(state)})
    reopen = f' · <a href="{escape(link)}">Reopen this comparison</a>' if base_url else ""
    title = _cell(data["experiment"])
    filters = data["filters"]
    html = [f"""<!doctype html><html lang="en"><meta charset="utf-8"><title>OP evidence · {title}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{{font:14px/1.6 system-ui;color:#172b45;max-width:1240px;margin:3vw auto;padding:0 3vw}}
h1{{font-size:30px;letter-spacing:-.04em;line-height:1.2}}h2{{font-size:17px;margin:24px 0 6px}}
h3{{margin:0;font-size:14px}}aside{{background:#eef4ff;padding:14px 20px;margin:14px 0}}
aside p{{margin:4px 0}}aside h2{{margin:0 0 8px;font-size:22px}}b{{color:#173f85}}
p{{color:#495b73;max-width:105ch}}a{{color:#184fb8}}header{{border-top:4px solid #2057cb}}
section{{overflow:auto;max-height:55vh}}table{{border-collapse:collapse;width:100%;font-size:13px}}
td,th{{border-bottom:1px solid #dce3ea;padding:7px 12px;text-align:left;white-space:nowrap;font-variant-numeric:tabular-nums}}
th{{background:#eef4ff;color:#204287;position:sticky;top:0}}td:first-child{{font-weight:600}}
tr:hover{{background:#f5f8fe}}summary{{cursor:pointer;margin-top:20px;color:#184fb8}}
@media print{{section{{overflow:visible;max-height:none}}td,th{{white-space:normal;overflow-wrap:anywhere;padding:3px}}
table{{table-layout:fixed;font-size:9px}}}}</style><body>
<header><h1>{title}</h1><p>Operating profit · Seed {data["seed"]} · {_cell(data["registry"]["profit"]["version"])}
{reopen}</p></header>"""]
    if data.get("variant_name"):
        html.append(f'<h2>Condition · {_cell(data["variant_name"])}</h2>')
    if data["question"]:
        html.append(f'<h2>{_cell(data["question"].get("text"))}</h2>')
    if data["notes"]:
        html.append(f'<p>Research notes · {_cell(data["notes"])}</p>')
    scope = [f'{_clock(filters["start_s"])}–{_clock(filters["end_s"])} (end excluded)',
             filters["platform"] or "All evaluated ledgers", filters["region"], filters["parcel_type"],
             filters["status"], "Pool disagreements" if filters["divergent"] else "",
             f'{len(data["parcels"])} of {data["sample_size"]} orders']
    html.append("<p>" + " · ".join(_cell(v) for v in scope if v) + "</p>")
    html.append(comparison_charts(data))
    for group in data["groups"]:
        results = []
        for m in group["methods"]:
            gap = m.get("scope", {}).get("gap")
            if gap is not None:
                results.append(f'{_cell(m["algorithm"])} {gap:+.4f}')
        if results:
            html.append(f'<aside><h2>{", ".join(results)} OP vs {_cell(group["baseline"])}</h2>'
                        f'{_sample_table(group)}</aside>')
    html.append("""<details><summary>How to read these results</summary>
<p>Times in tables are seconds since midnight. A platform filter selects its
ledger. Region and type select origin orders. Status matches the final recorded outcome in any method.
The divergence filter selects orders with a pool disagreement at any batch.</p>
<p>Selected OP uses ledger increments, or linked credits when filtering orders. Ledger, attributed and
unattributed amounts cover the entire selected time and platform range. Summary gap is full recorded OP
minus all ledger increments. Component differences compare individual ledger entries with credited amounts.
Only credits marked in scope contribute to selected OP. Transfers appear once in each party’s gain.
Receipts document service after the commitment. Repositioning cost is shown separately from OP.
Accounting differences alone do not establish the effect of an earlier decision.</p>
<p>Full-run differences subtract the baseline on each common successful seed. SD and two-sided
95% Student t intervals use those differences and require at least two seeds. Rates use fractions,
times use seconds. A dash denotes unavailable data or a reference method. Event lines count from 1
in the run’s events.jsonl. Select a batch to inspect its recorded facts in MAPS.</p></details>""")
    for section, rows in _tables(data):
        if not rows:
            continue
        long = section.startswith(("Ledger entries", "Order events", "Run versions", "Decision batches",
                                   "Selection", "Research question"))
        if long:
            html.append(f"<details><summary>{_cell(section)} · {len(rows)}</summary>")
        else:
            html.append(f"<h2>{_cell(section)}</h2>")
        html.append("<section><table><tr>")
        fields = sorted(rows[0], key=lambda k: k in ("run_id", "parcel_id", "assignment_id", "id"))
        html.extend(f"<th>{_cell(k.replace('_', ' ').capitalize())}</th>" for k in fields)
        html.append("</tr>")
        for row in rows:
            html.append("<tr>")
            for k in fields:
                value = _cell(row[k])
                if isinstance(row[k], float):
                    value = f'<span title="{value}">{row[k]:.4f}</span>'
                if k in ("run_id", "id"):
                    value = f'<span title="{value}">{value[:8]}</span>'
                if base_url and k == "batch" and row[k] is not None:
                    pool = section.startswith("Pool actions") or row.get("event") == "decision"
                    query = dict(**params, batch=row[k], stage=1 if pool else 4)
                    if row.get("parcel_id"):
                        query["parcel"] = row["parcel_id"]
                    href = f'{base_url}#runs/{row["run_id"]}/simulation?' + urlencode(query)
                    value = f'<a href="{escape(href)}">{value}</a>'
                html.append(f"<td>{value}</td>")
            html.append("</tr>")
        html.append("</table></section>")
        if long:
            html.append("</details>")
    return "".join(html) + "</body></html>"
