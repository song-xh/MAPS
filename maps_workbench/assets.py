"""Versioned local experiment inputs. A preview is only listed after registration."""

import hashlib
import json
import shutil
from pathlib import Path
from uuid import uuid4

from .storage import database, timestamp


def initialize(root: Path) -> None:
    with database(root) as db:
        db.execute("""CREATE TABLE IF NOT EXISTS assets (
            id TEXT PRIMARY KEY, kind TEXT, name TEXT, version INTEGER,
            registered INTEGER, reuse_key TEXT, created_at TEXT, data TEXT,
            UNIQUE(kind, name, version))""")


def builtins(kind: str) -> list[dict]:
    if kind not in ("datasets", "networks"):
        return []
    from mpcs.config import DatasetSplit
    from mpcs.experiments.Presets import dataset_preset

    results = []
    for key, label in (("synthetic", "Synthetic"), ("chengdu", "Chengdu"),
                       ("shanghai", "Shanghai"), ("shanghai16", "Shanghai 16")):
        if kind == "networks" and key == "shanghai16":
            continue
        cfg = dataset_preset(key, output_root=Path("output"))
        generated = key == "synthetic"
        network = "shanghai" if key == "shanghai16" else key
        data = {"id": key, "name": label, "builtin": True, "version": 1, "crs": "EPSG:4326"}
        if kind == "networks":
            data.update(available=generated or cfg.paths.graph_path.is_file(),
                        format="Generated" if generated else cfg.dataset.road_parser,
                        path="" if generated else str(cfg.paths.graph_path))
        else:
            splits = ["test"] if key.startswith("shanghai") else ["train", "validation", "test"]
            defaults = {split: {p: cfg.dataset.source_files_for_platform(p, DatasetSplit(split))[0]
                                for p in cfg.platform_ids} for split in splits} if not generated else {}
            files = sorted(p.name for p in cfg.paths.dataset_root.glob("order_*")) if not generated else []
            data.update(network=network, splits=splits, sources=files, default_sources=defaults,
                        available=generated or set(defaults["test"].values()).issubset(files),
                        format="Generated" if generated else "parcel-v2",
                        platforms=4 if generated else len(cfg.platform_ids),
                        crs="GCJ-02" if key == "chengdu" else "EPSG:4326",
                        window_start={"synthetic": "00:00", "chengdu": "08:00"}.get(key, "09:00"),
                        window_end={"synthetic": "00:01", "chengdu": "09:00"}.get(key, "10:00"))
        results.append(data)
    return results


def list_assets(root: Path, kind: str) -> list[dict]:
    with database(root) as db:
        entries = db.execute("SELECT data FROM assets WHERE kind=? AND registered=1 ORDER BY rowid DESC",
                             (kind,)).fetchall()
    return builtins(kind) + [json.loads(row["data"]) for row in entries]


def get_asset(root: Path, kind: str, key: str) -> dict:
    for item in list_assets(root, kind):
        if item["id"] == key:
            return item
    raise ValueError(f"Unknown {kind} asset: {key}")


def register(root: Path, kind: str, name: str, data: dict, *, key=None,
             preview=False, reuse_key=None) -> dict:
    key = key or uuid4().hex
    with database(root) as db:
        db.execute("BEGIN IMMEDIATE")
        version = db.execute("SELECT COALESCE(MAX(version),0)+1 FROM assets WHERE kind=? AND name=?",
                             (kind, name)).fetchone()[0]
        asset = {**data, "name": name, "version": version, "id": key, "created_at": timestamp(),
                 "available": True, "builtin": False}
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
        network = get_asset(root, "networks", options.get("network"))
        if not network.get("path") or network["builtin"]:
            raise ValueError("Select an imported network for map matching.")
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
        row = db.execute("SELECT data FROM assets WHERE id=? AND kind IN ('datasets','networks')", (key,)).fetchone()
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
            shutil.rmtree(directory)


def discard_preview(root: Path, key: str) -> bool:
    with database(root) as db:
        deleted = db.execute("DELETE FROM assets WHERE id=? AND registered=0", (key,)).rowcount
    if deleted:
        _remove_outputs(root, [key])
    return bool(deleted)


def remove(root: Path, key: str, referenced: bool) -> None:
    with database(root) as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT kind FROM assets WHERE id=?", (key,)).fetchone()
        if row is None:
            raise ValueError("Only local imports can be removed.")
        linked = db.execute("SELECT id,registered FROM assets WHERE json_extract(data, '$.network')=?",
                            (key,)).fetchall()
        if referenced or any(item["registered"] for item in linked):
            raise ValueError("This version is referenced by a dataset or an experiment.")
        keys = [key, *(item["id"] for item in linked)]
        db.executemany("DELETE FROM assets WHERE id=?", ((item,) for item in keys))
    _remove_outputs(root, keys)
