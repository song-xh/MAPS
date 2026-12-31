"""Reviewed order identity, location and accepted-order statistics."""

from collections import Counter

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
        for row in rows:
            hour = self.hourly[row["arrival_time_s"] // 3600]
            hour[row["parcel_type"]] += 1
            hour["total"] += 1
            self.groups[row["source_group"]] += 1
        for key in ("fare_amount", "capacity_units", "map_distance_m"):
            values = np.array([r[key] for r in rows])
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
            metrics["generated"] = generated[key]
        return {
            "hourly": [{"hour": i, **v} for i, v in enumerate(self.hourly)],
            "attributes": self.attributes,
            "distance_bins_m": dict(self.distances),
            "accepted_by_group": dict(self.groups),
        }
