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
    assert not subset["groups"][1]["enabled"]
