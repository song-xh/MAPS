"""Short-lived progress for file inspection and matching on the local HTTP server."""

from threading import Thread
from uuid import uuid4

from . import assets

_jobs = {}


def status(key):
    if key not in _jobs:
        raise ValueError("Import task expired. Inspect the source files again.")
    return _jobs[key]


def cancel(key):
    task = status(key)
    task["cancel"] = True
    return {"status": task["status"]}


def start(root, function, *args):
    # Only the most recent completed dialogs need to remain readable.
    finished = [k for k, task in _jobs.items() if task["status"] != "running"]
    for k in finished[:-16]:
        _jobs.pop(k, None)
    key = uuid4().hex
    task = _jobs[key] = {
        "status": "running",
        "stage": "Starting",
        "current": 0,
        "total": 1,
    }

    def progress(stage, current, total, file):
        if task.get("cancel"):
            raise ValueError("Import cancelled")
        task.update(stage=stage, current=current, total=total, file=file)

    def run():
        try:
            result = function(*args, progress=progress)
            if task.get("cancel"):
                if result.get("id") and not result.get("reused"):
                    assets.discard_preview(root, result["id"])
                task.update(status="cancelled")
            else:
                task.update(status="completed", result=result)
        except Exception as exc:  # noqa: BLE001 - return failures to the polling import dialog
            task.update(
                status="cancelled" if task.get("cancel") else "failed", error=str(exc)
            )

    Thread(target=run, daemon=True).start()
    return {"job": key}
