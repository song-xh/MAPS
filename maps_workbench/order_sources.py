"""Inspect and stream named or numbered source columns without loading the entire dataset."""

from collections import Counter
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .imports import _arrival
from .source_tables import read_tables, source_paths

FIELDS = {
    "order_id": ("id", "order", "index"),
    "platform_id": ("platform", "company"),
    "arrival_time": (
        "time",
        "timestamp",
        "start_epoch_s",
        "start_time",
        "datetime",
        "appear_time",
    ),
    "end_time": ("end_epoch_s",),
    "longitude": ("lon", "lng", "x", "origin_lon"),
    "latitude": ("lat", "y", "origin_lat"),
    "destination_lon": ("destination_longitude", "dest_lon"),
    "destination_lat": ("destination_latitude", "dest_lat"),
    "parcel_type": ("type", "kind"),
    "fare_amount": ("fare", "price"),
    "capacity_units": ("capacity", "demand"),
    "road_node_id": (
        "node_id",
        "road_node",
        "node",
        "nodeid",
        "origin_node_id",
        "路网节点编号",
    ),
}


def _mapping(table, options):
    names = {v.strip().lower(): v for v in table.columns}
    first = table.example
    paired_trip = len(first) == 7 and all(
        v.isdigit() and len(v) in (10, 13) for v in first[1:3]
    )
    if not table.header and (table.format == "haikou" or paired_trip):
        if len(table.columns) != 7:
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
                table.columns,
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
    mapping = {k: str(v) for k, v in mapping.items() if v}
    for field, col in mapping.items():
        if col not in table.columns:
            raise ValueError(f"Unknown column for {field}: {col}")
    return mapping


def _zone(options):
    name = options.get("timezone", "Asia/Shanghai")
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise ValueError(f"Unknown time zone: {name}") from exc


class OrderSource:
    def __init__(self, options):
        self.paths = source_paths(options)
        self.zone = _zone(options)
        overrides = {item["id"]: item for item in options.get("groups", [])}
        layouts = {}
        for table in read_tables(self.paths, options):
            key = (table.format, table.header, tuple(table.columns))
            layouts.setdefault(key, []).append(table)
        self.tables = []
        self._group_ids = []
        self._indices = {}
        self._zones = {}
        self._options = {}
        self.all_groups = []
        for position, tables in enumerate(layouts.values(), 1):
            id_ = f"g{position}"
            override = overrides.get(id_, {})
            config = {**options, **override}
            if any(
                key in override
                for key in ("header", "header_row", "encoding", "delimiter")
            ):
                tables = [
                    read_tables([table.path], {**config, "sheet": table.sheet})[0]
                    for table in tables
                ]
            first = tables[0]
            mapping = _mapping(first, config)
            self._indices[id_] = {k: first.columns.index(v) for k, v in mapping.items()}
            self._zones[id_] = _zone(config)
            self._options[id_] = config
            enabled = override.get("enabled", True)
            files = []
            for table in tables:
                selected = (
                    table.sheet is None
                    or "sheets" not in config
                    or table.sheet in config["sheets"]
                )
                files.append(
                    {
                        "name": table.path.name,
                        "path": str(table.path),
                        "sheet": table.sheet,
                        "selected": selected,
                        "format": table.format,
                        "header_row": table.header_row,
                        "encoding": table.encoding,
                        "delimiter": table.delimiter,
                    }
                )
                if selected and enabled:
                    self.tables.append(table)
                    self._group_ids.append(id_)
            self.all_groups.append(
                {
                    "id": id_,
                    "files": files,
                    "header": first.header,
                    "columns": first.columns,
                    "example": first.example,
                    "samples": first.samples[:6],
                    "mapping": mapping,
                    "enabled": enabled,
                    "timezone": self._zones[id_].key,
                }
            )
        self.groups = [item for item in self.all_groups if item["enabled"]]
        if not self.tables:
            raise ValueError("Choose at least one order group and worksheet.")
        first = self.groups[0]
        self.header, self.columns, self.mapping = (
            first["header"],
            first["columns"],
            first["mapping"],
        )
        self.example = first["example"]
        self.indices = {
            key: index
            for item in self.groups
            for key, index in self._indices[item["id"]].items()
        }

    def name(self, idx):
        return self.tables[idx].name

    def group_id(self, idx):
        return self._group_ids[idx]

    def rows(self, progress):
        for idx, table in enumerate(self.tables):
            progress("Reading files", idx, len(self.tables), table.name)
            for line, row in table.rows():
                if line % 32768 == 0:
                    progress("Reading files", idx, len(self.tables), table.name)
                if row is not None:
                    row.append(self._group_ids[idx])
                yield idx, line, row

    def raw(self, row):
        return {k: row[i].strip() for k, i in self._indices[row[-1]].items()}

    def arrival(self, row):
        if row is None:
            raise ValueError("Unexpected column count")
        group = row[-1]
        indices = self._indices[group]
        if "arrival_time" not in indices:
            raise ValueError("Map an arrival time column.")
        second, date = _arrival(row[indices["arrival_time"]], self._zones[group])
        return second, date or "undated"

    def end_time(self, row):
        group = row[-1]
        return _arrival(row[self._indices[group]["end_time"]], self._zones[group])


def inspect_orders(options, progress=lambda *_: None):
    source = OrderSource(options)
    groups = {
        g["id"]: dict(g, raw_rows=0, invalid_rows=0, days=Counter(), errors=[])
        for g in source.all_groups
    }
    for idx, line, row in source.rows(progress):
        group = groups[source.group_id(idx)]
        group["raw_rows"] += 1
        try:
            group["days"][source.arrival(row)[1]] += 1
        except ValueError as exc:
            group["invalid_rows"] += 1
            if len(group["errors"]) < 8:
                group["errors"].append(f"{source.name(idx)}:{line}: {exc}")
    report = dict(
        source.groups[0],
        files=len(source.paths),
        groups=list(groups.values()),
        raw_rows=0,
        invalid_rows=0,
        errors=[],
        days=Counter(),
    )
    for group in groups.values():
        report["raw_rows"] += group["raw_rows"]
        report["invalid_rows"] += group["invalid_rows"]
        report["days"].update(group["days"])
        report["errors"].extend(group["errors"])
    for item in [report, *groups.values()]:
        item["days"] = [
            {"date": k, "raw_rows": v} for k, v in sorted(item["days"].items())
        ]
    return report
