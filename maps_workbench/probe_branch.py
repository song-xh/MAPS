"""Execute a single intervention at a verified decision and continue under the original rules."""

from collections import defaultdict
from dataclasses import replace
from math import fsum
from pathlib import Path

from mpcs.algorithms.baseline.Greedy import _planning_request
from mpcs.core.LocalMatching import route_option_priority
from mpcs.core.RouteUtils import InsertionPlanner

from . import runs
from .probe_replay import restore
from .probe_trial import _candidate, _inputs, _outcome, _replace_mechanism, _replace_policy, unavailable


def _couriers(state, platform):
    """Keep every other local proposal and check the exact insertion on the opening route."""
    obs = state.observations[platform]
    events = state.recorded["events"]
    committed = {e["parcel_id"]: e["vehicle_id"] for e in events if e["type"] == "assignment"
                 and e["origin_platform_id"] == e["serving_platform_id"] == platform}
    reserved = {e["vehicle_id"] for e in events if e["type"] == "local_matches"}
    planner = InsertionPlanner(state.prepared.road_network)
    nodes = state.prepared.road_network.node_id_set
    visible = {v.vehicle_id: v for v in obs.vehicles if v.current_road_node_id in nodes
               and all(stop.road_node_id in nodes for stop in v.route_stops)}
    limit = state.settings.get("params", {}).get("max_detour_km", 0)
    choices, valid = [], {}
    for parcel in obs.waiting_pickups:
        pid = parcel.parcel_id
        if pid not in committed:
            continue
        options = planner.all_feasible_insertions(
            parcel=_planning_request(parcel), vehicles=list(visible.values()), current_time_s=obs.frame.current_time_s,
        )
        vehicles = []
        for vehicle in obs.vehicles:
            vid = vehicle.vehicle_id
            option = min((o for o in options if o.vehicle_id == vid), key=route_option_priority, default=None)
            if vid == committed[pid]:
                reason = "Original courier"
            elif vid not in visible:
                reason = "The policy cannot inspect a private stop"
            elif vid in reserved:
                reason = "Another local proposal in this batch"
            elif option is None:
                reason = "No feasible insertion for this route, capacity and deadline"
            elif limit and option.extra_distance_km > limit:
                reason = "Exceeds the extra distance limit"
            else:
                valid[pid, vid] = option
                reason = None
            vehicles.append({
                "vehicle_id": vid, "remaining": vehicle.max_capacity - vehicle.load_count,
                "stops": len(vehicle.route_stops), "reason": reason,
                "extra_km": option.extra_distance_km if option else None,
                "eta_s": option.projected_pickup_time_s if option else None,
            })
        choices.append({"parcel_id": pid, "label": state.observer.catalog[pid]["label"],
                        "original": committed[pid], "vehicles": vehicles})
    return choices, valid


def courier_choices(root, key, batch, platform):
    root = Path(root)
    with restore(root, runs.get_run(root, key), batch) as state:
        choices, _ = _couriers(state, platform)
        state.verify_original()
        return choices


class _CourierChange:
    def __init__(self, matcher, option):
        self.matcher = matcher
        self.option = option

    def plan(self, actions, state, planning):
        proposals = self.matcher.plan(actions, state, planning)
        return tuple(
            replace(p, insertion=self.option, vehicle_id=self.option.vehicle_id)
            if p.parcel_id == self.option.parcel_id else p for p in proposals
        )


def _intervene(root, state, trial):
    platform, mode = trial["platform"], trial["mode"]
    selected = trial["replacement"]
    actions = state.decide()
    decisions = {d.parcel_id: d.action.name for p in state.observer.platforms for d in actions[p].decisions}
    if decisions != state.recorded["decisions"]:
        raise ValueError(f"Batch {state.batch} pool actions changed before the intervention.")
    observer = state.observer
    services = observer.services
    matcher = services["local_matchers"][platform]
    if mode == "mechanism":
        auctioneer = services["auctioneer"].delegate
        bidders = [(w, w.delegate, w.cross_selection_mode) for w in services["cross_bidders"].values()]
        _replace_mechanism(state, selected)
        frame = state.step(actions)
        services["auctioneer"].delegate = auctioneer
        for wrapper, bidder, selection_mode in bidders:
            wrapper.delegate = bidder
            wrapper.cross_selection_mode = selection_mode
        return frame
    original = matcher.delegate
    if mode == "courier":
        pid = trial["parcel_id"]
        _, valid = _couriers(state, platform)
        if (pid, selected) not in valid:
            raise ValueError("Choose a different feasible courier for a committed local assignment.")
        matcher.delegate = _CourierChange(original, valid[pid, selected])
        frame = state.step(actions)
        matcher.delegate = original
        if not any(e["type"] == "assignment" and e["parcel_id"] == pid and e["vehicle_id"] == selected
                   for e in frame["events"]):
            raise ValueError("The selected insertion was not committed.")
        return frame
    method = trial["method"]
    reason = unavailable(state, trial, method)
    if reason:
        raise ValueError(reason)
    settings = (runs.get_run(root, method["run_id"])["settings"] if method["run_id"]
                else {"algorithm": method["algorithm"]})
    actions[platform], replacement, session = _candidate(state, settings, platform)
    matchers, meta, source = observer.matchers, observer.meta, observer.session
    _replace_policy(state, method["algorithm"], platform, replacement, session)
    frame = state.step(actions)
    observer.matchers, observer.meta, observer.session = matchers, meta, source
    matcher.delegate = original
    return frame


def _orders(frame):
    """Compare physical outcomes without treating run-local assignment numbers as identities."""
    changes = defaultdict(list)
    draws = {}
    for event in frame["events"]:
        pid = event.get("parcel_id")
        if not pid:
            continue
        kind = event["type"]
        if kind == "decision_evidence" and event["kind"] == "candidate_draw":
            draws[pid] = event["vehicle_id"]
        if kind in {"assignment", "lifecycle", "dynamics", "item_economic_attribution", "decision"}:
            changes[pid].append(tuple(event.get(k) for k in (
                "type", "sim_time_s", "event_type", "to_status", "vehicle_id", "serving_platform_id",
                "action", "cross_payment_amount", "frozen_travel_cost_amount", "raw_item_economic_reward_amount",
            )))
    return changes, draws


def _fleet(snapshot):
    return {
        vid: {"remaining": v["capacity"] - v["load"], "route": v["route"], "status": v["status"]}
        for vid, v in snapshot["vehicles"].items()
    }


def _side(frame):
    outcome = _outcome(frame)
    return {
        "delta": outcome["delta"], "by_platform": outcome["by_platform"],
        "assignments": outcome["assignments"], "unfinished": len(outcome["unfinished"]),
        "decisions": frame["decisions"], "fleet": _fleet(frame["after"]),
    }


def _compare(control, changed):
    left, right = _side(control), _side(changed)
    before, after = control["after"]["parcels"], changed["after"]["parcels"]
    original, draws = _orders(control)
    alternative, new_draws = _orders(changed)
    affected = sorted(pid for pid in before if before[pid] != after[pid] or original.get(pid) != alternative.get(pid))
    draw_changes = [
        {"parcel_id": pid, "reference": draws.get(pid), "branch": new_draws.get(pid)}
        for pid in sorted(draws.keys() | new_draws.keys()) if draws.get(pid) != new_draws.get(pid)
    ]
    return {
        "batch": control["batch"], "decision_time_s": control["decision_time_s"], "end_s": changed["time_s"],
        "reference": left, "branch": right, "affected": affected, "draw_changes": draw_changes,
        "states": {pid: {"reference": before[pid]["status"], "branch": after[pid]["status"]} for pid in affected},
        "gap": right["delta"] - left["delta"],
        "by_platform": {p: right["by_platform"][p] - value for p, value in left["by_platform"].items()},
    }


def _summary(rows):
    totals = {}
    for side in ("reference", "branch"):
        totals[side] = {
            "delta": fsum(row[side]["delta"] for row in rows),
            "by_platform": {p: fsum(row[side]["by_platform"][p] for row in rows) for p in rows[0]["by_platform"]},
            "unfinished": rows[-1][side]["unfinished"],
        }
    totals.update(
        gap=totals["branch"]["delta"] - totals["reference"]["delta"],
        by_platform={p: fsum(row["by_platform"][p] for row in rows) for p in rows[0]["by_platform"]},
        affected=sorted({pid for row in rows for pid in row["affected"]}),
        first_difference=next((r["batch"] for r in rows if r["affected"] or r["gap"] or r["draw_changes"]
                               or r["reference"]["fleet"] != r["branch"]["fleet"]), None),
    )
    return totals


def evaluate(root, run, trial, checkpoint, publish):
    start, end = trial["batch"], trial["end_batch"]
    rows = []
    with restore(root, run, start, checkpoint) as control:
        parcel = trial["parcel_id"]
        if parcel and parcel not in control.observer.catalog:
            raise ValueError("The selected parcel is outside this reference catalog.")
        inputs = _inputs(control, trial["platform"])
        with control.fork(checkpoint) as branch:
            for recorded in control.verify_through(end, checkpoint):
                number = recorded["batch"]
                checkpoint("branch", number)
                changed = _intervene(root, branch, trial) if number == start else branch.step()
                publish(changed)
                rows.append(_compare(recorded, changed))
        return {
            "verification": {"matched": True, "prefix_frames": start - 1, "control_frames": len(rows)},
            "opening_fleet": _fleet(control.recorded["before"]),
            "observation": inputs, "timeline": rows, "summary": _summary(rows),
            "labels": {pid: item["label"] for pid, item in control.observer.catalog.items()},
        }
