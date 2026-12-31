"""Trusted Python entry points loaded in discovery and simulation processes."""

import sys
from collections.abc import Callable
from dataclasses import dataclass
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

from mpcs.core.LocalMatching import LOCAL_MATCHER_NAMES
from mpcs.experiments import MPCSRunner

from .algorithms import parameter_schema
from .spec import ALL, MIXED


@dataclass(frozen=True)
class Learner:
    inspect_checkpoint: Callable
    load_policy: Callable
    train: Callable | None


class PluginRunner(MPCSRunner):
    def __init__(self, parameters):
        super().__init__()
        self.parameters = parameters
        self.matchers = {}
        self.learners = {}

    def register_learner(self, name, *, inspect_checkpoint, load_policy, train=None):
        """Bind a checkpoint inspector, frozen pool policy loader and optional trainer."""
        if not name or name in self.learners:
            raise ValueError(f"Invalid or duplicate learner: {name!r}")
        if not callable(inspect_checkpoint) or not callable(load_policy) or (train is not None and not callable(train)):
            raise ValueError(f"{name} needs callable checkpoint and policy hooks")
        self.learners[name] = Learner(inspect_checkpoint, load_policy, train)

    def register_local_matcher(self, name, factory):
        """The factory returns a mapping from platform ID to MPCS local matcher."""
        if not name or name in LOCAL_MATCHER_NAMES or name in self.matchers:
            raise ValueError(f"Invalid or duplicate local matcher: {name!r}")
        self.matchers[name] = factory

    def cross_factory(self, name):
        return self._cross_mechanisms[name]

    def load_file(self, path, source):
        snapshot = Path(path).parent
        module_name = "maps_plugin_" + snapshot.name
        spec = spec_from_file_location(module_name, path, submodule_search_locations=[str(snapshot)])
        module = module_from_spec(spec)
        sys.modules[module_name] = module
        if Path(source).is_file():
            sys.path.insert(0, str(Path(source).parent))
        sys.path.insert(0, str(snapshot))
        spec.loader.exec_module(module)
        module.register(self)
        return getattr(module, "ALGORITHMS", {})


def _schema(key, definition):
    from jsonschema import Draft202012Validator

    schema = {**parameter_schema(), **definition}
    Draft202012Validator.check_schema(schema)
    if schema["type"] != "object":
        raise ValueError(f"{key} parameter schema must describe an object")
    return schema


def discover(path, source):
    runner = PluginRunner({})
    standalone = set(runner.algorithms.names)
    pools = runner.algorithms.pool_policy_names
    cross = set(runner.cross_mechanism_names)
    metadata = runner.load_file(path, source)
    standalone = set(runner.algorithms.names) - standalone
    pools = runner.algorithms.pool_policy_names - pools
    cross = set(runner.cross_mechanism_names) - cross
    if not (standalone or pools or runner.learners or cross or runner.matchers):
        raise ValueError("register(runner) must add an algorithm, learner, pool policy, matcher or mechanism")
    algorithms = []
    for key in sorted(standalone | pools | runner.learners.keys()):
        info = metadata.get(key, {})
        learner = runner.learners.get(key)
        if learner and (key in standalone or key in pools):
            raise ValueError(f"{key} is registered as both a learner and a policy")
        family = "deep_learning" if learner else "heuristic"
        if info.get("family", family) != family:
            raise ValueError(f"{key} family does not match register(runner). Use register_learner for deep learning.")
        supported = [ALL, MIXED] if learner else ([ALL] if key in standalone else []) + ([MIXED] if key in pools else [])
        modes = info.get("modes", supported)
        if not modes or set(modes) - set(supported):
            raise ValueError(f"{key} must declare supported evaluation modes from {supported}")
        points = info.get("decision_points", ["pool"])
        if "pool" not in points or set(points) - {"pool", "local", "cross"} or (learner and points != ["pool"]):
            raise ValueError(f"Invalid decision points for {key}. Learners select the pool only.")
        trainable = bool(learner and learner.train)
        if not trainable and info.get("training_schema"):
            raise ValueError(f"{key} declares training parameters without a train hook")
        matcher = info.get("local_matcher", "greedy")
        mechanism = info.get("mechanism", "paper" if learner else "regional-fixed")
        if learner and ALL in modes:
            if matcher not in LOCAL_MATCHER_NAMES and matcher not in runner.matchers:
                raise ValueError(f"Unknown local matcher: {matcher}")
            if mechanism not in runner.cross_mechanism_names:
                raise ValueError(f"Unknown cross mechanism: {mechanism}")
        algorithms.append({
            "id": key, "name": info.get("name", key), "modes": modes, "category": "Plugin",
            "description": info.get("description", "Local Python policy"),
            "family": family, "decision_points": points, "trainable": trainable,
            "framework": info.get("framework", "PyTorch") if learner else None,
            "needs_model": bool(learner), "future_orders": info.get("future_orders", False),
            "local_matcher": matcher, "mechanism": mechanism,
            "schema": _schema(key, info.get("schema", {})),
            "training_schema": _schema(key, info.get("training_schema", {})),
        })
    return {
        "algorithms": algorithms,
        "mechanisms": [{"id": k, "name": k} for k in sorted(cross)],
        "matchers": [{"id": k, "name": k, "supports_ppo": False} for k in runner.matchers],
    }
