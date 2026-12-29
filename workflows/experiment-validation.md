# Validate an experiment across the CLI and API

Run this when the experiment specification, scenario preparation or execution path changes. Use PowerShell at the repository root with the project environment installed. Each invocation creates two independent local workspaces. The API runs its normal worker through FastAPI's test client without opening a port.

The [paired example](../examples/experiment.json) runs Greedy and MRA on Synthetic Test with seeds 11 and 17. Each of four platforms has ten pickups, zero drop-offs and two couriers. Arrivals span 00:00–00:01, with a 60-second deadline and 30-second steps. All four frames count toward joint profit and the assignment rate over 40 pickups.

```powershell
$check = (New-Item -ItemType Directory -Path "output/validation-$([guid]::NewGuid())" -Force).FullName
.venv/Scripts/python.exe -m mpcs experiment --spec examples/experiment.json --output "$check/cli" > "$check/cli.json"
if ($LASTEXITCODE) { throw "Inspect $check/cli.json and $check/cli/runs" }
@'
import json, math, os, sys, time
from pathlib import Path
from fastapi.testclient import TestClient
from maps_workbench import runs
from maps_workbench.api import app

root = Path(sys.argv[1]).resolve()
os.environ["MAPS_HOME"] = str(root / "api")
spec = json.loads(Path("examples/experiment.json").read_text())
def index(exp):
    return {(r["algorithm"], r["seed"]): r for r in exp["runs"]}
def events(source, run):
    with (root / source / "runs" / run["id"] / "events.jsonl").open(encoding="utf-8") as stream:
        for line in stream:
            event = json.loads(line)
            event.pop("bpt_s", None)
            yield event

cli = index(runs.list_experiments(root / "cli")[0])
with TestClient(app) as client:
    exp = client.post("/api/experiments", json=spec).raise_for_status().json()
    deadline = time.monotonic() + 90
    while any(r["status"] in ("queued", "running") for r in exp["runs"]):
        if time.monotonic() > deadline:
            raise TimeoutError(root)
        time.sleep(0.25)
        exp = client.get("/api/experiments/" + exp["id"]).raise_for_status().json()
    api = index(exp)
    assert cli.keys() == api.keys() == {(m, s) for m in spec["algorithms"] for s in spec["seeds"]}
    for key, a in api.items():
        b = cli[key]
        print(key, b["id"], a["id"], a["status"])
        assert a["status"] == b["status"] == "succeeded", a["error"]
        assert a["settings"] == b["settings"]
        assert list(events("api", a)) == list(events("cli", b)), key
        data = client.get("/api/runs/" + a["id"] + "/analysis").raise_for_status().json()
        assert data["reconciliation"]["status"] == "matched", data["reconciliation"]
        x, y = a["summary"], b["summary"]
        assert x["total"] == y["total"] == 40
        assert x["assigned"] == y["assigned"] == x["local_count"] + x["cross_count"]
        assert math.isclose(x["profit"], y["profit"], rel_tol=0, abs_tol=1e-8)
        print(x["assigned"], x["profit"], data["run"]["mechanism"])
'@ | .venv/Scripts/python.exe - $check
if ($LASTEXITCODE) { throw "Inspect $check" }
```

Report the workspace path, paired run IDs, assignments and profit by seed. Greedy uses the paper auction and MRA uses random-pool fixed payments. Keep their comparison groups separate. BPT measures elapsed processing time and varies between executions. On a discrepancy, identify the first differing frame and link its two event logs and snapshots.
