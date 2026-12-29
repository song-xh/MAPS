"""On-disk workspace shared by the CLI, HTTP service, and simulation processes."""

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path


def home() -> Path:
    return Path(os.environ.get("MAPS_HOME", "output/workbench")).expanduser().resolve()


def timestamp() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


@contextmanager
def database(root: Path):
    root.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(root / "maps.sqlite", timeout=15)
    db.row_factory = sqlite3.Row
    try:
        with db:
            yield db
    finally:
        db.close()
