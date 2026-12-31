from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from maps_workbench.api import app


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path / "home"))
    with TestClient(app) as api:
        yield api


def network(client):
    path = Path("maps_workbench/sample/network.graphml").resolve()
    result = client.post(
        "/api/imports/networks/preview",
        json={"format": "graphml", "paths": [str(path)]},
    )
    key = result.raise_for_status().json()["id"]
    client.post(f"/api/imports/{key}/confirm").raise_for_status()
    return key


def test_templates_are_workspace_metadata(client):
    url = "/api/mapping-templates"
    draft = {
        "name": "Dispatch",
        "settings": {
            "columns": ["when", "node"],
            "header": True,
            "mapping": {"arrival_time": "when", "road_node_id": "node"},
            "deduplication": "exact",
        },
    }
    saved = client.post(url, json=draft).raise_for_status().json()
    key = saved["id"]
    assert client.get(url).json() == [saved]
    draft["name"] = "Updated"
    client.put(f"{url}/{key}", json=draft).raise_for_status()
    assert client.get(url).json()[0]["name"] == "Updated"
    draft["settings"]["samples"] = [["10:00", "a"]]
    assert client.post(url, json=draft).status_code == 422
    client.delete(f"{url}/{key}").raise_for_status()
    assert client.get(url).json() == []


def test_reviewed_identity_and_node_mapping(client, tmp_path):
    path = tmp_path / "input.csv"
    path.write_text(
        "id,arrival_time,road_node_id,price\n"
        "X,08:00,a,0\nX,08:10,b,25\nX,08:10,b,25\n"
        "X,08:10,c,12\nY,08:20,absent,12\n"
    )
    options = {
        "schema": "mapped-parcel-v2",
        "network": network(client),
        "paths": [str(path)],
        "mapping": {
            "order_id": "id",
            "arrival_time": "arrival_time",
            "road_node_id": "road_node_id",
            "fare_amount": "price",
        },
        "adaptation": {"parcel_type": "generate", "fare_amount": "source"},
        "pickup_value": "",
        "dropoff_value": "",
        "pickup_fare": [10, 0],
        "dedup_fields": ["order_id", "arrival_time"],
    }
    for identity, retained in [
        ("none", 4),
        ("custom", 2),
        ("order_id", 1),
        ("exact", 3),
    ]:
        options["deduplication"] = identity
        response = client.post("/api/imports/datasets/preview", json=options)
        assert response.status_code == 200, response.text
        asset = response.json()
        assert asset["stats"]["invalid_rows"] == 1
        assert asset["stats"]["valid_rows"] == retained
        assert len({r["order_id"] for r in asset["preview"]}) == retained
        assert asset["preview"][0]["fare_amount"] == 0
    assert [r["road_node_id"] for r in asset["preview"]] == ["a", "b", "c"]
    key = asset["id"]
    client.post(f"/api/imports/{key}/confirm").raise_for_status()
    profile = client.get(f"/api/datasets/{key}/profile").raise_for_status().json()
    assert profile["hourly"][8]["total"] == 3
    assert profile["attributes"]["fare_amount"]["max"] == 25
    assert profile["attributes"]["fare_amount"]["generated"] == 0


def test_supply_suggestion_is_reproducible_and_honors_edited_settings(client, tmp_path):
    path = tmp_path / "rides.csv"
    path.write_text(
        "arrival_time,longitude,latitude,parcel_type\n"
        "2020-01-03 07:50,103.84,1.292,pickup\n"
        + "".join(
            f"2020-01-03 16:{i:02},103.84,1.292,{('pickup' if i < 45 else 'dropoff')}\n"
            for i in range(60)
        )
    )
    data = (
        client.post(
            "/api/imports/datasets/preview",
            json={
                "paths": [str(path)],
                "network": network(client),
                "schema": "mapped-parcel-v2",
            },
        )
        .raise_for_status()
        .json()
    )
    key = data["id"]
    client.post(f"/api/imports/{key}/confirm").raise_for_status()
    suggestion = (
        client.post("/api/scenarios/suggest", json={"dataset": key})
        .raise_for_status()
        .json()
    )
    s = suggestion["scenario"]
    assert s["allocation"] == "weighted" and s["partition_seed"] == 42
    assert s["window_start"] == "16:00" and s["window_end"] == "17:00"
    assert s["vehicles_per_platform"] == 5
    assert s["sources"] == {"P1": "2020-01-03", "P2": "2020-01-03"}
    available = (
        client.post("/api/scenarios/availability", json=s).raise_for_status().json()
    )
    assert available["sampled"] == {
        p: {"pickup": 20, "dropoff": 5} for p in ("P1", "P2")
    }
    spec = {"scenario": {**s, "pickups_per_platform": 3, "window_start": "15:59"}}
    del spec["scenario"]["allocation"], spec["scenario"]["sources"]
    parsed = client.post("/api/experiments/parse", json=spec).raise_for_status().json()
    assert parsed["scenario"]["allocation"] == "weighted"
    assert parsed["scenario"]["sources"] == s["sources"]
    assert parsed["scenario"]["pickups_per_platform"] == 3
    assert parsed["scenario"]["window_start"] == "15:59"
    checked = (
        client.post("/api/experiments/validate", json=spec).raise_for_status().json()
    )
    assert checked[0]["sample_counts"]["P1"]["pickup"] == 3


def test_mixed_layouts_allocate_unowned_orders_and_keep_group_clocks(client, tmp_path):
    native = tmp_path / "origin.csv"
    native.write_text("platform,arrival_time,node_id\nA,1662080400,a\nB,1662080460,b\n")
    other = tmp_path / "unlabelled.tsv"
    other.write_text("time\tnode\n09:02\tc\n09:03\td\n")
    options = {
        "schema": "mapped-parcel-v2",
        "network": network(client),
        "paths": [str(native), str(other)],
        "groups": [
            {"id": "g1", "timezone": "UTC"},
            {"id": "g2", "date_source": "manual", "date_value": "2022-09-02"},
        ],
        "pickup_probability": 1,
    }
    res = client.post("/api/imports/datasets/preview", json=options)
    assert res.status_code == 200, res.text
    result = res.json()
    assert result["platform_map"] == {"A": "P1", "B": "P2"}
    assert result["source_timezones"] == ["Asia/Shanghai", "UTC"]
    assert result["suggestion"]["scenario"]["allocation"] == "weighted"
    assert result["sources"] == ["2022-09-02"]
    key = result["id"]
    client.post(f"/api/imports/{key}/confirm").raise_for_status()
    scenario = result["suggestion"]["scenario"]
    counts = (
        client.post("/api/scenarios/availability", json=scenario)
        .raise_for_status()
        .json()
    )
    assert sum(v["pickup"] for v in counts["daily"].values()) == 4
    original = client.post(
        "/api/scenarios/availability", json={**scenario, "allocation": "original"}
    )
    assert original.status_code == 422


def test_reuse_a_review_with_mixed_header_modes_and_repeated_ids(client, tmp_path):
    named = tmp_path / "observations.csv"
    named.write_text(
        "id,appear_time,longitude,latitude,price\n"
        "10,09:00,103.84,1.292,0\n10,09:01,103.84,1.292,8\n"
    )
    numbered = tmp_path / "points"
    numbered.write_text("09:32,103.84,1.292\n09:33,103.84,1.292\n")
    opts = {
        "paths": [str(named), str(numbered)],
        "network": network(client),
        "format": "auto",
    }
    inspect = client.post("/api/imports/inspect", json=opts).raise_for_status().json()
    assert [g["header"] for g in inspect["groups"]] == [True, False]
    assert inspect["groups"][0]["recommended"]["deduplication"] == "exact"
    draft = client.post("/api/imports/datasets/preview", json=opts)
    assert draft.status_code == 200, draft.text
    saved = draft.json()
    assert saved["stats"]["valid_rows"] == 4
    again = (
        client.post("/api/imports/inspect", json=saved["options"])
        .raise_for_status()
        .json()
    )
    assert [g["header"] for g in again["groups"]] == [True, False]
    assert again["days"] == [{"date": "undated", "raw_rows": 4}]


def test_duplicate_scope_matches_the_reviewed_layout(client, tmp_path):
    one, two = tmp_path / "pickup.csv", tmp_path / "dropoff.csv"
    one.write_text("id,time,node_id\n42,10:30,a\n")
    two.write_text("node_id,id,time\nb,42,11:00\n")
    options = {
        "network": network(client),
        "schema": "mapped-parcel-v2",
        "paths": [str(one), str(two)],
    }
    report = client.post("/api/imports/inspect", json=options).raise_for_status().json()
    options["groups"] = [{"id": g["id"], **g["recommended"]} for g in report["groups"]]
    assert all(g["deduplication"] == "order_id" for g in options["groups"])
    data = (
        client.post("/api/imports/datasets/preview", json=options)
        .raise_for_status()
        .json()
    )
    assert data["stats"]["valid_rows"] == 2
    assert len({r["order_id"] for r in data["preview"]}) == 2
    assert all(r["source_order_id"] == "42" for r in data["preview"])


def test_each_group_keeps_its_own_parcel_codes(client, tmp_path):
    a, b = tmp_path / "dispatch.csv", tmp_path / "arrivals.csv"
    a.write_text("time,node,type\n09:00,a,0\n09:01,b,1\n")
    b.write_text("type,node,time\npickup,c,09:02\ndropoff,d,09:03\n")
    options = {
        "paths": [str(a), str(b)],
        "network": network(client),
        "format": "auto",
        "adaptation": {"parcel_type": "source"},
    }
    report = client.post("/api/imports/inspect", json=options).raise_for_status().json()
    options["groups"] = [{"id": g["id"], **g["recommended"]} for g in report["groups"]]
    result = (
        client.post("/api/imports/datasets/preview", json=options)
        .raise_for_status()
        .json()
    )
    assert result["stats"]["valid_rows"] == 4
    assert [r["parcel_type"] for r in result["preview"]] == ["pickup", "dropoff"] * 2
    assert result["generated"]["parcel_type"] == 0
    assert result["derivation"]["labels"]["g1"] == {"0": "pickup", "1": "dropoff"}
    assert result["derivation"]["labels"]["g2"] == {
        "pickup": "pickup",
        "dropoff": "dropoff",
    }
