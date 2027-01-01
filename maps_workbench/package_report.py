"""Offline entry point. All links refer to files next to the report."""

from html import escape

from .profit_report import _clock


def _cell(value):
    if value is None:
        return "—"
    return escape(f"{value:,.4f}" if isinstance(value, float) else str(value))


def _table(titles, rows):
    head = "".join(f"<th>{_cell(t)}</th>" for t in titles)
    body = "".join("<tr>" + "".join(f"<td>{_cell(x)}</td>" for x in row) + "</tr>" for row in rows)
    return f"<div><table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></div>"


def render(view, data, costs, notes, needs, files):
    question = (view.get("question") or {}).get("text", "")
    pid = costs["parcel_id"]
    label = (data["parcels"].get(pid) or {}).get("label", pid)
    batch = data["focus"].get("batch")
    actions = {row["run_id"]: row["action"] for row in data["decisions"]}
    methods = []
    for group in data["groups"]:
        for item in group["methods"]:
            scope = item.get("scope")
            if not scope:
                continue
            order = scope["orders"].get(pid, {})
            chosen = actions.get(scope["run_id"]) or next(
                (
                    e.get("action")
                    for e in order.get("events", [])
                    if e["type"] == "decision" and e["frame"] == batch
                ),
                None,
            )
            methods.append(
                [
                    item["algorithm"],
                    group["mechanism"],
                    group["baseline"],
                    chosen,
                    order.get("status"),
                    order.get("profit"),
                    scope["profit"],
                    scope["gap"],
                ]
            )
    queries = []
    for q in costs["queries"]:
        result = "Different" if not q["matched"] else ("See notes" if q["diagnostics"] else "Matched")
        notes.extend(q["diagnostics"])
        for path in ("scan", "index", "reuse"):
            r = q[path]
            queries.append(
                [
                    q["kind"],
                    result,
                    path,
                    r["blocks_read"],
                    r["bytes_read"],
                    r.get("built_blocks", 0),
                    round(r["query_ms"], 3),
                ]
            )
    links = " ".join(f'<a href="{name}">{name}</a>' for name in sorted(files))
    warnings = "".join(f"<p>{escape(w)}</p>" for w in dict.fromkeys(notes))
    required = "".join(f"<li>{escape(n)}</li>" for n in needs)
    title = escape(view["title"])
    parcel = f" · {_cell(label)}" if label else ""
    frame = f" · Batch {batch}" if batch else ""
    ledger = costs["ledger_window"]
    interval = f'[{_clock(ledger["start_s"])}, {_clock(ledger["end_s"])})'
    window = costs["query_window"]
    coverage = ""
    if window:
        coverage = (
            f'Window queries cover [{_clock(window["start_s"])}, {_clock(window["end_s"])}) '
            'across all orders on the selected ledgers.'
        )
        if window["end_s"] < ledger["end_s"]:
            coverage += " The earliest condition cutoff limits the common interval."
    elif costs["common_end_s"] is not None:
        coverage = (
            f'Window query omitted. The selected interval starts at or after the earliest '
            f'condition cutoff of {_clock(costs["common_end_s"])}.'
        )
    instructions = ""
    if "experiment.json" in files:
        instructions = """<p>In an installed MAPS workspace, choose Experiments → Import spec and select
        <a href="experiment.json">experiment.json</a>. Review the settings before running.
        Or use <code>python -m mpcs experiment --spec experiment.json</code> from this directory.
        Running creates new attempts. Review the implementation versions in runs.json before comparing.</p>"""
    return f"""<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title>
<style>
body{{font:15px/1.55 system-ui;margin:4vh auto;max-width:1060px;padding:0 3vw;color:#162f47}}
header{{border-top:4px solid #2667e7}}h1{{font-size:30px;margin:14px 0 6px}}h2{{font-size:19px;margin-top:25px}}
nav{{display:flex;gap:8px;flex-wrap:wrap}}a{{color:#1549a1;background:#edf4ff;padding:5px 10px;border-radius:6px}}
div{{overflow:auto}}table{{width:100%;font-size:14px;border-collapse:collapse}}td,th{{white-space:nowrap;
padding:8px;text-align:left;border-bottom:1px solid #d8e2ef;font-variant-numeric:tabular-nums}}
th{{background:#eff5fd}}small{{color:#42627f}}aside{{color:#8d4a12}}p,li{{overflow-wrap:anywhere}}
</style><body><header><h1>{title}</h1><small>MAPS · {_cell(data["experiment"])} · Seed {data["seed"]}
{parcel}{frame}</small><h2>{escape(question)}</h2><p>{escape(view["notes"])}</p></header>
<nav>{links}</nav><aside>{warnings}</aside>
<h2>Recorded outcomes</h2>
<p>Actions refer to the selected batch. OP follows the saved ledger filters for {interval}.
Deltas use each group's baseline. A dash marks an unavailable or inapplicable value.</p>
{_table(["Method", "Mechanism", "Baseline", "Action", "Outcome", "Order OP", "Selected OP", "Δ OP"], methods)}
<p>Each receipt confirms service. Only the original posting counts toward OP.
For a two-history finding, histories.html shows the separate trials and their immediate results.</p>
<h2>Evidence queries at export</h2>
<p>Each path uses the same recorded attempts. {coverage}
Index reads may include construction. Reuse is a subsequent request in this process.</p>
{_table(["Question", "Agreement", "Path", "Replay blocks", "Bytes read", "Built blocks", "Server ms"], queries)}
<h2>Reproduction inputs</h2>
<ul>{required or "<li>Built-in Synthetic workload and installed methods.</li>"}</ul>{instructions}
<p>This package contains observations, configuration and study notes. Check sharing permissions for
the included records. Source datasets, network files and model weights remain in the original workspace.</p>
</body></html>"""
