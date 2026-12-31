"""Compare the same published evidence through a sequential scan and an indexed read."""

from collections import Counter, defaultdict
from math import fsum, isclose
from time import perf_counter

from . import frame_index as index
from . import replay
from .analysis_facts import COMPONENTS
from .profit_facts import ledger
from .trajectory import Trajectory, _statistics

KINDS = ("first", "parcel", "assignment", "window")


def _first(root, experiment, selected, scan):
    comparison = Trajectory(root, selected, scan, experiment)
    data = comparison.navigation()
    # Equal action counts alone could hide swapped decisions.
    for moment in data["timeline"]:
        second = moment["decision_time_s"]
        for cell, record in zip(moment["cells"], comparison.records):
            row = record.batches.get(second, {})
            cell["decisions"] = {pid: item["action"] for pid, item in row.get("items", {}).items()
                                 if item["action"] is not None}
    answer = {k: data[k] for k in ("first", "reason", "timeline")}
    return answer, data["diagnostics"], _statistics(comparison.start, comparison.stats, scan)


def _frames(root, run, pid, stats, scan, settlement, missing):
    if scan:
        blocks = range(index.block_count(run))
    else:
        blocks = sorted(index.locate(root, run, stats, missing, parcel=pid, settlement=settlement))
    for i in blocks:
        source = replay.chunk_path(root, run["id"], i)
        if source is None or not source.is_file():
            if i not in missing:
                missing.append(i)
            continue
        frames = index._raw(root, run, i, stats)
        if len(frames) < index.CHUNK_FRAMES and run["status"] == "running":
            stats["tail_frames"] += len(frames)
        yield from frames


def _settlement_checks(rows, notes):
    sales = {r["assignment_id"]: r for r in rows if "origin_profit" in r}
    for row in rows:
        for name, component in (("origin_receipt", "origin_profit"), ("serving_receipt", "serving_profit")):
            receipt = row.get(name)
            if not receipt:
                continue
            sale = sales.get(receipt.get("assignment_id", row["assignment_id"]))
            if not sale:
                sale = sales.get(None)  # Archived sale identified by this parcel.
            if not sale or receipt.get("assignment_frame", sale["batch"]) != sale["batch"]:
                notes.append(f'Batch {row["batch"]} · {name} has no matching commitment.')
                continue
            for field, key in (("payment", "payment"), ("utility", component)):
                amount = sale.get(key)
                if amount is not None and (receipt.get(field) is None or not isclose(
                        amount, receipt[field], abs_tol=1e-9)):
                    notes.append(f'Batch {row["batch"]} · {name} differs from the committed {field}.')


def _parcel(root, run, pid, stats, scan, settlement, missing):
    """Preserve physical event times, including collection after the earnings cutoff."""
    rows = []
    for frame in _frames(root, run, pid, stats, scan, settlement, missing):
        details = frame.get("details", {}).get(pid, {})
        events = [e for e in frame.get("events", ()) if e.get("parcel_id") == pid]
        row = {"batch": frame["batch"], "decision_time_s": frame["decision_time_s"]}
        if settlement:
            sale = next((e for e in events if e["type"] == "assignment"), None)
            committed = sale or details.get("outcome") in ("cross_committed", "local_committed")
            receipts = {key: details[key] for key in index.RECEIPTS if key in details}
            if not committed and not receipts:
                continue
            aid = (sale or {}).get("assignment_id") or details.get("assignment_id")
            aid = aid or receipts.get("origin_receipt", {}).get("assignment_id")
            row.update(assignment_id=aid, **receipts)
            if committed:
                award = next(iter(details.get("awards", ())), {})
                row.update(payment=award.get("payment"), origin_profit=details.get("item_utility"))
                if sale:
                    origin, serving = sale["origin_platform_id"], sale["serving_platform_id"]
                    row.update(payment=sale["cross_payment_amount"],
                               serving_profit=sale["cross_serving_utility_amount"],
                               origin=origin, serving=serving,
                               ledger={e["platform_id"]: e["delta_profit"] for e in frame["events"]
                                       if e["type"] == "ledger_delta" and e["platform_id"] in (origin, serving)})
                else:
                    # Older city archives identify the commitment by parcel and only name the ID at pickup.
                    row["linked_by"] = "parcel"
        else:
            action = frame.get("decisions", {}).get(pid)
            before = frame.get("before", {}).get("parcels", {}).get(pid)
            after = frame.get("after", {}).get("parcels", {}).get(pid)
            if not (details or events or action or before != after or pid in frame["batch_parcels"]):
                continue
            row.update(action=action, before=before, after=after,
                       events=sorted(events, key=lambda e: e["sim_time_s"]))
            if not events:
                row["details"] = details
        rows.append(row)
    return sorted(rows, key=lambda r: r["decision_time_s"])


def _scan_postings(root, run, stats, diagnostics):
    facts = ledger(root, run, scan_stats=stats)
    diagnostics.extend(facts["diagnostics"])
    orders = defaultdict(list)
    for pid, item in facts["orders"].items():
        for platform, component, amount, _ in item["credits"]:
            orders[item["batch"], platform].append((pid, component, amount))
    for entry in facts["entries"]:
        yield {k: entry[k] for k in ("batch", "time_s", "platform", "profit", "unattributed", "covered")} | {
            "orders": sorted(orders[entry["batch"], entry["platform"]])
        }


def _postings(frame, catalog, platforms):
    """Project raw commitment credits and ledger increments. Receipts never post OP."""
    credits, entries, assignments = defaultdict(list), defaultdict(list), {}
    for e in frame["events"]:
        pid = e.get("parcel_id")
        if e["type"] == "ledger_delta":
            entries[e["platform_id"]].append(e)
        elif pid in catalog:
            origin = catalog[pid]["origin"]
            if e["type"] == "assignment":
                assignments[e["assignment_id"]] = e["serving_platform_id"]
                amount = e.get("cross_serving_utility_amount")
                if amount is not None:
                    credits[e["serving_platform_id"]].append([pid, "serving_profit", amount])
            elif e["type"] == "item_economic_attribution":
                serving = assignments.get(e["assignment_id"])
                name = "origin_profit" if serving != origin else "local_profit"
                credits[origin].append([pid, name, e["raw_item_economic_reward_amount"]])
            elif e.get("event_type") == "dropoff_delivered" and "dropoff_operational_utility_amount" in e:
                credits[origin].append([pid, "dropoff_profit", e["dropoff_operational_utility_amount"]])
    for platform in platforms:
        rows = entries[platform]
        profit = fsum(e[field] for e in rows for field in COMPONENTS.values())
        orders = sorted(credits[platform])
        unlinked = 0
        if not any(name == "dropoff_profit" for _, name, _ in orders):
            unlinked = fsum(e[COMPONENTS["dropoff_profit"]] for e in rows)
        yield {"batch": frame["batch"], "time_s": frame["decision_time_s"], "platform": platform,
               "orders": orders, "profit": profit, "unattributed": unlinked, "covered": len(rows) == 1}


def _indexed_postings(root, run, stats, start, end, missing):
    key = run["id"]
    meta, catalog = index.read_catalog(root, key, stats)
    if not meta:
        return
    platforms = [meta["primary_platform"]] if meta["primary_platform"] else meta["platforms"]
    first = max(0, index.decision_block(meta, start))
    stop = min(index.block_count(run), index.decision_block(meta, end - 1) + 1)
    directory = root / "runs" / key
    shared = directory / "shared.json.gz"
    for i in range(first, stop):
        raw = replay.chunk_path(root, key, i)
        if not raw.is_file():
            missing.append(i)
            continue
        path = directory / "index" / f"op-{i:04d}.json.gz"
        source = max((raw, shared), key=lambda p: p.stat().st_mtime_ns)
        postings = index._stored(source, path, stats)
        if postings is None:
            started = perf_counter()
            postings = [p for f in index._raw(root, run, i, stats) for p in _postings(f, catalog, platforms)]
            size = index._write(path, postings)
            stats["index_bytes"] += size
            stats["write_bytes"] += size
            stats["built_blocks"] += 1
            stats["build_ms"] += (perf_counter() - started) * 1000
        else:
            stats["partitions_decoded"] += 1
        yield from postings


def _window(root, run, stats, scan, start, end, platform, missing, diagnostics):
    if run.get("preset") or run["status"] != "succeeded":
        diagnostics.append("Window reconciliation requires a completed run with a raw event log.")
        return None
    first, limit = index.start_second(run["settings"]), run["summary"]["analysis_end_s"]
    start = first if start is None else start
    end = limit if end is None else end
    if not first <= start < end <= limit:
        raise ValueError("Select a nonempty range of decision frames inside the analysis window")
    if platform and platform not in run["summary"]["profit_by_platform"]:
        raise ValueError("Select a platform in this evaluation profile")
    stream = (_scan_postings(root, run, stats, diagnostics) if scan else
              _indexed_postings(root, run, stats, start, end, missing))
    entries = [row for row in stream if start <= row["time_s"] < end
               and (not platform or row["platform"] == platform)]
    for row in entries:
        row["orders"] = [list(item) for item in row["orders"]]
        linked = fsum(amount for _, _, amount in row["orders"])
        if not row["covered"] or not isclose(row["profit"], linked + row["unattributed"], abs_tol=1e-9):
            diagnostics.append(f'Batch {row["batch"]} · {row["platform"]} ledger coverage or credits differ.')
    totals = {p: fsum(row["profit"] for row in entries if row["platform"] == p)
              for p in sorted({row["platform"] for row in entries})}
    return {"start_s": start, "end_s": end, "platforms": totals, "profit": fsum(totals.values()),
            "unattributed": fsum(row["unattributed"] for row in entries), "entries": entries}


def measure(root, experiment, selected, kind, scan, *, parcel=None, start_s=None, end_s=None, platform=""):
    if kind == "first":
        return _first(root, experiment, selected, scan)
    start, stats = perf_counter(), Counter()
    answer, diagnostics = {}, []
    for run in selected:
        missing, notes = [], []
        if kind == "window":
            result = _window(root, run, stats, scan, start_s, end_s, platform, missing, notes)
        else:
            result = _parcel(root, run, parcel, stats, scan, kind == "assignment", missing)
            if kind == "assignment":
                _settlement_checks(result, notes)
        if missing:
            notes.append(f"replay blocks unavailable {missing}")
        diagnostics.extend(f'{run["algorithm"]}: {message}' for message in notes)
        answer[run["id"]] = result
    return answer, diagnostics, _statistics(start, stats, scan)


def compare_queries(root, experiment, selected, *, parcel=None, start_s=None, end_s=None, platform="", kinds=KINDS):
    """Bind all three reads to the same attempts and published frame counts."""
    queries = []
    for kind in kinds:
        if kind not in KINDS:
            raise ValueError("Unknown evidence query")
        if kind in ("parcel", "assignment") and not parcel:
            continue
        options = {"parcel": parcel, "start_s": start_s, "end_s": end_s, "platform": platform}
        scan, index_read, repeat = [measure(root, experiment, selected, kind, raw, **options)
                                    for raw in (True, False, False)]
        answer = scan[0]
        matched = answer == index_read[0] == repeat[0]
        diagnostics = list(dict.fromkeys(message for read in (scan, index_read, repeat) for message in read[1]))
        query = {"kind": kind, "matched": matched, "diagnostics": diagnostics, "answer": answer,
                 "scan": scan[2], "index": index_read[2], "reuse": repeat[2]}
        if not matched:
            query.update(index_answer=index_read[0], reuse_answer=repeat[0])
        if kind == "first":
            if not parcel and answer["first"]:
                parcel = answer["first"]["parcel_id"]
            if matched:
                answer["frames"] = len(answer.pop("timeline"))
        queries.append(query)
    return {"run_ids": [r["id"] for r in selected], "parcel_id": parcel, "queries": queries}
