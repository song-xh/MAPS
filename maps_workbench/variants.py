"""Expand each intervention directly from one validated, resolved baseline."""

from . import algorithms
from .spec import ALL, MIXED, TARGET, ScenarioConfig

SUPPLY_FACTORS = {"speed_kmh", "vehicle_capacity", "vehicles_per_platform"}
SCENARIO_FACTORS = SUPPLY_FACTORS | {"deadline_s", "sharing_rate"}


def same_orders(left, right, deadline_shift=0):
    """A changed pickup deadline must preserve every other sampled attribute."""
    if not deadline_shift:
        return left == right
    if left.keys() != right.keys():
        return False
    for pid, parcel in left.items():
        if parcel["parcel_type"] == "pickup":
            parcel = {**parcel, "deadline_s": parcel["deadline_s"] + deadline_shift}
        if parcel != right[pid]:
            return False
    return True


def _change(inputs, baseline, variant, spec):
    factor, value = variant.factor, variant.value
    method, mode = inputs["algorithm"], inputs["mode"]
    mixed = mode == MIXED
    if factor in SCENARIO_FACTORS:
        if isinstance(value, (bool, str)):
            raise ValueError(f"{factor} requires a number.")
        scenario = ScenarioConfig.model_validate({**spec.scenario.model_dump(), factor: value})
        if mode == TARGET and method == "rl-capa" and scenario.sharing_rate > 0.7:
            raise ValueError("DAPA requires sharing rate ≤ 0.7")
        updates = {factor: getattr(scenario, factor)}
        if factor == "speed_kmh":
            updates["speed_km_per_s"] = scenario.speed_kmh / 3600
        return updates, baseline[factor], updates[factor]
    if factor == "reposition" and mode != TARGET and value is True:
        return {"reposition": True}, False, True
    if factor == "model" and baseline.get("model") and isinstance(value, str):
        return {"model": value}, baseline["model"], value
    if factor in {"local_matcher", "cross_mechanism"}:
        if mixed and isinstance(value, str):
            return {factor: value}, baseline[factor], value
        if mode == ALL and (method, factor) in {("greedy", "cross_mechanism"), ("ppo", "local_matcher")}:
            return {"params": {**inputs["params"], factor: value}}, baseline[factor], value
    if mixed and factor.startswith("platform_policies.") and isinstance(value, str):
        platform = factor.split(".", 1)[1]
        policies = inputs["platform_policies"]
        if platform not in policies or baseline.get("learner_algorithm") in (policies[platform], value):
            raise ValueError("Change one non-learner platform and keep the learner fixed.")
        lineup = {**policies, platform: value}
        params = {k: v for k, v in inputs["params"].items() if k in lineup.values()}
        return {"platform_policies": lineup, "params": params}, policies[platform], value
    parts = factor.split(".")
    if parts[0] == "params" and len(parts) == (3 if mixed else 2):
        field = parts[-1]
        if field in {"cross_mechanism", "local_matcher"} and method in {"greedy", "ppo"}:
            raise ValueError(f"Use {field} as the factor.")
        if mixed:
            policy = parts[1]
            if policy not in baseline["params"]:
                raise ValueError(f"{policy} is outside this lineup.")
            configured = baseline["params"][policy]
            params = {**inputs["params"], policy: {**configured, field: value}}
        else:
            configured = baseline["params"]
            params = {**configured, field: value}
        if field in configured:
            return {"params": params}, configured[field], value
    raise ValueError(f"Unsupported change for this baseline: {factor}.")


def conditions(root, spec, inputs, baseline):
    designs = [dict(baseline, variant_id="baseline", variant_name="Baseline", reposition=False,
                    factor="baseline", before=None, after=None)]
    seen = set()
    for variant in spec.variants:
        try:
            overrides, before, after = _change(inputs, baseline, variant, spec)
            if before == after:
                raise ValueError("Choose a value different from the baseline.")
            if (variant.factor, after) in seen:
                raise ValueError("This change is already included.")
            seen.add((variant.factor, after))
            resolved = algorithms.resolve_algorithm(root, {**inputs, "reposition": False, **overrides})
        except ValueError as exc:
            raise ValueError(f"{variant.name} · {exc}") from exc
        designs.append(dict(resolved, variant_id=variant.id, variant_name=variant.name,
                            factor=variant.factor, before=before, after=after))
    return designs
