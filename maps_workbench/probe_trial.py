"""Single-decision experiments over a verified MPCS prefix, run in an isolated process."""

from collections import Counter, defaultdict
from math import exp, fsum, isfinite
from pathlib import Path

from maps_demo.engine import _NoBidder, _TargetSession
from maps_demo.evidence import pool_fact
from mpcs.algorithms.baseline.Framework import BaselineLocalMatcher
from mpcs.core.Domain import ParcelAction, VehicleStatus
from mpcs.core.LocalMatching import build_local_matchers
from mpcs.experiments.Runner import builtin_algorithms, builtin_cross_mechanisms

from . import algorithms, runs
from .spec import MIXED, TARGET


def _demand(state, platform):
    """Count pickups actually seen by this platform, once even when a decision is deferred."""
    current = state.observations[platform]
    end = current.frame.current_time_s
    start = max(state.config.simulation.start_time_s, end - 600)
    seen = {}
    for obs in [*state.observation_history[platform], current]:
        if obs.frame.current_time_s >= start:
            for pickup in obs.waiting_pickups:
                if start <= pickup.arrival_time_s <= end:
                    seen[pickup.parcel_id] = pickup.region_id
    idle = Counter(
        state.prepared.region_index.region_id_for_node_or_none(v.current_road_node_id)
        for v in current.vehicles if v.status == VehicleStatus.IDLE and not v.route_stops and not v.load_count
    )
    regions = [{"region": region, "arrivals": count, "idle": idle[region], "ratio": count / (1 + idle[region])}
               for region, count in Counter(seen.values()).items()]
    return {"start_s": start, "end_s": end,
            "regions": sorted(regions, key=lambda r: (-r["ratio"], -r["arrivals"], r["region"]))}


def _inputs(state, platform):
    observation = state.observations[platform]
    catalog = state.observer.catalog
    return {
        "demand": _demand(state, platform),
        "waiting": [
            {"parcel_id": p.parcel_id, "label": catalog[p.parcel_id]["label"], "fare": p.fare_amount,
             "arrival_s": p.arrival_time_s, "deadline_s": p.deadline_s, "node": p.road_node_id,
             "capacity_units": p.capacity_units}
            for p in observation.waiting_pickups
        ],
        "shared": [pid for pid, parcel in state.observer.before["parcels"].items()
                   if parcel["status"] == "cross_pool" and catalog[pid]["origin"] == platform],
        "fleet": [
            {"id": v.vehicle_id, "capacity": v.max_capacity, "remaining": v.max_capacity - v.load_count,
             "node": v.current_road_node_id, "route": [stop.road_node_id for stop in v.route_stops],
             "route_version": v.route_version, "leg_remaining_km": v.active_leg_remaining_distance_km,
             "onboard": list(v.onboard_parcel_ids)}
            for v in observation.vehicles
        ],
        "queues": {q.station_id: q.queued_dropoff_count for q in observation.station_queues
                   if q.queued_dropoff_count},
    }


def _actions(batch, matcher, session, catalog):
    """Read the policy's own plan before any changes to the environment."""
    platform = batch.platform_id
    actor = getattr(session, "last_decisions", {}).get(platform)
    # In a mixed lineup the common execution matcher has no policy-side history.
    opponent = getattr(session, "policies", {}).get(platform) or getattr(session, "_opponents", {}).get(platform)
    if opponent and hasattr(opponent, "local_matchers"):
        matcher = opponent.local_matchers[platform]
    policy = matcher._algorithm if isinstance(matcher, BaselineLocalMatcher) else matcher
    proposals = {}
    if isinstance(matcher, BaselineLocalMatcher):
        plan = policy.cache.get_for_frame(batch.frame)
        if plan:
            proposals = {p.parcel_id: p for p in plan.proposals}
    options = defaultdict(list)
    for item in getattr(policy, "last_candidate_pairs", ()):
        options[item["parcel_id"]].append(item)
    ramcom = getattr(session, "ramcom", None)
    threshold = ramcom.threshold if ramcom else getattr(policy, "last_threshold", None)
    if threshold is not None and not isfinite(threshold):
        threshold = None
    checks = getattr(policy, "last_no_local_checks", {})
    rows = []
    for rank, decision in enumerate(batch.decisions, 1):
        pid = decision.parcel_id
        row = {"local_options": options[pid], "no_local_checks": checks.get(pid)}
        evidence = pool_fact(matcher, decision, row, threshold, catalog[pid]["fare"], rank, bool(ramcom)) or {}
        if checks.get(pid):
            evidence["consecutive_checks"] = checks[pid]
        if pid in proposals:
            proposal = proposals[pid]
            evidence.update(planned_courier=proposal.vehicle_id, extra_km=proposal.insertion.extra_distance_km)
        if actor:
            choice = actor[rank - 1]
            evidence.update(reason="Highest probability among legal actions under the frozen actor.",
                            legal_actions=", ".join(a.name for a in ParcelAction if choice.action_mask[a]),
                            action_probability=exp(choice.old_log_probability))
        reason = evidence.pop("reason", None)
        rows.append({"parcel_id": pid, "action": decision.action.name, "reason": reason, "evidence": evidence})
    return rows


def _candidate(state, settings, platform):
    """Only the specified platform sees the candidate policy. Never use its run's later history."""
    config, prepared = state.config, state.prepared
    method, seed = settings["algorithm"], state.settings["seed"]
    if state.settings["mode"] == TARGET:
        session = _TargetSession(config, prepared, seed, platform, method, state.observer.catalog, {})
        matcher = session.environment_kwargs()["local_matchers"][platform]
    elif method == "ppo":
        session = algorithms.make_session(settings, config, prepared, seed)
        session.start_episode()
        session.prepare_frame(state.observations)
        matcher = build_local_matchers(config.platform_ids, settings["local_matcher"])[platform]
    elif method == "greedy":
        from .engine import greedy_session

        session = greedy_session(config, prepared, seed)
        matcher = session.policies[platform]
    else:
        session = builtin_algorithms().create_pool_policy(method, config, prepared, seed)
        matcher = session.local_matchers[platform]
    if method == "rl-capa":
        for previous in state.observation_history[platform]:
            session.decide(platform, previous, config)
    decision = session.decide(platform, state.observations[platform], config)
    return decision, matcher, session


def _outcome(frame):
    events = [e for e in frame["events"] if e["type"] != "batch_timing"]
    platforms = frame["record"]["profit_by_platform"]
    gains = {e["platform_id"]: e["delta_profit"] for e in events
             if e["type"] == "ledger_delta" and e["platform_id"] in platforms}
    assignments = [
        {"parcel_id": e["parcel_id"], "origin": e["origin_platform_id"],
         "serving": e["serving_platform_id"], "vehicle_id": e["vehicle_id"],
         "assignment_id": e["assignment_id"], "payment": e["cross_payment_amount"]}
        for e in events if e["type"] == "assignment" and e["origin_platform_id"] in platforms
    ]
    unfinished = [pid for pid, item in frame["after"]["parcels"].items()
                  if item["status"] not in {"future", "expired", "unloaded", "delivered"}]
    return {"end_s": frame["time_s"], "delta": fsum(gains.values()), "by_platform": gains,
            "assignments": assignments, "unfinished": unfinished, "events": events}


def _replace_mechanism(state, mechanism):
    """Keep the counters and token registries of all releases before this frame."""
    services = state.observer.services
    sanitizers = {p: wrapped.delegate for p, wrapped in services["release_sanitizers"].items()}
    build = builtin_cross_mechanisms(release_sanitizers=sanitizers)[mechanism]
    replacement = build(state.config, state.prepared, state.settings["seed"])
    for platform, bidder in replacement["cross_bidders"].items():
        wrapper = services["cross_bidders"][platform]
        wrapper.cross_selection_mode = getattr(bidder, "cross_selection_mode", "auction")
        wrapper.delegate = (_NoBidder(platform, wrapper.cross_selection_mode)
                            if platform == state.observer.primary else bidder)
    services["auctioneer"].delegate = replacement["auctioneer"]


def _replace_policy(state, method, platform, matcher, session):
    if state.settings["mode"] == MIXED:
        return
    observer = state.observer
    observer.matchers = {**observer.matchers, platform: matcher}
    observer.services["local_matchers"][platform].delegate = matcher
    if state.settings["mode"] == TARGET:
        observer.meta = {**observer.meta, "algorithm": method}
        observer.session = session


def _alternative(root, state, trial, method, row):
    platform = trial["platform"]
    name = method["algorithm"]
    full = trial["mode"] == "batch"
    if not method["supported"]:
        return
    if method["future_orders"] and not trial["allow_future"]:
        row.update(supported=False, reason="This policy requires access to future orders.")
        return
    if full and state.settings["algorithm"] == "fed-ltd":
        row.update(supported=False, reason="The residual bidder requires the original local plan.")
        return
    if full and name == "ramcom" and state.batch > 1:
        row.update(supported=False, reason="RamCOM needs its own earlier random matcher draws.")
        return
    settings = (runs.get_run(root, method["run_id"])["settings"] if method["run_id"]
                else {"algorithm": name})
    if not full:
        decision, matcher, session = _candidate(state, settings, platform)
        row["actions"] = _actions(decision, matcher, session, state.observer.catalog)
        return
    with state.fork() as branch:
        actions = branch.decide()
        decision, matcher, session = _candidate(branch, settings, platform)
        actions[platform] = decision
        row["actions"] = _actions(decision, matcher, session, branch.observer.catalog)
        _replace_policy(branch, name, platform, matcher, session)
        row["outcome"] = _outcome(branch.step(actions))


def evaluate(root, key, trial, methods):
    from .probe_replay import restore

    root = Path(root)
    run = runs.get_run(root, key)
    platform, mode = trial["platform"], trial["mode"]
    mechanism = run["settings"]["cross_mechanism"]
    with restore(root, run, trial["batch"]) as state:
        inputs = _inputs(state, platform)
        if trial["parcel_id"] and trial["parcel_id"] not in state.observer.catalog:
            raise ValueError("The selected parcel is outside this reference catalog.")
        checks = ["Recorded prefix", "Clock and pending parcels", "Shared pool", "Fleet, loads and routes"]
        # Decide without stepping this environment. All executable branches rebuild the same prefix.
        original = state.decide()
        decisions = {d.parcel_id: d.action.name for p in state.observer.platforms for d in original[p].decisions}
        if decisions != state.recorded["decisions"]:
            raise ValueError("The reference pool actions differ from the recorded batch.")
        checks.append("Reference pool actions")
        control = _actions(original[platform], state.observer.matchers[platform], state.session, state.observer.catalog)
        outcome = None
        if mode != "pool":
            outcome = _outcome(state.verify_original())
            checks.extend(["Reference assignments and movement", "Reference ledger"])
        results = [{**methods[0], "reference": True, "actions": control, "outcome": outcome, "mechanism": mechanism}]
        if mode == "mechanism":
            with state.fork() as branch:
                actions = branch.decide()
                if actions != original:
                    raise ValueError("Platform decisions changed before the mechanism substitution.")
                _replace_mechanism(branch, trial["mechanism"])
                results.append({**results[0], "reference": False, "mechanism": trial["mechanism"],
                                "outcome": _outcome(branch.step(actions))})
        for method in methods[1:]:
            row = {**method, "reference": False, "actions": [], "outcome": None, "mechanism": mechanism}
            _alternative(root, state, trial, method, row)
            results.append(row)
        return {
            "decision_time_s": state.recorded["decision_time_s"],
            "verification": {"matched": True, "prefix_frames": state.batch - 1, "checks": checks},
            "observation": inputs, "results": results,
        }
