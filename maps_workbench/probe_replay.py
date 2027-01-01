"""Resume a pinned workbench run at a verified MPCS decision boundary."""

from __future__ import annotations

import json
from contextlib import contextmanager
from dataclasses import dataclass
from functools import partial
from pathlib import Path

from maps_demo.engine import replay_components
from mpcs.config import ExperimentConfig
from mpcs.core.Framework import PreparedEnvironment
from mpcs.experiments.Runner import Episode, open_episode

from . import algorithms, assets, replay
from .engine import prepare_run
from .frame_index import read_catalog
from .spec import MIXED, TARGET


def _check(label, recorded, actual):
    if recorded == actual:
        return
    if isinstance(recorded, dict) and isinstance(actual, dict):
        if recorded.keys() != actual.keys():
            key = min(recorded.keys() ^ actual.keys())
            raise ValueError(f"{label}.{key} is missing from the recording or replay.")
        for key in recorded:
            _check(f"{label}.{key}", recorded[key], actual[key])
        return
    if isinstance(recorded, list) and isinstance(actual, (list, tuple)) and len(recorded) == len(actual):
        for index, (left, right) in enumerate(zip(recorded, actual)):
            _check(f"{label}[{index}]", left, right)
        return
    raise ValueError(f"{label} differs from the recorded run.")


def _metrics(record):
    return {k: v for k, v in record.items() if k != "bpt_s"}


def _before(number, stored, episode):
    label = f"Batch {number}"
    if not all(field in stored for field in ("before", "events", "decisions", "record")):
        raise ValueError(f"{label} lacks the recorded state and events required to verify a replay.")
    _check(f"{label} number", stored.get("batch"), number)
    _check(f"{label} decision clock", stored.get("decision_time_s"), episode.environment.current_time_s)
    _check(f"{label} before", stored["before"], episode.observer.before)
    _check(f"{label} pending parcels", stored.get("batch_parcels"), episode.observer.batch_parcels)
    if episode.observer.batches:
        _check(f"{label} prior ledger", _metrics(stored.get("prior_metrics", {})),
               _metrics(episode.observer.batches[-1]))


def _completed(recorded, frame):
    """Compare decisions, execution, receipts and the unrounded ledger, excluding wall time."""
    label = f"Batch {frame['batch']}"
    for key in ("decisions", "time_s", "after", "thresholds", "details"):
        _check(f"{label} {key}", recorded.get(key), frame[key])
    _check(f"{label} record", _metrics(recorded["record"]), _metrics(frame["record"]))
    if frame["batch"] == 1:
        _check(f"{label} initial ledger", _metrics(recorded.get("prior_metrics", {})), _metrics(frame["prior_metrics"]))
    _check(f"{label} events",
           [e for e in recorded.get("events", []) if e["type"] != "batch_timing"],
           [e for e in frame["events"] if e["type"] != "batch_timing"])


def _inputs(root, run):
    path = root / "runs" / run["id"] / "snapshot.json"
    snapshot = json.loads(path.read_text(encoding="utf-8"))
    settings = snapshot["settings"]
    _check("Run identity", snapshot["run_id"], run["id"])
    _check("Frozen settings", settings, run["settings"])
    for key in ("dataset", "network"):
        asset = assets.get_asset(root, key + "s", settings[key])
        _check(f"{key.title()} version", settings.get(key + "_version"), asset["version"])
    if settings.get("plugins"):
        raise ValueError("The plugin's private policy history cannot be restored.")
    versions = {m["id"]: m["version"] for m in algorithms.catalog(root) if m["builtin"]}
    if settings["mode"] == MIXED:
        expected = {p: versions[p] for p in settings["platform_policies"].values()}
        _check("Policy versions", settings.get("policy_versions"), expected)
    else:
        _check("Algorithm version", settings.get("algorithm_version"), versions[settings["algorithm"]])
    if settings.get("model"):
        if not Path(settings["model_path"]).is_file():
            raise ValueError(f"Frozen model checkpoint is unavailable: {settings['model_path']}")
        if not settings["model_builtin"]:
            model = assets.get_asset(root, "models", settings["model"])
            _check("Model version", settings["model_version"], model["version"])
    return settings


def recorded_frames(root, run, batch, first=1):
    offset = (first - 1) // replay.CHUNK_FRAMES * replay.CHUNK_FRAMES
    for start in range(offset, batch, replay.CHUNK_FRAMES):
        count = min(batch - start, replay.CHUNK_FRAMES)
        frames = replay.published_chunk(root, run["id"], start // replay.CHUNK_FRAMES, batch)
        if len(frames) != count:
            raise ValueError(f"Batch {start + len(frames) + 1} is missing from the recorded prefix.")
        yield from frames[max(0, first - start - 1):]


@dataclass
class _Source:
    root: Path
    run: dict
    batch: int
    settings: dict
    config: ExperimentConfig
    prepared: PreparedEnvironment
    catalog: dict

    @contextmanager
    def fork(self, checkpoint=None):
        """Replay from reset so each branch owns its policy, random streams and settlement."""
        factory = None if self.settings["mode"] == TARGET else partial(algorithms.make_session, self.settings)
        frames = []
        create, observer = replay_components(
            self.settings, self.config, self.prepared, factory=factory, batch_sink=frames.append,
        )
        _check("Parcel catalog", self.catalog, observer.catalog)
        with open_episode(self.config, self.prepared, create,
                          seed=self.settings["seed"], observer=observer) as episode:
            state = ProbeState(self, episode, frames)
            for number, stored in enumerate(recorded_frames(self.root, self.run, self.batch), 1):
                if checkpoint:
                    checkpoint("prefix", number)
                _before(number, stored, episode)
                if number == self.batch:
                    state.recorded = stored
                    yield state
                    return
                for platform, obs in state.observations.items():
                    state.observation_history[platform].append(obs)
                _completed(stored, state.step())


class ProbeState:
    """An independent, executable episode at the requested batch."""

    recorded: dict

    def __init__(self, source: _Source, episode: Episode, frames: list[dict]):
        self._source = source
        self._episode = episode
        self._frames = frames
        self.batch = source.batch
        self.settings = source.settings
        self.config = episode.config
        self.prepared = episode.prepared
        self.environment = episode.environment
        self.observer = episode.observer
        self.session = episode.session
        self.observation_history = {platform: [] for platform in self.config.platform_ids}

    @property
    def observations(self):
        return self.environment.current_observations

    def fork(self, checkpoint=None):
        return self._source.fork(checkpoint)

    def decide(self):
        return self._episode.decide()

    def step(self, actions=None):
        self._episode.step(actions)
        return self._frames.pop()

    def verify_original(self):
        with self.fork() as branch:
            frame = branch.step()
            _completed(self.recorded, frame)
            return frame

    def verify_through(self, end, checkpoint):
        """Advance an unchanged control, yielding each verified recording in order."""
        source = self._source
        for number, stored in enumerate(
            recorded_frames(source.root, source.run, end, first=self.batch), self.batch
        ):
            checkpoint("control", number)
            _before(number, stored, self._episode)
            _completed(stored, self.step())
            yield stored


@contextmanager
def restore(root: Path, run: dict, batch: int, checkpoint=None):
    """Rebuild from the run's pinned inputs. Recorded frames are evidence for comparison."""
    if not 1 <= batch <= run["frames"]:
        raise ValueError(f"Batch {batch} is outside the published run.")
    try:
        settings = _inputs(root, run)
        meta, catalog = read_catalog(root, run["id"], scan=True)
        if not meta.get("evidence_version"):
            raise ValueError("The run lacks the decision evidence required to verify a replay.")
        _check("Replay settings", meta.get("settings"), settings)
        if checkpoint:
            checkpoint("preparing", 0)
        config, prepared = prepare_run(settings)
        try:
            source = _Source(root, run, batch, settings, config, prepared, catalog)
            with source.fork(checkpoint) as state:
                yield state
        finally:
            prepared.road_network.close()
    except FileNotFoundError as error:
        raise ValueError(f"Replay input is unavailable: {error.filename}") from error
