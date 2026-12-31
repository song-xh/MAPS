"""Narrow, rebuildable decision and parcel records alongside the sealed replay blocks."""

import gzip
import json
from collections import Counter, OrderedDict, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from time import perf_counter

from . import replay, runs
from .replay import CHUNK_FRAMES

RECEIPTS = ("origin_receipt", "serving_receipt")
_parts: OrderedDict[tuple[Path, int], bytes] = OrderedDict()
_parts_lock = Lock()


def _remember(path, modified, data):
    """Keep up to 16 MiB of compressed records. Each query decodes its own rows."""
    if len(data) > 128 * 1024:
        return
    with _parts_lock:
        _parts[path, modified] = data
        if len(_parts) > 128:
            _parts.popitem(last=False)


def vehicles(frame):
    return {vid: {k: v for k, v in state.items() if k != "navigation"}
            for vid, state in frame["before"]["vehicles"].items()}


def facts(frame):
    """Keep only active parcels, transitions and offsets into this frame's event array."""
    before, after = frame["before"]["parcels"], frame["after"]["parcels"]
    pending = set(frame["batch_parcels"])
    decisions = frame.get("decisions", {})
    details = frame.get("details", {})
    active = pending | decisions.keys() | details.keys()
    active.update(pid for pid, state in after.items() if before.get(pid) != state)
    offsets = defaultdict(list)
    events = frame.get("events", [])
    for i, event in enumerate(events):
        pid = event.get("parcel_id")
        if pid in after:
            offsets[pid].append(i)
    items = {}
    for pid in active | offsets.keys():
        detail = details.get(pid, {})
        kinds = {}
        assignment = detail.get("assignment_id")
        for i in offsets[pid]:
            event = events[i]
            kinds[event["type"]] = None
            assignment = assignment or event.get("assignment_id")
        # Earlier city replays have named receipts in details but no event stream.
        for name in RECEIPTS:
            if detail.get(name):
                kinds[name] = None
                assignment = assignment or detail[name].get("assignment_id")
        items[pid] = {
            "action": decisions.get(pid), "pending": pid in pending,
            "before": before.get(pid), "after": after.get(pid),
            "assignment_id": assignment, "events": list(kinds), "offsets": offsets[pid],
        }
    record, prior = frame["record"], frame["prior_metrics"]
    previous = prior.get("profit_by_platform", {})
    return {
        "batch": frame["batch"], "decision_time_s": frame["decision_time_s"], "time_s": frame["time_s"],
        "profit": record["profit"], "delta": record["profit"] - prior["profit"],
        "delta_by_platform": {p: value - previous.get(p, 0)
                              for p, value in record.get("profit_by_platform", {}).items()},
        "items": items, "initial": vehicles(frame) if frame["batch"] == 1 else None,
    }


def _write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(data, separators=(",", ":"), allow_nan=False).encode()
    compressed = gzip.compress(raw, compresslevel=3)
    with NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temp.write(compressed)
    runs._publish_file(Path(temp.name), path)
    _remember(path, path.stat().st_mtime_ns, compressed)
    return len(compressed)


def save_catalog(directory: Path, meta, catalog):
    return _write(directory / "index" / "catalog.json.gz", {"meta": meta, "catalog": catalog})


def seal(directory: Path, index: int, rows: list[dict]):
    return _write(directory / "index" / f"part-{index:04d}.json.gz", rows)


def _directory(root, key):
    if key.startswith("preset:"):
        _, name, method = key.split(":", 2)
        return root / "preset-index" / name / method
    return root / "runs" / key


def _stored(source, part, stats):
    try:
        modified = part.stat().st_mtime_ns
    except FileNotFoundError:
        return None
    if modified < source.stat().st_mtime_ns:
        return None
    with _parts_lock:
        data = _parts.get((part, modified))
        if data is not None:
            _parts.move_to_end((part, modified))
    if data is None:
        data = part.read_bytes()
        stats["index_read_bytes"] += len(data)
        _remember(part, modified, data)
    stats["index_bytes"] += len(data)
    return json.loads(gzip.decompress(data))


def read_catalog(root, key, stats=None, scan=False):
    """Return the saved run metadata and parcel catalog without loading map geometry."""
    if stats is None:
        stats = Counter()
    directory = _directory(root, key)
    if key.startswith("preset:"):
        name, _ = replay._source(key)
        source = replay.LATEST if name == "latest" else replay.PRESET_ROOT / name / "shared.json.gz"
    else:
        source = directory / "shared.json.gz"
    if not source.is_file():
        return {}, {}
    data = None if scan else _stored(source, directory / "index" / "catalog.json.gz", stats)
    if data is None:
        start = perf_counter()
        data = replay.shared(root, key)
        stats["bytes_read"] += source.stat().st_size
        if not scan:
            size = save_catalog(directory, data["meta"], data["catalog"])
            stats["write_bytes"] += size
            stats["index_bytes"] += size
            stats["build_ms"] += (perf_counter() - start) * 1000
    return data["meta"], data["catalog"]


def _raw(root, run, index, stats):
    stats["blocks_read"] += 1
    path = replay.chunk_path(root, run["id"], index)
    if path != replay.LATEST:
        stats["bytes_read"] += path.stat().st_size
    return replay.published_chunk(root, run["id"], index, run["frames"])


def _partition(root, run, index, stats, scan):
    key = run["id"]
    source = replay.chunk_path(root, key, index)
    if source is None or not source.is_file():
        return [], []
    size = min(CHUNK_FRAMES, run["frames"] - index * CHUNK_FRAMES)
    sealed = size == CHUNK_FRAMES or run["status"] not in ("queued", "running")
    directory = _directory(root, key)
    if sealed and not scan:
        rows = _stored(source, directory / "index" / f"part-{index:04d}.json.gz", stats)
        if rows is not None:
            return rows[:size], []
    start = perf_counter()
    raw = _raw(root, run, index, stats)
    rows = [facts(f) for f in raw if "before" in f]
    if not sealed:
        stats["tail_frames"] += len(rows)
    elif not scan and len(rows) == size:
        size = seal(directory, index, rows)
        stats["built_blocks"] += 1
        stats["write_bytes"] += size
        stats["index_bytes"] += size
        stats["build_ms"] += (perf_counter() - start) * 1000
    return rows, raw


@dataclass
class RunIndex:
    meta: dict = field(default_factory=dict)
    catalog: dict = field(default_factory=dict)
    initial: dict | None = None
    batches: dict = field(default_factory=dict)
    parcels: dict = field(default_factory=lambda: defaultdict(list))
    assignments: dict = field(default_factory=lambda: defaultdict(list))
    frame: dict | None = None
    missing: list = field(default_factory=list)
    ledger_only: dict = field(default_factory=dict)
    last: int | None = None

    def add(self, row):
        if row["initial"] is not None:
            self.initial = row["initial"]
        second = row["decision_time_s"]
        self.batches[second] = row
        for pid, item in row["items"].items():
            self.parcels[pid].append(second)
            if item["assignment_id"]:
                self.assignments[item["assignment_id"]].append((second, pid))


def read_run(root: Path, run: dict, stats=None, scan=False, *, initial_only=False,
             at=None, trace=True) -> RunIndex:
    """Read one publication. Only the selected decision needs a full world snapshot."""
    result = RunIndex()
    if not run["frames"]:
        return result
    if stats is None:
        stats = Counter()
    result.meta, result.catalog = read_catalog(root, run["id"], stats, scan)
    blocks = range((run["frames"] + CHUNK_FRAMES - 1) // CHUNK_FRAMES)
    if initial_only:
        blocks = [0]
    elif at is not None and not trace and not scan and run["id"].startswith("preset:"):
        # The archived ledger contains physical timestamps, including empty batches.
        timeline = replay.timeline(root, run["id"])
        if timeline:
            result.last = timeline[-1]["decision_time_s"]
        blocks = sorted({0} | {(b["batch"] - 1) // CHUNK_FRAMES for b in timeline
                               if b["decision_time_s"] == at and b["batch"] <= run["frames"]})
    for index in blocks:
        rows, raw = _partition(root, run, index, stats, scan)
        if not rows:
            result.missing.append(index)
        for row in rows:
            result.add(row)
            if row["decision_time_s"] == at:
                frames = raw or _raw(root, run, index, stats)
                result.frame = next(f for f in frames if f["batch"] == row["batch"])
    if result.missing and not initial_only:
        # Keep known ledger times visible without treating a ledger row as a decision.
        csv = root / "runs" / run["id"] / "metrics.csv"
        if run["id"].startswith("preset:") or csv.is_file():
            if not run["id"].startswith("preset:"):
                stats["bytes_read"] += csv.stat().st_size
            for row in replay.timeline(root, run["id"]):
                if (row["batch"] - 1) // CHUNK_FRAMES in result.missing:
                    result.ledger_only[row["decision_time_s"]] = row
    if result.last is None:
        result.last = max(result.batches.keys() | result.ledger_only.keys(), default=None)
    return result


def find_receipt(root, run, pid, batch):
    """Read the matching collection block, stopping at the first terminal state."""
    if batch < 1:
        raise ValueError("Batch numbers start at one.")
    stats = Counter()
    last = (run["frames"] + CHUNK_FRAMES - 1) // CHUNK_FRAMES
    for i in range((batch - 1) // CHUNK_FRAMES, last):
        rows, raw = _partition(root, run, i, stats, False)
        for row in rows:
            item = row["items"].get(pid)
            if row["batch"] < batch or not item:
                continue
            if (any(k in item["events"] for k in RECEIPTS)
                    or item["after"]["status"] in {"expired", "unloaded", "collected"}):
                frames = raw or _raw(root, run, i, stats)
                frame = next(f for f in frames if f["batch"] == row["batch"])
                return {"batch": row["batch"], "details": frame["details"].get(pid, {})}
    return {"batch": None}
