"""A finding retains two specific trial histories when new attempts arrive."""

import json

from fastapi.testclient import TestClient

from maps_workbench import assets, runs, worker
from maps_workbench.api import app
from maps_workbench.spec import ExperimentSpec, resolve
from maps_workbench.storage import database


def test_saved_pair_and_report_use_the_same_order(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    assets.initialize(tmp_path)
    runs.initialize(tmp_path)
    spec = ExperimentSpec(
        algorithms=["greedy", "mra"], parameters={"greedy": {"cross_mechanism": "pool-random"}},
        question={"text": "Do both actions depend on the earlier history?"},
        scenario={"platforms": 2, "vehicles_per_platform": 1, "pickups_per_platform": 7,
                  "step_size_s": 10, "deadline_s": 130},
    )
    exp = runs.submit(tmp_path, spec.model_dump(), resolve(tmp_path, spec))
    decisions = []
    for run in exp["runs"]:
        key = run["id"]
        with database(tmp_path) as db:
            db.execute("UPDATE runs SET status='running' WHERE id=?", (key,))
        worker.execute(tmp_path, key)
        events = (tmp_path / "runs" / key / "events.jsonl").read_text().splitlines()
        decisions.append({(e["frame"], e["origin_platform_id"], e["parcel_id"]): e["action"]
                          for e in map(json.loads, events) if e["type"] == "decision" and e["frame"] > 1})
    point = min(decisions[0].keys() & decisions[1].keys())
    batch, platform, parcel = point
    trial = {"mode": "batch", "batch": batch, "platform": platform, "parcel_id": parcel}
    client = TestClient(app)
    greedy, mra = [r["id"] for r in exp["runs"]]
    first, second = [f"/api/runs/{key}/probes" for key in (mra, greedy)]
    a, b = [client.post(url, json=trial).raise_for_status().json() for url in (first, second)]
    refs = [{"run_id": p["run_id"], "probe_id": p["id"]} for p in (a, b)]
    url = first + "/" + a["id"]
    selection = {"parcel_id": parcel, "references": refs}
    baseline = "all_platform_evaluation||pool-random-fixed"
    body = {"tab": "probe", "title": "History <and> actions", "notes": "Check both inputs",
            "run_id": mra, "probe": selection, "profit": {"baselines": {baseline: "mra"}}}
    path = "/api/experiments/" + exp["id"]
    saved = client.post(path + "/views", json=body).raise_for_status().json()
    assert saved["probe"]["references"] == refs
    assert saved["probe"]["scope"] == "policy_and_local_matcher"
    assert saved["profit"]["baselines"][baseline] == "mra"
    assert saved["profit"]["focus"] == {"batch": batch, "parcel": parcel}
    assert saved["replay"]["selection"] == {"kind": "parcel", "id": parcel}
    assert saved["question"]["text"] == spec.question.text
    assert client.post(path + "/views", json=dict(body, run_id=greedy)).status_code == 422
    assert client.post(path + "/views", json=dict(body, probe=dict(selection, parcel_id="other"))).status_code == 422

    newer = client.post(second, json=trial).raise_for_status().json()
    client.close()
    client = TestClient(app)
    finding = "/api/views/" + saved["id"]
    assert client.get(finding).raise_for_status().json() == saved
    params = {"peer": b["id"], "parcel": parcel, "view": saved["id"]}
    saved_context = {"parcel": parcel, "view": saved["id"]}
    restored = client.get(url + "/histories", params=saved_context).raise_for_status().json()
    assert restored["pair"]["second"]["id"] == b["id"]
    browse = client.get(url + "/histories", params=dict(params, peer="")).raise_for_status().json()
    assert browse["pair"]["second"]["id"] == newer["id"]
    history = client.get(url + "/histories", params=params).raise_for_status().json()
    assert [p["id"] for p in history["choices"]] == [newer["id"], b["id"]]
    pair = history["pair"]
    assert pair["second"]["id"] == b["id"]
    assert [r["method"]["run_id"] for r in pair["rows"]] == [mra, greedy]
    assert [r["recorded"] for r in pair["rows"]] == [d[point] for d in reversed(decisions)]
    html = client.get(url + "/pair.html", params=dict(params, peer_run=greedy)).raise_for_status().text
    assert html.index(a["id"]) < html.index(b["id"]) and newer["id"] not in html
    assert "History &lt;and&gt; actions" in html and "Check both inputs" in html
    assert "Fixed history" in html and html.count("Original batch") == 2
    assert "Reference ledger" in html and "Courier inputs" in html and "Assignments and payments" in html
    for row in pair["rows"]:
        assert f'{row["first_op"]:.4f}' in html and f'{row["second_op"]:.4f}' in html
    assert client.get("/api/runs/" + mra + "/profit", params={"view": saved["id"]}).json()["groups"][0][
        "seeds"] == [11]

    client.delete("/api/runs/" + greedy).raise_for_status()
    assert client.get(finding).json()["missing_probes"] == [b["id"]]
    client.post("/api/runs/" + greedy + "/restore").raise_for_status()
    assert client.get(finding).json()["missing_probes"] == []
    (tmp_path / "probes" / greedy / (b["id"] + ".json")).unlink()
    assert client.get(path + "/views").json()[0]["missing_probes"] == [b["id"]]
    missing = client.get(url + "/histories", params=params)
    assert missing.status_code == 404 and b["id"] in missing.text
    assert client.get(url + "/histories", params=saved_context).status_code == 404
    available = client.get(url + "/histories", params=dict(params, peer="")).raise_for_status().json()
    assert [r["id"] for r in available["choices"]] == [newer["id"]]
    assert available["pair"]["second"]["id"] == newer["id"]
    client.close()
