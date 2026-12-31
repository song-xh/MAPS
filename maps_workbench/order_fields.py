"""Suggest order fields from labels and recurring structures in the first records."""

import re
from unicodedata import normalize

from .source_time import parse_clock

FIELDS = {
    "order_id": (
        "id",
        "order",
        "index",
        "order_no",
        "task_id",
        "trip_id",
        "parcel_id",
        "订单编号",
        "订单号",
        "订单ID",
        "任务编号",
    ),
    "platform_id": (
        "platform",
        "company",
        "operator",
        "source_platform",
        "平台",
        "平台编号",
        "来源平台",
        "平台ID",
    ),
    "date": (
        "arrival_date",
        "order_date",
        "source_date",
        "service_date",
        "day",
        "日期",
        "下单日期",
    ),
    "arrival_time": (
        "time",
        "timestamp",
        "start_epoch_s",
        "start_time",
        "datetime",
        "appear_time",
        "order_time",
        "request_time",
        "created_at",
        "pickup_datetime",
        "tpep_pickup_datetime",
        "lpep_pickup_datetime",
        "到达时间",
        "时间",
        "时间戳",
        "出发时间",
        "开始时间",
        "订单时间",
        "下单时间",
        "创建时间",
    ),
    "end_time": (
        "end_epoch_s",
        "dropoff_datetime",
        "tpep_dropoff_datetime",
        "lpep_dropoff_datetime",
        "结束时间",
    ),
    "longitude": (
        "lon",
        "lng",
        "x",
        "origin_lon",
        "origin_lng",
        "start_lon",
        "start_lng",
        "origin_longitude",
        "start_longitude",
        "pickup_longitude",
        "pickup_lon",
        "经度",
        "起点经度",
        "出发地经度",
    ),
    "latitude": (
        "lat",
        "y",
        "origin_lat",
        "origin_latitude",
        "start_lat",
        "start_latitude",
        "pickup_latitude",
        "pickup_lat",
        "纬度",
        "起点纬度",
        "出发地纬度",
    ),
    "destination_lon": (
        "destination_longitude",
        "destination_lng",
        "dest_lon",
        "dest_lng",
        "end_lon",
        "end_lng",
        "end_longitude",
        "dropoff_longitude",
        "dropoff_lon",
        "终点经度",
        "目的地经度",
    ),
    "destination_lat": (
        "destination_latitude",
        "dest_lat",
        "end_lat",
        "end_latitude",
        "dropoff_latitude",
        "dropoff_lat",
        "终点纬度",
        "目的地纬度",
    ),
    "parcel_type": (
        "type",
        "kind",
        "task_type",
        "order_type",
        "取送类型",
        "订单类型",
        "任务类型",
        "取送件",
    ),
    "fare_amount": ("fare", "price", "delivery_fee", "票价", "运费", "费用", "价格"),
    "capacity_units": ("capacity", "demand", "capacity_demand", "容量", "容量需求"),
    "road_node_id": (
        "node_id",
        "road_node",
        "node",
        "origin_node_id",
        "路网节点编号",
        "节点编号",
        "路网节点ID",
    ),
}


def _label(value):
    return re.sub(r"[\W_]+", "", normalize("NFKC", value).casefold())


def _clock(value, zone, pattern):
    try:
        parse_clock(value, zone, pattern)
        return True
    except ValueError:
        return False


def _pair(row, idx):
    try:
        lon, lat = float(row[idx]), float(row[idx + 1])
        return abs(lon) <= 180 and abs(lat) <= 90
    except ValueError:
        return False


def infer_fields(table, options, zone):
    fields = {}
    labels = {_label(name): name for name in table.columns}

    def assign(key, value, confidence, evidence):
        fields[key] = {"column": value, "confidence": confidence, "evidence": evidence}

    if table.header:
        for field, aliases in FIELDS.items():
            column = next(
                (labels[_label(v)] for v in (field, *aliases) if _label(v) in labels),
                None,
            )
            if column:
                confidence = (
                    "medium"
                    if _label(column) in {"index", "type", "price", "x", "y"}
                    else "high"
                )
                assign(field, column, confidence, f"Recognized header {column}.")
    if not table.header and table.format == "haikou" and len(table.columns) != 7:
        raise ValueError("Haikou records must contain seven columns.")
    samples = table.samples
    if samples and "arrival_time" not in fields:
        pattern = options.get("time_format", "auto")
        width = len(table.columns)
        timestamps = [
            i
            for i in range(width)
            if sum(_clock(row[i], zone, pattern) for row in samples) > len(samples) / 2
        ]
        # A ten-digit order number can also parse as an epoch. Prefer the paired times in a trip row.
        trip = (
            width in (7, 10)
            and {1, 2} <= set(timestamps)
            and all(
                sum(_pair(row, i) for row in samples) > len(samples) / 2 for i in (3, 5)
            )
        )
        if not table.header and (table.format == "haikou" or trip):
            layout = [
                "order_id",
                "arrival_time",
                "end_time",
                "longitude",
                "latitude",
                "destination_lon",
                "destination_lat",
            ]
            for i, key in enumerate(layout):
                assign(
                    key,
                    table.columns[i],
                    "low" if i == 0 else "medium",
                    "Identifier, paired times and two coordinate pairs in trip order.",
                )
        elif len(timestamps) == 1:
            i = timestamps[0]
            assign(
                "arrival_time",
                table.columns[i],
                "medium",
                "Only column with recurring timestamps.",
            )
            if (
                width - i == 3
                and sum(_pair(row, i + 1) for row in samples) > len(samples) / 2
            ):
                for j, key in enumerate(("longitude", "latitude"), i + 1):
                    if key not in fields:
                        assign(
                            key,
                            table.columns[j],
                            "medium",
                            "Coordinate pair follows the arrival time.",
                        )
                if i == 1 and not table.header:
                    assign(
                        "order_id",
                        table.columns[0],
                        "low",
                        "Leading column before a timestamp and location.",
                    )
    for key, value in options.get("mapping", {}).items():
        if not value:
            fields.pop(key, None)
        elif str(value) not in table.columns:
            raise ValueError(f"Unknown column for {key}: {value}")
        else:
            assign(key, str(value), "high", "Selected in field mapping.")
    return fields
