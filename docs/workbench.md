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

Archived counts describe the saved replay. The builder recalculates eligible counts for the selected sources and arrival window.

### Read the map

The courier's uniform identifies the courier's platform. The parcel keeps its origin color even when another platform serves it. Warehouses mark stations. Click a numbered group to pause and pick an individual entity. Zoom in to separate nearby stops. Use the legend to show or hide entities and select a platform to inspect its ledger.

Use **Fit order locations** for the sampled demand or **Fit network** to restore the overview. Select an awarded parcel and use **Locate parcel and courier** to see both ends of the match. The inspector lists awards and pickup receipts first within a frame. **Focus view** expands the map or analysis on desktop. Press Escape to close an open list or leave focus view.

### Check the workload before submitting

In **Platform allocation**, choose 2–16 platforms and one source day per platform. **Source platforms** preserves mapped owners. **Split by day** pools the chosen day's records and assigns each order once. Platforms on different days use independent pools. For a shared day, leave all shares blank for equal allocation or enter percentages totaling 100 for that day. The partition seed defaults to 42. Largest remainders distribute whole orders separately for pickups and dropoffs, with platform number breaking ties.

**Assigned / day** reports each platform's share before restricting time. The arrival interval includes the start and excludes the end. A 60/40 day split can give a different ratio in a short interval. Changing the window or run seed leaves ownership unchanged. The run seed controls sampling and fleet generation. The preview shows selected and available pickup and drop-off counts per platform. Changing the window refreshes the counts. Each numeric limit samples up to that number without replacement. Toggle **All** to use the available supply of that type, then toggle again to restore the limit. If a platform would receive no tasks, widen the time window or adjust the limits.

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

The network picker includes built-in and user-imported networks. Select a built-in network to prepare its local routing files and quality report. Shanghai and Shanghai 16 share a network. New York supplies a road network for external orders. Chengdu supports train, validation and test. Shanghai supports test. Missing local files are marked **Missing**. Existing archives remain in **Replay Library**.

1. Choose **Import orders** from a network or **Import dataset** from Datasets. Select CSV, compressed CSV, Parquet or the seven-column Haikou layout. Choose multiple files, paste one path per line or enter a local folder. Set the road network, time zone and coordinate system. Add an optional source, URL and description.
2. In **Data inspection**, check the header setting and select the arrival column if it was not recognized. The daily counts include all rows with a usable arrival. Unix seconds and ISO datetimes use the selected local time zone. Clock-only records form one undated pool.
3. In **Field mapping**, choose header names or one-based column numbers. Each option includes an example. The required fields are arrival time, longitude and latitude. For two endpoints, pickups use the origin and dropoffs use the destination. See the [example rows](../maps_workbench/sample/orders.csv).
4. For type, fare and demand choose **Source only**, **Fill missing values** or **Generate all** independently. Specify the codes for pickup and dropoff. Fill preserves populated values and reports invalid ones. Generation defaults to a 70% pickup probability, pickup fares from 10 to 15 in cents of precision, zero dropoff fare and 2–10 capacity units. The import seed fixes generated attributes for all subsequent experiments.
5. Check validation and distance settings. Review the observed type mix, counts by date, generated fields, source rows, duplicate and distance diagnostics. **Confirm import** saves the version and **Use dataset** opens a draft. Orders refer to nodes on the chosen road network. Import a new version to use a different graph.

### Haikou full dataset

Select the directed Haikou network and **Haikou · 7 columns**. Choose the directory containing the 31 original files. Use Asia/Shanghai, import seed 42, a 1,000 m threshold and filtering. GCJ-02 is inferred from matching distances. The source files have no CRS declaration.

Column two supplies the arrival timestamp. Column three is retained for audit, including reversed times. Blank identifiers receive file and row identities. Deduplication keeps the earliest arrival per source day, owner and nonempty ID. The 31 files span 186 local dates from May 1 through November 2, 2017. Of 3,526,555 raw records, 40,053 were duplicates and 12,797 exceeded the distance threshold. The 186 local Parquet partitions contain 3,473,705 orders.

For a short experiment, choose two platforms, Greedy, run seed 11, partition seed 42, 20 pickups, five dropoffs and five couriers per platform. For a shared day, set both platforms to May 8, shares to 60 and 40, and arrivals to 09:00–10:00. For separate days, choose May 8 and May 9 with arrivals from 16:00–17:00. The windows contain 3,075 and 7,274 eligible orders respectively. Each run samples 50 orders. The earlier 514-order sample retains its original 09:00–09:05 window.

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
