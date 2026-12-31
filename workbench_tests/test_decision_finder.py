"""Only actual actions at a common physical batch witness decision patterns."""

from maps_workbench.decision_finder import patterns


def _method(name, op, *actions, status="local", gap=None):
    events = [{"frame": frame, "type": "decision", "action": action} for frame, action in actions]
    order = {"status": status, "profit": op, "gap": gap, "events": events, "batch": 3}
    return {"algorithm": name, "scope": {"legacy": False, "orders": {"parcel": order}}}


def test_deferred_actions_and_outcomes():
    a = _method("a", 2, (1, "WAIT"), (2, "LOCAL"))
    b = _method("b", 2, (1, "RELEASE"))
    c = _method("c", 0, (2, "LOCAL"), status="expired", gap=-2)
    d = _method("d", None, (2, "WAIT"), status="unknown")
    data = {
        "parcels": {"parcel": {}},
        "groups": [
            {"key": "g", "baseline": "a", "methods": [a, c, d]},
            {"key": "other", "baseline": "b", "methods": [b]},
        ],
    }
    rows = patterns(data)
    assert (
        rows["first"]
        == rows["equal"]
        == [{"parcel": "parcel", "batch": 1, "methods": ["a", "b"], "separate": True}]
    )
    assert rows["outcome"] == [{"parcel": "parcel", "batch": 2, "methods": ["a", "c"], "separate": False}]
    assert rows["amount"][0]["gap"] == -2
    data["groups"].pop()
    assert not patterns(data)["equal"]
    data["groups"][0]["methods"].pop()
    assert not patterns(data)["first"]
