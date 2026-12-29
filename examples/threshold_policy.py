"""Local workbench policy with an adjustable minimum fare."""

from mpcs.core.Domain import ParcelAction

ALGORITHMS = {
    "fare-threshold": {
        "name": "Fare threshold",
        "description": "Keep high fares local and release lower fares to the pool.",
        "schema": {
            "properties": {
                "minimum_fare": {"title": "Minimum fare", "type": "number", "minimum": 0, "default": 10},
            },
        },
    },
}


def register(runner):
    params = getattr(runner, "parameters", {}).get("fare-threshold", {})
    minimum = params.get("minimum_fare", 10)

    def decisions(_config, _platform_id, observation):
        return {
            pickup.parcel_id: ParcelAction.LOCAL if pickup.fare_amount >= minimum else ParcelAction.RELEASE
            for pickup in observation.waiting_pickups
        }

    runner.register_policy("fare-threshold", decisions)
