# MAPS experiment workbench

Run a parcel-dispatch experiment, inspect individual decisions and compare methods on the same workload. The workbench uses the MPCS simulator and shares its experiment protocol with the CLI.

## Start locally

Use Python 3.11 or newer and Node.js 22.12 or newer. Run these PowerShell commands from the repository root. On Linux and macOS, activate the environment with `source .venv/bin/activate`.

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

Select **中文** or **EN** in the top bar to change languages. The browser remembers the selection and keeps the current draft, playback position and filters. Names, source fields, event codes and raw logs retain their original text. HTML reports and exported research charts use English.

The production bundle in `maps_workbench/static/` includes the map renderer, charts and fonts. Synthetic and the bundled example work offline after installation. For UI development, keep the API running and use `npm --prefix web run dev`. Set `MAPS_API` to the service URL if it uses another port. Build the web bundle before building a wheel.

The original `python -m maps_demo.app` demo and the research commands under `python -m mpcs --help` remain available. The [baseline](regression-baseline.md) documents the single-target reference run.

## Reopen and manage experiments

Restart MAPS with the same workspace to revisit saved experiments. The default is `output/workbench/`. For a custom location, use `maps-workbench start --home <directory>` or set `MAPS_HOME`. The SQLite file `maps.sqlite` stores the catalog, file paths, configurations, statuses, summaries, small display previews and recycle bin entries. Order files, road networks and full replays live on disk. To restore a workspace from backup, keep the entire directory and any referenced source files at their recorded paths.

In **Experiments**, search by name, dataset, method, seed or ID and filter by status. Choose **Card view** or **Compact list**. Cards count distinct method or condition and seed pairs. Reproductions have a separate count. Open the primary action to follow progress or inspect a completed experiment. Expand an experiment to inspect individual attempts. **Rename experiment** updates the name in history and copied designs while preserving the original run snapshots.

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

### Investigate a question

1. In **Experiments**, choose **Investigate a question**. Edit the question, comparison factor, primary metric, scope and controls. Try Greedy and MRA with matching payment rules first. Add a third method with another mechanism to inspect the difference in coverage. Review the method version, matcher, payment rule, future order access and available evidence before submitting.
2. Open **Simulation** and choose **First pool divergence**. A row qualifies when two or more methods give different explicit actions for the same parcel at the same decision time. A second auction attempt, an earlier commitment or a different courier can change the outcome without a new pool decision. Use the arrows to step between divergent batches and the row selector for multiple disagreements in one batch.
3. Switch **Map method** to follow a different fleet at that time. The matrix keeps every method at this seed. Purple ticks mark divergences. Amber shows incomplete coverage. A queued or unpublished method can move the earliest observed disagreement when it catches up. Pause to keep your position while other methods finish.
4. Select an order. Step through **Parcel**, **Local decision**, **Auction** and **Settlement** to inspect the available facts. Expand **Raw events** and **Follow parcel** to connect a proposal to a commitment and receipts. A difference in the opening fleet or parcel state can reflect earlier decisions. For an existing replay, choose **Compare archived decisions** to load the comparison.
5. Choose **Explain OP gap** to carry the batch and order into the earnings view. Switch between cumulative and per-batch differences. Select a chart point to inspect the decision. Each group has an independent baseline. The paired chart uses full runs. The ledger tables use the selected time and earning platform. Region and type follow the origin order. The disagreement filter selects orders that diverged at any batch.
6. Open **Question & findings** and save a title and interpretation. **Reopen** returns to the cited attempts and question. **Latest attempts** returns to the dynamic comparison. You can also add a question to a free experiment. Changes to the question leave previous findings and run snapshots intact.
7. Export **HTML report**, **CSV** or **JSON** from **OP gap**. Select an order and batch for a side-by-side record of its actions and available explanations. HTML works offline. Follow a batch link with the local workbench running to inspect that method on the map. The report includes run IDs, metric definitions, individual ledger entries and source event line numbers.

For a worked example, see [the four-method Haikou experiment](../workflows/stage-acceptance.md#compare-pool-decisions-and-profit).

### Probe a decision

In **Simulation**, select a parcel at a decision batch. Open **Probe** and check the reference run and platform. Each trial starts from the reference fleet, pending orders and prior observations. The **Recorded** column shows what each method did on its own trajectory. **Probe action** shows its choice on the reference history. **Changed** marks a difference between these two choices for that method.

| Mode | What changes | What to inspect |
| --- | --- | --- |
| Pool actions | Apply each policy to the same observation with the clock held fixed | LOCAL, RELEASE or WAIT and the available rationale |
| One batch · platform policy | Replace the selected platform's policy and its paired matcher. Mixed lineups keep the common matcher. | Assignments, payments, unfinished services and immediate OP by platform |
| One batch · global mechanism | Keep all platform decisions and replace the cooperation mechanism | Changes in the chosen courier, transfers and earnings |

1. Start with **Pool actions**. **Additional policies** includes compatible built-ins without an experiment run. Future order access starts off. ImpGTA samples future demand and RamCOM uses the maximum fare across the target workload. Enable **Allow access to future orders** to include them.
2. Choose **Run & save probe**. Review the verified prefix and open **Pre-decision inputs** for the fleet, load, routes and waiting pickups. **Recent demand** ranks regions by observed arrivals over the last ten minutes divided by one plus the number of idle, empty couriers without routes. This context leaves dispatch unchanged.
3. Use **New probe** to execute one batch. The original batch must reproduce before any substitution. Compare immediate earnings and inspect outstanding services. Switch **Reference run** at the same seed and repeat to see whether the result depends on the history. Use **Recorded batch** to follow the actual order through later frames.
4. Reopen a **Saved probe** or export **HTML**, **CSV** or **JSON**. HTML opens offline. Probe files live in `probes/<reference-run>/<probe-id>.json` in your workspace. The database stores a short listing. Removing the reference run also hides its probes until restored. Only actual runs contribute to OP comparisons and paired statistics.

See [the Haikou example](../workflows/stage-acceptance.md#probe-one-haikou-batch) for a disagreement that disappears under either reference history.

### Compare controlled variants

Use **New experiment** to ask how changing one setting affects a full trajectory. Choose the workload and seeds, then select one algorithm or one mixed lineup. Under **Controlled variants**, choose **Add variant** for each change. Give the condition a name, select a factor and enter its new value. Each row starts from the same baseline. Review the resolved values and run count before submitting. Four changes and two seeds produce ten runs.

The CLI accepts the same fields in an experiment spec. This example runs Greedy with unlimited detours and a second condition with a 1.5 km limit on the additional route distance.

```json
{
  "algorithms": ["greedy"],
  "seeds": [11, 42],
  "variants": [
    {"id": "limited", "name": "Short detours", "factor": "params.max_detour_km", "value": 1.5}
  ]
}
```

| Question | Factor | Scope |
| --- | --- | --- |
| Does a policy parameter matter? | `params.<key>` or `params.<method>.<key>` in a lineup | Scalar settings declared by the policy, including plugins. Greedy uses zero for unlimited detours. |
| Does another checkpoint change decisions? | `model` | Register a compatible frozen PPO checkpoint in Algorithm Hub. Keep the learner and the lineup fixed. |
| What changes if one platform switches policy? | `platform_policies.P2` for P2 | One non-learner in a mixed lineup. The shared matcher and cooperation mechanism stay fixed. |
| Does additional supply help? | `vehicles_per_platform`, `speed_kmh`, `vehicle_capacity` | The sampled orders stay fixed. Inspect the recorded fleet change. |
| What changes when deadlines move? | `deadline_s` | Pickup deadlines shift together. Check the evaluation cutoffs before interpreting totals. |
| How do cooperation and matching affect earnings? | `sharing_rate`, `cross_mechanism`, `local_matcher` | Mixed lineups expose both components. Joint Greedy exposes the mechanism and joint PPO exposes the matcher. |
| Does moving idle couriers pay for itself? | `reposition` set to `true` | Joint or mixed evaluation. Inspect guided kilometres, cost, and OP after that cost. |

Open **Variants**. Each difference is the variant minus the baseline at the same seed. Select a row and seed to see platform earnings, effective settings and links to the first change in pool action, match or payment. The map shows the selected run. All conditions appear in the batch matrix. **Ledger** follows the displayed condition. Use **Reproduce** to rerun that condition and **Question & findings** to retain the exact attempts used in a comparison.

Each condition reports its own eligible pairs, sign changes and mean difference. The 95% Student t interval requires at least two pairs. A numeric slope divides the OP change by the factor change. Categorical values and an unlimited detour endpoint have no slope. An incomplete pair shows its exclusion reason. **HTML report**, **CSV** and **JSON** retain the source run IDs.

With **Recent demand**, each platform uses distinct pickups observed over the last ten minutes. Every 200 seconds it ranks regions by pickup count divided by one plus idle supply. After assignments, eligible couriers head toward reachable pickup nodes. In **Simulation**, select a repositioning event at **Settlement** and enable **Pickup heatmap · 10 min** under **Layers**. The ledger retains the original OP definition. The adjusted result subtracts actual guided distance cost once.

See [the Haikou comparison](../workflows/stage-acceptance.md#compare-controlled-haikou-variants) for a case where the adjusted mean changes sign.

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

Order inspection and network inspection work independently. A saved dataset version links to one prepared network. Import a new version to compare the same orders on another graph.

### Review the order data

1. In **Data Center → Datasets → Import dataset**, select local files, paste paths on separate lines or choose a folder. The workbench reads CSV, TSV, TXT, extensionless delimited files, gzip text, Parquet and Excel workbooks (.xls and .xlsx). The source name, URL and description travel with the version. Inspection starts as soon as the paths or uploads are ready.
2. In **Inspect**, check the detected layouts, worksheets, encoding, delimiter, header and sample records. Include the groups and sheets that describe the same pool of orders. Daily totals use valid arrival times. Rows without a mapped arrival remain in the raw count.
3. In **Field mapping**, review the proposed columns and their evidence. Named headers and one-based column numbers are supported. Map arrival time and either an origin coordinate pair or a road node ID. A mapped destination pair supplies the drop-off location. The importer never generates times or locations. Review a compatible mapping template before applying it. Templates can be saved, updated, deleted or transferred as JSON. They contain layout and rule settings without source paths or sample rows.
4. In **Adaptation**, choose **Source only**, **Fill missing values** or **Generate all** independently for parcel type, fare and demand. Review pickup and drop-off codes separately for each layout. A populated zero fare stays zero when filling missing values. Defaults use a 70% pickup probability, pickup fares of 10–15 in increments of 0.01, a zero drop-off fare and demand of 2–10 capacity units. Import seed 42 fixes generated values across experiments.
5. In **Network**, check the order CRS and snap distance. Compare candidate coverage, select an available version or import a new network here. The unique candidate covering at least 90% of sampled locations is suggested. An explicit selection takes precedence. Uncompiled presets use approximate bounds for coordinate screening. The full validation uses routing nodes on the selected graph.
6. In **Review & save**, compare raw, duplicate, invalid, out-of-range and accepted counts. Inspect hourly pickups and drop-offs, fare and demand ranges, match distances and example records. **Confirm import** registers the version. **Use dataset** opens a draft with an editable supply-based window. Download the quality report or the more detailed profile from Data Center.

Unix seconds, milliseconds, microseconds and offset timestamps use the selected time zone. The default is Asia/Shanghai. A local wall clock can be combined with a date column or an explicitly accepted filename, sheet date or manual date. A clock without a date remains undated. With several time zones, the experiment compares each group's local hours. Verify that this matches the study design.

Duplicate rules operate within a layout, source day and source platform. Use **Exact rows** when an identifier can recur on distinct trips. **Order ID** and **Custom fields** keep the earliest arrival for a complete key. Rows missing part of the key keep their individual identities. **Keep all rows** retains repeated observations. The prepared files preserve the source identifier and file or worksheet row.

### Prepare a road network

Use **Road networks → Import network** to inspect GraphML, GeoJSON line features, OSM XML, an MPCS compiled directory or a pair of node and edge tables. Review field mapping, direction and CRS. A projected EPSG code is converted to WGS 84. GeoJSON lines join only at shared vertices. Crossings without shared vertices remain separate. Verify the length unit or calculate distance along GeoJSON lines or WKT LINESTRING geometry. Straight endpoint distances require explicit confirmation when geometry and lengths are absent.

Review the retained graph, direction, parallel edges and connectivity before saving. Compiled graphs retain the largest mutually reachable component for routing. The legacy OSM adapter uses the simplified undirected component. Shanghai and Shanghai 16 share a network. Built-in and imported versions appear together with their origin and availability.

### New York trips

The two AMSAS files describe related observations. Import them separately. In the original seven-column file, columns 2 and 3 contain the start and end timestamps. Columns 4–7 are the two coordinate pairs. Select **Exact rows** because the first column repeats across distinct trips. In the derived task CSV, use `appear_time`, `longitude`, `latitude` and `price`. The worker identifier and task state have different meanings from platform ownership and parcel type.

For the original source window choose Asia/Shanghai. The 20,088 records fall on January 1, 2016 from 08:00 through 12:00. America/New_York places the same instants on December 31, 2015 from 19:00 through 23:00. With a 1,000 m threshold, EPSG:4326, the New York directed graph and seed 42, the original file yields 20,036 accepted orders. The derived file uses the single supplied point and retains 20,082 orders.

For a short evaluation choose **Split by day**, both platforms on the same day, shares of 60 and 40, partition seed 42, 08:00–09:00, 20 pickups and five drop-offs per platform, five couriers each and Greedy with seed 11. The original file supplies 3,133 eligible orders and the simulation samples 50. In Analysis, expand **Daily split** to see the source dates, full-day shares and sampled counts. Export the report to retain these choices.

### Haikou full dataset

Choose the directory containing the 31 original files. Review the seven numbered columns, select **Order ID** to reproduce the archived dataset and choose the directed Haikou network with **GCJ-02** order coordinates. Use Asia/Shanghai, import seed 42, a 1,000 m threshold and filtering. GCJ-02 is inferred from matching distances. The source files have no CRS declaration.

Column two supplies the arrival timestamp. Column three is retained for audit, including reversed times. Blank identifiers receive file and row identities. Deduplication keeps the earliest arrival per source day, owner and nonempty ID. The 31 files span 186 local dates from May 1 through November 2, 2017. Of 3,526,555 raw records, 40,053 were duplicates and 12,797 exceeded the distance threshold. The 186 local Parquet partitions contain 3,473,705 orders.

For a short experiment, choose two platforms, Greedy, run seed 11, partition seed 42, 20 pickups, five dropoffs and five couriers per platform. For a shared day, set both platforms to May 8, shares to 60 and 40, and arrivals to 09:00–10:00. For separate days, choose May 8 and May 9 with arrivals from 16:00–17:00. The windows contain 3,075 and 7,274 eligible orders respectively. Each run samples 50 orders. The earlier 514-order sample retains its original 09:00–09:05 window.

## Add a method or model

In **Algorithm Hub**, select **Register plugin** and point to [examples/threshold_policy.py](../examples/threshold_policy.py). Choose **Verify & register**, then **Dry run** and **Use in experiment**. Set the minimum fare in the algorithm form. The example reads `runner.parameters` and supplies a JSON Schema in `ALGORITHMS`.

A local module exports `register(runner)`. A plugin directory uses `plugin.py` or `__init__.py` at its root. Use relative imports for package helpers. Registration saves a versioned copy. The runner accepts existing policy and algorithm registrations, local matchers and cooperation mechanisms. Install external Python dependencies in the workbench environment. Import and execution run local Python code with the operator's permissions. Choose trusted sources.

A standalone algorithm session can expose an optional `decision_evidence` mapping for the current batch, keyed by runtime parcel ID. For example, set `self.decision_evidence[pid] = {"reason": "Fare meets the minimum.", "minimum_fare": minimum}` when the rule runs. Replace the mapping each batch. Use flat JSON values and leave event identity, kind, timing and stage fields to the recorder. Existing plugins can supply actions alone.

Under **Models**, choose an existing MPCS PPO checkpoint or **Register model** with a local checkpoint path. Registration checks the model structure and platform IDs. Joint inference expects one state per platform. Mixed inference uses one learner checkpoint, one PPO platform, a supported local matcher and selected opponent policies. **Dry run** executes a small CPU inference. Use **Training** for local learning jobs, or continue using the research CLI.

## Train and evaluate a policy

**Algorithm Hub → Algorithms** distinguishes heuristics, including rule-based RL-CAPA, from deep learning. Check the decision points to see which stages the method controls. In mixed mode, platform policies select the pool action, the lineup shares a local matcher and a cooperation mechanism, and MPCS executes and settles assignments. Open **Details** in a run to see the selected versions, decision points and model reference.

1. Choose **Train** for PPO or register the [Tiny Pool learning plugin](learning-plugins.md). Select the training dataset, sources, reserved evaluation sources, arrival window, platform allocation and fleet. Built-in datasets use their available splits. For daily imports use disjoint sets of dates across all platforms or non-overlapping arrival windows. For a single table use disjoint windows. Review the actual samples on each side.
2. Choose all platforms or a mixed lineup with one learning platform. Start small with CPU and two episodes for two-platform PPO. One job reuses the prepared training orders and opening fleet. Episode seeds vary. Each joint PPO episode updates one platform in turn. The training and evaluation queues share the worker limit.
3. Return to **Training** to view the learning platform, seed, operating profit, assignment rate, reward and available losses per episode. Hover over a curve to preview an episode across all charts. Click to hold it or use the episode slider. Choose **Latest episode** to resume following updates. The optional three-episode mean uses complete observations from the selected learner. Download the snapshot, metrics and log from the job. Failed and cancelled jobs retain diagnostics. A successful job registers its validated final checkpoint.
4. Choose **Open evaluation draft** or **Models → Use in experiment** for the registered training result. Both restore the reserved data, lineup and model. Add baseline methods and evaluation seeds. Only submitted evaluation runs enter comparisons. A model's **Dry run** uses a short synthetic scenario.

The API exposes `POST /api/training/validate`, `GET` and `POST /api/training`, and `GET /api/training/{id}`. The job resource includes `GET metrics`, `GET artifacts/{name}` and `POST cancel`. SQLite stores job metadata and references. The workspace's `training/<id>/` holds the effective snapshot, log, metrics and local checkpoint artifacts. See [training verification](../workflows/train-and-evaluate.md).

## Inspect a dataset

In **Data Center**, open a dataset to inspect its version, source, spatial coverage, daily and hourly counts, parcel properties, sample, field mapping and quality report. Built-in and imported assets share this view. Older imports compute unavailable profiles from their saved orders on first access. Synthetic describes its generator. Preview the selected time window and sample limits in the builder to see how many eligible records the experiment will use.

## Investigate and share a finding

Open **Experiments → Investigate a question**. Choose a new editable example or a completed study, then choose the question. The public example uses the Synthetic workload, seed 11, Greedy and MRA with a shared random pool and fixed payment. The [CLI example](../examples/experiment.json) also includes seed 17.

In **OP gap**, choose the largest signed contribution by absolute value, the first disagreement, different actions with the same selected OP, or the same action with a different outcome. The last option compares assignment status, serving platform and physical outcome. An absent action never counts as a wait. The OP filter follows the selected posting window and ledger. Action filters use recorded decisions throughout the run. A separate group label identifies descriptive comparisons that cross a mechanism or evaluation boundary.

For **Disagreement disappears in both probes**, select a result and open its verified pair. If no pair qualifies, inspect the first divergence, choose **Probe this decision**, then run **One batch · platform policy** once on each of the two reference runs. Keep the same batch, platform, pickup and information permissions. The selector only lists a pickup when the two original actions differ and the two methods agree within each saved history.

In **Simulation**, select an order and open **Compare reads**. Try all four evidence questions or choose a single query. The result separates server readings from browser time. [Measurements](probe-performance.md) describe construction, fresh reads and reuse. Open **Order source and preparation** in the profit trace to see the origin of an attribute or [compare preparation rules](order-lineage.md) in Data Center.

With both histories visible, open **Question & findings**, enter a title and interpretation, and save. **View records** and the copied link keep the reference order and trial IDs. Another trial leaves the finding intact. **Evidence ZIP** downloads a local package. Extract the folder and open `index.html` offline. The ledger, experiment settings, chosen events and cited versions travel with the finding. A paired finding also includes the two histories. The package lists required inputs for re-execution. Review permissions and study notes before sharing any exported records.

In a new installation, **Import spec** reads the extracted `experiment.json`. The Synthetic example needs no external files. Imported datasets, networks, custom policies and learned models require the corresponding registrations. Review missing inputs before launching another run. The original Dash archives support review using the evidence present in each recording.

## Follow one decision across methods

1. In **Analysis**, click one batch or drag over several. Switch between **OP per batch** and **Assignments per batch** without changing the selection. The faded bars keep the rest of the run in view. **Full range** resets the time selection.
2. In **Simulation**, select a parcel and choose **Explain OP gap**. The trace shows each method's action in the selected batch, the assignment, later outcome, order OP and difference from its group baseline. Click an event to replay it. Changing the time window or ledger changes the credits while the trace retains the full sequence of events.
3. Use **Copy view link** to reopen the same methods, seed, filters, baselines and order in a browser connected to this workspace. The link depends on the original runs remaining available.
4. Choose **Probe this decision** or **Open saved probe**. When two compatible one-batch probes exist for the same parcel, read down one history to compare methods with the same inputs. Read across a row to see how one method responds to different histories. Expand **Compare courier inputs** to inspect the fleet before either action. Batch OP covers the entire step.

See the [AMRAS comparison and Haikou demonstration](demo-design/research/amras-comparison.md) for an example with two verified histories.

## Interpret and retain results

- OP sums local, cross-origin, cross-serving and drop-off ledger gains. Settlement and later pickup receipts share an assignment ID. Count the ledger increment once.
- AR divides pickup commitments in the selected decision frames by sampled pickups for the selected origins over the whole run. Matched, collected, unloaded and delivered describe distinct events.
- BPT averages decision processing time over nonempty batches in the evaluation profile. It varies with execution conditions. Physical travel is measured separately.
- Time filters include the first decision timestamp and exclude the end. Platform filters select the corresponding origins, fleets and ledgers. Region and parcel type restrict parcel activity and demand density. The comparison table always uses each run's full evaluation window.
- Comparison groups share the experiment, profile, target and cooperation mechanism. Statistics use the latest successful attempt per method and seed and the intersection of successful seeds across methods. With at least two shared seeds, reports show the sample standard deviation and two-sided 95% Student t interval for each method's mean. Missing seeds stay visible in the per-seed table.
- Each group defaults to its first method as the baseline. Each difference subtracts that method's value on the same seed. The summary averages these paired differences. The UI and HTML overview show AR differences in percentage points and BPT in milliseconds. The CSV, JSON and detailed HTML tables retain fractional rates and seconds.
- **OP gap** checks the sampled orders and opening fleet before pairing. It reports sample SD and a two-sided 95% t interval on paired differences for two or more shared seeds. Entries without a verifiable order link remain unattributed. Missing evidence and reconciliation differences are shown separately. An accounting contribution alone cannot establish what would have happened under another policy.

The default workspace is `output/workbench/`. SQLite stores the catalog, statuses, questions and finding references. Asset directories hold normalized inputs and quality reports. Run directories hold the snapshot, progress, log, events, metrics, summary, shared geography, compressed ten-frame blocks and a rebuildable decision index. The first frame contains the initial fleet. Experiments using built-in CLI checkpoints preserve a separate copy of the weights. Keep the workspace and corresponding MPCS version together to reproduce results.

## Limitations

Probe requires a completed reference run with its snapshot, decision evidence, available inputs and reproducible prefix. The isolated process has a 90-second time limit. Use short prefixes for interactive work. Plugins with private history cannot be replayed. A Fed-LTD reference couples its residual bidder to its local plan, which prevents substituting another policy for a complete step. Replacing a policy with RamCOM after the first batch supports pool actions only because earlier matcher draws belong to its own trajectory. One step gives no estimate of the full-run earnings effect.

Built-in city experiments depend on the original local data and road files. Reproduction uses the installed code, with the original revision recorded in the snapshot. Legacy replays use their recorded batch statistics and expose only measures present in the archive. Their final physical frame can come after the target accounting cutoff. Short demonstrations verify functionality and provide too few seeds for general performance conclusions.

For quick checks see [stage acceptance](../workflows/stage-acceptance.md) and [CLI and API validation](../workflows/experiment-validation.md).
