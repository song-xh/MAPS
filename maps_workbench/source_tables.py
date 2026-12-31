"""Stream source records with file, worksheet and physical row provenance."""

from __future__ import annotations

import codecs
import csv
import gzip
from collections import Counter
from contextlib import closing
from dataclasses import dataclass
from itertools import islice
from pathlib import Path
from zipfile import BadZipFile

import pyarrow.parquet as pq

TEXT_SUFFIXES = ("", ".csv", ".tsv", ".txt", ".gz")
TABLE_SUFFIXES = (*TEXT_SUFFIXES, ".parquet", ".xlsx", ".xls")


def source_paths(options):
    paths = []
    fmt = options.get("format", "auto")
    suffixes = (
        TABLE_SUFFIXES
        if fmt == "auto"
        else TEXT_SUFFIXES
        if fmt in {"haikou", "csv", "tsv", "txt"}
        else ("." + fmt,)
    )
    for entry in options.get("paths", []):
        path = Path(entry).expanduser().resolve()
        if path.is_dir():
            paths.extend(
                sorted(
                    p
                    for p in path.iterdir()
                    if p.is_file()
                    and not p.name.startswith((".", "~$"))
                    and p.suffix.lower() in suffixes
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


def _encoding(sample):
    if sample.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        return "utf-16"
    try:
        codecs.getincrementaldecoder("utf-8")().decode(sample)
        return "utf-8-sig"
    except UnicodeDecodeError:
        from charset_normalizer import from_bytes

        match = from_bytes(
            sample, cp_isolation=["gb18030", "cp1252", "big5", "shift_jis"]
        ).best()
        if match is None:
            raise ValueError("Choose a text encoding for this order file.")
        return match.encoding


def _text_settings(path, options):
    opener = gzip.open if path.suffix.lower() == ".gz" else open
    with opener(path, "rb") as handle:
        sample = handle.read(65536)
    encoding = options.get("encoding", "auto")
    if encoding == "auto":
        encoding = _encoding(sample)
    text = codecs.getincrementaldecoder(encoding)().decode(sample)
    delimiter = options.get("delimiter", "auto")
    if delimiter == "auto":
        lines = text.splitlines()[:20]
        delimiter = max(
            (",", "\t", ";", "|"), key=lambda d: sum(d in row for row in lines)
        )
    if delimiter == "\\t":
        delimiter = "\t"
    if not isinstance(delimiter, str) or len(delimiter) != 1:
        raise ValueError("Choose one delimiter character.")
    return encoding, delimiter


def _records(path, fmt, sheet, encoding, delimiter):
    if fmt == "parquet":
        with pq.ParquetFile(path) as source:
            yield 0, source.schema_arrow.names
            line = 0
            for batch in source.iter_batches(batch_size=16384):
                for row in zip(*(col.to_pylist() for col in batch.columns)):
                    line += 1
                    yield line, ["" if v is None else str(v) for v in row]
    elif fmt == "xlsx":
        import openpyxl

        with closing(
            openpyxl.load_workbook(path, read_only=True, data_only=True)
        ) as book:
            for line, row in enumerate(book[sheet].iter_rows(values_only=True), 1):
                values = [_cell(value) for value in row]
                if any(values):
                    yield line, values
    elif fmt == "xls":
        import xlrd

        with xlrd.open_workbook(path, on_demand=True) as book:
            page = book.sheet_by_name(sheet)
            for line in range(page.nrows):
                values = []
                for cell in page.row(line):
                    value = cell.value
                    if cell.ctype == xlrd.XL_CELL_DATE:
                        date = xlrd.xldate_as_datetime(value, book.datemode)
                        value = date.time() if value < 1 else date
                    values.append(_cell(value))
                if any(values):
                    yield line + 1, values
    else:
        opener = gzip.open if path.suffix.lower() == ".gz" else open
        with opener(path, "rt", encoding=encoding, newline="") as handle:
            reader = csv.reader(handle, delimiter=delimiter, strict=True)
            try:
                for row in reader:
                    if row and any(row):
                        yield reader.line_num, row
            except csv.Error as error:
                raise ValueError(f"{path.name}:{reader.line_num}: {error}") from error


def _cell(value):
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


def _sheets(path, fmt):
    if fmt == "xlsx":
        import openpyxl

        with closing(
            openpyxl.load_workbook(path, read_only=True, data_only=True)
        ) as book:
            return [sheet.title for sheet in book.worksheets]
    if fmt == "xls":
        import xlrd

        try:
            with xlrd.open_workbook(path, on_demand=True) as book:
                return book.sheet_names()
        except xlrd.XLRDError as exc:
            raise ValueError(f"{path.name}: {exc}") from exc
    return [None]


def _looks_named(row):
    for value in row:
        try:
            float(value)
            return False
        except ValueError:
            if ":" in value and value[:1].isdigit():
                return False
    return True


@dataclass
class SourceTable:
    path: Path
    sheet: str | None
    format: str
    encoding: str | None
    delimiter: str | None
    header: bool
    header_row: int
    columns: list[str]
    samples: list[list[str]]

    @property
    def name(self):
        return f"{self.path.name} / {self.sheet}" if self.sheet else self.path.name

    @property
    def example(self):
        return self.samples[0] if self.samples else []

    def rows(self):
        first = self.header_row + int(self.header)
        try:
            for line, row in _records(
                self.path, self.format, self.sheet, self.encoding, self.delimiter
            ):
                if line >= first:
                    yield line, row if len(row) == len(self.columns) else None
        except (OSError, UnicodeError) as exc:
            raise ValueError(f"{self.name}: {exc}") from exc


def _sample(path, fmt, sheet, options):
    encoding, delimiter = (
        (None, None)
        if fmt in ("parquet", "xls", "xlsx")
        else _text_settings(path, options)
    )
    start = int(options.get("header_row") or 1)
    with closing(_records(path, fmt, sheet, encoding, delimiter)) as records:
        rows = list(
            islice(
                (
                    (line, row)
                    for line, row in records
                    if fmt == "parquet" or line >= start
                ),
                65,
            )
        )
    if not rows:
        if sheet:
            return None
        raise ValueError(f"{path.name}: empty source")
    if fmt != "parquet" and not options.get("header_row"):
        width = Counter(len(row) for _, row in rows).most_common(1)[0][0]
        rows = rows[next(i for i, (_, row) in enumerate(rows) if len(row) == width) :]
        # Excel pads merged title cells to the worksheet width.
        if sheet and width > 1 and options.get("header") is not False:
            while len(rows) > 1 and sum(bool(cell) for cell in rows[0][1]) == 1:
                rows.pop(0)
    header_row, first = rows[0]
    header = options.get("header")
    if fmt == "parquet":
        header = True
    elif header in (None, "auto"):
        header = options.get("format") != "haikou" and _looks_named(first)
    columns = (
        [v.strip() for v in first]
        if header
        else [str(i + 1) for i in range(len(first))]
    )
    if len(set(columns)) != len(columns) or "" in columns:
        raise ValueError(
            f"{path.name}: Column names must be distinct and nonempty. Check the header setting."
        )
    samples = [row for _, row in rows[int(header) :] if len(row) == len(columns)]
    return SourceTable(
        path,
        sheet,
        fmt,
        encoding,
        delimiter,
        bool(header),
        header_row,
        columns,
        samples,
    )


def read_tables(paths, options):
    tables = []
    for path in paths:
        fmt = options.get("format", "auto")
        if fmt == "auto":
            fmt = path.suffix.lower().lstrip(".")
            if fmt in ("", "gz"):
                fmt = "csv"
        if fmt not in ("csv", "tsv", "txt", "haikou", "parquet", "xlsx", "xls"):
            raise ValueError(f"{path.name}: unsupported table format.")
        try:
            for sheet in _sheets(path, fmt):
                if options.get("sheet") and sheet != options["sheet"]:
                    continue
                table = _sample(path, fmt, sheet, options)
                if table:
                    tables.append(table)
        except (OSError, LookupError, UnicodeError, BadZipFile) as exc:
            raise ValueError(f"{path.name}: {exc}") from exc
    if not tables:
        raise ValueError("No nonempty worksheets found. Check the selected sheet.")
    return tables
