"""Self-contained SVG views of a selected pair's ledger and order credits."""

from html import escape
from math import fsum

PLATFORM_COLORS = (
    "#2875ec", "#e96619", "#00957f", "#9554df", "#dd3972", "#0288b6", "#8b9b21", "#b55d44",
    "#5860c8", "#c08809", "#268847", "#bc4fb4", "#407e97", "#b43639", "#616f23", "#745886",
)


def _graphic(title, height, content):
    return (f'<figure style="margin:16px 0;break-inside:avoid"><figcaption><b>{escape(title)}</b></figcaption>'
            f'<svg role="img" aria-label="{escape(title)}" viewBox="0 0 660 {height}" width="100%" '
            f'font-size="13" fill="#172b45">{"".join(content)}</svg></figure>')


def _bars(title, rows):
    """Each row has a label, a start, an end and a displayed value."""
    lower = min(0, *(min(a, b) for _, a, b, _ in rows))
    upper = max(0, *(max(a, b) for _, a, b, _ in rows))

    def x(amount):
        return 155 + 385 * (amount - lower) / (upper - lower or 1)

    height = 28 * len(rows) + 14
    content = [f'<path d="M{x(0)} 4V{height}" stroke="#64748b"/>']
    for i, (name, start, end, total) in enumerate(rows):
        y = 10 + i * 28
        amount = f"{end:.4f}" if total else f"{end-start:+.4f}"
        color = "#2264bf" if total else "#00846e" if end > start else "#bc5f30"
        width = max(1, abs(x(end) - x(start))) if end != start else 0
        if i and not total:
            content.append(f'<path d="M{x(start)} {y-11}v11" stroke="#8999ac" stroke-dasharray="2 2"/>')
        content.append(f'<text x="4" y="{y+13}">{escape(name)}</text>'
                       f'<rect x="{x(min(start, end))}" y="{y}" width="{width}" '
                       f'height="17" fill="{color}"/><text x="655" text-anchor="end" y="{y+13}">{amount}</text>')
    return _graphic(title, height, content)


def _waterfall(data, a, b, names):
    changes = []
    for pid, parcel in data["parcels"].items():
        left = a["orders"].get(pid, {}).get("profit")
        right = b["orders"].get(pid, {}).get("profit")
        if left is not None and right is not None and left != right and not parcel.get("identity_conflict"):
            changes.append((parcel["label"], right - left))
    changes.sort(key=lambda row: -abs(row[1]))
    if len(changes) > 6:
        changes[6:] = [("Other orders", fsum(amount for _, amount in changes[6:]))]
    unlinked = b["unattributed"] - a["unattributed"]
    if not data["restricted"] and unlinked:
        changes.append(("Unattributed", unlinked))
    rows = [(names[0], 0, a["profit"], True)]
    value = a["profit"]
    for name, change in changes:
        rows.append((name, value, value + change, False))
        value += change
    if abs(b["profit"] - value) > 1e-9:
        rows.append(("Reconciliation gap", value, b["profit"], False))
    rows.append((names[1], 0, b["profit"], True))
    return _bars("Order waterfall · OP", rows)


def _cumulative(a, b, names):
    values = [[0, *(row["profit"] for row in scope["timeline"])] for scope in (a, b)]
    lo, hi = min(map(min, values)), max(map(max, values))

    def y(v):
        return 171 - 137 * (v - lo) / (hi - lo or 1)

    content = [f'<path d="M96 {y(0)}H644" stroke="#94a3b8"/>',
               f'<text x="3" y="38">{hi:.4f}</text><text x="3" y="175">{lo:.4f}</text>']
    for i, series in enumerate(values):
        path = " ".join(f"{96 + 548 * j/(len(series)-1)},{y(v)}" for j, v in enumerate(series))
        color = ("#2264bf", "#bd5b35")[i]
        dash = ' stroke-dasharray="6 3"' if i else ""
        content.append(f'<polyline points="{path}" stroke="{color}" fill="none" stroke-width="2.5"{dash}/>'
                       f'<text x="{96+i*270}" y="18" fill="{color}">{escape(names[i])} · {series[-1]:.4f}</text>')
    timeline = a["timeline"]
    content.append(f'<text x="96" y="191">Before B{timeline[0]["batch"]}</text>'
                   f'<text x="644" text-anchor="end" y="191">B{timeline[-1]["batch"]}</text>')
    return _graphic("Cumulative OP · selected batches", 200, content)


def _flows(edges, name, largest):
    if not edges:
        return ""
    platforms = sorted({p for e in edges for p in (e["origin"], e["serving"])})
    positions = {p: 25 + 36 * i for i, p in enumerate(platforms)}
    content = []
    for edge in edges:
        left, right = edge["origin"], edge["serving"]
        width = 14 * edge["count"] / largest
        color = PLATFORM_COLORS[(int(left[1:]) - 1) % len(PLATFORM_COLORS)]
        content.append(f'<path d="M80 {positions[left]} C310 {positions[left]} 350 {positions[right]} '
                       f'580 {positions[right]}" stroke="{color}" stroke-width="{width}" opacity=".7" fill="none">'
                       f'<title>{escape(left)} → {escape(right)} · {edge["count"]}</title></path>')
    for platform, y in positions.items():
        sent, served = (sum(e["count"] for e in edges if e[key] == platform) for key in ("origin", "serving"))
        content.append(f'<text x="4" y="{y+4}">{escape(platform)} · {sent}</text>'
                       f'<text x="655" text-anchor="end" y="{y+4}">{served} · {escape(platform)}</text>')
    return _graphic(f"{name} · Origin → Serving · width by commitments", 36 * len(platforms) + 12, content)


def comparison_charts(data):
    methods = {m["scope"]["run_id"]: (group, m) for group in data["groups"]
               for m in group["methods"] if m.get("scope")}
    lens = data.get("lens")
    if lens:
        if any(lens.get(k) not in methods for k in ("base", "target")):
            return "<p>Selected comparison unavailable. Restore the cited runs to see this pair.</p>"
        pair = [methods[lens[k]] for k in ("base", "target")]
    else:
        pair = []
        for group in data["groups"]:
            if data["seed"] not in group["seeds"] or len(group["methods"]) < 2:
                continue
            pair = sorted([(group, m) for m in group["methods"] if m.get("scope")],
                          key=lambda item: item[1]["algorithm"] != group["baseline"])[:2]
            if len(pair) == 2:
                break
        if len(pair) != 2:
            return ""
    a, b = (m["scope"] for _, m in pair)
    if a["profit"] is None or b["profit"] is None:
        return "<p>Incomplete ledger coverage for this comparison.</p>"
    names = [m["algorithm"] for _, m in pair]
    matched = pair[0][0] is pair[1][0] and data["seed"] in pair[0][0]["seeds"]
    kind = "Matched inputs" if matched else "Descriptive only · excluded from paired estimates"
    figures = [_cumulative(a, b, names)]
    prior = {p["platform"]: p["profit"] for p in a["platforms"]}
    rows = [(p["platform"], 0, p["profit"] - prior[p["platform"]], False)
            for p in b["platforms"] if p["platform"] in prior]
    if rows:
        figures.append(_bars("Platform contributions · Δ OP", rows))
    if not a["legacy"] and not b["legacy"]:
        figures.append(_waterfall(data, a, b, names))
        flows = [[e for e in scope["flow"] if e["origin"] != e["serving"]] for scope in (a, b)]
        largest = max((e["count"] for edges in flows for e in edges), default=0)
        figures.extend(_flows(edges, name, largest) for edges, name in zip(flows, names))
    return (f'<h2>{escape(names[1])} − {escape(names[0])} · {b["profit"]-a["profit"]:+.4f} OP</h2>'
            f'<p>{kind}</p><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,490px),1fr));'
            f'gap:20px">{"".join(figures)}</div>')
