"""Zero-valued pickups pay their real travel costs and contribute no fare."""

from dataclasses import replace

import pytest

from mpcs.core.Domain import Assignment, OriginRLLossEvent, RLLossEventType


def test_zero_fare_local_settlement_and_training_credit():
    assignment = Assignment(
        assignment_id="A",
        parcel_id="parcel",
        origin_platform_id="P1",
        serving_platform_id="P1",
        vehicle_id="V",
        committed_time_s=0,
        frozen_fare_amount=0,
        frozen_travel_cost_amount=1.5,
        economics_contract_version="reverse-vickrey-v1",
    )
    loss = OriginRLLossEvent(
        parcel_id=assignment.parcel_id,
        origin_platform_id=assignment.origin_platform_id,
        event_type=RLLossEventType.LOCAL_EXECUTION_COST,
        raw_amount=-assignment.frozen_travel_cost_amount,
        resolved_time_s=20,
        fare_amount=assignment.frozen_fare_amount,
    )
    assert loss.fare_amount == 0 and loss.raw_amount == -1.5

    with pytest.raises(ValueError, match="non-negative"):
        replace(assignment, frozen_fare_amount=-1)
    with pytest.raises(ValueError, match="non-negative"):
        replace(loss, fare_amount=-1)
