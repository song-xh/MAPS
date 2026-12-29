"""Public experiments and registry contracts used by the CLI and workbench."""

import pytest


def test_settings_pair_seeds_and_restrict_platform_scope(tmp_path):
    from maps_workbench.assets import initialize
    from maps_workbench.spec import ExperimentSpec, resolve

    initialize(tmp_path)
    spec = ExperimentSpec(algorithms=["greedy", "mra"], seeds=[11, 17])
    runs = resolve(tmp_path, spec)
    assert {(r["algorithm"], r["seed"]) for r in runs} == {
        ("greedy", 11),
        ("mra", 11),
        ("greedy", 17),
        ("mra", 17),
    }
    assert all(r["mode"] == "all_platform_evaluation" for r in runs)
    with pytest.raises(ValueError, match="network"):
        resolve(tmp_path, ExperimentSpec(scenario={"network": "shanghai"}))
    with pytest.raises(ValueError, match="split"):
        resolve(
            tmp_path,
            ExperimentSpec(scenario={"dataset": "shanghai", "network": "shanghai", "split": "train"}),
        )
