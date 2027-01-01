"""Replay the four H11 snapshots, reconcile their ledgers and save two history pairs and one courier branch."""

import argparse
import json
import sys
from collections import defaultdict
from math import fsum, isclose
from pathlib import Path
from time import monotonic, sleep
from urllib.parse import urlencode
from urllib.request import Request, urlopen


def request(path, body=None):
    payload = json.dumps(body).encode() if body is not None else None
    with urlopen(Request(path, payload, {"Content-Type": "application/json"}), timeout=120) as response:
        return ([json.loads(line) for line in response] if path.endswith(".jsonl") else json.load(response))


def wait(path):
    deadline = monotonic() + 300
    while monotonic() < deadline:
        result = request(path)
        if result["status"] == "succeeded":
            return result
        assert result["status"] in {"queued", "running"}, result.get("error")
        sleep(0.5)
    raise TimeoutError(path)


def equal(actual, expected, key):
    assert isclose(actual, expected, rel_tol=0, abs_tol=1e-8), (key, actual, expected)


def verify_run(url, run):
    from maps_workbench.engine import simulate

    key = run["id"]
    path = url + key + "/artifacts/"
    snapshot = request(path + "snapshot.json")
    events = request(path + "events.jsonl")
    assert snapshot["settings"] == run["settings"]
    assert run["frames"] == 96 and run["seed"] == 11
    recorded = defaultdict(list)
    ledger, credits, parcels = {}, defaultdict(list), defaultdict(list)
    for e in events:
        kind = e["type"]
        batch = e["frame"]
        if kind != "batch_timing":
            recorded[batch].append(e)
        if kind == "ledger_delta":
            amount = fsum(e[k] for k in (
                "local_utility_amount", "origin_cross_utility_amount", "serving_cross_utility_amount",
                "dropoff_operational_utility_amount",
            ))
            identity = batch, e["platform_id"]
            equal(amount, e["delta_profit"], identity)
            assert identity not in ledger
            ledger[identity] = amount
        elif kind == "item_economic_attribution":
            value = e["raw_item_economic_reward_amount"]
            credits[batch, e["origin_platform_id"]].append(value)
            parcels[e["parcel_id"]].append(value)
        elif kind == "assignment" and e["cross_serving_utility_amount"] is not None:
            credits[batch, e["serving_platform_id"]].append(e["cross_serving_utility_amount"])
        elif kind == "dynamics" and e["event_type"] == "dropoff_delivered":
            credits[batch, e["platform_id"]].append(e["dropoff_operational_utility_amount"])
    assert len(ledger) == 192
    for identity, amount in ledger.items():
        equal(fsum(credits[identity]), amount, identity)
    for platform, total in run["summary"]["profit_by_platform"].items():
        equal(fsum(v for (_, p), v in ledger.items() if p == platform), total, (key, platform))
    op = fsum(ledger.values())
    equal(op, run["summary"]["operating_profit"], key)

    names = {}

    def catalog(_meta, items, _geography):
        names.update({item["label"]: pid for pid, item in items.items()})

    def compare(frame):
        batch = frame["batch"]
        replay = [e for e in frame["events"] if e["type"] != "batch_timing"]
        assert json.loads(json.dumps(replay)) == recorded[batch], (key, batch)

    check = simulate(snapshot["settings"], catalog, compare, lambda *_: None)
    equal(check["operating_profit"], op, "Reproduction")
    assert check["batches"] == run["frames"]
    windows = {
        f"B11-{last}": fsum(ledger[b, "P1"] for b in range(11, last + 1)) for last in (41, 57)
    }
    result = {
        "run_id": key, "revision": snapshot["environment"].get("code_revision"),
        "dirty": snapshot["environment"].get("dirty"), "seed": run["seed"],
        "future_orders": run["settings"]["future_orders"], "mechanism": run["settings"]["cross_mechanism"],
        "operating_profit": op, "reproduced_op": check["operating_profit"],
        "verified_batches": check["batches"], "ledger_entries": len(ledger), "p1_windows": windows,
        "p1_origin_credit": {label: fsum(parcels[names[label]]) for label in ("P1 · #07", "P1 · #10")},
    }
    print(run["algorithm"], op, windows, file=sys.stderr, flush=True)
    return result, names, ledger


def pair(url, ids, batch, pid):
    pins = urlencode({"pins": json.dumps(ids)})
    body = {"mode": "batch", "batch": batch, "platform": "P1", "parcel_id": pid}
    refs = []
    for name in ("greedy", "mra"):
        probe = request(url + ids[name] + "/probes?" + pins, body)
        assert probe["verification"]["matched"] and probe["verification"]["prefix_frames"] == batch - 1
        refs.append({"run_id": ids[name], "probe_id": probe["id"]})
    path = url + ids["greedy"] + "/probes/" + refs[0]["probe_id"] + "/histories?"
    data = request(path + urlencode({"parcel": pid, "peer": refs[1]["probe_id"]}))["pair"]
    rows = data["rows"][:2]
    assert [r["method"]["run_id"] for r in rows] == [ids["greedy"], ids["mra"]]
    assert [r["first"] for r in rows] == ["LOCAL", "LOCAL"]
    assert [r["second"] for r in rows] == ["RELEASE", "RELEASE"]
    return {
        "batch": batch, "parcel_id": pid, "references": refs, "same_inputs": data["same_inputs"],
        "scope": data["scope"], "allow_future": data["second"]["allow_future"], "history_rows": {
            history: {r["method"]["algorithm"]: {"action": r[side], "batch_op": r[side + "_op"]} for r in rows}
            for history, side in (("greedy", "first"), ("mra", "second"))
        },
    }


def branch(url, ids, names, ledger):
    path = url + ids["greedy"] + "/probes/branches"
    boundary = {"batch": 15, "platform": "P1"}
    choices = request(path + "/couriers", boundary)
    pid = names["P1 · #02"]
    order = next(c for c in choices if c["parcel_id"] == pid)
    replacement = "P1-Courier0001"
    assert order["original"] == "P1-Courier0002"
    assert any(v["vehicle_id"] == replacement and not v["reason"] for v in order["vehicles"]), order
    job = request(path, dict(boundary, end_batch=41, mode="courier", parcel_id=pid, replacement=replacement))
    data = wait(path + "/" + job["id"])
    assert data["verification"] == {"matched": True, "prefix_frames": 14, "control_frames": 27}
    assert data["summary"]["first_difference"] == 15
    timeline = data["timeline"]
    assert [row["batch"] for row in timeline] == list(range(15, 42))
    for row in timeline:
        for p, value in row["reference"]["by_platform"].items():
            equal(value, ledger[row["batch"], p], (row["batch"], p))
    for side in ("reference", "branch"):
        equal(fsum(row[side]["delta"] for row in timeline), data["summary"][side]["delta"], side)
        assert timeline[-1][side]["decisions"][names["P1 · #07"]] == "LOCAL"
    equal(fsum(data["summary"]["by_platform"].values()), data["summary"]["gap"], "Branch OP")
    return {
        "id": job["id"], "run_id": ids["greedy"], "batch": 15, "end_batch": 41, "order": order,
        "replacement": replacement, "verification": data["verification"], "summary": data["summary"],
        "b41": {side: {
            "p1_07": timeline[-1][side]["decisions"].get(names["P1 · #07"]),
            "courier_1_before": timeline[-2][side]["fleet"][replacement],
        } for side in ("reference", "branch")},
    }


def verify(url, experiment_id):
    api = url.rstrip("/") + "/api/"
    runs = api + "runs/"
    experiment = request(api + "experiments/" + experiment_id)
    ids = {r["algorithm"]: r["id"] for r in experiment["runs"] if not r["repeat_of"]}
    assert set(ids) == {"greedy", "mra", "impgta", "rl-capa"}
    results = {}
    for method, key in ids.items():
        results[method], catalog, postings = verify_run(runs, wait(runs + key))
        if method == "greedy":
            names, ledger = catalog, postings
    greedy, mra = results["greedy"], results["mra"]
    gaps = {w: value - greedy["p1_windows"][w] for w, value in mra["p1_windows"].items()}
    gaps["full_system"] = mra["operating_profit"] - greedy["operating_profit"]
    for label in ("P1 · #07", "P1 · #10"):
        gaps[label] = mra["p1_origin_credit"][label] - greedy["p1_origin_credit"][label]
    assert round(gaps["P1 · #07"], 4) == -8.6359 and round(gaps["P1 · #10"], 4) == -9.9978, gaps
    gaps["B11-41_other"] = gaps["B11-41"] - gaps["P1 · #07"]
    assert round(gaps["full_system"], 4) == -23.4063, gaps
    for key, expected in (("B11-41", [68.8463, 58.9370]), ("B11-57", [95.1668, 85.2576])):
        assert [round(r["p1_windows"][key], 4) for r in (greedy, mra)] == expected
        assert round(gaps[key], 4) == -9.9093
    original_runs = request(api + "experiments/" + experiment_id)["runs"]
    pairs = [pair(runs, ids, batch, names[label]) for batch, label in ((41, "P1 · #07"), (59, "P1 · #10"))]
    changed = branch(runs, ids, names, ledger)
    assert request(api + "experiments/" + experiment_id)["runs"] == original_runs
    return {"experiment_id": experiment_id, "runs": results, "mra_minus_greedy": gaps, "pairs": pairs, "branch": changed}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("experiment_id")
    parser.add_argument("--url", default="http://127.0.0.1:8060/")
    parser.add_argument("--output", type=Path, default=Path("output/investigation/haikou-checks.json"))
    args = parser.parse_args()
    result = verify(args.url, args.experiment_id)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
    print(args.output)
