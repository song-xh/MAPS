"""Post parcel credits at commitment and reconcile each component against the ledger."""

from collections import Counter, defaultdict
from math import fsum, isclose

from .analysis_facts import COMPONENTS, assignment_flows, read_facts


def _item(parcel, events, complete):
    assignment = next((e for e in events if e["type"] == "assignment"), None)
    delivery = next((e for e in events if e.get("event_type") == "dropoff_delivered"), None)
    origin = parcel["origin"]
    status = "unassigned" if complete else "unknown"
    serving, credits, missing = None, [], []
    if assignment:
        serving = assignment["serving_platform_id"]
        status = "local" if serving == origin else "cross"
        item = next((e for e in events if e["type"] == "item_economic_attribution"
                     and e["assignment_id"] == assignment["assignment_id"]), None)
        if item:
            credits.append((origin, "local_profit" if status == "local" else "origin_profit",
                            item["raw_item_economic_reward_amount"], item["line"]))
        else:
            missing.append(origin)
        if status == "cross":
            if assignment.get("cross_serving_utility_amount") is None:
                missing.append(serving)
            else:
                credits.append((serving, "serving_profit", assignment["cross_serving_utility_amount"],
                                assignment["line"]))
    elif delivery:
        status = "delivered"
        if "dropoff_operational_utility_amount" in delivery:
            credits.append((origin, "dropoff_profit", delivery["dropoff_operational_utility_amount"],
                            delivery["line"]))
    elif any(e.get("to_status") == "expired" for e in events):
        status = "expired"
    elif parcel.get("parcel_type") == "dropoff" and complete:
        status = "undelivered"
    posting = assignment or delivery or {}
    return {"status": status, "serving": serving, "batch": posting.get("frame"), "credits": credits, "missing": missing,
                "assignment_id": posting.get("assignment_id"), "payment": posting.get("cross_payment_amount"),
                "vehicle_id": posting.get("vehicle_id"), "fare": posting.get("frozen_fare_amount", parcel.get("fare")),
                "travel_cost": posting.get("frozen_travel_cost_amount"),
                "contract": posting.get("economics_contract_version"), "events": events}


def ledger(root, run, *, scan_stats=None):
    catalog, frames, platforms, _, first, limit, step, events = read_facts(root, run, scan_stats=scan_stats)
    legacy = run.get("preset", False)
    diagnostics = []
    missing_catalog = not catalog and run["summary"]["total"] > 0
    complete = not legacy and not missing_catalog
    if missing_catalog:
        diagnostics.append("The order catalog is unavailable. Ledger amounts cannot be linked to orders.")
    if legacy:
        diagnostics.append("Saved batch ledger only. Order-level amounts are unavailable.")
    else:
        for index, frame in enumerate(frames, 1):
            if frame["timings"] != 1 or any(frame["ledger"][p] != 1 for p in platforms):
                diagnostics.append(f"Batch {index} has incomplete or duplicate ledger or timing events.")
                complete = False
        assigned = sum(metric in ("local_count", "cross_count") for f in frames for _, metric in f["activity"])
        if not missing_catalog and assigned != run["summary"]["assigned"]:
            diagnostics.append("Assignments differ from the recorded pickup count.")
            complete = False
    orders, attributed = {}, defaultdict(Counter)
    for pid, parcel in catalog.items() if not legacy else ():
        item = _item(parcel, events.get(pid, []), complete)
        orders[pid] = item
        batch = item["batch"]
        if batch and batch <= len(frames):
            for platform, component, value, _ in item["credits"]:
                attributed[batch, platform][component] += value
            if item["missing"]:
                diagnostics.append(f"Batch {batch} · {parcel['label']} has no recorded credit for "
                                   + ", ".join(item["missing"]) + ".")

    entries = []
    for batch, frame in enumerate(frames, 1):
        for platform in platforms:
            row = frame["rows"][platform]
            amounts = {k: row.get(k, 0) for k in COMPONENTS}
            linked = attributed[batch, platform]
            entry = frame.get("entries", {}).get(platform, {})
            profit = fsum(amounts.values())
            if entry and not isclose(profit, entry["delta_profit"], abs_tol=1e-9):
                diagnostics.append(f"Batch {batch} · {platform} ledger components differ from its OP increment.")
            # A target catalog omits drop-offs. Older records also lack individual delivery credits.
            unattributed = amounts["dropoff_profit"] if "dropoff_profit" not in linked else 0
            mismatches = {}
            if legacy or missing_catalog:
                unattributed = profit
            else:
                for key, amount in amounts.items():
                    if key == "dropoff_profit" and key not in linked:
                        continue
                    if not isclose(amount, linked[key], abs_tol=1e-9):
                        mismatches[key] = amount - linked[key]
                        diagnostics.append(f"Batch {batch} · {platform} {key.replace('_', ' ')} differs from order credits.")
            entries.append(dict(batch=batch, time_s=frame["time_s"], platform=platform, **amounts,
                                profit=profit, attributed=fsum(linked.values()), unattributed=unattributed,
                                reposition_cost=row.get("reposition_cost", 0),
                                differences=mismatches, ledger_line=entry.get("line"),
                                covered=legacy or frame["ledger"][platform] == 1))
    ledger_total = fsum(e["profit"] for e in entries)
    summary_gap = run["summary"]["profit"] - ledger_total
    if not isclose(summary_gap, 0, abs_tol=1e-9):
        diagnostics.append("The recorded OP differs from the sum of all ledger entries.")
    return {"orders": orders, "catalog": catalog, "entries": entries, "platforms": platforms,
                "first_s": first, "limit_s": limit, "step_s": step, "complete": complete, "legacy": legacy,
                "ledger_total": ledger_total, "summary_gap": summary_gap, "diagnostics": diagnostics}


def scope(facts, parcels, filters, restricted):
    """Time selects postings. Order predicates form one cohort shared by all methods."""
    platforms = [filters["platform"]] if filters["platform"] else facts["platforms"]
    overview = {}
    entries = []
    for entry in facts["entries"]:
        if entry["platform"] not in platforms:
            continue
        if filters["start_s"] <= entry["time_s"] < filters["end_s"]:
            entries.append(entry)
        if not restricted:
            point = overview.setdefault(entry["batch"], {
                "batch": entry["batch"], "time_s": entry["time_s"], "delta": 0.0,
            })
            if point["delta"] is not None:
                point["delta"] = point["delta"] + entry["profit"] if entry["covered"] else None
    by_key = {(e["batch"], e["platform"]): e for e in entries}
    ledger_lines = {(e["batch"], e["platform"]): e["ledger_line"] for e in facts["entries"]}
    amounts, missing = defaultdict(Counter), set()
    items = {}
    for pid in parcels:
        order = facts["orders"].get(pid)
        if not order:
            continue
        batch = order["batch"]
        credits, all_credits = [], []
        unknown = not batch and not facts["complete"]
        for platform in platforms:
            entry = by_key.get((batch, platform))
            if not entry:
                continue
            if platform in order["missing"] or not entry["covered"]:
                unknown = True
                missing.add((batch, platform))
            if (order["status"] == "delivered" and not order["credits"] and
                    entry["unattributed"] and facts["catalog"][pid]["origin"] == platform):
                unknown = True
                missing.add((batch, platform))
        for platform, component, value, line in order["credits"]:
            entry = by_key.get((batch, platform))
            credit = {"platform": platform, "component": component, "amount": value, "line": line,
                      "ledger_line": ledger_lines.get((batch, platform))}
            all_credits.append({**credit, "batch": batch, "in_scope": entry is not None})
            if not entry:
                continue
            amounts[batch, platform][component] += value
            credits.append(credit)
        items[pid] = {**order, "credits": credits, "all_credits": all_credits,
                      "profit": None if unknown else fsum(c["amount"] for c in credits)}

    flow = assignment_flows(
        e for order in items.values() if order["batch"] is not None
        for e in order["events"] if e["type"] == "assignment"
        and any((e["frame"], p) in by_key for p in (e["origin_platform_id"], e["serving_platform_id"]))
    )

    totals, series = defaultdict(Counter), {}
    for e in entries:
        p, b = e["platform"], e["batch"]
        selected = amounts[b, p] if restricted else e
        value = fsum(selected.get(k, 0) for k in COMPONENTS)
        for k in COMPONENTS:
            totals[p][k] += selected.get(k, 0)
        for k in ("unattributed", "attributed", "profit", "reposition_cost"):
            totals[p][k if k != "profit" else "ledger"] += e[k]
        totals[p]["profit"] += value
        point = series.setdefault(b, {"time_s": e["time_s"], "batch": b, "delta": 0.0})
        point["delta"] += value
    incomplete = {e["batch"] for e in entries if not e["covered"]}
    if restricted:
        incomplete.update(batch for batch, _ in missing)
    unavailable = restricted and not facts["complete"]
    cumulative = 0.0
    for point in series.values():
        if point["batch"] in incomplete or unavailable:
            point["delta"] = cumulative = None
        elif cumulative is not None:
            cumulative += point["delta"]
        point["profit"] = cumulative
    columns = [*COMPONENTS, "profit", "ledger", "attributed", "unattributed", "reposition_cost"]
    rows = [dict(platform=p, **{k: totals[p][k] for k in columns}) for p in platforms]
    total = {k: fsum(row[k] for row in rows) for k in columns}
    for row in [*rows, total]:
        row["residual"] = fsum((row["ledger"], -row["attributed"], -row["unattributed"]))
        if facts["legacy"]:
            row["reposition_cost"] = None
        if unavailable or any(
            (not e["covered"] or restricted and (e["batch"], e["platform"]) in missing)
            and row.get("platform", e["platform"]) == e["platform"] for e in entries
        ):
            for k in (*COMPONENTS, "profit"):
                row[k] = None
            row["residual"] = None
    return dict(**total, platforms=rows, orders=items, timeline=list(series.values()), entries=entries,
                batch_overview=list(overview.values()), flow=flow,
                summary_gap=facts["summary_gap"], ledger_total=facts["ledger_total"],
                diagnostics=facts["diagnostics"], complete=facts["complete"], legacy=facts["legacy"])
