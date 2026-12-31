import pytest
from fastapi.testclient import TestClient

from maps_workbench.api import app


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path / "workspace"))
    return TestClient(app)


def inspect(client, *paths, **options):
    response = client.post("/api/imports/inspect", json={"paths": list(map(str, paths)), **options})
    assert response.is_success, response.text
    return response.json()


def test_auto_detect_named_tasks_and_headerless_trips_preserves_arrivals(client, tmp_path):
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
    assert original["days"] == derived["days"] == [{"date": "2016-01-01", "raw_rows": 2}]
    assert original["mapping"] == {
        "order_id": "1", "arrival_time": "2", "end_time": "3", "longitude": "4",
        "latitude": "5", "destination_lon": "6", "destination_lat": "7",
    }
    assert derived["mapping"]["order_id"] == "index"
    assert derived["mapping"]["arrival_time"] == "appear_time"
    assert "platform_id" not in derived["mapping"]
    assert "end_time" not in derived["mapping"]
