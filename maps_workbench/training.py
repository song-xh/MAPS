"""Training plans, source isolation and durable local jobs."""

import json
from pathlib import Path
from typing import Literal
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field

from . import algorithms, assets
from .runs import _environment
from .spec import (
    ALL,
    MIXED,
    EvaluationProfile,
    ExperimentSpec,
    ScenarioConfig,
    resolve_scenario,
)
from .storage import database, timestamp


class TrainingError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


class TrainingSpec(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)
    name: str = Field(default="Training", min_length=1)
    algorithm: str = "ppo"
    scenario: ScenarioConfig = ScenarioConfig(split="train")
    evaluation: ScenarioConfig = ScenarioConfig()
    profile: EvaluationProfile = EvaluationProfile()
    episodes: int = Field(default=4, ge=1)
    seed: int = Field(default=11, ge=0)
    device: Literal["cpu", "cuda"] = "cpu"
    parameters: dict = {}
    evaluation_parameters: dict = {}

    def experiment(self, model_id=None):
        method = "mixed" if self.profile.mode == MIXED else self.algorithm
        params = self.evaluation_parameters.copy()
        if method == "ppo":
            params["local_matcher"] = self.profile.local_matcher
        return ExperimentSpec(
            name=self.name, scenario=self.evaluation, profile=self.profile,
            algorithms=[method], seeds=[self.seed], parameters={method: params},
            models={method: model_id} if model_id else {},
        )


def _check_sources(root: Path, spec: TrainingSpec):
    train, test = spec.scenario, spec.evaluation
    if train.split != "train" or test.split != "test":
        raise TrainingError("training_split", "Choose train for training and test for evaluation.")
    varying = {"split", "sources", "window_start", "window_end"}
    if train.model_dump(exclude=varying) != test.model_dump(exclude=varying):
        raise TrainingError("training_scenario", "Only source dates and arrival windows may differ between scenarios.")
    dataset = assets.get_asset(root, "datasets", train.dataset)
    if dataset["builtin"]:
        if "train" not in dataset["splits"] or not dataset["available"]:
            raise TrainingError("training_source", "This dataset has no available training split.")
        for scenario in (train, test):
            allowed = dataset["default_sources"].get(scenario.split, {}).values()
            if not set(scenario.sources.values()).issubset(allowed):
                raise TrainingError("training_source", "Use source files from the selected built-in split.")
        return

    # A v1 source denotes an operator in one table. Only day-partitioned
    # snapshots can prove separation by source date.
    if train.window_end <= test.window_start or test.window_end <= train.window_start:
        return
    if (dataset.get("schema") == "mapped-parcel-v2" and train.sources and test.sources
            and set(train.sources.values()).isdisjoint(test.sources.values())):
        return
    raise TrainingError("training_overlap", "Choose distinct training and evaluation days or disjoint arrival windows.")


def _preview(settings):
    fields = (*ScenarioConfig.model_fields, "dataset_name", "dataset_version", "network_name", "network_version")
    values = {name: settings[name] for name in fields}
    if settings["dataset"] == "synthetic":
        from .allocation import counts

        values["sample_counts"] = counts(settings)["sampled"]
    else:
        values["sample_counts"] = settings["sample_counts"]
    return values


def resolve(root: Path, spec: TrainingSpec) -> tuple[dict, dict]:
    """Resolve both source roles. Only the training settings reach the trainer."""
    _check_sources(root, spec)
    profile = spec.profile
    if profile.mode not in (ALL, MIXED):
        raise TrainingError("training_profile", "Use joint evaluation or a mixed lineup for training.")
    mixed = profile.mode == MIXED
    if mixed and profile.platform_policies.get(profile.learner_platform) != spec.algorithm:
        raise TrainingError("training_algorithm", "Select the training algorithm on the learning platform.")
    if not mixed and spec.algorithm == "ppo" and profile.cross_mechanism != "paper":
        raise TrainingError("training_profile", "Joint PPO uses the paper auction.")
    minimum = spec.scenario.platforms if not mixed and spec.algorithm == "ppo" else 1
    if spec.episodes < minimum:
        raise TrainingError("training_episodes", f"Use at least {minimum} episodes to train every platform.")
    if spec.device == "cuda":
        import torch

        if not torch.cuda.is_available():
            raise TrainingError("training_device", "CUDA is unavailable. Select CPU.")

    draft = spec.experiment()
    method = draft.algorithms[0]
    try:
        scenario = resolve_scenario(root, spec.scenario, training=True)
        evaluation = resolve_scenario(root, spec.evaluation)
    except OSError as error:
        raise TrainingError("training_source", f"Cannot read selected source: {error}") from error

    settings = algorithms.resolve_algorithm(root, {
        **scenario, **profile.model_dump(), "algorithm": method, "params": draft.parameters[method],
        "seed": spec.seed, "model": None, "training_params": spec.parameters,
    }, training=True)
    if settings["learner_algorithm"] != spec.algorithm:
        raise TrainingError("training_algorithm", "Select one trainable algorithm for this profile.")
    preview = _preview(scenario)
    held_out = _preview(evaluation)
    learners = [profile.learner_platform] if mixed else preview["sample_counts"]
    if any(not preview["sample_counts"][p]["pickup"] for p in learners):
        raise TrainingError("training_samples", "Include at least one training pickup for each learning platform.")
    if not any(row["pickup"] for row in held_out["sample_counts"].values()):
        raise TrainingError("training_samples", "Include pickups in the evaluation window.")
    validation = {
        "scenario": preview, "evaluation": held_out, "parameters": settings["training_params"],
        "min_episodes": minimum, "plugin_ids": settings["plugin_ids"],
    }
    return validation, settings


def submit(root: Path, spec: TrainingSpec) -> dict:
    validation, settings = resolve(root, spec)
    key, created = uuid4().hex, timestamp()
    directory = root / "training" / key
    directory.mkdir(parents=True)
    # Pin implicit date and ownership choices in the saved draft.
    for scenario, role in ((spec.scenario, "scenario"), (spec.evaluation, "evaluation")):
        scenario.sources = validation[role]["sources"]
        scenario.allocation = validation[role]["allocation"]
    snapshot = {
        "training_id": key, "created_at": created, "spec": spec.model_dump(), "settings": settings,
        "validation": validation, "environment": _environment(),
    }
    (directory / "snapshot.json").write_text(json.dumps(snapshot, indent=2), encoding="utf-8")
    (directory / "metrics.jsonl").touch()
    (directory / "run.log").write_text(f"{created} Queued\n", encoding="utf-8")
    with database(root) as db:
        db.execute("INSERT INTO training (id, spec, validation, created_at) VALUES (?, ?, ?, ?)",
                   (key, spec.model_dump_json(), json.dumps(validation), created))
    return get_job(root, key)


def _job(row):
    if not row:
        raise FileNotFoundError("Training job not found")
    job = dict(row)
    spec = json.loads(job["spec"])
    job.update(name=spec["name"], algorithm=spec["algorithm"], spec=spec,
               validation=json.loads(job["validation"]), cancel_requested=bool(job["cancel_requested"]),
               draft=json.loads(job["draft"]) if job["draft"] else None)
    return job


def get_job(root: Path, key: str) -> dict:
    with database(root) as db:
        return _job(db.execute("SELECT * FROM training WHERE id=?", (key,)).fetchone())


def list_jobs(root: Path) -> list[dict]:
    with database(root) as db:
        return [_job(row) for row in db.execute("SELECT * FROM training ORDER BY rowid DESC")]


def referenced(root: Path, asset_id: str) -> bool:
    with database(root) as db:
        return bool(db.execute("""
            SELECT 1 FROM training WHERE ? IN (
                json_extract(spec, '$.scenario.dataset'), json_extract(spec, '$.scenario.network'), model_id
            ) OR ? IN (SELECT value FROM json_each(validation, '$.plugin_ids')) LIMIT 1
        """, (asset_id, asset_id)).fetchone())


def finish(db, root, key, status, message, *, error=None, model_id=None, draft=None):
    finished = timestamp()
    with (root / "training" / key / "run.log").open("a", encoding="utf-8") as log:
        print(finished, status, message, file=log)
        if error:
            print(error, file=log)
    db.execute("""UPDATE training SET status=?, finished_at=?, message=?, error=?, model_id=?, draft=?,
                  progress=CASE WHEN ?='succeeded' THEN 100 ELSE progress END WHERE id=?""",
               (status, finished, message, error, model_id, draft, status, key))


def cancel(root: Path, key: str) -> dict:
    with database(root) as db:
        db.execute("BEGIN IMMEDIATE")
        job = _job(db.execute("SELECT * FROM training WHERE id=?", (key,)).fetchone())
        if job["status"] == "queued":
            finish(db, root, key, "cancelled", "Cancelled before execution")
        elif job["status"] == "running":
            db.execute("UPDATE training SET cancel_requested=1, message='Cancellation requested' WHERE id=?", (key,))
    return get_job(root, key)


def metrics(root: Path, key: str) -> list[dict]:
    from itertools import islice

    completed = get_job(root, key)["episode"]
    with (root / "training" / key / "metrics.jsonl").open(encoding="utf-8") as stream:
        return [json.loads(line) for line in islice(stream, completed)]
