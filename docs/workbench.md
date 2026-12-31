# MAPS experiment workbench

Run a parcel-dispatch experiment, inspect individual decisions and compare methods on the same workload. The workbench uses the MPCS simulator and shares its experiment protocol with the CLI.

## Start locally

From the repository root, use Python 3.11 or newer and a Node.js toolchain compatible with Vite 7. These commands use PowerShell. On Linux and macOS, activate the environment with `source .venv/bin/activate`.

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -e ".[workbench,demo,dev]"
npm --prefix web ci
npm --prefix web run build
maps-workbench doctor
maps-workbench start
```

Open [Experiments](http://127.0.0.1:8060/#experiments). Use `maps-workbench stop` in a second terminal to stop the local service. Set `--port` on both commands to use a different port. The default queue uses one local worker at a time. Use `start --workers 2` to allow two simultaneous runs. Workers continue when the browser closes.

The production bundle in `maps_workbench/static/` includes the map renderer, charts and fonts. Synthetic and the bundled example work offline after installation. For UI development, keep the API running and use `npm --prefix web run dev`. Set `MAPS_API` to the service URL if it uses another port. Build the web bundle before building a wheel.

The original `python -m maps_demo.app` demo and the research commands under `python -m mpcs --help` remain available. The [baseline](regression-baseline.md) documents the single-target reference run.

## Reopen and manage experiments

Restart MAPS with the same workspace to revisit saved experiments. The default is `output/workbench/`. For a custom location, use `maps-workbench start --home <directory>` or set `MAPS_HOME`. The SQLite file `maps.sqlite` stores the catalog, file paths, configurations, statuses, summaries, small display previews and recycle bin entries. Order files, road networks and full replays live on disk. To restore a workspace from backup, keep the entire directory and any referenced source files at their recorded paths.

In **Experiments**, search by name, dataset, method, seed or ID and filter by status. Expand a row to inspect individual runs. **Rename experiment** updates the name in history and copied designs while preserving the original run snapshots.

- To remove a run, use its bin icon. Removing the last run also moves the experiment to the recycle bin after confirmation. To remove several experiments together, select their checkboxes and choose **Move to recycle bin**. Cancel active runs and wait for them to stop first.
- **Recycle bin → Restore** returns an item to history. Restoring a run also brings back its experiment if needed. Runs removed separately stay in the bin when you restore an experiment. Comparisons update automatically as runs leave or return.
- Items stay in the bin until you restore them or confirm **Delete permanently**. Permanent deletion removes the listed runs and their saved files. Datasets and networks remain available. Assets referenced by runs in the bin stay protected from deletion.

## First experiment

1. Choose **New experiment** and keep **Synthetic**. The default has four platforms, ten pickups and two couriers each. For a small geographic example use **Load bundled CSV + GraphML example**.
2. In **Scenario**, set the arrival window, order limits, fleet and service rules. Enter distinct seeds such as `11, 42` to repeat every method on matched samples. Spaces and full-width commas also work.
3. In **Algorithms**, select Greedy and MRA. Choose **Match Greedy to MRA** to use random pooling with fixed payment for both. The default Greedy paper auction gives a separate comparison group. If you visit the hub to register a method, use **Resume experiment** to return to the draft in this tab.
4. In **Review**, check the effective matcher, payment rule and run count. Choose **Save spec** for a reusable JSON design, then **Run experiment**. Each method and seed has its own ID, status, log and replay.
5. In **Simulation**, select a parcel or courier, change layers, or search by entity ID. Expand a decision through Workload, Parcel, Local decision, Auction and Settlement. Switch methods on the same seed to inspect the selected parcel at the same frame. Pause, step and playback speed affect observation. **Go live** follows newly available frames. **Cancel** stops the worker at a progress boundary.
6. Open **Analysis → Run overview** for platform ledgers, service outcomes, flows and demand density. Select a time on the profit chart to inspect its decision frame. Use **Compare runs** for matched results. Open an individual seed value to inspect that run. **Export** downloads CSV, JSON or a standalone English HTML report. Individual charts offer PNG and SVG.
7. **Reproduce** creates a new run with saved settings. **Retry** preserves the failed attempt and its diagnostics. **Copy configuration** opens a new editable experiment. **Details** includes the run log, inputs and raw events.

### Choose a city preset

Open **City presets** in **Data & network** or **Scenario**. Chengdu covers 08:00–09:00 with 300 couriers per platform. Shanghai covers 09:00–10:00 with 100. Each design uses four platforms with P1 as the target. Check the platform files and order counts before choosing an action.

- **Open saved replay** reads the local archive without starting a worker. **Resume experiment** returns to your draft.
- **Scenario only** copies the city, sources, arrival window, order counts, fleet and service rules, keeping your evaluation choices and seeds.
- **Use full preset** also loads the original target, five methods and seed. Review the settings and reduce the window or counts for a short experiment. A new run uses the installed simulator.

The eligible counts describe the archived sources and time window. Changing either removes those counts from the preview.

### Read the map

The courier's uniform identifies the courier's platform. The parcel keeps its origin color even when another platform serves it. Warehouses mark stations. Click a numbered group to pause and pick an individual entity. Zoom in to separate nearby stops. Use the legend to show or hide entities and select a platform to inspect its ledger.

Use **Fit order locations** for the sampled demand or **Fit network** to restore the overview. Select an awarded parcel and use **Locate parcel and courier** to see both ends of the match. The inspector lists awards and pickup receipts first within a frame. **Focus view** expands the map or analysis on desktop. Press Escape to close an open list or leave focus view.

### Check the workload before submitting

For imported datasets the preview shows selected and available pickup and drop-off counts per platform. Changing the window refreshes the counts. Each numeric limit samples up to that number without replacement. Toggle **All** to use the available supply of that type, then toggle again to restore the limit. If a platform would receive no tasks, widen the time window or adjust the limits.

Capacity is measured in the same units as each parcel's `capacity_units`. The default per courier is 3 for Synthetic and 30 for geographic data. Travel speed defaults to 72 km/h. The engine converts km/h to km/s. The pickup deadline applies from each arrival. The preview separates the arrival window, the end of physical simulation and the evaluation cutoff.

### Use the same design in the CLI

```powershell
python -m mpcs experiment --spec examples/experiment.json
```

The [example](../examples/experiment.json) uses two methods and seeds 11 and 17. The command waits for completion and prints the experiment as JSON. Set `MAPS_HOME` or pass a matching `--output` to the CLI and `--home` to the service to share a different workspace. Imported asset IDs belong to that workspace.

**Experiments → Import spec** reads a JSON design, applies the same defaults as the CLI and opens it for review. Download the editable `experiment.json` from **Details**. The per-run `snapshot.json` also includes resolved settings and environment metadata. API schemas are available at [OpenAPI](http://127.0.0.1:8060/openapi.json).

## Evaluation profiles

| Scope | Schedule | Default accounting |
| --- | --- | --- |
| All platforms | One method runs on every platform | All platforms over the full simulation, including time after arrivals close |
| Target platform | The selected platform runs the method. Partners handle their own pickups locally and offer spare capacity | Target-origin pickups and target ledger through the arrival cutoff |
| Mixed policies | One pool policy per platform, one shared local matcher and cooperation mechanism | All platforms over the full simulation |

Greedy is the full fare-ordered dispatch method. The `greedy` local matcher in a mixed lineup handles local requests after pool decisions. The target RL-CAPA demonstration uses CAMA and DAPA. Joint RL-CAPA uses the research rules. PPO uses frozen weights. RamCOM is available in target mode. ImpGTA uses future orders. The hub lists supported modes and parameters for each method.

## Import a network and orders

In **Data Center**, choose **Road networks → Import network**. Select a GraphML file or supply the path of an MPCS compiled directory. GraphML needs longitude and latitude in EPSG:4326 and positive edge lengths in metres. The default attributes are `x`, `y` and `length_m` or `length`. Use **Field mapping** for different names. The importer keeps directed arcs, resolves parallel edges and retains the largest mutually reachable component. Review input and retained counts before confirming.

Choose **Import orders** for that network. The network is fixed for the dataset version because each order stores its matched node. Import the orders against another network to test another mapping. Choose source files or enter local paths, one per line. Select a window, time zone, source coordinates and distance threshold. Review warnings, rejected rows, mapped samples and coverage. Confirm the version and choose **Use dataset**. Download the **Quality report** for either asset.

CSV with a header and Parquet use these fields. See the [example rows](../maps_workbench/sample/orders.csv) and [example graph](../maps_workbench/sample/network.graphml).

| Field | Accepted value |
| --- | --- |
| `order_id`, `platform_id` | Source order and owner identifiers |
| `parcel_type` | `pickup` or `dropoff` |
| `arrival_time` | Local clock time, ISO datetime or Unix seconds |
| `longitude`, `latitude` | Coordinates in the selected CRS |
| `fare_amount` | Nonnegative amount |
| `capacity_units` | Positive integer, defaults to one if the column is absent |

The built-in city entries read existing MPCS source directories. Chengdu supports train, validation and test. Shanghai and Shanghai 16 use test data. Missing city files appear as unavailable. Saved city replays are independently accessible in **Replay Library**.

### Haikou sample

Import `haikou.graphml` as EPSG:4326. Select **Haikou · 7 columns, no header** for orders. Choose `order_20170508` first and `order_20170509` second. Use Asia/Shanghai, 09:00–09:05, import seed 42, GCJ-02, a 1,000 m threshold and filtering. P1 and P2 represent the two source days aligned to the same local clock.

Column two determines arrival. The importer reports reversed end times in column three, keeps anonymous rows with generated IDs and resolves duplicates. GCJ-02 is an inferred source CRS and can be changed before confirmation. The parcel type, fare and capacity are synthetic attributes derived from the import seed. The preview records their rules.

The two files contain 519 rows in this window. Removing five duplicates leaves 514 orders. The directed network retains 10,321 of 10,397 nodes and 23,186 arcs. For a short run select ten pickups, two drop-offs and five couriers per platform, 20-second frames, a 720-second deadline, 4 km radius and 0.3 share. Run seeds 11 and 42 resample orders and fleets independently of the import seed.

## Add a method or model

In **Algorithm Hub**, select **Register plugin** and point to [examples/threshold_policy.py](../examples/threshold_policy.py). Choose **Verify & register**, then **Dry run** and **Use in experiment**. Set the minimum fare in the algorithm form. The example reads `runner.parameters` and supplies a JSON Schema in `ALGORITHMS`.

A local module exports `register(runner)`. A plugin directory uses `plugin.py` or `__init__.py` at its root. Use relative imports for package helpers. Registration saves a versioned copy. The runner accepts existing policy and algorithm registrations, local matchers and cooperation mechanisms. Install external Python dependencies in the workbench environment. Import and execution run local Python code with the operator's permissions. Choose trusted sources.

Under **Models**, choose an existing MPCS PPO checkpoint or **Register model** with a local checkpoint path. Registration checks the model structure and platform IDs. Joint inference expects one state per platform. Mixed inference uses one learner checkpoint, one PPO platform, a supported local matcher and selected opponent policies. **Dry run** executes a small CPU inference. Training stays in the research CLI.

## Interpret and retain results

- OP sums local, cross-origin, cross-serving and drop-off ledger gains. Settlement and later pickup receipts share an assignment ID. Count the ledger increment once.
- AR divides pickup commitments in the selected decision frames by sampled pickups for the selected origins over the whole run. Matched, collected, unloaded and delivered describe distinct events.
- BPT averages decision processing time over nonempty batches in the evaluation profile. It varies with execution conditions. Physical travel is measured separately.
- Time filters include the first decision timestamp and exclude the end. Platform filters select the corresponding origins, fleets and ledgers. Region and parcel type restrict parcel activity and demand density. The comparison table always uses each run's full evaluation window.
- Comparison groups share the experiment, profile, target and cooperation mechanism. Statistics use the latest successful attempt per method and seed and the intersection of successful seeds across methods. With at least two shared seeds, reports show the sample standard deviation and two-sided 95% Student t interval for each method's mean. Missing seeds stay visible in the per-seed table.
- The first method in each group is the baseline. Each difference subtracts that method's value on the same seed. The summary averages these paired differences. The UI and HTML overview show AR differences in percentage points and BPT in milliseconds. The CSV, JSON and detailed HTML tables retain fractional rates and seconds.

The default workspace is `output/workbench/`. SQLite stores the catalog and statuses. Asset directories hold normalized inputs and quality reports. Run directories hold the snapshot, progress, log, events, metrics, summary, shared geography and compressed ten-frame blocks. The first frame contains the initial fleet. Experiments using built-in CLI checkpoints preserve a separate copy of the weights. Keep the workspace and corresponding MPCS version together to reproduce results.

## Limitations

Built-in city experiments depend on the original local data and road files. Reproduction uses the installed code, with the original revision recorded in the snapshot. Legacy replays use their recorded batch statistics and expose only measures present in the archive. Their final physical frame can come after the target accounting cutoff. Short demonstrations verify functionality and provide too few seeds for general performance conclusions.

For quick checks see [stage acceptance](../workflows/stage-acceptance.md) and [CLI and API validation](../workflows/experiment-validation.md).
