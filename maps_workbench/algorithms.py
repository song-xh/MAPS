"""Algorithm capabilities and execution for resolved experiment specifications."""

from dataclasses import replace
from pathlib import Path

from mpcs.config import PPOConfig

from . import assets
from .spec import ALL, MIXED, TARGET

FUTURE_ORDER_METHODS = {"impgta", "ramcom"}

_PPO_DEFAULTS = PPOConfig()
_PPO_TRAINING = {
    "learning_rate": {"title": "Actor learning rate", "exclusiveMinimum": 0},
    "critic_learning_rate": {"title": "Critic learning rate", "exclusiveMinimum": 0},
    "gamma": {"title": "Discount factor", "minimum": 0, "maximum": 1},
    "clip_ratio": {"title": "Clip ratio", "exclusiveMinimum": 0, "exclusiveMaximum": 1},
    "entropy_coefficient": {"title": "Entropy coefficient", "minimum": 0},
}

_POLICY_EVIDENCE = {
    "greedy": "Fare rank and feasible courier options",
    "rl-capa": "Revenue score, threshold and local checks",
    "ramcom": "Fare and sampled threshold",
    "ppo": "Chosen action and execution only",
}


def parameter_schema(properties=None):
    return {"type": "object", "properties": properties or {}, "additionalProperties": False}


def _builtins() -> list[dict]:
    def method(key, label, modes, mechanism, description, *, schema=None):
        ppo = key == "ppo"
        points = ["pool"] if ppo else ["pool", "local"]
        if key in {"rl-capa", "mra", "impgta", "ramcom", "fed-ltd"}:
            points.append("cross")
        return {
            "id": key, "name": label, "version": "1", "modes": modes,
            "category": "Model" if ppo else "Baseline",
            "mechanism": mechanism, "description": description, "builtin": True,
            "family": "deep_learning" if ppo else "heuristic", "decision_points": points,
            "needs_model": ppo, "trainable": ppo, "framework": "PyTorch" if ppo else None,
            "future_orders": key in FUTURE_ORDER_METHODS,
            "evidence": _POLICY_EVIDENCE.get(key, "Local plan selection and execution"),
            "schema": parameter_schema(schema),
            "training_schema": parameter_schema({
                name: {**rule, "type": "number", "default": getattr(_PPO_DEFAULTS, name)}
                for name, rule in _PPO_TRAINING.items()
            } if ppo else {}),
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
               "Independent platform policies with legal-action masks and frozen evaluation.", schema={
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
        {"family": "heuristic", "decision_points": ["pool"], "trainable": False, "framework": None,
         "training_schema": parameter_schema(), **m,
         "evidence": "Action and execution, plus any observations supplied by the plugin"}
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


def _parameters(item, mode, supplied, schema_key="schema"):
    from jsonschema import Draft202012Validator

    key, schema = item["id"], item[schema_key]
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


def resolve_algorithm(root: Path, settings: dict, *, training=False) -> dict:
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

    learners = {item["id"]: item for item in components if item["needs_model"]}
    if mixed and learners:
        slots = [p for p, name in lineup.items() if name in learners]
        if slots != [settings["learner_platform"]]:
            raise ValueError("Choose one learning policy and select its platform as the learner")
    learner = next(iter(learners.values()), None)
    resolved = {**settings, "future_orders": any(item["future_orders"] for item in components)}
    if mixed:
        mechanism = _component(mechanisms(root), settings["cross_mechanism"], "cross mechanism")
        matcher = _component(matchers(root), settings["local_matcher"], "local matcher")
        if "ppo" in learners and not matcher["supports_ppo"]:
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
    if learner:
        resolved.update(learner_algorithm=learner["id"], learner_plugin_id=learner.get("plugin_id"))
    if training:
        if not learner or not learner["trainable"]:
            raise ValueError("Choose a trainable learning policy")
        resolved["training_params"] = _parameters(learner, mode, settings.get("training_params", {}),
                                                  "training_schema")
    elif learner:
        from .models import resolve_model

        resolved.update(resolve_model(root, resolved, learner))
    elif settings.get("model"):
        raise ValueError("Choose a learning policy before attaching a model checkpoint")
    return resolved


class _PoolSession:
    """Run one pool policy per platform with common matching and settlement."""

    def __init__(self, runner, settings, config, prepared, seed, policy=None):
        from mpcs.core.LocalMatching import build_local_matchers

        registry = runner.algorithms
        if policy is not None:
            registry = registry.copy()
            registry.register_policy(settings["learner_algorithm"], policy)
        lineup = (settings["platform_policies"] if settings["mode"] == MIXED else
                  dict.fromkeys(config.platform_ids, settings["algorithm"]))
        self.policies = {
            platform: registry.create_pool_policy(name, config, prepared, seed)
            for platform, name in lineup.items()
        }
        matcher = settings["local_matcher"]
        if matcher in runner.matchers:
            local = runner.matchers[matcher](config, prepared, seed)
        else:
            local = build_local_matchers(config.platform_ids, matcher)
        cross = runner.cross_factory(settings["cross_mechanism"])
        self.services = {**cross(config, prepared, seed), "local_matchers": local}

    def environment_kwargs(self):
        return self.services

    def decide(self, platform_id, observation, config):
        return self.policies[platform_id].decide(platform_id, observation, config)

    @property
    def batch_processing_time_s_by_platform(self):
        return {p: policy.batch_processing_time_s_by_platform[p] for p, policy in self.policies.items()}


def plugin_runner(settings):
    from .plugins import PluginRunner

    method = settings["algorithm"]
    params = settings.get("params", {})
    runner = PluginRunner(params if method == "mixed" else {method: params})
    for plugin in settings.get("plugins", []):
        runner.load_file(plugin["path"], plugin["source"])
    return runner


def plugin_trainer(settings):
    """Give learning plugins the same opponents and execution services as frozen runs."""
    from mpcs.experiments.Runner import run_episode

    runner = plugin_runner(settings)
    name = settings["learner_algorithm"]
    learner = runner.learners[name]

    def train(**kwargs):
        def play_episode(policy, seed):
            def factory(config, prepared, run_seed):
                return _PoolSession(runner, settings, config, prepared, run_seed, policy)

            summary, _ = run_episode(
                kwargs["config"], kwargs["prepared"], factory, seed=seed, method=name,
                on_batch=lambda _: kwargs["check_cancelled"](),
            )
            return summary

        return learner.train(settings=settings, play_episode=play_episode, **kwargs)

    return train


def ppo_config(config, parameters):
    overrides = {key: parameters[key] for key in _PPO_TRAINING if key in parameters}
    return replace(config, ppo=replace(config.ppo, **overrides))


def make_session(settings, config, prepared, seed):
    from .engine import greedy_session

    method = settings["algorithm"]
    if method == "greedy":
        return greedy_session(config, prepared, seed, settings.get("cross_mechanism", "paper"),
                              settings.get("params", {}).get("max_detour_km", 0))
    if method == "ppo":
        from mpcs.algorithms.PPOTraining import ppo_checkpoint_factory

        factory = ppo_checkpoint_factory(settings["model_path"], local_matcher=settings["local_matcher"])
        return factory(ppo_config(config, settings.get("model_parameters", {})), prepared, seed)

    runner = plugin_runner(settings)
    learner = settings.get("learner_algorithm")
    if learner in runner.learners:
        policy = runner.learners[learner].load_policy(Path(settings["model_path"]), runner.parameters[learner])
        return _PoolSession(runner, settings, config, prepared, seed, policy)
    if method != "mixed":
        return runner.algorithms.create(method, config, prepared, seed)
    if "ppo" not in settings["platform_policies"].values():
        return _PoolSession(runner, settings, config, prepared, seed)

    from mpcs.algorithms.PPOTraining import mixed_checkpoint_factory

    opponents = {p: name for p, name in settings["platform_policies"].items() if name != "ppo"}
    factory = mixed_checkpoint_factory(
        settings["model_path"], settings["learner_platform"], opponents, runner.algorithms,
        cross_mechanism_factory=runner.cross_factory(settings["cross_mechanism"]),
        local_matcher=settings["local_matcher"],
    )
    return factory(ppo_config(config, settings.get("model_parameters", {})), prepared, seed)
