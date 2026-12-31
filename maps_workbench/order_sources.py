"""Inspect and stream named or numbered source columns without loading the entire dataset."""

from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .order_fields import infer_fields
from .source_tables import read_tables, source_paths
from .source_time import parse_clock, source_day, suggested_day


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
        self._dates = []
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
            selected_sheets = config.get("sheets", [t.sheet for t in tables])
            included = [
                table
                for table in tables
                if table.sheet is None or table.sheet in selected_sheets
            ]
            enabled = override.get("enabled", True)
            if enabled and not included:
                raise ValueError(f"{id_}: choose a worksheet or exclude the group.")
            first = (included or tables)[0]
            self._zones[id_] = _zone(config)
            fields = infer_fields(first, config, self._zones[id_])
            mapping = {k: field["column"] for k, field in fields.items()}
            self._indices[id_] = {k: first.columns.index(v) for k, v in mapping.items()}
            self._options[id_] = config
            files = []
            for table in tables:
                suggestion = suggested_day(table.sheet or "") or suggested_day(
                    table.path.stem
                )
                selected = table.sheet is None or table.sheet in selected_sheets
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
                        "suggested_date": suggestion,
                    }
                )
                if selected and enabled:
                    date_source = config.get("date_source", "auto")
                    fixed = ""
                    if date_source == "suggestion":
                        if not suggestion:
                            raise ValueError(
                                f"{table.name}: no date found in the file or sheet name."
                            )
                        fixed = suggestion
                    elif date_source == "manual":
                        fixed = source_day(config.get("date_value", ""))
                    self._dates.append(fixed)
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
                    "fields": fields,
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
                    row.extend((self._dates[idx], self._group_ids[idx]))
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
        config = self._options[group]
        second, date = parse_clock(
            row[indices["arrival_time"]],
            self._zones[group],
            config.get("time_format", "auto"),
        )
        if row[-2]:
            date = row[-2]
        elif "date" in indices:
            date = source_day(row[indices["date"]], config.get("date_format", "auto"))
        return second, date or "undated"

    def end_time(self, row):
        group = row[-1]
        return parse_clock(
            row[self._indices[group]["end_time"]],
            self._zones[group],
            self._options[group].get("time_format", "auto"),
        )


def inspect_orders(options, progress=lambda *_: None):
    from .order_profiles import profile_orders

    return profile_orders(OrderSource(options), progress)
