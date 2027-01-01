"""Locate recorded comparisons and verified pairs without interpreting missing choices as waits."""

import math
from collections import defaultdict
from itertools import combinations

from . import decision_evidence, probe_pair
from .probes import saved_probes


def _outcome(order):
    terminal = next(
        (
            event["event_type"]
            for event in order["events"]
            if event.get("event_type") in ("pickup_collected", "dropoff_delivered")
        ),
        None,
    )
    return order["status"], order.get("serving"), terminal


def patterns(data):
    """Rank one representative occurrence per order and question, retaining the witness methods."""
    methods = [
        (group, method)
        for group in data["groups"]
        for method in group["methods"]
        if method.get("scope") and not method["scope"]["legacy"]
    ]
    dimensions = {"assignment": "assignment", "feasibility": "feasibility", "bid": "bid",
                  "settlement": "settlement", "outcome": "fulfillment"}
    by_kind = {name: {} for name in ("amount", "first", "equal", "outcome", "handoff", *dimensions.values())}
    if len(methods) < 2:
        return {name: [] for name in by_kind}
    for pid, parcel in data["parcels"].items():
        if parcel.get("identity_conflict"):
            continue
        decisions = defaultdict(list)
        evidence = []
        for group, method in methods:
            order = method["scope"]["orders"].get(pid)
            if not order:
                continue
            frames = []
            moments = defaultdict(list)
            for event in order["events"]:
                moments[event["frame"]].append(event)
                if event["type"] == "decision" and event.get("action"):
                    frames.append(event["frame"])
                    decisions[event["frame"]].append(
                        (group["key"], method["algorithm"], event["action"], order)
                    )
            evidence.append((group["key"], method["algorithm"],
                             {frame: decision_evidence.event_dimensions(events) for frame, events in moments.items()}))
            gap = order["gap"]
            if gap is not None and abs(gap) > abs(by_kind["amount"].get(pid, {}).get("gap", 1e-9)):
                baseline = next((m for m in group["methods"] if m["algorithm"] == group["baseline"]), {})
                original = baseline.get("scope", {}).get("orders", {}).get(pid, {})
                posting = order if order["credits"] else original
                by_kind["amount"][pid] = {
                    "parcel": pid,
                    "batch": posting.get("batch") or min(frames, default=order["batch"]),
                    "methods": [group["baseline"], method["algorithm"]],
                    "gap": gap,
                }
        for frame in sorted(decisions):
            for (g, a, x, left), (h, b, y, right) in combinations(decisions[frame], 2):
                witness = {"parcel": pid, "batch": frame, "methods": [a, b], "separate": g != h}
                if x != y:
                    by_kind["first"].setdefault(pid, witness)
                    if (
                        left["profit"] is not None
                        and right["profit"] is not None
                        and math.isclose(left["profit"], right["profit"], rel_tol=0, abs_tol=1e-8)
                    ):
                        by_kind["equal"].setdefault(pid, witness)
                elif "unknown" not in (left["status"], right["status"]) and _outcome(left) != _outcome(
                    right
                ):
                    by_kind["outcome"].setdefault(pid, witness)
                    if (x == "RELEASE" and left["serving"] != right["serving"]
                            and all(o["serving"] or o["status"] == "expired" for o in (left, right))):
                        by_kind["handoff"].setdefault(pid, witness)
        for (g, a, left), (h, b, right) in combinations(evidence, 2):
            for frame in sorted(left.keys() | right.keys()):
                x = left.get(frame, {"outcome": []})
                y = right.get(frame, {"outcome": []})
                for key, kind in dimensions.items():
                    if frame >= by_kind[kind].get(pid, {}).get("batch", math.inf):
                        continue
                    if decision_evidence.changed(key, (x.get(key), y.get(key))):
                        by_kind[kind][pid] = {"parcel": pid, "batch": frame, "methods": [a, b], "separate": g != h}
    result = {
        name: sorted(rows.values(), key=lambda row: (row["batch"] or 0, row["parcel"]))
        for name, rows in by_kind.items()
    }
    result["amount"].sort(key=lambda row: -abs(row["gap"]))
    return result


def agreements(root, experiment, selected):
    """Retrieve only saved one-batch trials with a second reference for that same decision."""
    settings = {r["id"]: r["settings"] for r in selected}
    pinned = experiment.get("view", {}).get("probe") or {}
    ids = [ref["probe_id"] for ref in pinned.get("references", [])]
    trials = defaultdict(list)
    for trial in saved_probes(root, experiment):
        if trial["mode"] == "batch" and trial["run_id"] in settings:
            trials[trial["batch"], trial["platform"]].append(trial)
    found = {}
    for (batch, platform), records in sorted(trials.items()):
        if len({r["run_id"] for r in records}) < 2:
            continue
        loaded = []
        for record in sorted(records, key=lambda r: ids.index(r["id"]) if r["id"] in ids else len(ids)):
            try:
                item = probe_pair.load_probe(root, record["run_id"], record["id"])
            except FileNotFoundError:
                continue
            waiting = {p["parcel_id"] for p in item["observation"]["waiting"]}
            for other, prior in loaded:
                if other["run_id"] == item["run_id"]:
                    continue
                for pid in sorted((waiting & prior) - found.keys()):
                    if pid == pinned.get("parcel_id") and [other["id"], item["id"]] != ids:
                        continue
                    pair = probe_pair.compare(other, item, pid, settings)
                    if not pair or not pair["agree"]:
                        continue
                    first, second = pair["rows"][:2]
                    if first["recorded"] != second["recorded"]:
                        found[pid] = {
                            "parcel": pid,
                            "batch": batch,
                            "platform": platform,
                            "run": other["run_id"],
                            "probe": other["id"],
                            "peer": item["id"],
                            "peer_run": item["run_id"],
                            "methods": [r["method"]["algorithm"] for r in (first, second)],
                        }
            loaded.append((item, waiting))
    return list(found.values())
