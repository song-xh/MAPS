"""Algorithm capabilities and execution for resolved experiment specifications."""

from pathlib import Path

from . import assets
from .spec import ALL, MIXED, TARGET

FUTURE_ORDER_METHODS = {"impgta", "ramcom"}

_POLICY_EVIDENCE = {
    "greedy": "Fare rank and feasible courier options",
    "rl-capa": "Revenue score, threshold and local checks",
    "ramcom": "Fare and sampled threshold",
    "ppo": "Chosen action and execution only",
}


def _builtins() -> list[dict]:
    def method(key, label, modes, mechanism, description, *, category="Baseline", schema=None):
        return {
            "id": key, "name": label, "version": "1", "modes": modes, "category": category,
            "mechanism": mechanism, "description": description, "builtin": True,
            "needs_model": key == "ppo", "future_orders": key in FUTURE_ORDER_METHODS,
            "evidence": _POLICY_EVIDENCE.get(key, "Local plan selection and execution"),
            "schema": {"type": "object", "properties": schema or {}, "additionalProperties": False},
        }

    return [
        method("greedy", "Greedy", [ALL, TARGET], "paper",
               "Fare-first insertion. One new pickup per courier per batch.", schema={
                   "max_detour_km": {"title": "Maximum extra distance (km, 0 = unlimited)", "type": "number",
                                     "minimum": 0, "default": 0, "modes": [ALL]},
                   "cross_mechanism": {"title": "Cooperation mechanism", "type": "string",
                                       "enum": ["paper", "regional-fixed", "pool-random"],
                                       "default": "paper", "modes": [ALL]}}),
        method("rl-capa", "RL-CAPA", [ALL, TARGET, MIXED], "regional-fixed",
               "Rule-based CAMA. DAPA in the target demo, fixed payments in joint evaluation."),
        method("mra", "MRA", [ALL, TARGET, MIXED], "pool-random-fixed",
               "Iterative bid matching with a random cross-platform candidate."),
        method("impgta", "ImpGTA", [ALL, TARGET, MIXED], "pool-random-fixed",
               "Samples future orders to estimate demand before matching."),
        method("ramcom", "RamCOM", [TARGET], "ramcom",
               "Threshold sampled using the maximum fare across the target workload, including future orders."),
        method("localsum", "LocalSum", [ALL, MIXED], "regional-fixed",
               "Select feasible local insertions and wait on unassigned pickups."),
        method("fed-ltd", "Fed-LTD", [ALL, MIXED], "residual-random",
               "Bipartite local matching weighted by net revenue."),
        method("ppo", "PPO", [ALL, MIXED], "paper",
               "Frozen checkpoint inference with legal-action masks.", category="Model", schema={
                   "local_matcher": {"title": "Local matcher", "type": "string",
                                     "enum": ["greedy", "km"], "default": "greedy", "modes": [ALL]}}),
    ]


def _extensions(root, group):
    seen = set()
    for plugin in assets.list_assets(root, "plugins"):
        if plugin["name"] in seen:
            continue
        seen.add(plugin["name"])
        for item in plugin[group]:
            yield {**item, "version": plugin["version"], "plugin_id": plugin["id"],
                   "builtin": False, "available": Path(plugin["path"]).is_file()}


def catalog(root: Path) -> list[dict]:
    return _builtins() + [
        {**m, "evidence": "Action and execution, plus any observations supplied by the plugin"}
        for m in _extensions(root, "algorithms")
    ]


def mechanisms(root: Path) -> list[dict]:
    return [
        {"id": key, "name": name, "builtin": True, "version": 1}
        for key, name in (("paper", "Paper auction"), ("regional-fixed", "Regional fixed payment"),
                          ("pool-random", "Random pool, fixed payment"))
    ] + list(_extensions(root, "mechanisms"))


def matchers(root: Path) -> list[dict]:
    return [
        {"id": key, "name": name, "supports_ppo": True, "builtin": True, "version": 1}
        for key, name in (("greedy", "Greedy"), ("km", "KM"))
    ] + list(_extensions(root, "matchers"))


def _parameters(item, mode, supplied):
    from jsonschema import Draft202012Validator

    key, schema = item["id"], item["schema"]
    values = supplied
    if isinstance(supplied, dict):
        values = supplied.copy()
        for field, rule in schema["properties"].items():
            if mode not in rule.get("modes", [mode]):
                if field in supplied:
                    raise ValueError(f"{key}.{field} is unavailable for this evaluation profile")
            elif "default" in rule:
                values.setdefault(field, rule["default"])
    error = next(Draft202012Validator(schema).iter_errors(values), None)
    if error:
        field = ".".join([key, *map(str, error.path)])
        raise ValueError(f"{field}: {error.message}")
    return values


def _component(entries, key, kind):
    for entry in entries:
        if entry["id"] == key:
            return entry
    raise ValueError(f"Unknown {kind}: {key}")


def resolve_algorithm(root: Path, settings: dict) -> dict:
    mode, key = settings["mode"], settings["algorithm"]
    mixed = mode == MIXED
    if mixed != (key == "mixed"):
        raise ValueError("Mixed lineups require the mixed evaluation profile")
    methods = catalog(root)
    lineup = settings["platform_policies"] if mixed else {}
    selected = dict.fromkeys(lineup.values()) if mixed else {key: None}
    params = settings["params"]
    if mixed and params.keys() - selected.keys():
        raise ValueError("Mixed parameters must be keyed by a selected policy")
    components, configured = [], {}
    for name in selected:
        item = _component(methods, name, "algorithm")
        if mode not in item["modes"]:
            raise ValueError(f"{name} is unavailable for this evaluation profile")
        components.append(item)
        configured[name] = _parameters(item, mode, params.get(name, {}) if mixed else params)

    needs_model = "ppo" in selected
    resolved = {**settings, "future_orders": any(item["future_orders"] for item in components)}
    if mixed:
        mechanism = _component(mechanisms(root), settings["cross_mechanism"], "cross mechanism")
        matcher = _component(matchers(root), settings["local_matcher"], "local matcher")
        if needs_model and not matcher["supports_ppo"]:
            raise ValueError("PPO requires a greedy or km local matcher")
        resolved.update(params=configured, algorithm_version="1",
                        matcher_version=matcher["version"], mechanism_version=mechanism["version"],
                        policy_versions={item["id"]: item["version"] for item in components})
        components.extend((matcher, mechanism))
    else:
        item, params = components[0], configured[key]
        mechanism = "dapa" if key == "rl-capa" and mode == TARGET else item["mechanism"]
        resolved.update(params=params, algorithm_version=item["version"],
                        local_matcher=params["local_matcher"] if key == "ppo" else item.get("local_matcher", key),
                        cross_mechanism=params.get("cross_mechanism", mechanism) if key == "greedy" else mechanism)

    ids = list(dict.fromkeys(item["plugin_id"] for item in components if not item["builtin"]))
    plugins = []
    for plugin_id in ids:
        plugin = assets.get_asset(root, "plugins", plugin_id)
        if not Path(plugin["path"]).is_file():
            raise ValueError(f"Missing plugin: {plugin['path']}")
        plugins.append({field: plugin[field] for field in ("id", "path", "source", "version")})
    resolved.update(plugins=plugins, plugin_ids=ids)
    if needs_model:
        from .models import resolve_model

        resolved.update(resolve_model(root, settings))
    elif settings.get("model"):
        raise ValueError("Select PPO before attaching a checkpoint")
    return resolved


class _PoolSession:
    """Run one pool policy per platform with common matching and settlement."""

    def __init__(self, runner, settings, cross, config, prepared, seed):
        from mpcs.core.LocalMatching import build_local_matchers

        self.policies = {
            platform: runner.algorithms.create_pool_policy(name, config, prepared, seed)
            for platform, name in settings["platform_policies"].items()
        }
        matcher = settings["local_matcher"]
        if matcher in runner.matchers:
            local = runner.matchers[matcher](config, prepared, seed)
        else:
            local = build_local_matchers(config.platform_ids, matcher)
        self.services = {**cross(config, prepared, seed), "local_matchers": local}

    def environment_kwargs(self):
        return self.services

    def decide(self, platform_id, observation, config):
        return self.policies[platform_id].decide(platform_id, observation, config)

    @property
    def batch_processing_time_s_by_platform(self):
        return {p: policy.batch_processing_time_s_by_platform[p] for p, policy in self.policies.items()}


def make_session(settings, config, prepared, seed):
    from .engine import greedy_session
    from .plugins import PluginRunner

    method = settings["algorithm"]
    if method == "greedy":
        return greedy_session(config, prepared, seed, settings.get("cross_mechanism", "paper"),
                              settings.get("params", {}).get("max_detour_km", 0))
    if method == "ppo":
        from mpcs.algorithms.PPOTraining import ppo_checkpoint_factory

        factory = ppo_checkpoint_factory(settings["model_path"], local_matcher=settings["local_matcher"])
        return factory(config, prepared, seed)

    params = settings.get("params", {})
    runner = PluginRunner(params if method == "mixed" else {method: params})
    for plugin in settings.get("plugins", []):
        runner.load_file(plugin["path"], plugin["source"])
    if method != "mixed":
        return runner.algorithms.create(method, config, prepared, seed)
    cross = runner.cross_factory(settings["cross_mechanism"])
    if "ppo" not in settings["platform_policies"].values():
        return _PoolSession(runner, settings, cross, config, prepared, seed)

    from mpcs.algorithms.PPOTraining import mixed_checkpoint_factory

    opponents = {p: name for p, name in settings["platform_policies"].items() if name != "ppo"}
    factory = mixed_checkpoint_factory(
        settings["model_path"], settings["learner_platform"], opponents, runner.algorithms,
        cross_mechanism_factory=cross, local_matcher=settings["local_matcher"],
    )
    return factory(config, prepared, seed)
