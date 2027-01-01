"""Per-frame evidence used by the difference navigator and courier tracks."""

from collections import defaultdict
from time import perf_counter

from . import frame_index, replay

DIMENSIONS = ("pool", "assignment", "feasibility", "bid", "settlement", "outcome")
MILESTONES = {"collected", "unloaded", "expired", "delivered", "onboard"}


def changed(dimension, values):
    """Only compare fields observed on both sides. An explicit empty set is evidence."""
    known = [value for value in values if value is not None]
    if len(known) < 2:
        return False
    if dimension in ("feasibility", "settlement"):
        seen = {}
        for observation in known:
            for key, value in observation.items():
                if seen.setdefault(key, value) != value:
                    return True
        return False
    return any(value != known[0] for value in known[1:])


def dimensions(frame, pid, events=None):
    if events is None:
        events = [e for e in frame.get("events", ()) if e.get("parcel_id") == pid]
    details = frame.get("details", {}).get(pid, {})
    before = frame["before"]["parcels"].get(pid, {})
    after = frame["after"]["parcels"].get(pid, {})
    action = frame.get("decisions", {}).get(pid)
    return _observations(action, details, events, before, after)


def event_dimensions(events):
    """Apply the replay comparison to one order's event lines at a decision time."""
    details = defaultdict(list)
    action = None
    for event in events:
        kind = event["type"]
        if kind == "decision":
            action = event["action"]
        elif kind == "outcome":
            details["outcome"] = event["outcome_code"]
        elif kind == "decision_evidence":
            details["evidence"].append(event)
        elif kind in ("intent_candidates", "local_options", "valid_bids", "awards"):
            details[kind].append({k: value for k, value in event.items()
                                  if k not in ("line", "type", "stage", "frame", "sim_time_s", "parcel_id")})
    return _observations(action, details, events, {}, {})


def _observations(action, details, events, before, after):
    checks = details.get("evidence", [])
    feasible = {}
    if "local_options" in details or any(
        e.get("feasible_options") == 0 or e.get("initial_options") == 0 for e in checks
    ):
        feasible["local"] = sorted({item["vehicle_id"] for item in details.get("local_options", [])})
    if "intent_candidates" in details:
        feasible["candidates"] = details["intent_candidates"]
    validations = [e for e in checks if e["kind"] == "bid_validation"]
    if validations:
        feasible["checks"] = [{"platform": e["platform_id"], "feasible": e["feasible"]}
                              for e in validations if "feasible" in e]
    bids = None
    if "valid_bids" in details or validations or details.get("outcome") == "no_valid_bidder":
        bids = [{"platform": b["platform"], "amount": b["amount"]} for b in details.get("valid_bids", [])]

    assignments, settlement = [], {}
    for event in events:
        if event["type"] == "assignment":
            assignments.append({"serving": event["serving_platform_id"], "vehicle_id": event["vehicle_id"]})
            for key, field in (("payment", "cross_payment_amount"), ("serving", "cross_serving_utility_amount"),
                               ("travel_cost", "frozen_travel_cost_amount")):
                if event.get(field) is not None:
                    settlement[key] = event[field]
        elif event["type"] == "item_economic_attribution":
            settlement["origin"] = event["raw_item_economic_reward_amount"]
    if not assignments and details.get("outcome") in ("local_committed", "cross_committed"):
        if after.get("vehicle_id"):
            assignments.append({"serving": after.get("serving_platform"), "vehicle_id": after["vehicle_id"]})
        else:
            assignments = None
    elif not assignments and not details.get("outcome"):
        assignments = None
    if "item_utility" in details:
        settlement["origin"] = details["item_utility"]
    if details.get("awards"):
        settlement["payment"] = details["awards"][0]["payment"]
    outcome = [e["to_status"] for e in events if e.get("to_status") in MILESTONES]
    if not outcome and before.get("status") != after.get("status") and after.get("status") in MILESTONES:
        outcome.append(after["status"])
    return {"pool": action, "assignment": assignments, "feasibility": feasible or None, "bid": bids,
            "settlement": settlement or None, "outcome": outcome}


def facts(frame):
    before, after = frame["before"]["parcels"], frame["after"]["parcels"]
    events = defaultdict(list)
    assignments = []
    for event in frame.get("events", ()):
        pid = event.get("parcel_id")
        if pid in after:
            events[pid].append(event)
            if event["type"] == "assignment":
                assignments.append({"parcel_id": pid, "vehicle_id": event["vehicle_id"],
                                    "assignment_id": event["assignment_id"], "serving": event["serving_platform_id"]})
    active = set(frame["batch_parcels"]) | frame.get("decisions", {}).keys() | frame.get("details", {}).keys()
    active.update(pid for pid, state in after.items() if state != before.get(pid))
    items = {pid: dimensions(frame, pid, events[pid]) for pid in active | events.keys()}
    if "events" not in frame:
        for pid, item in items.items():
            for match in item["assignment"] or ():
                assignments.append({**match, "parcel_id": pid,
                                    "assignment_id": frame["details"][pid].get("assignment_id")})
    vehicles = {vid: {"capacity": vehicle.get("capacity"), "load": vehicle.get("load"),
                      "route": vehicle.get("route"), "onboard": [], "reserved": []}
                for vid, vehicle in frame["before"]["vehicles"].items()}
    for pid, state in before.items():
        vid = state.get("vehicle_id")
        if vid in vehicles:
            if state["status"] in ("collected", "onboard"):
                vehicles[vid]["onboard"].append(pid)
            elif state["status"] in ("local_assigned", "cross_assigned"):
                vehicles[vid]["reserved"].append(pid)
    return {"decision_time_s": frame["decision_time_s"], "batch": frame["batch"],
            "items": items, "assignments": assignments, "vehicles": vehicles}


def blocks(root, run, stats, scan=False, missing=None, indices=None):
    """Store observations for sealed blocks. A live partial block stays in the replay."""
    key = run["id"]
    size = frame_index.CHUNK_FRAMES
    if indices is None:
        indices = range(frame_index.block_count(run))
    for index in indices:
        source = replay.chunk_path(root, key, index)
        if source is None or not source.is_file():
            if missing is not None:
                missing.append(index)
            continue
        count = min(size, run["frames"] - index * size)
        sealed = count == size or run["status"] not in ("running", "queued")
        path = frame_index._directory(root, key) / "index" / f"decisions-{index:04d}.json.gz"
        rows = frame_index._stored(source, path, stats) if sealed and not scan else None
        if rows is None:
            started = perf_counter()
            rows = [facts(f) for f in frame_index._raw(root, run, index, stats) if "before" in f]
            if not sealed:
                stats["tail_frames"] += len(rows)
            elif not scan and len(rows) == count:
                written = frame_index._write(path, rows)
                stats["index_bytes"] += written
                stats["write_bytes"] += written
                stats["built_blocks"] += 1
                stats["build_ms"] += (perf_counter() - started) * 1000
        else:
            stats["partitions_decoded"] += 1
            stats[(key, index, "decision")] += 1
        yield index, rows[:count]


def courier_points(rows, vehicle_id):
    """Join each opening load to earlier commitments within this run only."""
    commitments = {}
    for row in rows:
        opening = row["vehicles"].get(vehicle_id)
        clock = {k: row[k] for k in ("batch", "decision_time_s")}
        if opening:
            capacity, load = opening["capacity"], opening["load"]
            remaining = capacity - load if capacity is not None and load is not None else None
            occupied = opening["onboard"] + opening["reserved"]
            yield {**clock, **opening, "remaining": remaining,
                   "assignments": [commitments[pid] for pid in occupied if pid in commitments]}
        for item in row["assignments"]:
            if item["vehicle_id"] == vehicle_id:
                commitments[item["parcel_id"]] = {**clock, **item}
