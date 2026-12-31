"""Full source counts, identity conflicts and bounded spatial preview samples."""

import random
import sqlite3
from collections import Counter
from contextlib import closing
from math import isfinite


class _Sample:
    def __init__(self):
        self.items = []
        self.rng = random.Random(42)
        self.count = 0

    def add(self, item):
        self.count += 1
        if self.count <= 400:
            self.items.append(item)
        elif (slot := self.rng.randrange(self.count)) < 400:
            self.items[slot] = item


def _stats():
    return {
        "distinct_ids": 0,
        "missing_ids": 0,
        "duplicate_ids": 0,
        "duplicate_rows": 0,
        "conflicting_ids": 0,
        "missing": Counter(),
        "platforms": Counter(),
        "missing_platforms": 0,
        "parcel_types": Counter(),
        "min_time": None,
        "max_time": None,
        "bounds": None,
        "invalid_end_times": 0,
        "reversed_timestamps": 0,
    }


def _extend(bounds, x, y):
    if not bounds:
        return [x, y, x, y]
    return [min(bounds[0], x), min(bounds[1], y), max(bounds[2], x), max(bounds[3], y)]


def _time(stats, day, second):
    text = f"{second // 3600:02d}:{second // 60 % 60:02d}:{second % 60:02d}"
    if day != "undated":
        text = day + " " + text
    stats["min_time"] = min(stats["min_time"] or text, text)
    stats["max_time"] = max(stats["max_time"] or text, text)


def _recommend(group):
    stats = group["stats"]
    conflict = stats["conflicting_ids"] > 0
    key = (
        "order_id"
        if group["header"] and stats["distinct_ids"] and not conflict
        else "exact"
    )
    if conflict:
        group["warnings"].append(
            "One ID can represent distinct orders. Exact-row matching preserves those orders."
        )
    if "arrival_time" not in group["mapping"]:
        group["warnings"].append("Choose an arrival time column to see daily counts.")
    if not (
        {"longitude", "latitude"} <= group["mapping"].keys()
        or "road_node_id" in group["mapping"]
    ):
        group["warnings"].append(
            "Choose either both origin coordinates or a road node ID."
        )
    box = stats["bounds"]
    geographic = (
        box and -180 <= box[0] <= box[2] <= 180 and -90 <= box[1] <= box[3] <= 90
    )
    recommendation = {"deduplication": key, "crs": "EPSG:4326" if geographic else None}
    labels = {label.lower(): label for label in stats["parcel_types"]}
    for pickup, dropoff in [
        ("pickup", "dropoff"),
        ("0", "1"),
        ("取件", "送件"),
        ("取", "送"),
    ]:
        if set(labels) == {pickup, dropoff}:
            recommendation.update(
                pickup_value=labels[pickup], dropoff_value=labels[dropoff]
            )
            break
    return recommendation


def _profile(source, group, idx, line, row, db, points, nodes):
    group["raw_rows"] += 1
    stats = group["stats"]
    day, second = "undated", None
    try:
        if row is None or "arrival_time" in group["mapping"]:
            second, day = source.arrival(row)
            group["days"][day] += 1
            _time(stats, day, second)
    except ValueError as exc:
        group["invalid_rows"] += 1
        if len(group["errors"]) < 8:
            group["errors"].append(f"{source.name(idx)}:{line}: {exc}")
        if row is None:
            return
    raw = source.raw(row)
    if raw.get("end_time") and second is not None:
        try:
            end, date = source.end_time(row)
            if (date or day, end) < (day, second):
                stats["reversed_timestamps"] += 1
        except ValueError:
            stats["invalid_end_times"] += 1
    for name, value in raw.items():
        if not value:
            stats["missing"][name] += 1
    order_id = raw.get("order_id", "")
    owner = raw.get("platform_id", "")
    if owner:
        stats["platforms"][owner] += 1
    else:
        stats["missing_platforms"] += 1
    if raw.get("parcel_type"):
        stats["parcel_types"][raw["parcel_type"]] += 1
    if not order_id:
        stats["missing_ids"] += 1
    else:
        stats["duplicate_ids"] += 1
    inserted = db.execute(
        "INSERT OR IGNORE INTO seen VALUES(?,?,?,?,?)",
        (group["id"], day, owner, order_id, repr(row)),
    )
    if not inserted.rowcount:
        stats["duplicate_rows"] += 1
    if raw.get("road_node_id"):
        nodes.add(raw["road_node_id"])
    for lon, lat in (("longitude", "latitude"), ("destination_lon", "destination_lat")):
        if raw.get(lon) and raw.get(lat):
            try:
                x, y = float(raw[lon]), float(raw[lat])
            except ValueError:
                continue
            if isfinite(x) and isfinite(y):
                points.add([x, y])
                stats["bounds"] = _extend(stats["bounds"], x, y)


def profile_orders(source, progress):
    groups = {
        g["id"]: dict(
            g,
            raw_rows=0,
            invalid_rows=0,
            days=Counter(),
            errors=[],
            warnings=[],
            stats=_stats(),
        )
        for g in source.all_groups
    }
    points = {key: _Sample() for key in groups}
    nodes = {key: _Sample() for key in groups}
    # The temporary index spills to disk on large inputs and disappears on close.
    with closing(sqlite3.connect("")) as db:
        db.execute("""CREATE TABLE seen (g, day, owner, identifier, record,
                      PRIMARY KEY(g, day, owner, identifier, record)) WITHOUT ROWID""")
        for idx, line, row in source.rows(progress):
            key = source.group_id(idx)
            _profile(source, groups[key], idx, line, row, db, points[key], nodes[key])
        for key, group in groups.items():
            stats = group["stats"]
            stats["distinct_ids"], stats["conflicting_ids"] = db.execute(
                """SELECT count(*),count(*) FILTER (WHERE variants>1)
                   FROM (SELECT count(*) AS variants FROM seen WHERE g=? AND identifier!=''
                         GROUP BY day,owner,identifier)""",
                (key,),
            ).fetchone()
            stats["duplicate_ids"] -= stats["distinct_ids"]
            group.update(
                points=points[key].items,
                node_ids=nodes[key].items,
                recommended=_recommend(group),
            )

    report = dict(
        source.groups[0],
        files=len(source.paths),
        groups=list(groups.values()),
        raw_rows=0,
        invalid_rows=0,
        errors=[],
        warnings=[],
        days=Counter(),
        stats=_stats(),
        points=[],
        node_ids=[],
    )
    totals = report["stats"]
    for group in groups.values():
        if not group["enabled"]:
            continue
        for field in ("raw_rows", "invalid_rows"):
            report[field] += group[field]
        for field in ("points", "node_ids", "errors", "warnings"):
            report[field].extend(group[field])
        report["days"].update(group["days"])
        for key, value in group["stats"].items():
            if value is None:
                continue
            if key == "bounds":
                totals[key] = _extend(_extend(totals[key], *value[:2]), *value[2:])
            elif key in ("min_time", "max_time"):
                op = min if key == "min_time" else max
                totals[key] = op(totals[key] or value, value)
            elif isinstance(value, Counter):
                totals[key].update(value)
            else:
                totals[key] += value
    report["recommended"] = _recommend(report)
    report["warnings"] = list(dict.fromkeys(report["warnings"]))
    for item in [report, *groups.values()]:
        item["days"] = [
            {"date": k, "raw_rows": v} for k, v in sorted(item["days"].items())
        ]
    return report
