"""Summarize recorded policy inputs and actual settlement checks for a spectator."""

from mpcs.algorithms.baseline.Framework import BaselineLocalMatcher
from mpcs.algorithms.baseline.Greedy import GreedyParcelPolicy
from mpcs.core.Domain import ParcelAction


def pool_fact(matcher, decision, row, threshold, fare, rank, ramcom):
    action = decision.action
    if isinstance(matcher, GreedyParcelPolicy):
        options = row.get("local_options", ())
        count = len(options)
        limit = matcher.max_detour_km
        rejected = sum(o["extra_km"] > limit for o in options) if limit else 0
        if action == ParcelAction.LOCAL:
            reason = "Selected an unused courier in descending fare order."
        elif rejected:
            reason = "No unused courier met the extra distance limit."
        elif count:
            reason = "All feasible couriers were already used in this batch."
        else:
            reason = "The route search returned no feasible local insertion."
        return {
            "reason": reason,
            "fare": fare,
            "fare_rank": rank,
            "feasible_options": count,
            **({"max_detour_km": limit, "over_limit": rejected} if limit else {}),
        }
    if ramcom:
        return {
            "reason": "Fare did not clear the sampled threshold."
            if fare <= threshold
            else "Fare cleared the threshold. A local insertion was found."
            if action == ParcelAction.LOCAL
            else "Fare cleared the threshold but no local insertion was found.",
            "fare": fare,
            "threshold": threshold,
        }
    if isinstance(matcher, BaselineLocalMatcher):
        policy = matcher._algorithm
        if policy.method.value == "rl-capa":
            score = (1.0 - policy.config.local_payment_ratio) * fare
            checks = row.get("no_local_checks")
            if checks:
                reason = (
                    "No insertion on the updated routes. Wait for the next check."
                    if action == ParcelAction.WAIT
                    else "Consecutive local checks exhausted."
                )
            elif threshold is not None and score < threshold:
                reason = "The local revenue score fell below the dynamic threshold."
            else:
                reason = "Selected for local insertion on the updated routes."
            return {
                "reason": reason,
                "revenue_score": score,
                "threshold": threshold,
                "initial_options": len(row.get("local_options", ())),
            }
        return {
            "reason": (
                "Selected in the local plan."
                if action == ParcelAction.LOCAL
                else "Unmatched in the local plan."
            ),
            "policy": policy.method.value,
        }
    return None


def collect(
    details,
    facts,
    actions,
    matchers,
    thresholds,
    catalog,
    tokens,
    ramcom,
    policy_evidence,
):
    """Read the outcome of each check without evaluating any policy a second time."""

    def record(pid, stage, kind, **fields):
        if pid in catalog:
            details.setdefault(pid, {}).setdefault("evidence", []).append(
                dict(stage=stage, kind=kind, **fields)
            )

    local = {
        a.parcel_id: a
        for a in facts.assignments
        if a.origin_platform_id == a.serving_platform_id
    }
    for platform, batch in actions.items():
        for rank, decision in enumerate(batch.decisions, 1):
            pid = decision.parcel_id
            if pid not in catalog:
                continue
            row = details.get(pid, {})
            fact = pool_fact(
                matchers[platform],
                decision,
                row,
                thresholds.get(platform),
                catalog[pid]["fare"],
                rank,
                ramcom,
            )
            if pid in policy_evidence:
                record(pid, "parcel", "policy_observation", **policy_evidence[pid])
            elif fact:
                record(pid, "parcel", "pool_rule", **fact)
            if decision.action != ParcelAction.LOCAL:
                continue
            if pid in local:
                item = local[pid]
                record(
                    pid,
                    "local",
                    "local_validation",
                    reason="Insertion committed.",
                    vehicle_id=item.vehicle_id,
                    route_version=item.committed_route_version,
                )
            elif not row.get("local_matches"):
                record(
                    pid,
                    "local",
                    "local_validation",
                    reason="Matcher returned no proposal.",
                )
    for rejection in facts.local_rejections:
        if rejection.commit_token in tokens:
            pid, vehicle = tokens[rejection.commit_token]
            record(
                pid,
                "local",
                "local_validation",
                reason=rejection.reason.value.replace("_", " "),
                vehicle_id=vehicle,
                rejected=True,
            )
    for check in facts.cross_checks:
        pid = check.parcel_id
        if check.platform_id is None:
            record(
                pid,
                "auction",
                "bid_validation",
                reason="No eligible candidate was submitted.",
            )
            continue
        if check.drawn_vehicle_id:
            record(
                pid,
                "auction",
                "candidate_draw",
                reason="One courier drawn before validation.",
                platform_id=check.platform_id,
                vehicle_id=check.drawn_vehicle_id,
            )
        record(
            pid,
            "auction",
            "bid_validation",
            platform_id=check.platform_id,
            reason="Feasible insertion verified."
            if check.feasible
            else "Rejected. No feasible insertion.",
            feasible=check.feasible,
        )
