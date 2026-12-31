"""Launch the local HTTP service or run a saved experiment from the terminal."""

import argparse
import json
import os
import shutil
import time
from importlib.util import find_spec
from pathlib import Path
from urllib.request import Request, urlopen

from .storage import home


def run_experiment(file: Path, output: Path | None) -> int:
    from . import assets, runs
    from .spec import ExperimentSpec, resolve

    root = output.resolve() if output else home()
    assets.initialize(root)
    runs.initialize(root)
    spec = ExperimentSpec.model_validate_json(file.read_text(encoding="utf-8-sig"))
    experiment = runs.submit(root, spec.model_dump(), resolve(root, spec))
    scheduler = runs.Scheduler(root, concurrency=int(os.getenv("MAPS_WORKERS", "1")))
    scheduler.start()
    try:
        while True:
            result = runs.get_experiment(root, experiment["id"])
            if all(run["status"] in ("succeeded", "failed", "cancelled") for run in result["runs"]):
                print(json.dumps(result, indent=2))
                return 0 if all(run["status"] == "succeeded" for run in result["runs"]) else 1
            time.sleep(0.25)
    except KeyboardInterrupt:
        for run in runs.get_experiment(root, experiment["id"])["runs"]:
            if run["status"] in ("queued", "running"):
                runs.cancel(root, run["id"])
        return 130
    finally:
        scheduler.stop()


def main() -> int:
    parser = argparse.ArgumentParser(prog="maps-workbench")
    parser.add_argument("command", choices=["start", "stop", "doctor"])
    parser.add_argument("--port", type=int, default=8060)
    parser.add_argument("--home", type=Path, help="Storage root (default: output/workbench)")
    parser.add_argument("--workers", type=int, default=int(os.getenv("MAPS_WORKERS", "1")))
    args = parser.parse_args()
    if args.home:
        os.environ["MAPS_HOME"] = str(args.home.resolve())
    if args.command == "doctor":
        from .assets import builtins

        checks = {name: find_spec(name) is not None for name in
                  ("fastapi", "uvicorn", "pyarrow", "websockets", "psutil", "torch",
                   "pyproj", "shapely", "xlrd", "openpyxl", "charset_normalizer")}
        checks["web bundle"] = Path(__file__).with_name("static").joinpath("index.html").is_file()
        print("Workspace", home())
        print("Node", shutil.which("node") or "not installed (build only)")
        for name, ok in checks.items():
            print(name, "OK" if ok else "MISSING")
        for item in builtins("datasets"):
            print(item["name"], "OK" if item["available"] else "missing local data")
        return int(not all(checks.values()))
    if args.command == "stop":
        with urlopen(Request(f"http://127.0.0.1:{args.port}/api/stop", method="POST"), timeout=5):
            print("Stopping MAPS")
        return 0
    if args.workers < 1:
        parser.error("--workers must be positive")
    os.environ["MAPS_WORKERS"] = str(args.workers)
    import uvicorn

    from .api import app

    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=args.port))
    app.state.server = server
    server.run()
    return 0 if server.started else 1


if __name__ == "__main__":
    raise SystemExit(main())
