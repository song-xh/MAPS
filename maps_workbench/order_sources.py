"""Inspect and stream named or numbered source columns without loading the entire dataset."""

import csv
import gzip
from collections import Counter
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import pyarrow.parquet as pq

from .imports import _arrival

FIELDS = {
    "order_id": ("id", "order", "index"),
    "platform_id": ("platform", "company"),
    "arrival_time": ("time", "timestamp", "start_epoch_s", "start_time", "datetime", "appear_time"),
    "end_time": ("end_epoch_s",),
    "longitude": ("lon", "lng", "x", "origin_lon"),
    "latitude": ("lat", "y", "origin_lat"),
    "destination_lon": ("destination_longitude", "dest_lon"),
    "destination_lat": ("destination_latitude", "dest_lat"),
    "parcel_type": ("type", "kind"),
    "fare_amount": ("fare", "price"),
    "capacity_units": ("capacity", "demand"),
}


def source_paths(options):
    paths = []
    for entry in options.get("paths", []):
        path = Path(entry).expanduser().resolve()
        if path.is_dir():
            parquet = options.get("format") == "parquet"
            paths.extend(
                sorted(
                    p
                    for p in path.iterdir()
                    if p.is_file()
                    and not p.name.startswith(".")
                    and (
                        p.suffix.lower() == ".parquet"
                        if parquet
                        else p.suffix.lower() in ("", ".csv", ".txt", ".gz")
                    )
                )
            )
        else:
            paths.append(path)
    if not paths or not all(p.is_file() for p in paths):
        raise ValueError(
            "Choose existing order files or a directory containing the selected format."
        )
    if len(paths) != len(set(paths)):
        raise ValueError("The same source file was selected more than once.")
    return paths


def _rows(path, parquet):
    if parquet:
        with pq.ParquetFile(path) as source:
            yield source.schema_arrow.names
            for batch in source.iter_batches(batch_size=16384):
                for row in zip(*(col.to_pylist() for col in batch.columns)):
                    yield ["" if v is None else str(v) for v in row]
    else:
        opener = gzip.open if path.suffix.lower() == ".gz" else open
        with opener(path, "rt", encoding="utf-8-sig", newline="") as source:
            reader = csv.reader(source, strict=True)
            try:
                yield from reader
            except csv.Error as error:
                raise ValueError(f"{path.name}:{reader.line_num}: {error}") from error


class OrderSource:
    def __init__(self, options):
        self.paths = source_paths(options)
        fmt = options.get("format", "csv")
        if fmt not in ("csv", "haikou", "parquet"):
            raise ValueError("Select CSV, Haikou or Parquet.")
        self.parquet = fmt == "parquet"
        try:
            self.zone = ZoneInfo(options.get("timezone", "Asia/Shanghai"))
        except ZoneInfoNotFoundError as exc:
            raise ValueError(f"Unknown time zone: {options['timezone']}") from exc
        sample = _rows(self.paths[0], self.parquet)
        first = next(sample, [])
        if not first:
            raise ValueError(f"{self.paths[0].name}: empty source")
        header = options.get("header")
        if header is None:
            header = fmt != "haikou" and all(
                not v.replace(".", "", 1).lstrip("-").isdigit() for v in first
            )
        self.header = self.parquet or header
        self.columns = first if self.header else [str(i + 1) for i in range(len(first))]
        if len(set(self.columns)) != len(self.columns) or "" in self.columns:
            raise ValueError(
                "Column names must be distinct and nonempty. Check the header setting."
            )
        self.example = next(sample, []) if self.header else first
        sample.close()
        names = {v.strip().lower(): v for v in self.columns}
        paired_trip = len(first) == 7 and all(v.isdigit() and len(v) in (10, 13) for v in first[1:3])
        if not self.header and (fmt == "haikou" or paired_trip):
            if len(first) != 7:
                raise ValueError("Haikou records must contain seven columns.")
            mapping = dict(
                zip(
                    (
                        "order_id",
                        "arrival_time",
                        "end_time",
                        "longitude",
                        "latitude",
                        "destination_lon",
                        "destination_lat",
                    ),
                    self.columns,
                )
            )
        else:
            mapping = {
                field: names[alias]
                for field, aliases in FIELDS.items()
                for alias in [next((a for a in (field, *aliases) if a in names), None)]
                if alias
            }
        mapping.update(options.get("mapping", {}))
        self.mapping = {k: str(v) for k, v in mapping.items() if v}
        for field, col in self.mapping.items():
            if col not in self.columns:
                raise ValueError(f"Unknown column for {field}: {col}")
        self.indices = {k: self.columns.index(v) for k, v in self.mapping.items()}

    def rows(self, progress):
        width = len(self.columns)
        for i, path in enumerate(self.paths):
            progress("Reading files", i, len(self.paths), path.name)
            rows = _rows(path, self.parquet)
            if self.header and next(rows, []) != self.columns:
                raise ValueError(
                    f"{path.name}: header does not match {self.paths[0].name}"
                )
            for line, row in enumerate(
                rows, 2 if self.header and not self.parquet else 1
            ):
                if line % 32768 == 0:
                    progress("Reading files", i, len(self.paths), path.name)
                yield i, line, row if len(row) == width else None

    def arrival(self, row):
        if row is None:
            raise ValueError("Unexpected column count")
        second, date = _arrival(row[self.indices["arrival_time"]], self.zone)
        return second, date or "undated"


def inspect_orders(options, progress=lambda *_: None):
    source = OrderSource(options)
    report = {
        "header": source.header,
        "columns": source.columns,
        "example": source.example,
        "mapping": source.mapping,
        "files": len(source.paths),
        "raw_rows": 0,
        "invalid_rows": 0,
        "days": [],
        "errors": [],
    }
    if "arrival_time" in source.indices:
        counts = Counter()
        for idx, line, row in source.rows(progress):
            report["raw_rows"] += 1
            try:
                counts[source.arrival(row)[1]] += 1
            except ValueError as exc:
                report["invalid_rows"] += 1
                if len(report["errors"]) < 8:
                    report["errors"].append(f"{source.paths[idx].name}:{line}: {exc}")
        report["days"] = [{"date": k, "raw_rows": v} for k, v in sorted(counts.items())]
    return report
