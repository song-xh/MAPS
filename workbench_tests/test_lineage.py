"""Exercise the same recorded parcel references used by the ledger and offline report."""

from pathlib import Path

import pytest

from maps_workbench import assets, frame_index, runs
from maps_workbench.daily_import import preview_daily
from maps_workbench.engine import simulate
from maps_workbench.lineage import order_lineage
from maps_workbench.sensitivity import (
    AdaptationChange,
    compare_adaptation,
    suggested_window,
)
from maps_workbench.spec import ExperimentSpec, resolve
from maps_workbench.worker import Recorder
from mpcs.config import DatasetSplit, ExperimentConfig
from mpcs.core.Framework import _partition_seed_for_split

SAMPLE = Path(__file__).parents[1] / "maps_workbench" / "sample"


@pytest.fixture
def network(tmp_path):
    assets.initialize(tmp_path)
    runs.initialize(tmp_path)
    draft = assets.preview_asset(tmp_path, "networks", {
        "format": "graphml", "paths": [str(SAMPLE / "network.graphml")],
    })
    return assets.confirm(tmp_path, draft["id"])["id"]


def record(root, scenario, key="a"):
    settings, = resolve(root, ExperimentSpec(scenario={"platforms": 2, **scenario}))
    directory = root / "runs" / key
    directory.mkdir(parents=True)
    recorder = Recorder(None, key, directory, None, None)
    simulate(settings, recorder.on_start, lambda _: None, lambda *_: None)
    return frame_index.read_catalog(root, key)


def test_same_id_zero_missing_and_generated_values(tmp_path, network):
    orders = tmp_path / "orders.csv"
    orders.write_text(
        "id,platform,time,x,y,type,price,demand\n"
        "X,East,2021-07-01 09:00,103.84,1.292,0,0,3\n"
        "X,East,2021-07-01 09:00,103.84,1.292,0,0,3\n"
        "X,West,2021-07-01 09:01,103.8401,1.292,0,,\n"
    )
    draft = preview_daily(tmp_path, {
        "format": "auto", "paths": [str(orders)], "network": network, "seed": 17,
        "pickup_value": "0", "dropoff_value": "1", "pickup_fare": [12, 12],
        "capacity_units": [4, 4], "unmatched": "snap", "max_distance_m": 5,
    })
    data = assets.confirm(tmp_path, draft["id"])
    orders.unlink()
    meta, catalog = record(tmp_path, {
        "dataset": data["id"], "network": network, "window_start": "09:00", "window_end": "09:02",
    })
    first, second = [order_lineage(tmp_path, "a", pid) for pid in sorted(catalog)]
    assert [r["source"]["order_id"] for r in (first, second)] == ["X", "X"]
    assert [r["source"]["row"] for r in (first, second)] == [2, 4]
    assert first["raw"]["fare_amount"] == "0" and not first["generated"]
    assert second["raw"]["fare_amount"] == ""
    assert second["generated"] == ["fare_amount", "capacity_units"]
    assert second["derivation"]["labels"] == {"0": "pickup", "1": "dropoff"}
    assert second["match"]["distance_m"] > 5 and second["match"]["snapped"]
    assert second["import_seed"] == 17 and second["allocation"]["mode"] == "original"
    assert second["source"]["date"] == "2021-07-01" and second["mapping"]["arrival_time"] == "time"
    assert second["parcel"]["fare"] == 12 and second["parcel"]["capacity_units"] == 4
    del meta["order_sources"]
    frame_index.save_catalog(tmp_path / "runs" / "a", meta, catalog)
    assert not order_lineage(tmp_path, "a", first["parcel_id"])["available"]


def test_generated_and_fixed_window_sources(tmp_path, network):
    _, catalog = record(tmp_path, {"pickups_per_platform": 2})
    item = order_lineage(tmp_path, "a", next(iter(catalog)))
    assert item["source"]["row"] is None and item["derivation"]["pool"].startswith("test:P")
    assert item["allocation"]["run_seed"] == 11 and item["match"]["distance_m"] == 0
    assert item["match"]["crs"] is None and item["match"]["method"] == "generated_node"
    seed = _partition_seed_for_split(ExperimentConfig(master_seed=11), DatasetSplit.TEST)
    assert item["allocation"]["sample_seed"] == str(seed)
    draft = assets.preview_asset(tmp_path, "datasets", {
        "format": "csv", "paths": [str(SAMPLE / "orders.csv")], "network": network,
    })
    data = assets.confirm(tmp_path, draft["id"])
    record(tmp_path, {
        "dataset": data["id"], "network": network, "window_start": "09:00", "window_end": "09:02",
    }, "b")
    item = order_lineage(tmp_path, "b", "P1:101")
    assert item["source"]["row"] == 2 and item["raw"]["fare_amount"] == "14.50"


def test_anonymous_pickup_keeps_its_empty_source_id(tmp_path, network):
    paths = []
    for day, timestamp in ((8, 1494205200), (9, 1494291600)):
        path = tmp_path / f"order_201705{day:02d}"
        path.write_text(f",{timestamp},{timestamp + 60},103.840,1.292,103.844,1.288\n")
        paths.append(str(path))
    draft = assets.preview_asset(tmp_path, "datasets", {
        "format": "haikou", "paths": paths, "network": network, "crs": "EPSG:4326", "seed": 42,
    })
    data = assets.confirm(tmp_path, draft["id"])
    meta, catalog = record(tmp_path, {
        "dataset": data["id"], "network": network, "window_start": "09:00", "window_end": "09:01",
        "pickups_per_platform": "all", "dropoffs_per_platform": "all",
    })
    assert len(catalog) == 2
    for pid, ref in meta["order_sources"].items():
        assert ref["order_id"] == ""
        ref["order_id"] = pid.split(":", 1)[1]  # Existing recordings used the runtime ID.
    frame_index.save_catalog(tmp_path / "runs" / "a", meta, catalog)
    for pid in catalog:
        item = order_lineage(tmp_path, "a", pid)
        assert item["source"]["order_id"] == item["raw"]["order_id"] == ""
        assert pid.endswith(f"anon-{item['source']['file']}-1")

    import pyarrow.parquet as pq

    legacy = pq.read_table(data["path"]).drop(["source_order_id", "source_values"])
    pq.write_table(legacy, data["path"])
    for pid in catalog:
        assert order_lineage(tmp_path, "a", pid)["source"]["order_id"] is None
    new, _ = record(tmp_path, {
        "dataset": data["id"], "network": network, "window_start": "09:00", "window_end": "09:01",
        "pickups_per_platform": "all", "dropoffs_per_platform": "all",
    }, "old_partition")
    assert all(ref["order_id"] is None for ref in new["order_sources"].values())


def test_review_copy_compares_window_sample_and_actual_fleet(tmp_path, network):
    path = tmp_path / "trips.csv"
    path.write_text("id,time,x,y\n" + "".join(
        f"X,09:00:{i:02},103.{840 + i % 4},1.292\n" for i in range(24)
    ) + "X,09:00:00,103.840,1.292\nX,09:01:00,103.840,1.292\n")
    draft = preview_daily(tmp_path, {
        "paths": [str(path)], "network": network, "max_distance_m": 150,
        "pickup_probability": 1, "seed": 19,
    })
    data = assets.confirm(tmp_path, draft["id"])
    defaults = suggested_window(data, "undated")
    assert defaults["window_start"] == "09:00" and 0 < defaults["max_distance_m"] < 110
    request = {"day": "undated", "window_start": "09:00", "window_end": "09:01", "pickups_per_platform": 4}
    change = AdaptationChange(factor="max_distance_m", value=50, **request)
    comparison = compare_adaptation(tmp_path, data["id"], change)
    assert comparison["candidates"] == 25
    assert comparison["before"]["retained"] == 24 and comparison["after"]["retained"] == 12
    assert comparison["retained"]["before_only"] == 12
    assert comparison["retained"]["common"] == 12 and comparison["retained"]["after_only"] == 0
    assert comparison["sampled"]["common"] + comparison["sampled"]["before_only"] == 8
    assert comparison["sampled"]["before_only"] == comparison["sampled"]["after_only"] > 0
    assert len(comparison["before"]["fleet"]) == 10
    assert comparison["fleet_changed"] == (comparison["before"]["fleet"] != comparison["after"]["fleet"])
    copy = assets.confirm(tmp_path, comparison["id"])
    assert copy["version"] == data["version"] + 1
    assert copy["seed"] == data["seed"] == 19 and copy["network"] == network
    assert copy["options"]["adaptation_change"]["dataset"] == data["id"]
    for spec in comparison["experiments"]:
        greedy, mra = resolve(tmp_path, ExperimentSpec(**spec))
        assert greedy["seed"] == mra["seed"] == 11
        assert greedy["sample_counts"] == mra["sample_counts"]
        assert greedy["cross_mechanism"] == "pool-random" and mra["cross_mechanism"] == "pool-random-fixed"
    second = AdaptationChange(factor="pickup_probability", value=0.5, **request)
    result = compare_adaptation(tmp_path, data["id"], second)
    assert result["retained"]["common"] == 24 and result["retained"]["attributes"]["parcel_type"] > 0
    assert data["max_distance_m"] == 150 == assets.confirm(tmp_path, result["id"])["max_distance_m"]
    path.write_text("id,time,x,y\nX,09:00,103.840,1.292\n")
    with pytest.raises(ValueError, match="missing or changed"):
        compare_adaptation(tmp_path, data["id"], change)
