import gzip
from datetime import UTC, datetime

import openpyxl
import pyarrow as pa
import pyarrow.parquet as pq
import pytest
from fastapi.testclient import TestClient

from maps_workbench.api import app


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path / "workspace"))
    return TestClient(app)


def inspect(client, *paths, **options):
    response = client.post(
        "/api/imports/inspect", json={"paths": list(map(str, paths)), **options}
    )
    assert response.is_success, response.text
    return response.json()


def test_auto_detect_named_tasks_and_headerless_trips_preserves_arrivals(
    client, tmp_path
):
    trips = tmp_path / "journeys.txt"
    trips.write_text(
        "42,1451606400,1451606403,-73.9884,40.7765,-73.9788,40.7774\n"
        "42,1451606401,1451607479,-73.9819,40.7630,-73.9955,40.7172\n"
    )
    tasks = tmp_path / "operations.csv"
    tasks.write_text(
        "index,appear_time,matching_time,completion_time,expiration_time,longitude,latitude,price,task_state,worker_id\n"
        "id001,1451606400,1451606604,1451608095,0,-73.9884,40.7765,5,2,90\n"
        "id002,1451606401,1451606876,1451608178,0,-73.9819,40.7630,9,2,46\n"
    )
    original = inspect(client, trips)
    derived = inspect(client, tasks)
    assert original["raw_rows"] == derived["raw_rows"] == 2
    assert (
        original["days"] == derived["days"] == [{"date": "2016-01-01", "raw_rows": 2}]
    )
    assert original["mapping"] == {
        "order_id": "1",
        "arrival_time": "2",
        "end_time": "3",
        "longitude": "4",
        "latitude": "5",
        "destination_lon": "6",
        "destination_lat": "7",
    }
    assert derived["mapping"]["order_id"] == "index"
    assert derived["mapping"]["arrival_time"] == "appear_time"
    assert "platform_id" not in derived["mapping"]
    assert "end_time" not in derived["mapping"]


def test_detects_compressed_delimited_text_after_a_title(client, tmp_path):
    path = tmp_path / "jobs.tsv.gz"
    with gzip.open(path, "wt", encoding="gb18030") as f:
        f.write("配送任务清单\n订单编号\t时间\t经度\t纬度\n007\t09:00\t123.4\t20.1\n")
    report = inspect(client, path, format="auto", mapping={"arrival_time": "时间"})
    assert report["header"] and report["columns"] == [
        "订单编号",
        "时间",
        "经度",
        "纬度",
    ]
    assert report["example"] == ["007", "09:00", "123.4", "20.1"]
    assert report["days"] == [{"date": "undated", "raw_rows": 1}]


def test_inspect_multiple_sheets_and_parquet_with_group_mapping(client, tmp_path):
    book = openpyxl.Workbook()
    book.active.title = "First"
    book.create_sheet("Second")
    book.create_sheet("Blank")
    for number, sheet in enumerate(book.worksheets[:2], 1):
        sheet.append(["when", "lon", "lat"])
        sheet.append([datetime.fromisoformat(f"2024-03-0{number}T11:30"), -73.9, 40.8])
    xlsx = tmp_path / "orders.xlsx"
    book.save(xlsx)
    parquet = tmp_path / "other.parquet"
    pq.write_table(
        pa.table(
            {"timestamp": [datetime(2024, 3, 3, 11, tzinfo=UTC)], "x": [101], "y": [20]}
        ),
        parquet,
    )
    result = inspect(
        client,
        xlsx,
        parquet,
        groups=[{"id": "g1", "mapping": {"arrival_time": "when"}}],
    )
    first, other = result["groups"]
    assert [f["sheet"] for f in first["files"]] == ["First", "Second"]
    assert first["raw_rows"] == 2 and other["raw_rows"] == 1
    assert result["days"] == [
        {"date": f"2024-03-0{i}", "raw_rows": 1} for i in (1, 2, 3)
    ]
    subset = inspect(
        client,
        xlsx,
        parquet,
        groups=[
            {"id": "g1", "sheets": ["Second"], "mapping": {"arrival_time": "when"}},
            {"id": "g2", "enabled": False},
        ],
    )
    assert subset["days"] == [{"date": "2024-03-02", "raw_rows": 1}]
    assert subset["groups"][0]["example"][0].startswith("2024-03-02")
    assert not subset["groups"][1]["enabled"]


def test_inspect_recommends_exact_rows_for_reused_ids_and_profiles_mapped_fields(
    client, tmp_path
):
    path = tmp_path / "jobs.csv"
    path.write_text(
        "id,platform,time,x,y,type,price,node_id\n"
        "X,East,08:00,-73.9,40.8,0,0,a\n"
        "X,East,08:00,-73.9,40.8,0,0,a\n"
        "X,East,08:01,-73.8,40.7,1,,b\n"
        ",West,08:02,-73.7,40.6,1,1,c\n"
    )
    report = inspect(client, path)
    (group,) = report["groups"]
    assert group["fields"]["arrival_time"]["confidence"] == "high"
    assert group["fields"]["arrival_time"]["evidence"]
    assert group["recommended"]["deduplication"] == "exact"
    assert group["recommended"]["pickup_value"] == "0"
    stats = group["stats"]
    assert stats["duplicate_rows"] == 1 and stats["duplicate_ids"] == 2
    assert stats["distinct_ids"] == stats["missing_ids"] == 1
    assert stats["missing"]["fare_amount"] == 1
    assert stats["platforms"] == {"East": 3, "West": 1}
    assert stats["bounds"] == [-73.9, 40.6, -73.7, 40.8]
    assert report["points"][0] == [-73.9, 40.8] and "a" in report["node_ids"]


def test_group_timezones_date_clock_combinations_and_millisecond_epochs(
    client, tmp_path
):
    separate = tmp_path / "by_day.csv"
    separate.write_text("date;time;node\n31/12/2025;11:20 PM;a\n")
    ticks = tmp_path / "ticks.tsv"
    ticks.write_text("timestamp\tx\ty\n1451606400123\t-73.91\t40.78\n")
    report = inspect(
        client,
        separate,
        ticks,
        groups=[
            {"id": "g1", "date_format": "%d/%m/%Y", "time_format": "%I:%M %p"},
            {"id": "g2", "timezone": "America/New_York"},
        ],
    )
    first, second = report["groups"]
    assert first["stats"]["min_time"] == "2025-12-31 23:20:00"
    assert second["stats"]["max_time"] == "2015-12-31 19:00:00"
    assert report["invalid_rows"] == 0


def test_infer_numbered_clock_and_points_with_opt_in_file_dates(client, tmp_path):
    folder = tmp_path / "jobs"
    folder.mkdir()
    for day in (11, 12):
        (folder / f"batch_202402{day}").write_text(
            "07:12,113.8,21.52\n07:13,113.9,21.49\n"
        )
    auto = inspect(client, folder)
    assert auto["mapping"] == {"arrival_time": "1", "longitude": "2", "latitude": "3"}
    assert auto["days"] == [{"date": "undated", "raw_rows": 4}]
    assert auto["groups"][0]["files"][0]["suggested_date"] == "2024-02-11"
    dated = inspect(client, folder, groups=[{"id": "g1", "date_source": "suggestion"}])
    assert dated["days"] == [
        {"date": f"2024-02-{day}", "raw_rows": 2} for day in (11, 12)
    ]
    manual = inspect(client, folder, date_source="manual", date_value="2024-06-20")
    assert manual["days"] == [{"date": "2024-06-20", "raw_rows": 4}]


def test_sheet_title_and_separate_date_time_cells_are_read_as_one_arrival(
    client, tmp_path
):
    path = tmp_path / "stops.xlsx"
    book = openpyxl.Workbook()
    sheet = book.active
    sheet.append(["Dispatch for the morning shift"])
    sheet.append(["订单号", "日期", "到达时间", "路网节点编号", "来源平台"])
    instant = datetime.fromisoformat("2026-05-08T08:35:00")
    sheet.append(["ab01", instant.date(), instant.time(), 123, "North"])
    book.save(path)
    report = inspect(client, path)
    assert report["groups"][0]["files"][0]["header_row"] == 2
    assert report["stats"]["min_time"] == "2026-05-08 08:35:00"
    assert report["stats"]["platforms"] == {"North": 1}
    assert report["node_ids"] == ["123"]


def test_unmapped_arrival_retains_raw_counts_without_marking_rows_as_malformed(
    client, tmp_path
):
    path = tmp_path / "source.csv"
    path.write_text("id,time,node\na,08:00,1\nb,08:20,2\n")
    report = inspect(client, path, mapping={"arrival_time": ""})
    assert report["raw_rows"] == 2 and report["invalid_rows"] == 0
    assert report["days"] == [] and report["errors"] == []
    assert any("arrival time" in warning for warning in report["warnings"])


@pytest.mark.parametrize("pattern", ["auto", "unix_us"])
def test_microsecond_arrivals_keep_local_hour_and_day_boundary(
    client, tmp_path, pattern
):
    path = tmp_path / "events.csv"
    path.write_text(
        "订单编号,到达时间,起点经度,起点纬度,终点经度,终点纬度,票价,容量需求,取送类型\n"
        "A,1451663999999999,-73.9,40.7,-73.8,40.8,13,1,取件\n"
        "B,1451664000000000,-73.9,40.7,-73.8,40.8,0,2,送件\n",
        encoding="utf-8",
    )
    report = inspect(client, path, time_format=pattern, timezone="Asia/Shanghai")
    assert report["stats"]["min_time"] == "2016-01-01 23:59:59"
    assert report["stats"]["max_time"] == "2016-01-02 00:00:00"
    assert report["days"] == [
        {"date": "2016-01-01", "raw_rows": 1},
        {"date": "2016-01-02", "raw_rows": 1},
    ]
    assert report["mapping"]["destination_lon"] == "终点经度"
    assert report["mapping"]["capacity_units"] == "容量需求"
    assert report["recommended"]["pickup_value"] == "取件"
