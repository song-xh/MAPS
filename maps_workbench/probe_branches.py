"""Short branch artifacts belong to their reference run and never enter the run queue."""

import gzip
import json
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

from . import runs
from .storage import database, timestamp


def _directory(root, key, branch_id):
    with database(root) as db:
        if not db.execute("SELECT 1 FROM visible_runs WHERE id=?", (key,)).fetchone():
            raise FileNotFoundError(f"Run {key} is unavailable.")
    folder = root / "probes" / key / "branches" / branch_id
    if not (folder / "status.json").is_file():
        raise FileNotFoundError(f"Branch {branch_id} is unavailable for this run.")
    return folder


def _status(folder):
    return json.loads((folder / "status.json").read_text(encoding="utf-8"))


def _save(folder, status):
    temp = folder / "status.tmp"
    temp.write_text(json.dumps(status, allow_nan=False), encoding="utf-8")
    runs._publish_file(temp, folder / "status.json")


def list_branches(root, key):
    runs.get_run(root, key)
    paths = (root / "probes" / key / "branches").glob("*/status.json")
    return sorted((_status(p.parent) for p in paths), key=lambda item: item["created_at"], reverse=True)


def load_branch(root, key, branch_id):
    folder = _directory(root, key, branch_id)
    data = _status(folder)
    if data["status"] == "succeeded":
        data.update(json.loads((folder / "result.json").read_text(encoding="utf-8")))
    return data


def branch_frames(root, key, branch_id, *, reference=False):
    """Explicit branch reads use the same frame schema and absolute batch numbers as the recording."""
    folder = _directory(root, key, branch_id)
    status = _status(folder)
    if status["status"] != "succeeded":
        raise ValueError("Select a completed branch.")
    if reference:
        from .probe_replay import recorded_frames

        yield from recorded_frames(root, runs.get_run(root, key), status["end_batch"], status["batch"])
    else:
        with gzip.open(folder / "frames.jsonl.gz", "rt", encoding="utf-8") as stream:
            for line in stream:
                yield json.loads(line)


def start(root, run, trial):
    key, branch_id = run["id"], uuid4().hex
    folder = root / "probes" / key / "branches" / branch_id
    folder.mkdir(parents=True)
    data = {
        **trial, "id": branch_id, "run_id": key, "experiment_id": run["experiment_id"],
        "seed": run["seed"], "settings": run["settings"], "kind": "branch", "created_at": timestamp(),
        "status": "running", "stage": "preparing", "current": 0,
    }
    _save(folder, data)
    subprocess.Popen([sys.executable, "-X", "utf8", "-m", "maps_workbench.probe_branches", str(root), key, branch_id])
    return data


def cancel(root, key, branch_id):
    folder = _directory(root, key, branch_id)
    status = _status(folder)
    if status["status"] == "running":
        (folder / "cancel").touch()
    return status


def execute(root, key, branch_id):
    folder = root / "probes" / key / "branches" / branch_id
    status = _status(folder)
    frames = folder / "frames.jsonl.gz"

    def checkpoint(stage, number):
        if (folder / "cancel").exists():
            raise InterruptedError
        status.update(stage=stage, current=number)
        _save(folder, status)

    try:
        checkpoint("preparing", 0)
        from .probe_branch import evaluate

        with gzip.open(frames, "wt", compresslevel=1, encoding="utf-8") as stream:
            def publish(frame):
                stream.write(json.dumps(frame, separators=(",", ":"), allow_nan=False) + "\n")

            result = evaluate(root, runs.get_run(root, key), status, checkpoint, publish)
        checkpoint("saving", status["end_batch"])
        (folder / "result.json").write_text(json.dumps(result, allow_nan=False), encoding="utf-8")
        status.update(status="succeeded")
    except InterruptedError:
        status.update(status="cancelled")
    except Exception as exc:
        status.update(status="failed", error=str(exc) or type(exc).__name__)
    if status["status"] != "succeeded":
        frames.unlink(missing_ok=True)
    if folder.exists():
        _save(folder, {**status, "finished_at": timestamp()})


if __name__ == "__main__":
    execute(Path(sys.argv[1]), sys.argv[2], sys.argv[3])
