"""Run trusted plugin discovery, checkpoint inspection and short MPCS episodes."""

import json
import subprocess
import sys
from contextlib import redirect_stdout
from pathlib import Path


def probe(action: str, **payload):
    try:
        result = subprocess.run(
            [sys.executable, "-X", "utf8", "-m", "maps_workbench.probe", action],
            input=json.dumps(payload), encoding="utf-8", capture_output=True, timeout=90, check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise ValueError(f"{action} timed out after 90 seconds") from exc
    if result.returncode:
        message = result.stderr.strip().splitlines()
        reason = message[-1] if message else f"process exited with code {result.returncode}"
        raise ValueError(f"{action} failed: {reason}")
    return json.loads(result.stdout)


def _checkpoint(path):
    import torch

    from mpcs.algorithms.PPO import PrivatePPOAgent
    from mpcs.artifact_schema import PPO_CHECKPOINT_SCHEMA_VERSION
    from mpcs.experiments.Presets import dataset_preset

    from .spec import ALL, MIXED

    states = torch.load(path, map_location="cpu", weights_only=False)
    if not isinstance(states, dict) or not states:
        raise ValueError("Expected MPCS PPO agent states keyed by platform")
    valid = [f"P{i}" for i in range(1, 17)]
    ids = [p for p in valid if p in states]
    if len(ids) != len(states) or (len(ids) > 1 and ids != valid[:len(ids)]):
        raise ValueError("Expected one mixed learner or a complete set of PPO platforms")
    config = dataset_preset("synthetic", output_root=Path("output"),
                            platform_count=max(2, valid.index(ids[-1]) + 1))
    for platform in ids:
        agent = PrivatePPOAgent.from_experiment_config(platform_id=platform, experiment_config=config)
        agent.load_checkpoint_state(states[platform])
    return {"platform_ids": ids, "mode": MIXED if len(ids) == 1 else ALL,
            "schema_version": PPO_CHECKPOINT_SCHEMA_VERSION, "parameters": states[ids[0]]["config"]}


def _dry_run(runs):
    from .engine import simulate
    from .spec import ScenarioConfig

    def ignore(*_):
        pass

    results = []
    for settings in runs:
        synthetic = ScenarioConfig(platforms=settings["platforms"], pickups_per_platform=3,
                                   sharing_rate=settings["sharing_rate"]).model_dump()
        settings = {**settings, **synthetic}
        settings.pop("dataset_path", None)
        settings.pop("network_path", None)
        summary = simulate(settings, ignore, ignore, ignore)
        results.append({key: summary[key] for key in (
            "algorithm", "batches", "assigned_pickups", "total_pickups", "operating_profit"
        )})
    return {"ok": True, "results": results}


if __name__ == "__main__":
    with redirect_stdout(sys.stderr):
        data = json.load(sys.stdin)
        if sys.argv[1] == "checkpoint":
            response = _checkpoint(**data)
        elif sys.argv[1] == "plugin":
            from .plugins import discover

            response = discover(**data)
        elif sys.argv[1] == "decision":
            from .probe_trial import evaluate

            response = evaluate(**data)
        else:
            response = _dry_run(**data)
    print(json.dumps(response))
