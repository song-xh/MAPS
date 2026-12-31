"""Versioned local experiment inputs. A preview is only listed after registration."""

import hashlib
import json
import shutil
from pathlib import Path
from uuid import uuid4

from .storage import database, timestamp

PARCEL_COLUMNS = ["order_id", "start_epoch_s", "end_epoch_s", "origin_lon", "origin_lat",
                  "destination_lon", "destination_lat", "parcel_type", "fare_amount", "capacity_units"]


def initialize(root: Path) -> None:
    with database(root) as db:
        db.execute("""CREATE TABLE IF NOT EXISTS assets (
            id TEXT PRIMARY KEY, kind TEXT, name TEXT, version INTEGER,
            registered INTEGER, reuse_key TEXT, created_at TEXT, data TEXT,
            UNIQUE(kind, name, version))""")
        for kind in ("datasets", "networks"):
            for item in builtins(kind):
                # Dataset and network IDs coincide in existing MPCS scenarios.
                key = f"builtin:{kind}:{item['id']}"
                folder = root.resolve() / "builtins" / kind / item["id"]
                if kind == "networks":
                    item["path"] = str(folder / "network")
                    files = [Path(item["source_path"])] if item["source_path"] else []
                else:
                    files = [Path(item["path"]) / name for name in item["sources"]]
                stats = [path.stat() for path in files] if item["available"] else []
                reuse = json.dumps([item, [(s.st_size, s.st_mtime_ns) for s in stats]])
                db.execute("""INSERT INTO assets VALUES(?,?,?,1,1,?,?,?)
                              ON CONFLICT(id) DO UPDATE SET data=excluded.data, reuse_key=excluded.reuse_key
                              WHERE assets.reuse_key != excluded.reuse_key""",
                           (key, kind, key, reuse, timestamp(), json.dumps(item)))


def builtins(kind: str) -> list[dict]:
    if kind not in ("datasets", "networks"):
        return []
    from mpcs import arguments
    from mpcs.config import DatasetSplit
    from mpcs.experiments.Presets import dataset_preset

    folders = arguments.PROJECT_ROOT / "dataset"
    if kind == "networks":
        return [
            {"id": key, "name": label, "builtin": True, "origin": "builtin", "version": 1,
             "crs": "EPSG:4326", "available": source is None or source.is_file(),
             "format": parser, "source_path": str(source) if source else ""}
            for key, label, parser, source in (
                ("synthetic", "Synthetic", "Generated", None),
                ("chengdu", "Chengdu", "legacy-chengdu-v1", arguments.GRAPH_PATH),
                ("shanghai", "Shanghai", "osm-shanghai-v1",
                 folders / "LaDe/Shanghai/roadnetwork/osm_shanghai_drive.graphml"),
                ("new_york", "New York", "graphml",
                 folders / "NewYork/roadnetwork/new_york_city_drive.graphml"),
            )
        ]

    results = []
    for key, label in (("synthetic", "Synthetic"), ("chengdu", "Chengdu"),
                       ("shanghai", "Shanghai"), ("shanghai16", "Shanghai 16")):
        generated = key == "synthetic"
        network = "shanghai" if key == "shanghai16" else key
        splits = ["test"] if key.startswith("shanghai") else ["train", "validation", "test"]
        data = {"id": key, "name": label, "builtin": True, "origin": "builtin", "version": 1,
                "network": network, "splits": splits, "sources": [], "default_sources": {},
                "path": "", "available": generated, "format": "Generated" if generated else "parcel-v2",
                "platforms": 16 if key == "shanghai16" else 4,
                "crs": "GCJ-02" if key == "chengdu" else "EPSG:4326",
                "window_start": {"synthetic": "00:00", "chengdu": "08:00"}.get(key, "09:00"),
                "window_end": {"synthetic": "00:01", "chengdu": "09:00"}.get(key, "10:00")}
        if not generated:
            try:
                cfg = dataset_preset(key, output_root=Path("output"))
            except FileNotFoundError as exc:
                data["warnings"] = [str(exc)]
            else:
                defaults = {split: {p: cfg.dataset.source_files_for_platform(p, DatasetSplit(split))[0]
                                    for p in cfg.platform_ids} for split in splits}
                files = sorted(p.name for p in cfg.paths.dataset_root.glob("order_*") if p.is_file())
                data.update(path=str(cfg.paths.dataset_root.resolve()), sources=files, default_sources=defaults,
                            available=set(defaults["test"].values()).issubset(files), platforms=len(cfg.platform_ids))
        results.append(data)
    return results


def _entry(kind: str, row) -> dict:
    data = json.loads(row["data"])
    data.setdefault("origin", "builtin" if data["builtin"] else "user")
    if kind == "networks" and data["format"] != "Generated":
        source = Path(data["source_path"]) if data["builtin"] else Path(data["path"]) / "manifest.json"
        data["available"] = source.is_file()
    elif kind == "datasets" and data["path"]:
        data["available"] = data["available"] and Path(data["path"]).exists()
    return data


def list_assets(root: Path, kind: str) -> list[dict]:
    with database(root) as db:
        entries = db.execute("""SELECT data FROM assets WHERE kind=? AND registered=1
                                ORDER BY CASE WHEN id LIKE 'builtin:%' THEN rowid END NULLS LAST, rowid DESC""",
                             (kind,)).fetchall()
    return [_entry(kind, row) for row in entries]


def get_asset(root: Path, kind: str, key: str) -> dict:
    with database(root) as db:
        row = db.execute("SELECT data FROM assets WHERE kind=? AND registered=1 AND id IN (?,?)",
                         (kind, key, f"builtin:{kind}:{key}")).fetchone()
    if row:
        return _entry(kind, row)
    raise ValueError(f"Unknown {kind} asset: {key}")


def read_parcel_day(path: Path):
    """Read a headerless MPCS parcel-v2 day as an Arrow table, retaining text order IDs."""
    import pyarrow as pa
    from pyarrow import csv

    return csv.read_csv(
        path,
        read_options=csv.ReadOptions(column_names=PARCEL_COLUMNS),
        convert_options=csv.ConvertOptions(column_types={"order_id": pa.string(), "parcel_type": pa.int8()}),
    )


def _preset_orders(item: dict) -> dict:
    """Summarize pre-labelled parcel-v2 files before scenario windowing and sampling."""
    if item["id"] == "synthetic":
        return {"days": [], "stats": {}, "preview": [], "spatial_preview": []}
    import numpy as np

    from mpcs.core.Domain import GeoPoint
    from mpcs.core.TaskUtils import _gcj02_to_wgs84

    from .allocation import _local_time, unique_order_rows
    from .order_review import AcceptedProfile
    from .roads import preview_indices

    days, points, samples = [], [], []
    profile = AcceptedProfile()
    for source in item["sources"]:
        raw = read_parcel_day(Path(item["path"]) / source)
        table = raw.take(unique_order_rows(raw))
        tags = table["parcel_type"].to_numpy()
        profile.add_columns(_local_time(table["start_epoch_s"].to_numpy()), tags == 0,
                            fare_amount=table["fare_amount"].to_numpy(),
                            capacity_units=table["capacity_units"].to_numpy())
        pickup, dropoff = int(np.count_nonzero(tags == 0)), int(np.count_nonzero(tags == 1))
        days.append({"date": source, "raw_rows": len(raw), "valid_rows": len(table),
                         "pickup": pickup, "dropoff": dropoff})
        samples.extend(table.slice(0, 6 - len(samples)).to_pylist())
        indexes = preview_indices(len(table), max(1, 400 // len(item["sources"])))
        for row in table.take(indexes).to_pylist():
            location = "origin" if row["parcel_type"] == 0 else "destination"
            point = GeoPoint(longitude_deg=row[f"{location}_lon"], latitude_deg=row[f"{location}_lat"])
            if item["crs"] == "GCJ-02":
                point = _gcj02_to_wgs84(point)
            points.append([point.longitude_deg, point.latitude_deg])
    stats = {field: sum(day[field] for day in days) for field in ("raw_rows", "valid_rows", "pickup", "dropoff")}
    stats["duplicate_rows"] = stats["raw_rows"] - stats["valid_rows"]
    return {**stats, "stats": stats, "days": days, "fields": PARCEL_COLUMNS, "preview": samples,
            "profile": profile.summary(stats["valid_rows"], {}),
            "spatial_preview": points, "normalized_crs": "EPSG:4326", "timezone": "Asia/Shanghai"}


def _detail(root: Path, kind: str, key: str) -> dict:
    item = get_asset(root, kind, key)
    if not item["available"]:
        raise FileNotFoundError(f"{item['name']} is unavailable. Check the local source files.")
    if not item["builtin"]:
        return item
    from mpcs.core.BuildLock import ExclusiveBuildLock

    report = root / "builtins" / kind / key / "quality.json"
    with ExclusiveBuildLock(report):
        item = get_asset(root, kind, key)
        if "stats" in item and report.is_file() and (
            kind == "datasets" or (Path(item["path"]) / "manifest.json").is_file()
        ):
            cached = json.loads(report.read_text(encoding="utf-8"))
            if item["format"] != "parcel-v2" or "profile" in cached:
                return cached
        from .roads import prepare_builtin

        data = {**item, **(prepare_builtin(item) if kind == "networks" else _preset_orders(item))}
        report.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        summary = {k: v for k, v in data.items() if k not in ("segments", "spatial_preview", "preview", "profile")}
        with database(root) as db:
            db.execute("UPDATE assets SET data=? WHERE id=?", (json.dumps(summary), f"builtin:{kind}:{key}"))
        return data


def network_detail(root: Path, key: str) -> dict:
    return _detail(root, "networks", key)


def dataset_detail(root: Path, key: str) -> dict:
    return _detail(root, "datasets", key)


def dataset_profile(root: Path, key: str) -> dict:
    """Read a saved profile or summarize an older import from its frozen orders."""
    from mpcs.core.BuildLock import ExclusiveBuildLock

    data = dataset_detail(root, key)
    metadata = {field: data.get(field) for field in ("stats", "days", "fields", "mapping", "generated", "bounds")}
    if data["builtin"]:
        return {**metadata, **data.get("profile", {})}
    path = root / "assets" / key / "profile.json"
    with ExclusiveBuildLock(path):
        if path.is_file():
            return json.loads(path.read_text(encoding="utf-8"))
        from .order_review import stored_profile

        report = {**metadata, **stored_profile(data)}
        path.write_text(json.dumps(report, ensure_ascii=False), encoding="utf-8")
        return report


def quality_file(root: Path, key: str, kind: str | None = None) -> Path:
    if kind in ("datasets", "networks"):
        detail = network_detail if kind == "networks" else dataset_detail
        if detail(root, key)["builtin"]:
            return root / "builtins" / kind / key / "quality.json"
    return root / "assets" / key / "quality.json"


def register(root: Path, kind: str, name: str, data: dict, *, key=None,
             preview=False, reuse_key=None) -> dict:
    key = key or uuid4().hex
    with database(root) as db:
        db.execute("BEGIN IMMEDIATE")
        version = db.execute("SELECT COALESCE(MAX(version),0)+1 FROM assets WHERE kind=? AND name=?",
                             (kind, name)).fetchone()[0]
        asset = {**data, "name": name, "version": version, "id": key, "created_at": timestamp(),
                 "available": True, "builtin": False, "origin": "user"}
        db.execute("INSERT INTO assets VALUES(?,?,?,?,?,?,?,?)",
                   (key, kind, name, version, int(not preview), reuse_key, asset["created_at"], json.dumps(asset)))
    return asset


def _import_key(options: dict, paths: list[Path]) -> str:
    # Reuse parsed orders or a compiled graph when a file is uploaded again.
    digest = hashlib.sha256(json.dumps({k: v for k, v in options.items() if k not in ("paths","name")},
                                       sort_keys=True).encode())
    for path in paths:
        for file in sorted(path.iterdir()) if path.is_dir() else [path]:
            if file.is_file():
                digest.update(f"{file.name}:{file.stat().st_size}:".encode())
                with file.open("rb") as src:
                    for block in iter(lambda: src.read(1024 * 1024), b""):
                        digest.update(block)
    return digest.hexdigest()


def preview_asset(root: Path, kind: str, options: dict) -> dict:
    from networkx import NetworkXException
    from pyarrow import ArrowException

    from .imports import import_dataset, import_network

    paths = [Path(s).expanduser().resolve() for s in options.get("paths", []) if s.strip()]
    if not paths or not all(path.exists() for path in paths):
        raise ValueError("Select existing local files or upload the source files.")
    name = options.get("name", "").strip() or paths[0].stem
    options = {**options, "paths": list(map(str, paths))}
    if kind == "datasets":
        network = network_detail(root, options.get("network"))
        options["network_path"] = network["path"]
    elif kind != "networks":
        raise ValueError("Expected datasets or networks")
    reuse = _import_key(options, paths)
    with database(root) as db:
        row = db.execute("SELECT data,registered FROM assets WHERE kind=? AND reuse_key=? AND name=?",
                         (kind, reuse, name)).fetchone()
    if row:
        return {**json.loads(row["data"]), "reused": True, "registered": bool(row["registered"])}
    key = uuid4().hex
    directory = root / "assets" / key
    directory.mkdir(parents=True)
    try:
        importer = import_dataset if kind == "datasets" else import_network
        report = importer(options, directory)
        if kind == "datasets":
            report.update(network=network["id"], splits=["test"])
        else:
            report.update({field: options[field] for field in ("source", "description", "url") if options.get(field)})
        return register(root, kind, name, {**report, "options": options}, key=key,
                        preview=True, reuse_key=reuse)
    except Exception as exc:
        shutil.rmtree(directory)
        if isinstance(exc, (ValueError, NetworkXException, ArrowException)):
            label = {"graphml": "GraphML", "parquet": "Parquet"}.get(options.get("format"))
            if label:
                names = ", ".join(p.name for p in paths)
                raise ValueError(f"{label} import failed for {names}: {exc}") from exc
        raise


def confirm(root: Path, key: str) -> dict:
    with database(root) as db:
        row = db.execute("SELECT data FROM assets WHERE id=? AND id NOT LIKE 'builtin:%' "
                         "AND kind IN ('datasets','networks')", (key,)).fetchone()
        if row is None:
            raise ValueError("Preview not found")
        data = json.loads(row["data"])
        report = root / "assets" / key / "quality.json"
        report.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
        db.execute("UPDATE assets SET registered=1 WHERE id=?", (key,))
    return data


def _remove_outputs(root: Path, keys: list[str]) -> None:
    for key in keys:
        directory = root / "assets" / key
        if directory.is_dir():
            try:
                shutil.rmtree(directory)
            except OSError as exc:
                raise ValueError(f"Cannot remove {directory}. Close open files and retry. {exc}") from exc


def discard_preview(root: Path, key: str) -> bool:
    with database(root) as db:
        deleted = db.execute("DELETE FROM assets WHERE id=? AND registered=0", (key,)).rowcount
        if deleted:
            _remove_outputs(root, [key])
    return bool(deleted)


def remove(root: Path, key: str, referenced: bool) -> None:
    with database(root) as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT kind FROM assets WHERE id=? AND id NOT LIKE 'builtin:%'", (key,)).fetchone()
        if row is None:
            raise ValueError("Only local imports can be removed.")
        linked = db.execute("SELECT id,registered FROM assets WHERE json_extract(data, '$.network')=?",
                            (key,)).fetchall()
        if referenced or any(item["registered"] for item in linked):
            raise ValueError("This version is referenced by a dataset or an experiment.")
        keys = [key, *(item["id"] for item in linked)]
        db.executemany("DELETE FROM assets WHERE id=?", ((item,) for item in keys))
        _remove_outputs(root, keys)
