"""Persistent experiments and a bounded local queue shared by API and CLI."""

import json
import logging
import platform
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
import traceback
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path
from uuid import uuid4

import psutil

from .storage import database, timestamp

logger = logging.getLogger(__name__)


def initialize(root: Path) -> None:
    with database(root) as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS experiments (
                id TEXT PRIMARY KEY, name TEXT, spec TEXT, created_at TEXT);
            CREATE TABLE IF NOT EXISTS runs (
                id TEXT PRIMARY KEY, experiment_id TEXT, settings TEXT, created_at TEXT,
                repeat_of TEXT, status TEXT DEFAULT 'queued', progress REAL DEFAULT 0,
                frames INTEGER DEFAULT 0, message TEXT DEFAULT 'Queued', summary TEXT,
                error TEXT, started_at TEXT, finished_at TEXT, pid INTEGER,
                cancel_requested INTEGER DEFAULT 0);
            CREATE INDEX IF NOT EXISTS run_status ON runs(status);
            CREATE INDEX IF NOT EXISTS run_experiment ON runs(experiment_id);
        """)


def _environment() -> dict:
    packages = {}
    for name in ("mpcs-simulator", "numpy", "scipy", "networkx", "torch", "pyarrow"):
        try:
            packages[name] = version(name)
        except PackageNotFoundError:
            pass
    repo = Path(__file__).resolve().parent.parent
    info = {"python": platform.python_version(), "platform": platform.platform(), "packages": packages}
    if (repo / ".git").exists():
        try:
            def git(*args):
                return subprocess.check_output(
                    ["git", *args], cwd=repo, text=True, stderr=subprocess.DEVNULL
                ).strip()

            info["code_revision"] = git("rev-parse", "HEAD")
            info["dirty"] = bool(git("status", "--porcelain", "--", "maps_workbench", "maps_demo", "mpcs"))
        except (OSError, subprocess.CalledProcessError):
            pass
    return info


def _enqueue(db, root, experiment_id, spec, settings, environment, repeat_of=None) -> str:
    key = uuid4().hex
    created = timestamp()
    directory = root / "runs" / key
    directory.mkdir(parents=True)
    snapshot = {
        "run_id": key, "experiment_id": experiment_id, "created_at": created,
        "repeat_of": repeat_of, "spec": spec, "settings": settings, "environment": environment,
    }
    (directory / "snapshot.json").write_text(json.dumps(snapshot, indent=2), encoding="utf-8")
    db.execute("""INSERT INTO runs (id, experiment_id, settings, created_at, repeat_of)
                  VALUES (?, ?, ?, ?, ?)""",
               (key, experiment_id, json.dumps(settings), created, repeat_of))
    _write_progress(directory, "queued", 0, 0, "Queued")
    return key


def submit(root: Path, spec: dict, settings: list[dict]) -> dict:
    if not settings:
        raise ValueError("An experiment requires at least one run")
    key = uuid4().hex
    environment = _environment()
    # Training can replace the CLI checkpoints. All seeds share the same frozen weights.
    snapshots = {}
    for config in settings:
        if config.get("model_builtin") and config["model"] not in snapshots:
            target = root / "experiments" / key / (config["model"] + ".pt")
            target.parent.mkdir(parents=True, exist_ok=True)
            snapshots[config["model"]] = str(shutil.copy2(config["model_path"], target))
    with database(root) as db:
        db.execute("INSERT INTO experiments VALUES (?, ?, ?, ?)",
                   (key, spec["name"], json.dumps(spec), timestamp()))
        for config in settings:
            if config.get("model_builtin"):
                config = {**config, "model_path": snapshots[config["model"]]}
            _enqueue(db, root, key, spec, config, environment)
    return get_experiment(root, key)


def _run(row: sqlite3.Row) -> dict:
    if row is None:
        raise ValueError("Run not found")
    run = dict(row)
    settings = json.loads(run["settings"])
    run.update(settings=settings, algorithm=settings["algorithm"], seed=settings["seed"],
               summary=json.loads(run["summary"]) if run["summary"] else None,
               cancel_requested=bool(run["cancel_requested"]))
    return run


def get_run(root: Path, key: str) -> dict:
    with database(root) as db:
        return _run(db.execute("SELECT * FROM runs WHERE id=?", (key,)).fetchone())


def _experiments(root: Path, key: str | None) -> list[dict]:
    with database(root) as db:
        db.execute("BEGIN")
        params = () if key is None else (key,)
        experiments = db.execute(
            "SELECT * FROM experiments " + ("ORDER BY rowid DESC" if key is None else "WHERE id=?"),
            params,
        )
        results = {
            row["id"]: {**row, "spec": json.loads(row["spec"]), "runs": []} for row in experiments
        }
        runs = db.execute("SELECT * FROM runs " + ("" if key is None else "WHERE experiment_id=?")
                          + " ORDER BY rowid", params)
        for row in runs:
            results[row["experiment_id"]]["runs"].append(_run(row))
        return list(results.values())


def list_experiments(root: Path) -> list[dict]:
    return _experiments(root, None)


def get_experiment(root: Path, key: str) -> dict:
    result = _experiments(root, key)
    if not result:
        raise ValueError("Experiment not found")
    return result[0]


def repeat(root: Path, key: str) -> dict:
    run = get_run(root, key)
    experiment_id = run["experiment_id"]
    environment = _environment()
    with database(root) as db:
        spec = db.execute("SELECT spec FROM experiments WHERE id=?", (experiment_id,)).fetchone()[0]
        new_id = _enqueue(db, root, experiment_id, json.loads(spec), run["settings"], environment, key)
    return get_run(root, new_id)


def _publish_file(temp: Path, target: Path) -> None:
    # Windows can keep a file locked while the live inspector is reading it.
    deadline = time.monotonic() + 2
    while True:
        try:
            temp.replace(target)
            return
        except PermissionError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.025)


def _write_progress(directory, status, progress, frames, message):
    state = {"status": status, "progress": progress, "frames": frames, "message": message}
    temp = directory / "progress.tmp"
    temp.write_text(json.dumps(state), encoding="utf-8")
    _publish_file(temp, directory / "progress.json")
    with (directory / "run.log").open("a", encoding="utf-8") as log:
        print(timestamp(), status, f"{progress:.1f}%", message, file=log)


def _finish(db, root, row, status, message, *, summary=None, error=None):
    directory = root / "runs" / row["id"]
    progress = 100 if status == "succeeded" else row["progress"]
    if summary is not None:
        (directory / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    if error:
        with (directory / "run.log").open("a", encoding="utf-8") as log:
            print(error, file=log)
    _write_progress(directory, status, progress, row["frames"], message)
    db.execute("""UPDATE runs SET status=?, progress=?, message=?, summary=?, error=?, finished_at=?
                  WHERE id=?""",
               (status, progress, message, json.dumps(summary) if summary is not None else None,
                error, timestamp(), row["id"]))


def cancel(root: Path, key: str) -> dict:
    with database(root) as db:
        db.execute("BEGIN IMMEDIATE")
        run = _run(db.execute("SELECT * FROM runs WHERE id=?", (key,)).fetchone())
        if run["status"] == "queued":
            _finish(db, root, run, "cancelled", "Cancelled before execution")
        elif run["status"] == "running":
            db.execute("UPDATE runs SET cancel_requested=1, message='Cancellation requested' WHERE id=?",
                       (key,))
    return get_run(root, key)


class Scheduler:
    """Claim slots in SQLite, launching one fresh interpreter per run."""

    def __init__(self, root: Path, concurrency: int = 1):
        if concurrency < 1:
            raise ValueError("Concurrency must be positive")
        self.root = root.resolve()
        self.concurrency = concurrency
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._dispatch, daemon=True)
        self._children: dict[str, subprocess.Popen] = {}

    def start(self):
        initialize(self.root)
        self._thread.start()
        return self

    def stop(self):
        self._stop.set()
        self._thread.join()
        for key, child in self._children.items():
            if get_run(self.root, key)["status"] != "running":
                child.wait()

    def _dispatch(self):
        while not self._stop.is_set():
            try:
                self._tick()
            except (OSError, sqlite3.Error):
                logger.exception("Could not dispatch pending simulations")
            self._stop.wait(0.2)

    def _tick(self):
        exits = {}
        for key, child in list(self._children.items()):
            if child.poll() is not None:
                exits[key] = child.returncode
                del self._children[key]
        with database(self.root) as db:
            # The slot count and the new worker PID must commit together across schedulers.
            db.execute("BEGIN IMMEDIATE")
            free = self.concurrency
            for row in db.execute("SELECT * FROM runs WHERE status='running'").fetchall():
                key = row["id"]
                if not psutil.pid_exists(row["pid"]):
                    message = "Worker exited unexpectedly"
                    if key in exits:
                        message += f" (code {exits[key]})"
                    _finish(db, self.root, row, "failed", message, error=message)
                else:
                    free -= 1
            if free <= 0:
                return
            queued = db.execute(
                "SELECT * FROM runs WHERE status='queued' ORDER BY rowid LIMIT ?", (free,)
            ).fetchall()
            for row in queued:
                key = row["id"]
                directory = self.root / "runs" / key
                try:
                    with (directory / "run.log").open("ab") as log:
                        worker = subprocess.Popen(
                            [sys.executable, "-u", "-X", "utf8", "-m", "maps_workbench.worker",
                             str(self.root), key],
                            stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                        )
                except OSError as exc:
                    _finish(db, self.root, row, "failed", str(exc), error=traceback.format_exc())
                    continue
                self._children[key] = worker
                db.execute("""UPDATE runs SET status='running', started_at=?, pid=?,
                              message='Starting simulation' WHERE id=?""", (timestamp(), worker.pid, key))
