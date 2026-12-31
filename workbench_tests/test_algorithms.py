"""Policy compatibility, local plugin discovery and inference-only PPO sessions."""

from pathlib import Path

import pytest

from maps_workbench import algorithms, assets, hub
from maps_workbench.engine import simulate
from maps_workbench.spec import ALL, MIXED, TARGET, ExperimentSpec, resolve


@pytest.fixture
def root(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    assets.initialize(tmp_path)
    return tmp_path


def lineup(first, second, **profile):
    return ExperimentSpec(
        scenario={"platforms": 2}, algorithms=["mixed"],
        profile={"mode": MIXED, "platform_policies": {"P1": first, "P2": second}, **profile},
    )


def run(settings):
    return simulate(settings, lambda *_: None, lambda *_: None, lambda *_: None)


def test_modes_parameters_and_mixed_pool_rules(root):
    methods = algorithms.catalog(root)
    recorded = {m["id"]: m["evidence"] for m in methods}
    assert "threshold" in recorded["rl-capa"] and "threshold" not in recorded["ppo"]
    assert {m["id"] for m in methods if TARGET in m["modes"]} == {
        "greedy", "rl-capa", "impgta", "mra", "ramcom",
    }
    with pytest.raises(ValueError, match="ramcom"):
        resolve(root, ExperimentSpec(algorithms=["ramcom"]))
    ramcom, = resolve(root, ExperimentSpec(algorithms=["ramcom"], profile={"mode": TARGET}))
    assert ramcom["future_orders"]
    with pytest.raises(ValueError, match="greedy.cross_mechanism"):
        resolve(root, ExperimentSpec(parameters={"greedy": {"cross_mechanism": "bad"}}))
    with pytest.raises(ValueError, match="greedy"):
        resolve(root, lineup("greedy", "localsum"))
    with pytest.raises(ValueError, match="local matcher"):
        resolve(root, lineup("rl-capa", "mra", local_matcher="bad"))
    selected, = resolve(root, lineup("impgta", "mra", local_matcher="km", cross_mechanism="pool-random"))
    assert selected["future_orders"]
    assert run(selected)["total_pickups"] == 20


def test_schema_controls_real_plugin_and_preserves_legacy_registration(root):
    threshold = hub.register_plugin(hub.LocalFile(path="examples/threshold_policy.py"))
    local = hub.register_plugin(hub.LocalFile(path="examples/custom_policy.py"))
    policy = next(m for m in algorithms.catalog(root) if m["id"] == "fare-threshold")
    assert "plugin" in policy["evidence"]
    assert policy["plugin_id"] == threshold["id"] and policy["modes"] == [ALL, MIXED]
    assert Path(threshold["path"]).parent.name == threshold["id"]

    def configure(value):
        spec = ExperimentSpec(
            algorithms=["fare-threshold"], scenario={"platforms": 2},
            parameters={"fare-threshold": {"minimum_fare": value}},
        )
        return resolve(root, spec)[0]

    with pytest.raises(ValueError, match="minimum_fare"):
        configure(-1)
    assert run(configure(0))["local_assignments"] > 0
    assert run(configure(1000))["local_assignments"] == 0
    mixed = lineup("local-first", "fare-threshold")
    configured, = resolve(root, mixed)
    assert configured["plugin_ids"] == [local["id"], threshold["id"]]
    assert configured["params"]["fare-threshold"]["minimum_fare"] == 10
    assert hub.dry_run(mixed)["results"][0]["total_pickups"] == 6


def test_plugin_directory_freezes_helpers_and_entrypoint_per_version(root):
    folder = root / "pricing"
    folder.mkdir()
    request = hub.LocalFile(path=str(folder))
    with pytest.raises(ValueError, match="plugin.py or __init__.py"):
        hub.register_plugin(request)
    register = '''
from .helpers import decide

def register(runner):
    runner.register_policy("pricing", decide)
'''
    (folder / "plugin.py").write_text(register, encoding="utf-8")
    (folder / "__init__.py").write_text("raise RuntimeError('wrong entry')", encoding="utf-8")
    (folder / "helpers.py").write_text('''
from pathlib import Path
from mpcs.core.Domain import ParcelAction

def decide(_config, _platform, observation):
    action = ParcelAction[Path(__file__).with_name("action.txt").read_text(encoding="utf-8")]
    return {p.parcel_id: action for p in observation.waiting_pickups}
''', encoding="utf-8")
    (folder / "action.txt").write_text("LOCAL", encoding="utf-8")
    first = hub.register_plugin(request)
    spec = ExperimentSpec(scenario={"platforms": 2}, algorithms=["pricing"])
    first_settings, = resolve(root, spec)
    (folder / "plugin.py").unlink()
    (folder / "__init__.py").write_text(register, encoding="utf-8")
    (folder / "action.txt").write_text("RELEASE", encoding="utf-8")
    second = hub.register_plugin(request)
    folder.rename(root / "offline")
    second_settings, = resolve(root, spec)
    assert (first["version"], second["version"]) == (1, 2)
    assert first_settings["plugin_ids"] == [first["id"]]
    assert second_settings["plugin_ids"] == [second["id"]]
    assert run(second_settings)["local_assignments"] == 0
    assert run(first_settings)["local_assignments"] > 0


def test_custom_components_and_process_failure(root):
    from fastapi.testclient import TestClient

    from maps_workbench.api import app

    plugin = root / "components.py"
    plugin.write_text('''
from mpcs.core.LocalMatching import build_local_matchers
from mpcs.experiments.Runner import builtin_cross_mechanisms

def register(runner):
    runner.register_cross_mechanism("regional", builtin_cross_mechanisms()["regional-fixed"])
    runner.register_local_matcher("pairs", lambda cfg, prepared, seed: build_local_matchers(cfg.platform_ids, "km"))
''', encoding="utf-8")
    entry = hub.register_plugin(hub.LocalFile(path=str(plugin)))
    assert entry["matchers"][0]["supports_ppo"] is False
    spec = lineup("mra", "localsum", cross_mechanism="regional", local_matcher="pairs")
    settings, = resolve(root, spec)
    assert settings["plugin_ids"] == [entry["id"]]
    plugin.write_text("raise RuntimeError('import failed')", encoding="utf-8")
    client = TestClient(app)
    failed = client.post("/api/plugins", json={"path": str(plugin)})
    assert failed.status_code == 422 and "import failed" in failed.json()["detail"]
    assert client.get("/api/matchers").json()[-1]["id"] == "pairs"
    assert run(settings)["total_pickups"] == 20


def test_ppo_requires_compatible_file(root):
    with pytest.raises(ValueError, match="checkpoint"):
        resolve(root, ExperimentSpec(algorithms=["ppo"]))
    with pytest.raises(ValueError, match="Missing local file"):
        hub.register_model(hub.Checkpoint(path=str(root / "missing.pt")))
    malformed = root / "broken.pt"
    malformed.write_bytes(b"not a checkpoint")
    with pytest.raises(ValueError, match="checkpoint"):
        hub.register_model(hub.Checkpoint(path=str(malformed)))
    assert not assets.list_assets(root, "models")


@pytest.mark.parametrize("mixed", [False, True])
def test_frozen_cpu_models(root, mixed):
    from mpcs.algorithms.PPOTraining import PPOTrainer
    from mpcs.experiments.Presets import dataset_preset

    config = dataset_preset("synthetic", output_root=root, platform_count=2)
    checkpoint = root / "episode.pt"
    options = {"learner_platform_id": "P1", "opponents_by_platform": {"P2": "mra"}} if mixed else {}
    PPOTrainer(config, **options).save_checkpoint(checkpoint)
    model = hub.register_model(hub.Checkpoint(path=str(checkpoint), training_seed=11, dataset="synthetic"))
    checkpoint.unlink()
    assert model["mode"] == (MIXED if mixed else ALL)
    assert model["platform_ids"] == (["P1"] if mixed else ["P1", "P2"])
    if mixed:
        spec = lineup("ppo", "mra", local_matcher="km", cross_mechanism="regional-fixed")
        spec.models["mixed"] = model["id"]
    else:
        spec = ExperimentSpec(algorithms=["ppo"], scenario={"platforms": 2}, models={"ppo": model["id"]})
    settings, = resolve(root, spec)
    assert run(settings)["total_pickups"] == 20
    with pytest.raises(ValueError, match="Checkpoint platforms"):
        resolve(root, ExperimentSpec(algorithms=["ppo"], models={"ppo": model["id"]}))
