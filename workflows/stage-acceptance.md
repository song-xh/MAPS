# Accept a workbench stage

When a stage is ready to integrate, review its diff and run the tests for the affected behavior. From the repository root in PowerShell, set `$tests` to the relevant paths below. Use `@('workbench_tests')` once for an integrated release. Each invocation gets a fresh directory for fixtures, queues and worker artifacts.

```powershell
$tests = @('workbench_tests/test_baseline.py', 'workbench_tests/test_engine_adapter.py')
$check = (New-Item -ItemType Directory -Path "output/stage-$([guid]::NewGuid())" -Force).FullName
.venv/Scripts/python.exe -m pytest -q @tests --basetemp="$check/fixtures"
if ($LASTEXITCODE) { throw "Inspect $check/fixtures" }
```

## Select the evidence

**Engine and evaluation scope** — Use the two files above and `test_platform.py` under `workbench_tests/`. On [Synthetic Test, seed 11](../docs/regression-baseline.md), P1 has ten pickups. At 60 seconds Greedy assigns two locally and two across platforms, earning 51.0045. Rule-based RL-CAPA assigns five locally, earning 74.95. Both reach ten by frame four. The separate two-platform research fixture measures all six frames and four pickups. MRA earns 59.85 and ImpGTA 59.95.

**Imports and routing** — Run `workbench_tests/test_imports.py`. The [Riverside sample](../maps_workbench/sample/orders.csv) covers 09:00–09:05. Seed 45, a 120-second deadline and all rows give six pickups and two drop-offs across North and South. The directed route from a to b measures 225 m. The reverse trip is longer.

**Algorithms and execution** — Run `workbench_tests/test_algorithms.py` for plugins and frozen two-platform PPO inference. The fixture saves untrained weights to exercise loading. Run `workbench_tests/test_runs.py` for cancellation, retained failure details and a new run ID on reproduction. For changes spanning both entry points, use [experiment validation](experiment-validation.md).

**Replay and analysis** — Run `workbench_tests/test_analysis.py`. Compare the P1 cutoff at 60 seconds with the joint horizon at 120 seconds. Check that filtered CSV and JSON agree with the displayed metrics. For UI changes, run `npm --prefix web run build` and open the built workbench on a free local port with an isolated home.

```powershell
.venv/Scripts/python.exe -m maps_workbench.cli start --home "$check/web" --port 18060
```

Open [Replay Library](http://127.0.0.1:18060/#replays) when the saved Shanghai preset is available. In RL-CAPA, select P1 #283 at Auction, frame 48. P3 wins and P1 pays 3.30. Jump to the frame 54 pickup receipt and verify P1 utility of 7.70. Without city files, use the two-pickup fixture in `test_engine_adapter.py` to verify the frame 6 assignment and frame 10 receipt. End the local session with Ctrl+C.

Report the revision, scope, outcome and evidence path. Flag unavailable local samples separately. For a failure, include the smallest reproducing input, expected and observed values and the affected stage.

## City presets and map interaction

Open **City presets** in a draft with custom seeds. Choose **Scenario only** and verify that the seeds survive. **Use full preset** for Shanghai should show 100 couriers per platform, P1, five methods, seed 11 and 216 frames. The original archive contains 7,125 eligible orders. Change the arrival window and confirm the eligible counts update for the new interval. Open the saved replay, check P1 #283 as above, then resume the draft.

For dense frames, open a numbered group, select a courier and inspect its platform and route. Toggle the courier layer from the legend and the platform from the selector. Repeat on the Canvas renderer with WebGL disabled. In **Focus view**, Escape should dismiss the layer picker before leaving the expanded view.

## Daily data, allocation and history

Run the HTTP checks in `test_catalog.py`, `test_daily_imports.py`, `test_allocation.py` and `test_history.py`. In two browser tabs, import a disposable dataset, check its source-day totals and delete it. Both lists should update. A referenced dataset stays protected while its experiment is in the recycle bin. On a disposable two-seed experiment, remove one run and inspect the remaining observation in Analysis. Restore it after restarting the workbench.

Follow the [full Haikou procedure](../docs/workbench.md#haikou-full-dataset). May 8 has 55,274 accepted orders. With partition seed 42 and a 60/40 split, the 09:00–10:00 window yields 1,276 pickups and 553 dropoffs for P1, 863 and 383 for P2. For separate dates from 16:00–17:00, expect 2,417 and 1,009 for P1 and 2,670 and 1,178 for P2. Check the 50 sampled orders in each replay and reconcile the run ledger.

## Review external sources

Run `python -m pytest -q workbench_tests/test_order_sources.py workbench_tests/test_network_sources.py workbench_tests/test_import_review.py workbench_tests/test_zero_fare.py`. Inspect an unfamiliar sheet and an extensionless file together. Check distinct mappings after reinspection. Save and reload a template. Confirm that an explicit network survives navigation, an ambiguous sample requires selection and a new road network can be added from the order wizard.

Follow the [New York procedure](../docs/workbench.md#new-york-trips). Check 4,574 distinct first-column values and 15,514 repeated occurrences with zero exact repeats. Confirm that both the accepted count and source day survive a reload. Switch a weighted three-platform draft back to two source platforms on a dataset with two known owners. Only P1 and P2 should remain. For the New York short run, verify 50 distinct orders, 216 frames, entry into the second replay chunk and a matched reconciliation. Reuse the exported design with the CLI in the same test workspace.

## Archived Haikou sample

1. Open the previously saved 514-order sample. Review the directed graph and source-to-platform mapping. Expect 186 pickups and 78 drop-offs for P1, 181 pickups and 69 drop-offs for P2.
2. In the builder, narrow arrivals to 09:00–09:01 and request 1,000 pickups per platform. The preview caps the counts at 44 and 43. Restore the full window and set ten pickups, two drop-offs and five couriers per platform. Use 18 capacity units, 36 km/h, 4 km, 720 seconds, 0.3 revenue share and 20-second frames. The joint preview should show 24 orders and 51 frames ending at 09:17.
3. Enter seeds 11 and 42. Add MRA to Greedy, align their payment rules and save the spec. Run the four combinations. Compare the catalog and first-frame vehicles within each seed.
4. In **Compare runs**, inspect both seeds. Per-seed differences should use Greedy as the baseline. Open a run, select a parcel and switch methods at the same seed. Check that the frame and parcel stay selected. Follow the auction and settlement events.
5. Reproduce Greedy at seed 11. Check event order and economic values apart from timing, then export the comparison. The new attempt should replace the prior observation in the statistics, keeping two shared seeds. Check the CSV and JSON deltas against the HTML overview, converting rate fractions to percentage points and seconds to milliseconds.
