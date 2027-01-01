"""Read decision frames and reconcile engine events against completed runs."""

import json
from bisect import bisect_right
from collections import Counter, defaultdict
from functools import lru_cache
from math import fsum, isclose
from pathlib import Path

from . import frame_index, replay, runs
from .spec import TARGET

COMPONENTS = {
    "local_profit": "local_utility_amount",
    "origin_profit": "origin_cross_utility_amount",
    "serving_profit": "serving_cross_utility_amount",
    "dropoff_profit": "dropoff_operational_utility_amount",
}
COUNTS = ("local_count", "cross_count", "collected", "unloaded", "expired")
EVENTS = {"assignment", "lifecycle", "dynamics", "ledger_delta", "distance", "reposition", "batch_timing"}
ORDER_EVENTS = {
    "assignment", "item_economic_attribution", "origin_receipt", "serving_receipt", "decision",
    "outcome", "lifecycle", "decision_evidence", "auction_attempts", "intent_candidates",
    "valid_bids", "platform_bids", "courier_bids", "awards", "local_options", "local_matches",
}
MILESTONES = {
    "pickup_collected": "collected", "pickup_unloaded": "unloaded", "dropoff_delivered": "delivered",
}


def _recorded_batches(records, owner, end):
    previous = Counter()
    for record in records:
        if record["decision_time_s"] >= end:
            break
        ledger = record["ledger_breakdown_by_platform"][owner]
        totals = {k: record[k] for k in COUNTS}
        totals.update({k: ledger[field] for k, field in COMPONENTS.items()})
        yield {
            "time_s": record["decision_time_s"],
            "timing": record["bpt_s"] if record["has_target_batch"] else None,
            "rows": {owner: {k: value - previous[k] for k, value in totals.items()}},
        }
        previous = totals


def _event_batches(path, catalog, platforms, first, end, step, orders):
    """Assign ledger deltas and lifecycle changes to the originating decision frame."""
    batches = [
        {"time_s": second, "timing": None, "rows": {p: Counter() for p in platforms},
             "ledger": Counter(), "entries": {}, "timings": 0, "activity": [], "assignments": []}
        for second in range(first, end, step)
    ]
    if not path.exists():
        return batches
    with path.open(encoding="utf-8") as stream:
        for number, line in enumerate(stream, 1):
            event = json.loads(line)
            kind = event["type"]
            # Fulfilment can follow the target cutoff. Keep its event reference without extending OP.
            if event.get("parcel_id") in catalog and (
                kind in ORDER_EVENTS or event.get("event_type") in MILESTONES
            ):
                orders[event["parcel_id"]].append({"line": number, **event})
            if event["frame"] > len(batches) or kind not in EVENTS:
                continue
            frame = batches[event["frame"] - 1]
            if kind == "batch_timing":
                frame["timings"] += 1
                if event["has_target_batch"]:
                    frame["timing"] = event["bpt_s"]
            elif kind in ("distance", "reposition", "ledger_delta"):
                platform = event["platform_id"]
                if platform not in frame["rows"]:
                    continue
                row = frame["rows"][platform]
                if kind == "distance":
                    row["distance_km"] += event["distance_km"]
                elif kind == "reposition":
                    row["reposition_cost"] += event["cost_amount"]
                else:
                    frame["ledger"][platform] += 1
                    frame["entries"][platform] = {"line": number, **event}
                    for name, field in COMPONENTS.items():
                        row[name] += event[field]
            else:
                pid = event["parcel_id"]
                if pid not in catalog:
                    # The target catalog contains pickups only, but its ledger also includes drop-offs.
                    if (event.get("event_type") == "dropoff_delivered"
                            and event["platform_id"] in frame["rows"]):
                        frame["rows"][event["platform_id"]]["delivered"] += 1
                    continue
                origin = catalog[pid]["origin"]
                row = frame["rows"][origin]
                if kind == "assignment":
                    serving = event["serving_platform_id"]
                    frame["assignments"].append(event)
                    metric = "local_count" if origin == serving else "cross_count"
                    row["wait_s"] += event["committed_time_s"] - catalog[pid]["arrival_s"]
                    if serving in frame["rows"]:
                        frame["rows"][serving]["cost"] += event["frozen_travel_cost_amount"]
                elif kind == "lifecycle":
                    if event["to_status"] != "expired" or event["parcel_type"] != "pickup":
                        continue
                    metric = "expired"
                else:
                    metric = MILESTONES.get(event["event_type"])
                    if not metric:
                        continue
                row[metric] += 1
                frame["activity"].append((pid, metric))
    return batches


@lru_cache(maxsize=6)
def _read(root: Path, key: str, modified: tuple):
    return _read_sources(root, key)


def _read_sources(root, key, scan_stats=None):
    meta, catalog = frame_index.read_catalog(root, key, scan_stats, scan=scan_stats is not None)
    if not meta and key.startswith("preset:"):
        _, raw = replay._source(key)
        meta = raw["meta"]
    elif not meta:
        run = runs.get_run(root, key)
        settings, summary = run["settings"], run["summary"]
        meta = {
            "settings": settings, "analysis_end_s": summary["analysis_end_s"],
            "platforms": list(summary["profit_by_platform"]),
            "primary_platform": settings["primary_platform"] if settings["mode"] == TARGET else None,
        }
    settings, owner = meta["settings"], meta["primary_platform"]
    end = meta["analysis_end_s"]
    platforms = [owner] if owner else meta["platforms"]
    if owner:
        catalog = {pid: p for pid, p in catalog.items() if p["origin"] == owner}
    orders = defaultdict(list)
    if key.startswith("preset:"):
        _, raw = replay._source(key)
        initial = raw["batches"][0]
        first = initial["decision_time_s"]
        step = initial["time_s"] - first
        batches = list(_recorded_batches(raw["batches"], owner, end))
    else:
        step = settings["step_size_s"]
        hour, minute = map(int, settings["window_start"].split(":"))
        first = 3600 * hour + 60 * minute
        events = root / "runs" / key / "events.jsonl"
        batches = _event_batches(events, catalog, platforms, first, end, step, orders)
        if scan_stats is not None and events.exists():
            scan_stats["bytes_read"] += events.stat().st_size
    return catalog, batches, platforms, meta["platforms"], first, end, step, orders


def read_facts(root, run, *, scan_stats=None):
    key = run["id"]
    if scan_stats is not None:
        return _read_sources(root, key, scan_stats)
    path = root / "runs" / key / "events.jsonl"
    shared = path.with_name("shared.json.gz")
    if run.get("preset"):
        name = key.split(":")[1]
        path = replay.LATEST if name == "latest" else replay.PRESET_ROOT / name / "manifest.json.gz"
        shared = path if name == "latest" else path.with_name("shared.json.gz")
    return _read(root, key, tuple(p.stat().st_mtime_ns if p.exists() else None for p in (path, shared)))


def _timeline(batches, platforms):
    timeline = []
    running = 0.0
    for batch in batches:
        rows = [batch["rows"][p] for p in platforms]
        delta = fsum(row.get(k, 0.0) for row in rows for k in COMPONENTS)
        assigned = sum(row.get("local_count", 0) + row.get("cross_count", 0) for row in rows)
        running += delta
        timeline.append({"time_s": batch["time_s"], "profit": running, "delta": delta, "assigned": assigned})
    return timeline


def _aggregate(batches, catalog, platforms, legacy):
    pickups = Counter(
        item["origin"] for item in catalog.values() if item.get("parcel_type", "pickup") == "pickup"
    )
    rows = []
    fields = [*COMPONENTS, *COUNTS, "distance_km", "wait_s", "delivered", "cost"]
    for platform in platforms:
        row = {name: fsum(b["rows"][platform].get(name, 0) for b in batches) for name in fields}
        row.update(platform=platform, total=pickups[platform],
                   profit=fsum(row[k] for k in COMPONENTS), assigned=row["local_count"] + row["cross_count"])
        row["assignment_rate"] = row["assigned"] / row["total"] if row["total"] else 0.0
        if legacy:
            row.update(distance_km=None, cost=None, delivered=None, wait_s=None)
        rows.append(row)

    metrics = {k: sum(row[k] for row in rows) if rows[0][k] is not None else None
               for k in (*COUNTS, "delivered", "distance_km", "cost", "assigned", "total")}
    timings = [b["timing"] for b in batches if b["timing"] is not None]
    metrics.update(
        profit=fsum(row["profit"] for row in rows),
        assignment_rate=metrics["assigned"] / metrics["total"] if metrics["total"] else 0.0,
        bpt_s=fsum(timings) / len(timings) if timings else 0.0,
        active_batches=len(timings),
        mean_wait_s=(fsum(row["wait_s"] for row in rows) / metrics["assigned"]
                     if metrics["assigned"] and not legacy else None),
    )
    timeline = _timeline(batches, platforms)
    minutes = defaultdict(float)
    for frame in timeline:
        minutes[frame["time_s"] // 60 * 60] += frame["delta"]
    return metrics, rows, timeline, [{"time_s": k, "profit": v} for k, v in minutes.items()]


def _reconcile(batches, summary, metrics, rows, minutes):
    differences = []
    for field in ("profit", "assignment_rate", "bpt_s", "assigned", "total", *COUNTS):
        if not isclose(metrics[field], summary[field], abs_tol=1e-9):
            differences.append(field)
    for row in rows:
        platform = row["platform"]
        if not isclose(row["profit"], summary["profit_by_platform"][platform], abs_tol=1e-9):
            differences.append(f"{platform} profit")
        if any(b["ledger"][platform] != 1 for b in batches):
            differences.append(f"{platform} ledger coverage")
    if any(b["timings"] != 1 for b in batches):
        differences.append("frame coverage")
    if not isclose(fsum(item["profit"] for item in minutes), summary["profit"], abs_tol=1e-9):
        differences.append("minute total")
    return {"status": "mismatch" if differences else "matched", "differences": differences,
                "event_profit": metrics["profit"], "summary_profit": summary["profit"]}


def assignment_flows(assignments):
    grouped = defaultdict(list)
    for event in assignments:
        grouped[event["origin_platform_id"], event["serving_platform_id"]].append({
            "parcel_id": event["parcel_id"], "assignment_id": event["assignment_id"],
            "batch": event["frame"], "payment": event.get("cross_payment_amount"),
        })
    edges = []
    for (origin, serving), orders in sorted(grouped.items()):
        payment = None
        if all(order["payment"] is not None for order in orders):
            payment = fsum(order["payment"] for order in orders)
        edges.append({"origin": origin, "serving": serving, "count": len(orders),
                      "orders": orders, "payment": payment})
    return edges


def _density(points, cell=None):
    """Assign arrivals once with inclusive outer bounds and half-open interior cells."""
    if not points:
        return [] if cell is not None else None
    edges, axes = [], []
    for values, n in zip(zip(*points.values()), (24, 14)):
        lo, hi = min(values), max(values)
        bounds = [lo + (hi - lo) * i / n for i in range(n)] + [hi] if lo < hi else [lo, hi]
        edges.append(bounds)
        axes.append([(a + b) / 2 for a, b in zip(bounds, bounds[1:])])
    bins = defaultdict(list)
    for pid, point in points.items():
        x, y = (bisect_right(axis, value, hi=len(axis) - 1) - 1 for axis, value in zip(edges, point))
        bins[x, y].append(pid)
    if cell is not None:
        return bins[cell]
    lon, lat = edges
    return {
        "longitude": axes[0], "latitude": axes[1],
        "cells": [[x, y, len(members)] for (x, y), members in bins.items()],
        "bins": [{"x": x, "y": y, "count": len(members), "representative": members[0],
                  "bounds": [lon[x], lat[y], lon[x+1], lat[y+1]]} for (x, y), members in bins.items()],
    }


def _parcel_view(batches, catalog, platforms, start, end, region, parcel_type, legacy, cell=None):
    regions = sorted({p["region"] for p in catalog.values() if p.get("region")})
    types = sorted({p.get("parcel_type", "pickup") for p in catalog.values()})
    if (region and region not in regions) or (parcel_type and parcel_type not in types):
        raise ValueError("Select an available region and parcel type")
    parcels = {
        pid: item for pid, item in catalog.items()
        if item["origin"] in platforms and (not region or item.get("region") == region)
        and (not parcel_type or item.get("parcel_type", "pickup") == parcel_type)
    }
    points = {pid: p["point"] for pid, p in parcels.items() if start <= p["arrival_s"] < end}
    if cell is not None:
        return _density(points, cell)
    view = {"regions": regions, "types": types, "arrivals": len(points), "density": _density(points)}
    if not legacy:
        counts = Counter(metric for b in batches for pid, metric in b["activity"] if pid in parcels)
        view["activity"] = {k: counts[k] for k in (*COUNTS, "delivered")}
    return view


def run_view(root, run, start_s=None, end_s=None, platform="", region="", parcel_type="", include_overview=False,
             cell=None):
    legacy = run.get("preset", False)
    catalog, frames, platforms, platform_order, first, limit, step, _ = read_facts(root, run)
    if not catalog and run["summary"]["total"]:
        raise ValueError("The order catalog is unavailable. Open OP gap to inspect the recorded ledger.")
    start = first if start_s is None else start_s
    end = limit if end_s is None else end_s
    if not first <= start < end <= limit or (start-first) % step or (end != limit and (end-first) % step):
        raise ValueError("Select a nonempty range of decision frames inside the analysis window")
    if platform and platform not in platforms:
        raise ValueError("Select a platform in this evaluation profile")

    selected = [platform] if platform else platforms
    batches = [b for b in frames if start <= b["time_s"] < end]
    parcels = _parcel_view(batches, catalog, selected, start, end, region, parcel_type, legacy, cell)
    if cell is not None:
        return {"orders": [
            {"parcel_id": pid, "batch": (catalog[pid]["arrival_s"] - first) // step + 1,
             **{k: catalog[pid][k] for k in ("label", "point", "origin", "arrival_s")}}
            for pid in parcels
        ]}
    all_metrics, all_rows, timeline, minutes = _aggregate(frames, catalog, platforms, legacy)
    reconciliation = ({"status": "legacy"} if legacy else
                      _reconcile(frames, run["summary"], all_metrics, all_rows, minutes))
    context = {}
    if include_overview and len(batches) < len(frames):
        context["batch_overview"] = _timeline(frames, selected) if platform else timeline
    if len(batches) == len(frames) and not platform:
        metrics, rows = all_metrics, all_rows
    else:
        metrics, rows, timeline, minutes = _aggregate(batches, catalog, selected, legacy)

    flow = assignment_flows(e for b in batches for e in b.get("assignments", []) if e["origin_platform_id"] in selected)
    return {
        **context,
        "window": {"first_s": first, "limit_s": limit, "step_s": step, "start_s": start, "end_s": end},
        "filters": {"platform": platform, "region": region, "parcel_type": parcel_type},
        "platform_ids": platforms, "platform_order": platform_order,
        "metrics": metrics, "platforms": rows, "timeline": timeline, "minutes": minutes,
        "flow": flow, "reconciliation": reconciliation,
        "parcels": parcels,
    }
