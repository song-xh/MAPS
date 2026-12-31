"""Run a single resolved experiment against the shared MPCS environment."""

from __future__ import annotations

from functools import partial
from time import perf_counter

from maps_demo.engine import prepare_demo, run_demo, run_prepared_replay
from mpcs.algorithms.baseline.Greedy import (
    GreedyParcelPolicy,
    build_neutral_greedy_context,
)
from mpcs.experiments.Runner import AlgorithmSession, builtin_cross_mechanisms


class _GreedySession:
    def __init__(self, config, prepared, seed, cross_mechanism, max_detour_km):
        self.policies = {
            platform: GreedyParcelPolicy(
                platform_id=platform, road_network=prepared.road_network,
                greedy_config=config.greedy, routing_config=config.routing,
                travel_cost_per_km=config.reward.travel_cost_per_km,
                max_detour_km=max_detour_km,
            )
            for platform in config.platform_ids
        }
        self.cross = builtin_cross_mechanisms()[cross_mechanism](config, prepared, seed)
        self.batch_processing_time_s_by_platform = dict.fromkeys(config.platform_ids, 0.0)

    def environment_kwargs(self):
        return {**self.cross, "local_matchers": self.policies}

    def decide(self, platform_id, observation, config):
        started = perf_counter()
        action = self.policies[platform_id].decide(
            build_neutral_greedy_context(observation=observation, config=config)
        )
        self.batch_processing_time_s_by_platform[platform_id] = perf_counter() - started
        return action


def greedy_session(config, prepared, seed, cross_mechanism="paper", max_detour_km=0) -> AlgorithmSession:
    """Use the fare-ordered policy and its exact matcher on every platform."""
    return _GreedySession(config, prepared, seed, cross_mechanism, max_detour_km)


def prepare_run(settings, progress=None, *, order_sources=None):
    """Build a fresh scenario using the resolved inputs of one workbench run."""
    if settings.get("dataset_path"):
        from .imports import prepare_external

        if progress:
            progress(0, "Preparing external scenario")
        return prepare_external(settings, order_sources=order_sources)
    return prepare_demo(settings, progress)


def simulate(settings: dict, on_start, on_frame, progress) -> dict:
    """Stream actual MPCS frames, then return the metrics for this execution scope."""
    def report(percent, message):
        progress(int(percent), message)

    mode = settings["mode"]
    if mode not in {"target_platform_demo", "all_platform_evaluation", "custom_mixed_policy"}:
        raise ValueError(f"Unknown evaluation mode: {mode}")
    sources = {}
    scenario = prepare_run(settings, report, order_sources=sources)
    config, prepared = scenario

    def publish(meta, catalog, geography):
        if sources:
            meta["order_sources"] = {pid: sources[pid] for pid in catalog}
            meta["sample_seed"] = str(settings["seed"] if settings.get("allocation") else prepared.partition_seed)
        on_start(meta, catalog, geography)

    try:
        if mode == "target_platform_demo":
            run = run_demo(settings, scenario=scenario, on_start=publish,
                           batch_sink=on_frame, progress=report)
        else:
            from .algorithms import make_session

            run = run_prepared_replay(
                settings, config, prepared, factory=partial(make_session, settings),
                on_start=publish, batch_sink=on_frame, progress=report,
            )
        summary = run["summary"]
        return {
            **summary, "algorithm": settings["algorithm"], "mode": mode,
            "seed": run["meta"]["seed"], "split": run["meta"]["split"],
            "analysis_end_s": run["meta"]["analysis_end_s"],
            "batches": len(run["batches"]), "total_pickups": summary["total"],
            "assigned_pickups": summary["assigned"], "expired_pickups": summary["expired"],
            "local_assignments": summary["local_count"], "cross_assignments": summary["cross_count"],
            "operating_profit": summary["profit"],
        }
    finally:
        prepared.road_network.close()
