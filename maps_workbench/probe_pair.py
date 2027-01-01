"""Match two independently verified histories for one waiting pickup."""

import json

from . import runs
from .storage import database


def probe_path(root, db, run_id, probe_id):
    row = db.execute(
        """SELECT p.run_id FROM probes p JOIN visible_runs r ON r.id=p.run_id
        WHERE p.id=? AND p.run_id=?""", (probe_id, run_id),
    ).fetchone()
    if row:
        path = root / "probes" / run_id / f"{probe_id}.json"
        if path.is_file():
            return path
    return None


def load_probe(root, run_id, probe_id):
    with database(root) as db:
        path = probe_path(root, db, run_id, probe_id)
    if not path:
        raise FileNotFoundError(f"Probe {probe_id} for run {run_id} is unavailable.")
    return json.loads(path.read_text(encoding="utf-8"))


def _key(method):
    return method.get("variant_id") or method["algorithm"]


def _mechanism(probe):
    value = probe["mechanism"]
    return "pool-random-fixed" if value == "pool-random" else value


def _same(a, b, fields):
    return all(a.get(field) == b.get(field) for field in fields)


def _comparable(a, b, parcel, settings):
    if _key(a) == _key(b) or _mechanism(a) != _mechanism(b):
        return False
    if not _same(a, b, (
        "experiment_id", "seed", "batch", "platform", "profile", "allow_future", "decision_time_s",
        "platform_policies",
    )):
        return False
    for probe in (a, b):
        checks = probe["verification"]
        if probe["mode"] != "batch" or not checks["matched"] or checks["prefix_frames"] != probe["batch"] - 1:
            return False
    if not _same(a["source"], b["source"], (
        "dataset", "dataset_version", "network", "network_version", "split", "partition_seed",
        "sources", "window_start", "window_end", "step_size_s", "sharing_rate",
    )):
        return False
    if not _same(settings[a["run_id"]], settings[b["run_id"]], (
        "primary_platform", "allocation", "weights", "pickups_per_platform", "dropoffs_per_platform",
        "vehicles_per_platform", "vehicle_capacity", "speed_kmh", "deadline_s", "service_radius_km", "reposition",
    )):
        return False
    left, right = (next((p for p in probe["observation"]["waiting"] if p["parcel_id"] == parcel), None)
                   for probe in (a, b))
    return left and right and _same(left, right, ("node", "fare", "arrival_s", "deadline_s", "capacity_units"))


def _action(item, parcel):
    return next((p["action"] for p in item["actions"] if p["parcel_id"] == parcel), None)


def compare(a, b, parcel, settings):
    """Use the same method attempts, clock, recorded actions and input permissions in both columns."""
    if not _comparable(a, b, parcel, settings):
        return None
    others = {item["run_id"]: item for item in b["results"] if item["run_id"]}
    rows = {}
    for m in a["results"]:
        key = m["run_id"]
        n = others.get(key)
        if not n or _key(m) != _key(n) or not m["supported"] or not n["supported"]:
            continue
        if not _same(m, n, ("algorithm", "version", "parameters", "model", "model_version")):
            continue
        if not m["outcome"] or not n["outcome"] or m["outcome"]["end_s"] != n["outcome"]["end_s"]:
            continue
        if m["future_orders"] != n["future_orders"] or (m["future_orders"] and not a["allow_future"]):
            continue
        if any(not x["recorded"] or x["recorded"]["decision_time_s"] != a["decision_time_s"] for x in (m, n)):
            continue
        recorded = m["recorded"]["actions"].get(parcel)
        first = _action(m, parcel)
        second = _action(n, parcel)
        if not first or not second or not recorded or recorded != n["recorded"]["actions"].get(parcel):
            continue
        rows[key] = {
            "method": {field: m.get(field) for field in (
                "run_id", "algorithm", "variant_id", "variant_name", "future_orders",
            )},
            "recorded": recorded, "own_mechanism": m["recorded"]["mechanism"],
            "first": first, "second": second,
            "first_op": m["outcome"]["delta"], "second_op": n["outcome"]["delta"],
        }
    if a["run_id"] not in rows or b["run_id"] not in rows:
        return None
    left, right = rows.pop(a["run_id"]), rows.pop(b["run_id"])
    return {
        "first": a, "second": b, "rows": [left, right, *rows.values()], "parcel_id": parcel,
        "agree": left["first"] == right["first"] and left["second"] == right["second"],
        "same_inputs": a["observation"] == b["observation"],
        "scope": "pool_policy" if a["platform_policies"] else "policy_and_local_matcher",
    }


def load_pair(root, references, parcel_id):
    first, second = (load_probe(root, **ref) for ref in references)
    settings = {ref["run_id"]: runs.get_run(root, ref["run_id"])["settings"] for ref in references}
    pair = compare(first, second, parcel_id, settings)
    if not pair:
        raise ValueError("These probes do not share a verified comparison for this parcel.")
    return pair
