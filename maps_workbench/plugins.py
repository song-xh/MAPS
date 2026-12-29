"""Trusted Python entry points loaded in discovery and simulation processes."""

import sys
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

from mpcs.core.LocalMatching import LOCAL_MATCHER_NAMES
from mpcs.experiments import MPCSRunner

from .spec import ALL, MIXED


class PluginRunner(MPCSRunner):
    def __init__(self, parameters):
        super().__init__()
        self.parameters = parameters
        self.matchers = {}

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


def discover(path, source):
    from jsonschema import Draft202012Validator

    runner = PluginRunner({})
    standalone = set(runner.algorithms.names)
    pools = runner.algorithms.pool_policy_names
    cross = set(runner.cross_mechanism_names)
    metadata = runner.load_file(path, source)
    standalone = set(runner.algorithms.names) - standalone
    pools = runner.algorithms.pool_policy_names - pools
    cross = set(runner.cross_mechanism_names) - cross
    if not (standalone or pools or cross or runner.matchers):
        raise ValueError("register(runner) must add an algorithm, pool policy, matcher or mechanism")
    algorithms = []
    for key in sorted(standalone | pools):
        info = metadata.get(key, {})
        schema = {"type": "object", "properties": {}, "additionalProperties": False,
                  **info.get("schema", {})}
        Draft202012Validator.check_schema(schema)
        if schema["type"] != "object":
            raise ValueError(f"{key} parameter schema must describe an object")
        modes = ([ALL] if key in standalone else []) + ([MIXED] if key in pools else [])
        algorithms.append({
            "id": key, "name": info.get("name", key), "modes": modes, "category": "Plugin",
            "description": info.get("description", "Local Python policy"),
            "needs_model": False, "future_orders": info.get("future_orders", False),
            "local_matcher": info.get("local_matcher", "greedy"),
            "mechanism": info.get("mechanism", "regional-fixed"), "schema": schema,
        })
    return {
        "algorithms": algorithms,
        "mechanisms": [{"id": k, "name": k} for k in sorted(cross)],
        "matchers": [{"id": k, "name": k, "supports_ppo": False} for k in runner.matchers],
    }
