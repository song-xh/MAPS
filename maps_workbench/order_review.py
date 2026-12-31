"""Reviewed order identity, location and accepted-order statistics."""

from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

from .imports import _point


def identity_rules(options, groups):
    overrides = {g["id"]: g for g in options.get("groups", [])}
    rules = {}
    for group in groups:
        fields = {k for k, v in group["mapping"].items() if v}
        group_id = group["id"]
        settings = {**options, **overrides.get(group_id, {})}
        # Explicit legacy imports declared the business ID as their order key.
        keyed = (
            options.get("format") in ("csv", "parquet", "haikou")
            and "groups" not in options
        )
        default = "order_id" if keyed and "order_id" in fields else "exact"
        method = settings.get("deduplication", default)
        if method not in ("exact", "order_id", "custom", "none"):
            raise ValueError(f"{group_id}: choose how to identify duplicates.")
        keys = (
            settings.get("dedup_fields", [])
            if method == "custom"
            else ["order_id"]
            if method == "order_id"
            else []
        )
        if method in ("custom", "order_id") and (not keys or not set(keys) <= fields):
            raise ValueError(f"{group_id}: select mapped fields for the duplicate key.")
        if "arrival_time" not in fields or not (
            "road_node_id" in fields or {"longitude", "latitude"} <= fields
        ):
            raise ValueError(
                f"{group_id}: map arrival time and either coordinates or a road node ID."
            )
        if len({"destination_lon", "destination_lat"} & fields) == 1:
            raise ValueError(
                f"{group_id}: map both destination coordinates or leave both blank."
            )
        rules[group_id] = {"method": method, "fields": keys}
    return rules


def identity(rule, raw, group, row, idx, line):
    method = rule["method"]
    if method == "exact":
        return ("exact", group, *row)
    keys = rule["fields"]
    if keys and all(raw.get(k) for k in keys):
        return (method, group, *keys, *(raw[k] for k in keys))
    return ("row", idx, line)


def location(raw, kind, road, crs):
    from .coordinates import to_wgs84

    if kind == "dropoff" and "destination_lon" in raw:
        x, y = raw["destination_lon"], raw["destination_lat"]
    elif raw.get("road_node_id"):
        node = raw["road_node_id"]
        try:
            return road.location(node), node
        except KeyError:
            raise ValueError(f"Unknown road node {node}") from None
    else:
        x, y = raw.get("longitude"), raw.get("latitude")
    if not x or not y:
        raise ValueError("Missing order location.")
    return _point(*to_wgs84(float(x), float(y), crs)), None


class AcceptedProfile:
    """Aggregate each bounded day in memory and retain only the summary."""

    def __init__(self):
        self.hourly = [Counter(pickup=0, dropoff=0, total=0) for _ in range(24)]
        self.attributes = {}
        self.distances = Counter()
        self.groups = Counter()

    def add_day(self, rows):
        self.groups.update(row["source_group"] for row in rows)
        self.add_columns(
            np.array([row["arrival_time_s"] for row in rows]),
            np.array([row["parcel_type"] == "pickup" for row in rows]),
            **{
                key: np.array([row[key] for row in rows])
                for key in ("fare_amount", "capacity_units", "map_distance_m")
            },
        )

    def add_columns(self, seconds, pickups, **attributes):
        if not len(seconds):
            return
        hours = seconds.astype(np.int64) // 3600
        for kind, mask in (("pickup", pickups), ("dropoff", ~pickups)):
            for hour, count in enumerate(np.bincount(hours[mask], minlength=24)):
                self.hourly[hour][kind] += int(count)
                self.hourly[hour]["total"] += int(count)
        for key, values in attributes.items():
            if key == "map_distance_m":
                hist, _ = np.histogram(values, [0, 50, 100, 250, 500, 1000, np.inf])
                self.distances.update(
                    dict(
                        zip(
                            (
                                "0–50",
                                "50–100",
                                "100–250",
                                "250–500",
                                "500–1000",
                                "1000+",
                            ),
                            hist.tolist(),
                            strict=True,
                        )
                    )
                )
            summary = self.attributes.setdefault(
                key, {"min": None, "max": None, "sum": 0}
            )
            low, high = values.min().item(), values.max().item()
            summary["min"] = low if summary["min"] is None else min(summary["min"], low)
            summary["max"] = (
                high if summary["max"] is None else max(summary["max"], high)
            )
            summary["sum"] += values.sum().item()

    def summary(self, total, generated):
        for key, metrics in self.attributes.items():
            metrics["mean"] = round(metrics.pop("sum") / total, 4)
            metrics["generated"] = generated.get(key)
        return {
            "hourly": [{"hour": i, **v} for i, v in enumerate(self.hourly)],
            "attributes": self.attributes,
            "distance_bins_m": dict(self.distances),
            "accepted_by_group": dict(self.groups),
        }


def stored_profile(data):
    """Summarize the stored window or daily partitions without reimporting."""
    import pyarrow.parquet as pq

    path = Path(data["path"])
    fixed = data["schema"] == "mapped-parcel-v1"
    files = [path] if fixed else [path / f"{day}.parquet" for day in data["sources"]]
    metrics = ("fare_amount", "capacity_units", "map_distance_m")
    columns = ["arrival_time_s", "parcel_type", *metrics]
    if fixed:
        columns.append("source_date")
    profile = AcceptedProfile()
    days = defaultdict(lambda: Counter(pickup=0, dropoff=0, valid_rows=0))
    total = 0
    for file in files:
        with pq.ParquetFile(file) as orders:
            for batch in orders.iter_batches(columns=columns):
                total += len(batch)
                kinds = batch["parcel_type"].to_numpy(zero_copy_only=False)
                profile.add_columns(
                    batch["arrival_time_s"].to_numpy(),
                    kinds == "pickup",
                    **{key: batch[key].to_numpy() for key in metrics},
                )
                if fixed:
                    for date, kind in zip(batch["source_date"].to_pylist(), kinds, strict=True):
                        day = days[date or "undated"]
                        day[kind] += 1
                        day["valid_rows"] += 1
    if total != data["stats"]["valid_rows"]:
        raise ValueError("Stored orders do not match the registered order count.")
    generated = data.get("generated", {})
    if fixed and data.get("derivation"):
        generated = dict.fromkeys(("parcel_type", "fare_amount", "capacity_units"), total)
    result = profile.summary(total, generated)
    if fixed:
        result["days"] = [{"date": date, **values} for date, values in sorted(days.items())]
        result["generated"] = generated
    return result
