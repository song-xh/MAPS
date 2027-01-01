from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from maps_workbench.api import app


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path / "workspace"))
    with TestClient(app) as api:
        yield api


def test_inspect_named_and_numbered_columns_by_local_day(client, tmp_path):
    path = tmp_path / "rides.csv"
    path.write_text(
        "When,x,y\n2017-05-08T15:59Z,10,20\n2017-05-08T16:00Z,10,20\nbad,1,2\n"
    )
    response = client.post(
        "/api/imports/inspect",
        json={
            "paths": [str(path)],
            "mapping": {"arrival_time": "When"},
            "timezone": "Asia/Shanghai",
        },
    )
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["header"] and report["columns"] == ["When", "x", "y"]
    assert report["raw_rows"] == 3 and report["invalid_rows"] == 1
    assert report["days"] == [
        {"date": "2017-05-08", "raw_rows": 1},
        {"date": "2017-05-09", "raw_rows": 1},
    ]

    folder = tmp_path / "haikou"
    folder.mkdir()
    (folder / "order_20170508").write_text(
        "A,1494174305,1494174474,110,20,110,20\nB,1496852705,1496852710,110,20,110,20\n"
    )
    report = (
        client.post(
            "/api/imports/inspect",
            json={
                "format": "haikou",
                "paths": [str(folder)],
            },
        )
        .raise_for_status()
        .json()
    )
    assert not report["header"] and report["columns"] == list("1234567")
    assert report["mapping"]["arrival_time"] == "2"
    assert [d["date"] for d in report["days"]] == ["2017-05-08", "2017-06-08"]


def network(client):
    path = Path(__file__).parents[1] / "maps_workbench" / "sample" / "network.graphml"
    asset = (
        client.post(
            "/api/imports/networks/preview",
            json={
                "format": "graphml",
                "paths": [str(path)],
            },
        )
        .raise_for_status()
        .json()
    )
    return (
        client.post(f"/api/imports/{asset['id']}/confirm")
        .raise_for_status()
        .json()["id"]
    )


def test_seeded_generation_orders_simultaneous_business_ids_within_platform(client, tmp_path):
    network_id = network(client)
    rows = [("b", "East"), ("a", "West"), ("a", "East")]

    def preview(name, entries, method):
        path = tmp_path / name
        path.write_text("id,platform,time,x,y\n" + "".join(
            f"{key},{owner},09:00:00,103.84,1.292\n" for key, owner in entries
        ))
        body = {"schema": "mapped-parcel-v2", "paths": [str(path)], "network": network_id,
                "groups": [{"id": "g1", "deduplication": method}], "seed": 42}
        response = client.post("/api/imports/datasets/preview", json=body).raise_for_status()
        return response.json()["preview"]

    first = preview("a.csv", rows, "order_id")
    second = preview("b.csv", reversed(rows), "order_id")
    assert [(r["source_platform"], r["source_order_id"]) for r in first] == [
        ("East", "a"), ("East", "b"), ("West", "a")
    ]
    for a, b in zip(first, second, strict=True):
        for field in ("order_id", "parcel_type", "fare_amount", "capacity_units"):
            assert a[field] == b[field]
    by_row = preview("c.csv", [*rows, ("", "West")], "exact")
    assert [r["source_order_id"] for r in by_row] == ["b", "a", "a", ""]
    anonymous = preview("d.csv", [("c", "East"), ("", "East"), ("9", "East")], "order_id")
    assert [r["source_order_id"] for r in anonymous] == ["9", "", "c"]
    assert anonymous[1]["order_id"] == "East:row-1-3"


def test_reimport_uses_the_registered_generation_order(client, tmp_path):
    from maps_workbench.storage import database

    path = tmp_path / "orders.csv"
    path.write_text("id,time,x,y\nb,09:00,103.84,1.292\na,09:00,103.84,1.292\n")
    body = {"schema": "mapped-parcel-v2", "paths": [str(path)], "network": network(client),
            "groups": [{"id": "g1", "deduplication": "order_id"}]}

    def preview():
        return client.post("/api/imports/datasets/preview", json=body).raise_for_status().json()

    first = preview()
    client.post(f"/api/imports/{first['id']}/confirm").raise_for_status()
    with database(tmp_path / "workspace") as db:
        db.execute("UPDATE assets SET data=json_remove(data,'$.derivation.order_id_generation_order') WHERE id=?",
                   (first["id"],))
    second = preview()
    assert second["version"] == 2 and second["id"] != first["id"]
    assert preview()["id"] == second["id"]
    assert client.get(f"/api/datasets/{first['id']}").status_code == 200


def test_day_dataset_preserves_labels_and_derives_only_missing_fields(client, tmp_path):
    source = tmp_path / "mixed.csv"
    source.write_text(
        "id,platform,time,x,y,type,price,demand\n"
        "a,East,2021-07-01 13:00,103.84,1.292,1,14,3\n"
        "a,East,2021-07-01 09:00,103.84,1.292,0,8.5,2\n"
        "a,West,2021-07-01 11:00,103.84,1.292,,,\n"
        ",West,2021-07-02 14:30,103.84,1.292,1,0,1\n"
    )
    options = {
        "schema": "mapped-parcel-v2",
        "name": "Regional deliveries",
        "source": "Survey",
        "description": "Two local depots",
        "paths": [str(source)],
        "network": network(client),
        "format": "csv",
        "pickup_value": "0",
        "dropoff_value": "1",
        "pickup_probability": 1,
        "capacity_units": [4, 4],
        "pickup_fare": [11, 11],
    }
    result = client.post("/api/imports/datasets/preview", json=options)
    assert result.status_code == 200, result.text
    data = result.json()
    assert data["schema"] == "mapped-parcel-v2" and data["sources"] == [
        "2021-07-01",
        "2021-07-02",
    ]
    assert data["platform_map"] == {"East": "P1", "West": "P2"}
    assert data["stats"]["duplicate_rows"] == 1 and data["stats"]["anonymous_rows"] == 1
    assert data["stats"]["valid_rows"] == 3
    assert [
        (r["parcel_type"], r["fare_amount"], r["capacity_units"])
        for r in data["preview"]
    ] == [("pickup", 8.5, 2), ("pickup", 11, 4), ("dropoff", 0, 1)]
    assert data["generated"] == {
        "parcel_type": 1,
        "fare_amount": 1,
        "capacity_units": 1,
    }
    key = data["id"]
    client.post(f"/api/imports/{key}/confirm").raise_for_status()
    assert client.get(f"/api/datasets/{key}/days").json()[0]["pickup"] == 2
    record = next(x for x in client.get("/api/datasets").json() if x["id"] == key)
    assert record["source"] == "Survey" and record["description"] == "Two local depots"


def test_background_validation_numbered_single_position_and_reuse(client, tmp_path):
    import time

    path = tmp_path / "plain.txt"
    path.write_text("11:30,103.84,1.292\n14:00,103.84,1.292\n")
    options = {
        "schema": "mapped-parcel-v2",
        "paths": [str(path)],
        "network": network(client),
        "header": False,
        "mapping": {"arrival_time": "1", "longitude": "2", "latitude": "3"},
        "pickup_probability": 0,
        "adaptation": {"parcel_type": "generate"},
    }
    job = client.post("/api/imports/datasets/preview?background=true", json=options)
    assert job.status_code == 202, job.text[:200]
    key = job.json()["job"]
    for _ in range(100):
        status = client.get(f"/api/imports/{key}/progress").raise_for_status().json()
        if status["status"] != "running":
            break
        time.sleep(0.05)
    assert status["status"] == "completed", status
    saved = status["result"]
    assert saved["stats"]["dropoff"] == 2 and saved["sources"] == ["undated"]
    assert saved["preview"][0]["fare_amount"] == 0
    client.post(f"/api/imports/{saved['id']}/confirm").raise_for_status()
    assert client.post("/api/imports/datasets/preview", json=options).json()["reused"]
    options["adaptation"]["fare_amount"] = "source"
    response = client.post("/api/imports/datasets/preview", json=options)
    assert response.status_code == 422 and "fare_amount" in response.text


def test_original_platforms_default_to_days_with_supply(client, tmp_path):
    import pyarrow as pa
    import pyarrow.parquet as pq

    file = tmp_path / "operators.parquet"
    pq.write_table(
        pa.table(
            {
                "time": ["2021-08-02 10:00", "2021-08-01 09:30"],
                "platform": ["West", "East"],
                "lon": [103.84, 103.84],
                "lat": [1.292, 1.292],
            }
        ),
        file,
    )
    data = (
        client.post(
            "/api/imports/datasets/preview",
            json={
                "schema": "mapped-parcel-v2",
                "format": "parquet",
                "paths": [str(file)],
                "network": network(client),
                "pickup_probability": 1,
            },
        )
        .raise_for_status()
        .json()
    )
    assert data["default_sources"]["test"] == {"P1": "2021-08-01", "P2": "2021-08-02"}
