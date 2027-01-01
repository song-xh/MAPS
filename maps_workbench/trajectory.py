"""Align actual pool actions and settlement evidence on the physical decision clock."""

from collections import Counter, defaultdict
from pathlib import Path
from time import perf_counter

from fastapi import APIRouter
from pydantic import TypeAdapter

from . import decision_evidence, study
from .frame_index import CHUNK_FRAMES, RunIndex, read_run, vehicles
from .storage import home

router = APIRouter(prefix="/api")
ACTIONS = {"LOCAL", "RELEASE", "WAIT"}


def _different(values):
    observed = [v for v in values if v is not None]
    if len(observed) < 2:
        return None
    return any(value != observed[0] for value in observed[1:])


def _in_scope(record, second):
    end = record.meta.get("analysis_end_s")
    return second < end if end is not None else None


def _absence(method, record, second):
    status = method["status"]
    if second in record.batches:
        return "available"
    if (record.last is not None and second <= record.last) or (record.missing and not record.batches):
        return "missing"
    if status == "running":
        return "unpublished"
    return "ended" if status == "succeeded" else status


def _method(run, record, experiment, baselines):
    group = study.group_id(run, experiment)
    method = study.method_id(run)
    condition = run["settings"].get("variant_id")
    coverage = "none"
    if record.batches:
        complete = run["status"] == "succeeded" and record.meta and not record.missing
        coverage = "full" if complete else "partial"
    return {
        **{k: run[k] for k in ("algorithm", "id", "status", "message", "frames", "progress")},
        "variant_id": condition, "variant_name": run["settings"].get("variant_name"),
        "factor": run["settings"].get("factor"), "after": run["settings"].get("after"),
        "analysis_end_s": record.meta.get("analysis_end_s"), "coverage": coverage,
        "group": group, "mechanism": study.group_key(run)[2], "future_orders": study.future_orders(run),
        "baseline": "baseline" if condition else baselines.setdefault(group, method),
        "history": [{k: r[k] for k in ("id", "status", "message", "frames")}
                    for r in experiment["runs"] if study.method_id(r) == method and r["seed"] == run["seed"]],
    }


def _missing(method):
    return {"id": None, "algorithm": method, "frames": 0, "progress": 0, "status": "missing",
            "message": "No visible attempt for this seed.", "coverage": "none",
            "analysis_end_s": None, "mechanism": None, "group": None, "baseline": None, "history": []}


def _location(record, pid, second):
    batch = record.batches[second]
    return {
        **batch["items"][pid], "batch": batch["batch"], "block": (batch["batch"] - 1) // CHUNK_FRAMES,
        "decision_time_s": second, "time_s": batch["time_s"], "in_scope": _in_scope(record, second),
    }


def _statistics(start, stats, scan):
    counts = {k: stats[k] for k in ("blocks_read", "partitions_decoded", "index_read_bytes", "index_bytes", "built_blocks",
                                    "write_bytes", "tail_frames", "build_ms", "directory_checks", "decoded_parts")}
    return {
        **counts, "blocks": [{"run_id": k[0], "block": k[1], "source": k[2]} for k in stats if isinstance(k, tuple)],
        "source": "scan" if scan else "index", "query_ms": (perf_counter() - start) * 1000,
        "replay_bytes": stats["bytes_read"], "bytes_read": stats["bytes_read"] + stats["index_read_bytes"],
    }


class Trajectory:
    def __init__(self, root, selected, scan, experiment=None, *, at=None, trace=True, parcel=None,
                 pair=None, differences=False, initial_only=False):
        self.start = perf_counter()
        self.stats = Counter()
        self.scan = scan
        self.seed = selected[0]["seed"]
        self.methods = []
        self.records = []
        self.catalog = {}
        self.conflicts = set()
        self.compare = _comparison_ids(selected, pair)
        self.details = {}
        self.provisional = any(r["status"] in ("queued", "running") for r in selected)
        records = [read_run(root, r, self.stats, scan, at=at, trace=trace, parcel=parcel, initial_only=initial_only) for r in selected]
        self.diagnostics = study.input_differences(root, selected, records)
        by_method = {study.method_id(run): (run, record) for run, record in zip(selected, records)}
        design = experiment or {"runs": selected}
        variants = design.get("spec", {}).get("variants", [])
        labels = {"baseline": "Baseline", **{v["id"]: v["name"] for v in variants}}
        identity = ["origin", "arrival_s", "parcel_type", "road_node_id", "fare", "capacity_units"]
        if not any(r["settings"].get("factor") == "deadline_s" for r in selected):
            identity.append("deadline_s")
        baselines = design.get("view", {}).get("profit", {}).get("baselines", {}).copy()
        sources, identities = {}, {}
        for name in study.method_order(design, by_method):
            if name not in by_method:
                missing = _missing(name)
                if variants:
                    missing.update(variant_id=name, variant_name=labels[name], algorithm=design["spec"]["algorithms"][0])
                self.methods.append(missing)
                self.records.append(RunIndex())
                continue
            run, record = by_method[name]
            self.methods.append(_method(run, record, design, baselines))
            self.records.append(record)
            if differences and run["id"] in self.compare:
                indices = None
                if parcel:
                    indices = sorted({(record.batches[t]["batch"] - 1) // CHUNK_FRAMES
                                      for t in record.parcels.get(parcel, ())})
                blocks = decision_evidence.blocks(root, run, self.stats, scan, indices=indices)
                self.details[run["id"]] = {
                    row["decision_time_s"]: ({parcel: row["items"].get(parcel, {})} if parcel else row["items"])
                    for _, rows in blocks for row in rows
                }
            if record.missing:
                self.diagnostics.append(f"{name}: replay blocks unavailable {record.missing}")
            if record.batches and not record.meta:
                self.diagnostics.append(f"{name}: recorded catalog unavailable")
            for pid, entry in record.catalog.items():
                self.catalog.setdefault(pid, entry)
                if run["id"] not in self.compare:
                    continue
                previous = identities.setdefault(pid, entry)
                self.catalog[pid] = previous
                if any(previous.get(k) != entry.get(k) for k in identity):
                    self.conflicts.add(pid)
                ref = record.meta.get("order_sources", {}).get(pid)
                if ref:
                    source = tuple(ref.get(k) for k in ("file", "table", "date", "row"))
                    if sources.setdefault(pid, source) != source:
                        self.conflicts.add(pid)
        if self.conflicts:
            self.diagnostics.append("Conflicting parcel identities are excluded from pool comparisons.")

    def result(self, **data):
        return {"seed": self.seed, "methods": self.methods, "diagnostics": self.diagnostics,
                "provisional": self.provisional, "stats": _statistics(self.start, self.stats, self.scan), **data}

    def _summary(self, second):
        """Count each decision opportunity once, independently of the number of methods."""
        pending, acted = set(), set()
        observed = defaultdict(list)
        cells = []
        for method, record in zip(self.methods, self.records):
            state = _absence(method, record, second)
            if state != "available":
                ledger = record.ledger_only.get(second, {})
                cells.append({"batch": None, "state": state, "actions": None, "profit": ledger.get("profit"),
                              "delta": None, "delta_by_platform": None, "time_s": ledger.get("time_s"),
                              "in_scope": _in_scope(record, second) if ledger else None})
                continue
            row = record.batches[second]
            count = 0
            for pid, item in row["items"].items():
                if item["pending"]:
                    pending.add(pid)
                if item["action"] in ACTIONS:
                    count += 1
                    acted.add(pid)
                    if method["id"] in self.compare and pid in record.catalog and pid not in self.conflicts:
                        observed[pid].append(item["action"])
            cells.append({k: row[k] for k in ("batch", "time_s", "profit", "delta", "delta_by_platform")}
                         | {"actions": count, "state": state, "in_scope": _in_scope(record, second)})
        divergences = sorted((pid for pid, values in observed.items() if len(set(values)) > 1),
                             key=self._order)
        summary = {"decision_time_s": second, "actions": len(acted), "pending": len(pending),
                   "comparable": sum(len(values) >= 2 for values in observed.values()),
                   "divergences": divergences, "complete": all(c["batch"] is not None for c in cells),
                   "cells": cells}
        if self.details:
            differences = {key: [] for key in decision_evidence.DIMENSIONS}
            selected = [(record, self.details[m["id"]][second]) for m, record in zip(self.methods, self.records)
                        if second in self.details.get(m["id"], {})]
            pids = {pid for _, items in selected for pid in items}
            for pid in sorted(pids - self.conflicts, key=self._order):
                observations = [items.get(pid, {"outcome": []}) for record, items in selected if pid in record.catalog]
                for key in decision_evidence.DIMENSIONS:
                    if decision_evidence.changed(key, (item.get(key) for item in observations)):
                        differences[key].append(pid)
            summary["differences"] = differences
        return summary

    def _order(self, pid):
        parcel = self.catalog.get(pid, {})
        return parcel.get("origin", ""), parcel.get("arrival_s", 0), parcel.get("label", ""), pid

    def navigation(self):
        seconds = sorted({s for r in self.records for s in r.batches.keys() | r.ledger_only.keys()})
        timeline = [self._summary(second) for second in seconds]
        first = next(({"decision_time_s": b["decision_time_s"], "parcel_id": b["divergences"][0]}
                      for b in timeline if b["divergences"]), None)
        reason = None
        if not first:
            if sum(bool(record.batches) for record in self.records) < 2:
                reason = "Pool comparison needs published frames from at least two methods."
            elif not any(b["comparable"] for b in timeline):
                reason = "No parcel has recorded pool actions from two methods at the same decision time."
            else:
                reason = "No pool divergence in the comparable actions published so far."
        return self.result(timeline=timeline, first=first, reason=reason)

    def _cell(self, record, method, second, pid, evidence, trace):
        frame = record.frame
        row = record.batches.get(second)
        item = row["items"].get(pid, {}) if row else {}
        before = frame["before"]["parcels"].get(pid) if frame else None
        after = frame["after"]["parcels"].get(pid) if frame else None
        state = (before or {}).get("status", "missing") if frame else _absence(method, record, second)
        cell = {
            "state": state, "batch": row["batch"] if row else None, "before": before, "after": after,
            "action": item.get("action"), "events": item.get("events", []),
            "assignment_id": item.get("assignment_id"), "pending": item.get("pending", False),
            "in_scope": _in_scope(record, second) if row else None,
            "dimensions": decision_evidence.dimensions(frame, pid, [
                frame["events"][i] for i in item.get("offsets", [])
            ]) if frame and before else {},
        }
        if evidence:
            cell.update(
                details=frame.get("details", {}).get(pid, {}) if frame else {},
                thresholds=frame.get("thresholds", {}) if frame else {},
                vehicles=vehicles(frame) if frame else {},
                events=[frame["events"][i] for i in item.get("offsets", [])],
                trace=[_location(record, pid, t) for t in record.parcels.get(pid, ())] if trace else [],
                time_s=row["time_s"] if row else None,
            )
            if method["id"] in self.details:
                for location in cell["trace"]:
                    items = self.details[method["id"]].get(location["decision_time_s"], {})
                    location["dimensions"] = items.get(pid)
        return cell

    def batch(self, second, parcel=None, trace=False):
        summary = self._summary(second)
        divergent = set(summary["divergences"])
        fleet = _different(vehicles(r.frame) for r, m in zip(self.records, self.methods)
                           if r.frame and m["id"] in self.compare)
        pids = {pid for r in self.records if second in r.batches for pid in r.batches[second]["items"]}
        if parcel is not None:
            if parcel not in self.catalog and parcel not in pids:
                raise ValueError("Parcel unavailable in this seed's recorded catalog.")
            pids = {parcel}
        rows = []
        for pid in sorted(pids, key=lambda p: (p not in divergent, self._order(p))):
            cells = [self._cell(r, m, second, pid, parcel is not None, trace)
                     for r, m in zip(self.records, self.methods)]
            compared = [cell for cell, m, record in zip(cells, self.methods, self.records)
                        if m["id"] in self.compare and pid in record.catalog]
            differences = [] if pid in self.conflicts else [
                key for key in decision_evidence.DIMENSIONS
                if decision_evidence.changed(key, (c["dimensions"].get(key) for c in compared))
            ]
            rows.append({
                "parcel_id": pid, "parcel": self.catalog.get(pid), "cells": cells,
                "divergent": pid in divergent, "pending": any(c["pending"] for c in cells),
                "state_diff": _different(c["before"] for c in compared), "differences": differences,
                "identity_conflict": pid in self.conflicts,
            })
        return self.result(decision_time_s=second, vehicle_diff=fleet, summary=summary,
                           **(rows[0] if parcel is not None else {"rows": rows}))


def navigator(root: Path, selected_runs: list[dict], scan=False):
    return Trajectory(root, selected_runs, scan).navigation()


def pool_evidence(root, experiment, selected, second, pid):
    """Project a single replay row for an offline report, including methods without an action."""
    trajectory = Trajectory(root, selected, False, experiment, at=second, trace=False)
    row = trajectory.batch(second, pid)
    decisions = []
    for method, cell in zip(row["methods"], row["cells"]):
        proof = cell["details"].get("evidence", [])
        rule = next((fact for fact in proof if fact.get("stage") == "parcel"), {})
        decisions.append({
            "method": method["variant_name"] if method.get("variant_name") else method["algorithm"],
            "batch": cell["batch"], "action": cell["action"],
            "before": cell["state"], "after": (cell["after"] or {}).get("status"),
            "reason": rule.get("reason"), "mechanism": method["mechanism"],
            "decision_time_s": second, "divergent": row["divergent"], "evidence": proof,
            "parcel_id": pid, "run_id": method["id"], "assignment_id": cell["assignment_id"],
        })
    return decisions


def _comparison_ids(selected, pair):
    ids = {r["id"] for r in selected}
    if not pair:
        return ids
    choices = pair.split(",")
    if len(choices) != 2 or len(set(choices)) != 2 or not set(choices) <= ids:
        raise ValueError("Choose two selected runs from the same seed.")
    return set(choices)


def _selection(key, seed, pins, view):
    root = home()
    experiment = study.experiment_for(root, key, view)
    current = next(r for r in experiment["runs"] if r["id"] == key)
    seed = current["seed"] if seed is None else seed
    pinned = TypeAdapter(dict[str, str]).validate_json(pins) if pins else {}
    if seed == current["seed"]:
        pinned.setdefault(study.method_id(current), key)
    selected = study.select_runs(experiment, seed, pinned)
    if not selected:
        raise ValueError("No visible runs for this seed.")
    return root, experiment, selected


def _query(key, seed, pins, view, scan, **options):
    root, experiment, selected = _selection(key, seed, pins, view)
    return Trajectory(root, selected, scan, experiment, **options)


@router.get("/runs/{key}/trajectory")
def trajectory(key: str, seed: int | None = None, pins: str | None = None,
               view: str | None = None, scan: bool = False, pair: str | None = None, differences: bool = False):
    return _query(key, seed, pins, view, scan, pair=pair, differences=differences).navigation()


@router.get("/runs/{key}/trajectory/courier")
def courier(key: str, vehicle_id: str, seed: int | None = None, pins: str | None = None,
            view: str | None = None, scan: bool = False, pair: str | None = None):
    root, _, selected = _selection(key, seed, pins, view)
    ids = _comparison_ids(selected, pair)
    stats, start = Counter(), perf_counter()
    tracks, methods = [], []
    for run in selected:
        if run["id"] not in ids:
            continue
        missing = []
        blocks = decision_evidence.blocks(root, run, stats, scan, missing)
        rows = (row for _, block in blocks for row in block)
        points = list(decision_evidence.courier_points(rows, vehicle_id))
        tracks.append({"run_id": run["id"], "vehicle_id": vehicle_id, "points": points, "missing_blocks": missing})
        methods.append({"id": run["id"], "algorithm": run["algorithm"], "status": run["status"],
                        "variant_name": run["settings"].get("variant_name"), "future_orders": study.future_orders(run)})
    return {"methods": methods, "tracks": tracks, "stats": _statistics(start, stats, scan)}


@router.get("/runs/{key}/trajectory/compare")
def compare(key: str, seed: int | None = None, pins: str | None = None, view: str | None = None,
            parcel: str | None = None, start_s: int | None = None, end_s: int | None = None,
            platform: str = "", kind: str | None = None, courier: str | None = None,
            baseline: str | None = None, branch: str | None = None, pair: str | None = None,
            baselines: str | None = None):
    from .query_evidence import KINDS, EXTENDED, compare_queries

    root, experiment, selected = _selection(key, seed, pins, view)
    if pair:
        ids = _comparison_ids(selected, pair)
        selected = [r for r in selected if r["id"] in ids]
    if branch:
        selected = [r for r in selected if r["id"] == key]
        if not selected:
            raise ValueError("Choose the recorded run associated with this branch.")
    if branch and kind != "window":
        raise ValueError("A branch must be selected explicitly for the window query.")
    if kind in ("parcel", "assignment", "chain") and not parcel:
        raise ValueError("Select a parcel to compare its evidence.")
    return compare_queries(root, experiment, selected, parcel=parcel, start_s=start_s, end_s=end_s,
                           platform=platform, courier=courier, baseline=baseline, branch=branch, reference=key,
                           baselines=TypeAdapter(dict[str, str]).validate_json(baselines) if baselines else None,
                           kinds=EXTENDED if kind == "all" else (kind,) if kind else KINDS)


@router.get("/runs/{key}/trajectory/batch")
def batch(key: str, decision_time_s: int, seed: int | None = None, pins: str | None = None,
          view: str | None = None, scan: bool = False, pair: str | None = None):
    return _query(key, seed, pins, view, scan, at=decision_time_s, trace=False, pair=pair).batch(decision_time_s)


@router.get("/runs/{key}/trajectory/evidence")
def evidence(key: str, decision_time_s: int, parcel: str, seed: int | None = None,
             pins: str | None = None, view: str | None = None, scan: bool = False, trace: bool = True,
             pair: str | None = None, differences: bool = False):
    comparison = _query(key, seed, pins, view, scan, at=decision_time_s, trace=trace, parcel=parcel,
                        pair=pair, differences=differences)
    return comparison.batch(decision_time_s, parcel, trace)


@router.get("/runs/{key}/trajectory/assignment")
def assignment(key: str, assignment_id: str, view: str | None = None, scan: bool = False):
    """Keep the assignment namespace local to this attempt."""
    root = home()
    experiment = study.experiment_for(root, key, view)
    run = next(r for r in experiment["runs"] if r["id"] == key)
    start, stats = perf_counter(), Counter()
    record = read_run(root, run, stats, scan, assignment=assignment_id)
    locations = [{"parcel_id": pid, **_location(record, pid, t)}
                 for t, pid in record.assignments.get(assignment_id, ())]
    return {"run_id": key, "assignment_id": assignment_id, "locations": locations,
            "missing_blocks": record.missing, "stats": _statistics(start, stats, scan)}
