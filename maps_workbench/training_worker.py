"""Train one policy against a fixed scenario in a scheduler-owned process."""

import json
import os
import sys
import traceback
from dataclasses import replace
from pathlib import Path
from time import monotonic

from . import algorithms, models, training
from .storage import database, timestamp


class Cancelled(Exception):
    pass


class Recorder:
    def __init__(self, db, key, directory, episodes):
        self.db = db
        self.key = key
        self.directory = directory
        self.episodes = episodes
        self.completed = 0
        self.last_report = 0

    def check_cancelled(self):
        row = self.db.execute("SELECT cancel_requested, status FROM training WHERE id=?", (self.key,)).fetchone()
        if row["cancel_requested"] or row["status"] != "running":
            raise Cancelled

    def report(self, progress, message):
        with self.db:
            result = self.db.execute("""
                UPDATE training SET progress=?, episode=?, message=?
                WHERE id=? AND status='running' AND cancel_requested=0
            """, (progress, self.completed, message, self.key))
            if not result.rowcount:
                raise Cancelled
        self.last_report = monotonic()
        with (self.directory / "run.log").open("a", encoding="utf-8") as log:
            print(timestamp(), f"{progress:.1f}%", message, file=log)

    def batch(self, episode, batch, steps):
        self.check_cancelled()
        if monotonic() - self.last_report >= 0.5:
            progress = 98 * (episode - 1 + batch / steps) / self.episodes
            self.report(progress, f"Episode {episode}/{self.episodes}, batch {batch}/{steps}")

    def record(self, values):
        episode = values["episode"]
        if episode != self.completed + 1 or episode > self.episodes:
            raise ValueError("Training must report each episode in order, starting at 1.")
        with (self.directory / "metrics.jsonl").open("a", encoding="utf-8") as stream:
            print(json.dumps(values, allow_nan=False), file=stream)
        self.completed = episode
        self.report(98 * episode / self.episodes, f"Completed episode {episode}/{self.episodes}")

    def ppo_episode(self, record):
        learner = record["learner"]
        metrics = {name: record[name] for name in (
            "episode", "learner", "seed", "batches", "operating_profit", "assignment_rate",
            "assigned_pickups", "total_pickups", "reward_by_platform", "wall_runtime_s",
        )}
        metrics["reward"] = record["reward_by_platform"][learner]
        metrics.update(record["updates"].get(learner, {}))
        self.record(metrics)


def _ppo(config, prepared, settings, spec, recorder):
    from mpcs.algorithms.PPOTraining import PPOTrainer

    config = algorithms.ppo_config(config, settings["training_params"])
    runner = algorithms.plugin_runner(settings)
    mixed = settings["mode"] == training.MIXED
    learner = settings["learner_platform"] if mixed else None
    opponents = {p: a for p, a in settings["platform_policies"].items() if p != learner} if mixed else {}
    trainer = PPOTrainer(
        config, device=spec.device, learner_platform_id=learner, opponents_by_platform=opponents,
        algorithm_registry=runner.algorithms, local_matcher=settings["local_matcher"],
        cross_mechanism_factory=runner.cross_factory(settings["cross_mechanism"]),
    )
    recorder.check_cancelled()
    trainer.train(
        episodes=spec.episodes, output_dir=recorder.directory, seed=spec.seed,
        tensorboard=False, show_progress=False, scenario_provider=lambda _config, _split: prepared,
        on_episode=recorder.ppo_episode,
        on_batch=lambda episode, frame: recorder.batch(episode, frame["batch"], config.training.max_steps_per_episode),
    )
    return recorder.directory / "checkpoints" / f"episode-{spec.episodes:06d}.pt"


def _train(settings, spec, recorder):
    import torch

    from .engine import prepare_run

    recorder.report(0, "Preparing training scenario")
    config, prepared = prepare_run(settings)
    try:
        recorder.check_cancelled()
        schedule = replace(config.training, device=spec.device, total_episodes=spec.episodes,
                           checkpoint_interval_episodes=spec.episodes, tensorboard_enabled=False)
        config = replace(config, training=schedule)
        torch.set_num_threads(schedule.torch_cpu_threads)
        recorder.report(0, "Training")
        if spec.algorithm == "ppo":
            return _ppo(config, prepared, settings, spec, recorder)
        train = algorithms.plugin_trainer(settings)
        return Path(train(
            config=config, prepared=prepared, output_dir=recorder.directory,
            seed=spec.seed, episodes=spec.episodes, device=spec.device, parameters=settings["training_params"],
            on_episode=recorder.record, check_cancelled=recorder.check_cancelled,
        ))
    finally:
        prepared.road_network.close()


def execute(root: Path, key: str):
    directory = root / "training" / key
    with database(root) as db:
        with db:
            claimed = db.execute("UPDATE training SET pid=? WHERE id=? AND status='running'", (os.getpid(), key))
            if not claimed.rowcount:
                return
        try:
            snapshot = json.loads((directory / "snapshot.json").read_text(encoding="utf-8"))
            settings = snapshot["settings"]
            spec = training.TrainingSpec.model_validate(snapshot["spec"])
            recorder = Recorder(db, key, directory, spec.episodes)
            recorder.report(0, "Loading training engine")
            checkpoint = _train(settings, spec, recorder)
            recorder.check_cancelled()
            if recorder.completed != spec.episodes:
                raise ValueError("Training finished without reporting every episode.")
            recorder.report(99, "Validating final checkpoint")
            model = models.register_checkpoint(
                root, checkpoint, spec.name, algorithm=spec.algorithm, settings=settings,
                check_cancelled=recorder.check_cancelled,
                metadata={
                    "training_id": key, "training_seed": spec.seed, "training_params": settings["training_params"],
                    "episodes": spec.episodes, "dataset": settings["dataset"],
                    "dataset_version": settings["dataset_version"], "network": settings["network"],
                    "network_version": settings["network_version"],
                },
            )
            draft = spec.experiment(model["id"])
            training.finish(db, root, key, "succeeded", "Completed", model_id=model["id"],
                            draft=draft.model_dump_json())
        except Cancelled:
            training.finish(db, root, key, "cancelled", "Cancelled")
        except BaseException as error:  # noqa: BLE001 - keep tracebacks for plugin exits
            training.finish(db, root, key, "failed", str(error) or type(error).__name__, error=traceback.format_exc())


if __name__ == "__main__":
    execute(Path(sys.argv[1]), sys.argv[2])
