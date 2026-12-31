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


class HistoryConflict(Exception):
    """The requested change no longer matches the saved history."""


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
            CREATE TABLE IF NOT EXISTS training (
                id TEXT PRIMARY KEY, spec TEXT, validation TEXT, created_at TEXT,
                status TEXT DEFAULT 'queued', progress REAL DEFAULT 0, episode INTEGER DEFAULT 0,
                message TEXT DEFAULT 'Queued', error TEXT, started_at TEXT, finished_at TEXT,
                pid INTEGER, cancel_requested INTEGER DEFAULT 0, model_id TEXT, draft TEXT);
            CREATE INDEX IF NOT EXISTS training_status ON training(status);
            CREATE TABLE IF NOT EXISTS research_views (
                id TEXT PRIMARY KEY, experiment_id TEXT, created_at TEXT, contents TEXT);
            CREATE INDEX IF NOT EXISTS views_by_experiment ON research_views(experiment_id);
            CREATE TABLE IF NOT EXISTS probes (
                id TEXT PRIMARY KEY, run_id TEXT NOT NULL, metadata TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS probes_by_reference ON probes(run_id);
            CREATE TABLE IF NOT EXISTS history_trash (
                run_id TEXT PRIMARY KEY, kind TEXT NOT NULL, item_id TEXT NOT NULL, deleted_at TEXT NOT NULL);
            CREATE VIEW IF NOT EXISTS visible_runs AS
                SELECT * FROM runs WHERE id NOT IN (SELECT run_id FROM history_trash);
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
        return _run(db.execute("SELECT * FROM visible_runs WHERE id=?", (key,)).fetchone())


def _experiments(root: Path, key: str | None, include_deleted: bool = False) -> list[dict]:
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
        query = "SELECT * FROM runs WHERE 1" if include_deleted else (
            "SELECT * FROM runs WHERE id NOT IN (SELECT run_id FROM history_trash)"
        )
        if key is not None:
            query += " AND experiment_id=?"
        runs = db.execute(query + " ORDER BY rowid", params)
        for row in runs:
            results[row["experiment_id"]]["runs"].append(_run(row))
        return [item for item in results.values() if item["runs"]]


def list_experiments(root: Path, *, include_deleted: bool = False) -> list[dict]:
    return _experiments(root, None, include_deleted)


def get_experiment(root: Path, key: str) -> dict:
    result = _experiments(root, key)
    if not result:
        raise ValueError("Experiment not found")
    return result[0]


def rename_experiment(root: Path, key: str, name: str) -> dict:
    with database(root) as db:
        db.execute("UPDATE experiments SET name=?, spec=json_set(spec,'$.name',?) WHERE id=? "
                   "AND id IN (SELECT experiment_id FROM visible_runs)",
                   (name, name, key))
    return get_experiment(root, key)


def trash_run(root: Path, key: str, include_experiment: bool) -> dict:
    with database(root) as db:
        db.execute("BEGIN IMMEDIATE")
        run = db.execute("SELECT experiment_id, status FROM visible_runs WHERE id=?", (key,)).fetchone()
        if not run:
            raise HistoryConflict("Run is no longer available.")
        if run["status"] in ("queued", "running"):
            raise HistoryConflict("Cancel this run and wait for it to stop first.")
        sibling = db.execute("SELECT 1 FROM visible_runs WHERE experiment_id=? AND id<>? LIMIT 1",
                             (run["experiment_id"], key)).fetchone()
        if not sibling and not include_experiment:
            raise HistoryConflict("This is the last run. Confirm moving the experiment to the recycle bin too.")
        db.execute("INSERT INTO history_trash VALUES (?, 'runs', ?, ?)", (key, key, timestamp()))
    return {"run_ids": [key]}


def trash_experiments(root: Path, ids: list[str]) -> dict:
    deleted = []
    with database(root) as db:
        db.execute("BEGIN IMMEDIATE")
        now = timestamp()
        for key in dict.fromkeys(ids):
            rows = db.execute("SELECT id,status FROM visible_runs WHERE experiment_id=?", (key,)).fetchall()
            if not rows:
                raise HistoryConflict("Experiment is no longer available.")
            if any(row["status"] in ("queued", "running") for row in rows):
                raise HistoryConflict("Cancel active runs and wait for them to stop first.")
            db.executemany("INSERT INTO history_trash VALUES (?, 'experiments', ?, ?)",
                           ((row["id"], key, now) for row in rows))
            deleted.extend(row["id"] for row in rows)
    return {"run_ids": deleted}


def list_trash(root: Path) -> list[dict]:
    """Keep individually trashed runs separate even when their parent is removed later."""
    with database(root) as db:
        rows = db.execute("""
            SELECT t.item_id, t.deleted_at, t.kind, e.id AS experiment_id, e.name,
                   r.id, r.status, json_extract(r.settings, '$.algorithm') AS algorithm,
                   json_extract(r.settings, '$.variant_name') AS variant_name,
                   json_extract(r.settings, '$.seed') AS seed,
                   (SELECT COUNT(*) FROM probes p WHERE p.run_id=r.id) AS probe_count,
                   NOT EXISTS(SELECT 1 FROM visible_runs WHERE experiment_id=e.id) AS experiment_hidden
            FROM history_trash t JOIN runs r ON t.run_id=r.id JOIN experiments e ON e.id=r.experiment_id
            ORDER BY t.deleted_at DESC, r.rowid
        """)
        entries = {}
        for row in rows:
            item = entries.setdefault(row["item_id"], {
                "id": row["item_id"], "kind": row["kind"], "experiment_id": row["experiment_id"],
                "name": row["name"], "deleted_at": row["deleted_at"], "runs": [], "probe_count": 0,
                "experiment_hidden": bool(row["experiment_hidden"]),
            })
            item["runs"].append({key: row[key] for key in ("id", "status", "algorithm", "seed")})
            if row["variant_name"]:
                item["runs"][-1]["variant_name"] = row["variant_name"]
            item["probe_count"] += row["probe_count"]
        references = {}
        for row in db.execute("""
                SELECT DISTINCT t.item_id, v.id, json_extract(v.contents, '$.title') AS title
                FROM research_views v, json_each(v.contents, '$.run_ids') AS r
                JOIN history_trash t ON t.run_id = r.value"""):
            references.setdefault(row["item_id"], []).append(row["title"])
        for key, titles in references.items():
            entries[key]["views"] = titles
        return list(entries.values())


def restore(root: Path, kind: str, key: str) -> dict:
    with database(root) as db:
        rows = db.execute("DELETE FROM history_trash WHERE kind=? AND item_id=? RETURNING run_id",
                          (kind, key)).fetchall()
        if not rows:
            raise HistoryConflict("This item is no longer in the recycle bin.")
    return {"run_ids": [row["run_id"] for row in rows]}


def purge(root: Path, kind: str, key: str, confirm: bool) -> dict:
    if not confirm:
        raise HistoryConflict("Confirm permanent deletion of this item and its run files.")
    with database(root) as db:
        db.execute("BEGIN IMMEDIATE")
        rows = db.execute("""SELECT r.id, r.experiment_id FROM runs r
                             JOIN history_trash t ON t.run_id=r.id WHERE t.kind=? AND t.item_id=?""",
                          (kind, key)).fetchall()
        if not rows:
            raise HistoryConflict("This item is no longer in the recycle bin.")
        experiment = rows[0]["experiment_id"]
        run_ids = [row["id"] for row in rows]
        paths = [root / "runs" / run_id for run_id in run_ids]
        paths.extend(root / "probes" / run_id for run_id in run_ids)
        db.executemany("DELETE FROM probes WHERE run_id=?", ((run_id,) for run_id in run_ids))
        db.executemany("DELETE FROM runs WHERE id=?", ((run_id,) for run_id in run_ids))
        db.execute("DELETE FROM history_trash WHERE kind=? AND item_id=?", (kind, key))
        # The frozen checkpoint is shared by live and individually trashed runs.
        if not db.execute("SELECT 1 FROM runs WHERE experiment_id=?", (experiment,)).fetchone():
            db.execute("DELETE FROM experiments WHERE id=?", (experiment,))
            db.execute("DELETE FROM research_views WHERE experiment_id=?", (experiment,))
            paths.append(root / "experiments" / experiment)
        for path in paths:
            if path.exists():
                try:
                    shutil.rmtree(path)
                except OSError as exc:
                    raise HistoryConflict(f"Cleanup incomplete. Close open run files and retry. {exc}") from exc
    return {"run_ids": run_ids}


def repeat(root: Path, key: str) -> dict:
    environment = _environment()
    with database(root) as db:
        db.execute("BEGIN IMMEDIATE")
        run = _run(db.execute("SELECT * FROM visible_runs WHERE id=?", (key,)).fetchone())
        experiment_id = run["experiment_id"]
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
        run = _run(db.execute("SELECT * FROM visible_runs WHERE id=?", (key,)).fetchone())
        if run["status"] == "queued":
            _finish(db, root, run, "cancelled", "Cancelled before execution")
        elif run["status"] == "running":
            db.execute("UPDATE runs SET cancel_requested=1, message='Cancellation requested' WHERE id=?",
                       (key,))
    return get_run(root, key)


def _worker_failure(db, root, job, message, error):
    if job["kind"] == "training":
        from .training import finish

        finish(db, root, job["id"], "failed", message, error=error)
    else:
        row = db.execute("SELECT * FROM runs WHERE id=?", (job["id"],)).fetchone()
        _finish(db, root, row, "failed", message, error=error)


class Scheduler:
    """Share local interpreter slots across evaluation runs and training jobs."""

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
        with database(self.root) as db:
            running = {row["id"] for row in db.execute("""
                SELECT id FROM runs WHERE status='running'
                UNION ALL SELECT id FROM training WHERE status='running'
            """)}
        for key, child in self._children.items():
            if key not in running:
                child.wait()

    def _dispatch(self):
        while not self._stop.is_set():
            try:
                self._tick()
            except (OSError, sqlite3.Error):
                logger.exception("Could not dispatch pending jobs")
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
            for row in db.execute("""
                SELECT 'runs' AS kind, id, pid FROM runs WHERE status='running'
                UNION ALL SELECT 'training', id, pid FROM training WHERE status='running'
            """).fetchall():
                key = row["id"]
                if not psutil.pid_exists(row["pid"]):
                    message = "Worker exited unexpectedly"
                    if key in exits:
                        message += f" (code {exits[key]})"
                    _worker_failure(db, self.root, row, message, message)
                else:
                    free -= 1
            if free <= 0:
                return
            queued = db.execute("""
                SELECT 'runs' AS kind, id, created_at, rowid AS seq FROM runs WHERE status='queued'
                UNION ALL SELECT 'training', id, created_at, rowid FROM training WHERE status='queued'
                ORDER BY created_at, seq LIMIT ?
            """, (free,)).fetchall()
            for row in queued:
                key = row["id"]
                kind = row["kind"]
                directory = self.root / kind / key
                module = "maps_workbench.training_worker" if kind == "training" else "maps_workbench.worker"
                try:
                    with (directory / "run.log").open("ab") as log:
                        worker = subprocess.Popen(
                            [sys.executable, "-u", "-X", "utf8", "-m", module, str(self.root), key],
                            stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                        )
                except OSError as exc:
                    _worker_failure(db, self.root, row, str(exc), traceback.format_exc())
                    continue
                self._children[key] = worker
                message = "Starting training" if kind == "training" else "Starting simulation"
                db.execute(f"""UPDATE {kind} SET status='running', started_at=?, pid=?, message=?
                               WHERE id=?""", (timestamp(), worker.pid, message, key))
