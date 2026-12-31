"""Execute one claimed run and publish complete replay frames as they arrive."""

import csv
import gzip
import json
import os
import sys
import traceback
from pathlib import Path

from .frame_index import CHUNK_FRAMES, facts, save_catalog, seal
from .runs import _finish, _publish_file, _write_progress
from .storage import database


class Cancelled(Exception):
    pass


def _json(value):
    return json.dumps(value, separators=(",", ":"), allow_nan=False)


def _publish(path: Path, payload: bytes):
    temp = path.with_suffix(".tmp")
    with gzip.open(temp, "wb", compresslevel=1) as stream:
        stream.write(payload)
    _publish_file(temp, path)


class Recorder:
    def __init__(self, db, key, directory, events, metrics):
        self.db = db
        self.key = key
        self.directory = directory
        self.events = events
        self.metrics = metrics
        self.writer = None
        self.frames = 0
        self.chunk = []
        self.rows = []

    def on_start(self, meta, catalog, geography):
        shared = {"meta": meta, "catalog": catalog, "geography": geography}
        _publish(self.directory / "shared.json.gz", _json(shared).encode())
        save_catalog(self.directory, meta, catalog)

    def seal_block(self):
        if self.rows:
            seal(self.directory, (self.frames - 1) // CHUNK_FRAMES, self.rows)
            self.rows.clear()

    def on_frame(self, frame):
        record = frame["record"]
        if self.writer is None:
            self.writer = csv.DictWriter(self.metrics, fieldnames=list(record))
            self.writer.writeheader()
        self.writer.writerow({
            k: _json(v) if isinstance(v, (dict, list)) else v for k, v in record.items()
        })
        self.metrics.flush()
        for event in frame["events"]:
            self.events.write(_json(event) + "\n")
        self.events.flush()
        index, offset = divmod(self.frames, CHUNK_FRAMES)
        if offset == 0:
            self.chunk.clear()
        self.chunk.append(_json(frame).encode())
        _publish(self.directory / f"frames-{index:04d}.json.gz", b"[" + b",".join(self.chunk) + b"]")
        self.frames += 1
        if "before" in frame:
            self.rows.append(facts(frame))
        if self.frames % CHUNK_FRAMES == 0:
            self.seal_block()

    def progress(self, percent, message):
        with self.db:
            result = self.db.execute(
                """UPDATE runs SET progress=?, frames=?, message=?
                   WHERE id=? AND status='running' AND cancel_requested=0""",
                (percent, self.frames, message, self.key),
            )
            if not result.rowcount:
                raise Cancelled
        _write_progress(self.directory, "running", percent, self.frames, message)


def execute(root: Path, key: str):
    directory = root / "runs" / key
    with database(root) as db:
        # A Windows venv launches a separate interpreter behind the launcher PID.
        with db:
            claimed = db.execute("UPDATE runs SET pid=? WHERE id=? AND status='running'",
                                 (os.getpid(), key))
            if not claimed.rowcount:
                return
        settings = json.loads((directory / "snapshot.json").read_text(encoding="utf-8"))["settings"]
        failure = None
        with (
            (directory / "events.jsonl").open("w", encoding="utf-8") as events,
            (directory / "metrics.csv").open("w", encoding="utf-8", newline="") as metrics,
        ):
            recorder = Recorder(db, key, directory, events, metrics)
            try:
                recorder.progress(0, "Loading simulation engine")
                from .engine import simulate

                summary = simulate(settings, recorder.on_start, recorder.on_frame, recorder.progress)
            except Cancelled:
                summary = None
            except BaseException as error:  # noqa: BLE001 - persist plugin exits with their traceback
                failure = (str(error) or type(error).__name__, traceback.format_exc())
            recorder.seal_block()
        db.execute("UPDATE runs SET frames=? WHERE id=?", (recorder.frames, key))
        row = db.execute("SELECT * FROM runs WHERE id=?", (key,)).fetchone()
        if failure:
            _finish(db, root, row, "failed", failure[0], error=failure[1])
        elif row["cancel_requested"]:
            _finish(db, root, row, "cancelled", "Cancelled")
        else:
            _finish(db, root, row, "succeeded", "Completed", summary=summary)


if __name__ == "__main__":
    execute(Path(sys.argv[1]), sys.argv[2])
