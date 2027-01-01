"""Independent replay scans and partition reads for assignment, occupancy and handoff queries."""

from collections import Counter, defaultdict
from time import perf_counter

from . import decision_evidence, frame_index, replay, study
from .trajectory import _statistics


def _frames(root, run, stats, missing, indices=None):
    if indices is None:
        indices = range(frame_index.block_count(run))
    for index in indices:
        source = replay.chunk_path(root, run["id"], index)
        if source is None or not source.is_file():
            missing.append(index)
            continue
        frames = frame_index._raw(root, run, index, stats)
        if len(frames) < frame_index.CHUNK_FRAMES and run["status"] in ("queued", "running"):
            stats["tail_frames"] += len(frames)
        yield from frames


def _scan_decisions(frames):
    """Read observed proposals, validation results and commitments in publication order."""
    for frame in frames:
        before, after = frame["before"]["parcels"], frame["after"]["parcels"]
        details = frame.get("details", {})
        choices = frame.get("decisions", {})
        sales = []
        matches = defaultdict(list)
        for e in frame.get("events", ()):
            if e["type"] == "assignment" and e["parcel_id"] in after:
                match = {"vehicle_id": e["vehicle_id"], "serving": e["serving_platform_id"]}
                matches[e["parcel_id"]].append(match)
                sales.append({**match, "parcel_id": e["parcel_id"], "assignment_id": e["assignment_id"]})
        items = {}
        for pid, state in after.items():
            expired = state["status"] == "expired" and before.get(pid, {}).get("status") != "expired"
            if not expired and pid not in matches and pid not in choices and pid not in details:
                continue
            record = details.get(pid, {})
            assignment = matches.get(pid)
            if not assignment and record.get("outcome"):
                if record["outcome"] in ("local_committed", "cross_committed"):
                    if state.get("vehicle_id"):
                        match = {"vehicle_id": state["vehicle_id"], "serving": state.get("serving_platform")}
                        assignment = [match]
                        if "events" not in frame:
                            sales.append({**match, "parcel_id": pid, "assignment_id": record.get("assignment_id")})
                else:
                    assignment = []
            feasibility = {}
            if "local_options" in record:
                feasibility["local"] = sorted({item["vehicle_id"] for item in record["local_options"]})
            if "intent_candidates" in record:
                feasibility["candidates"] = record["intent_candidates"]
            for check in record.get("evidence", ()):
                if check.get("feasible_options") == 0 or check.get("initial_options") == 0:
                    feasibility.setdefault("local", [])
                if check["kind"] == "bid_validation":
                    outcomes = feasibility.setdefault("checks", [])
                    if "feasible" in check:
                        outcomes.append({"platform": check["platform_id"], "feasible": check["feasible"]})
            items[pid] = {"pool": choices.get(pid), "assignment": assignment, "feasibility": feasibility or None,
                          "outcome": ["expired"] if expired else []}
        yield {"batch": frame["batch"], "decision_time_s": frame["decision_time_s"],
               "items": items, "assignments": sales}


def _scan_courier(frames, courier):
    history = {}
    for frame in frames:
        parcels = frame["before"]["parcels"]
        vehicle = frame["before"]["vehicles"].get(courier)
        if not vehicle:
            continue
        clock = {k: frame[k] for k in ("batch", "decision_time_s")}
        carried = [pid for pid, p in parcels.items() if p.get("vehicle_id") == courier]
        onboard = [pid for pid in carried if parcels[pid]["status"] in ("collected", "onboard")]
        reserved = [pid for pid in carried if parcels[pid]["status"] in ("local_assigned", "cross_assigned")]
        load, capacity = vehicle.get("load"), vehicle.get("capacity")
        yield {**clock, "load": load, "capacity": capacity, "route": vehicle.get("route"),
               "remaining": capacity - load if capacity is not None and load is not None else None,
               "onboard": onboard, "reserved": reserved,
               "assignments": [history[pid] for pid in onboard + reserved if pid in history]}
        for e in frame.get("events", ()):
            if e["type"] == "assignment" and e["vehicle_id"] == courier:
                pid = e["parcel_id"]
                history[pid] = {**clock, "vehicle_id": courier, "serving": e["serving_platform_id"],
                                "parcel_id": pid, "assignment_id": e["assignment_id"]}
        if "events" not in frame:
            for pid, record in frame.get("details", {}).items():
                state = frame["after"]["parcels"].get(pid, {})
                if state.get("vehicle_id") == courier and record.get("outcome") in ("local_committed", "cross_committed"):
                    history[pid] = {**clock, "vehicle_id": courier, "serving": state.get("serving_platform"),
                                    "parcel_id": pid, "assignment_id": record.get("assignment_id")}


def _chain(root, run, parcel, stats, scan, missing):
    indices = None
    if not scan:
        indices = sorted(frame_index.locate(root, run, stats, missing, parcel=parcel))
    rows = []
    for frame in _frames(root, run, stats, missing, indices):
        events = [e for e in frame.get("events", ()) if e.get("parcel_id") == parcel]
        details = frame.get("details", {}).get(parcel, {})
        before = frame["before"]["parcels"].get(parcel)
        after = frame["after"]["parcels"].get(parcel)
        action = frame.get("decisions", {}).get(parcel)
        if not (events or details or action or before != after or parcel in frame["batch_parcels"]):
            continue
        assignment = next((e["assignment_id"] for e in events if e.get("assignment_id")), None)
        row = {"batch": frame["batch"], "decision_time_s": frame["decision_time_s"], "events": events,
               "assignment_id": assignment or details.get("assignment_id")
               or details.get("origin_receipt", {}).get("assignment_id")}
        if not events:
            row.update(details=details, before=before, after=after, action=action)
        rows.append(row)
    return rows


def _aligned(streams):
    """Advance readers by physical decision time, stopping before an unnecessary next block."""
    heads = {key: next(rows, None) for key, rows in streams.items()}
    while any(heads.values()):
        second = min(row["decision_time_s"] for row in heads.values() if row)
        moment = {key: row for key, row in heads.items() if row and row["decision_time_s"] == second}
        yield second, moment
        for key in moment:
            heads[key] = next(streams[key], None)


def _first_change(streams, catalog, parcel):
    def order(pid):
        p = catalog[pid]
        return p["origin"], p["arrival_s"], p["label"], pid

    for second, moment in _aligned(streams):
        ids = {pid for row in moment.values() for pid in row["items"]}
        if parcel:
            ids.intersection_update((parcel,))
        for pid in sorted(ids & catalog.keys(), key=order):
            observations = {
                key: {field: row["items"][pid][field] for field in ("assignment", "feasibility")}
                for key, row in moment.items() if pid in row["items"]
                and any(row["items"][pid][k] is not None for k in ("assignment", "feasibility"))
            }
            changes = [field for field in ("assignment", "feasibility") if decision_evidence.changed(
                field, (item[field] for item in observations.values())
            )]
            if changes:
                return {"decision_time_s": second, "batch": moment[next(iter(observations))]["batch"],
                        "parcel_id": pid, "dimensions": changes, "observations": observations}
    return None


def _handoffs(streams, catalog):
    releases, outcomes = defaultdict(dict), {}
    for key, rows in streams.items():
        for row in rows:
            batch = row["batch"]
            for pid, item in row["items"].items():
                if pid not in catalog:
                    continue
                if item["pool"] == "RELEASE":
                    releases[row["decision_time_s"], pid][key] = batch
                if "expired" in item["outcome"]:
                    outcomes[key, pid] = {"status": "expired", "batch": batch, "serving": None,
                                         "vehicle_id": None, "assignment_id": None}
            for item in row["assignments"]:
                outcomes[key, item["parcel_id"]] = {
                    "status": "cross", "batch": batch, **{k: item[k] for k in ("serving", "vehicle_id", "assignment_id")}
                }
    matches = []
    for (second, pid), methods in sorted(releases.items()):
        runs = {key: outcomes[key, pid] for key in methods if (key, pid) in outcomes
                and outcomes[key, pid]["batch"] >= methods[key]}
        if len({item["serving"] for item in runs.values()}) > 1:
            matches.append({"parcel_id": pid, "batch": methods[next(iter(runs))], "decision_time_s": second,
                            "action": "RELEASE", "runs": runs})
    return matches


def _shared_catalog(root, selected, stats, scan, notes):
    catalog, identities, conflicts = {}, {}, set()
    for run in selected:
        meta, entries = frame_index.read_catalog(root, run["id"], stats, scan)
        if not meta:
            notes.append(f'{study.method_id(run)}: order catalog unavailable')
        settings = run["settings"]
        shift = settings["after"] - settings["before"] if settings.get("factor") == "deadline_s" else 0
        for pid, item in entries.items():
            source = meta.get("order_sources", {}).get(pid, {})
            deadline = item.get("deadline_s")
            if deadline is not None and item.get("parcel_type", "pickup") == "pickup":
                deadline -= shift
            identity = tuple(item.get(k) for k in ("origin", "arrival_s", "parcel_type", "fare", "capacity_units",
                                                   "road_node_id")) + (deadline,) + tuple(
                source.get(k) for k in ("file", "table", "date", "row")
            )
            if identities.setdefault(pid, identity) != identity:
                conflicts.add(pid)
            catalog[pid] = item
    if conflicts:
        notes.append("Conflicting parcel identities were excluded.")
    return {pid: p for pid, p in catalog.items() if pid not in conflicts}


def measure(root, experiment, selected, kind, scan, *, parcel=None, courier=None, start_s=None, end_s=None, platform=""):
    """Use the selected histories, including events outside a displayed ledger interval."""
    if kind == "courier" and not courier:
        raise ValueError("Select a courier to inspect the history of its load.")
    if kind == "chain" and not parcel:
        raise ValueError("Select an order to trace commitments and receipts.")
    started, stats = perf_counter(), Counter()
    gaps, notes, streams, answer = defaultdict(list), [], {}, {}
    for run in selected:
        key = run["id"]
        missing = gaps[key]
        if kind == "chain":
            answer[key] = _chain(root, run, parcel, stats, scan, missing)
            continue
        if scan:
            frames = _frames(root, run, stats, missing)
            if kind == "courier":
                answer[key] = list(_scan_courier(frames, courier))
            else:
                streams[key] = _scan_decisions(frames)
        else:
            blocks = decision_evidence.blocks(root, run, stats, missing=missing)
            rows = (row for _, block in blocks for row in block)
            if kind == "courier":
                answer[key] = list(decision_evidence.courier_points(rows, courier))
            else:
                streams[key] = rows
    if kind in ("change", "handoff"):
        catalog = _shared_catalog(root, selected, stats, scan, notes)
        if len(selected) < 2:
            notes.append("Comparison requires at least two runs.")
        if len({study.group_id(run, experiment) for run in selected}) > 1:
            notes.append("Descriptive comparison across evaluation groups.")
        if kind == "change":
            answer = _first_change(streams, catalog, parcel)
        else:
            answer = _handoffs(streams, catalog)
    for run in selected:
        missing = gaps[run["id"]]
        if missing:
            notes.append(f"{study.method_id(run)}: replay blocks unavailable {missing}")
        if kind in ("courier", "chain") and not answer[run["id"]]:
            notes.append(f"{study.method_id(run)}: no published evidence for this selection.")
    return answer, notes, _statistics(started, stats, scan)
