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

## Compare pool decisions and profit

Use **Investigate a question** with the [full Haikou import](../docs/workbench.md#haikou-full-dataset) and its directed network. Choose joint evaluation. Assign the May 8, 2017 source to both platforms in Asia/Shanghai. Set P1 and P2 shares to 60 and 40, partition seed 42 and arrivals from 09:00 to 09:20. The preview contains 742 pickups and 292 drop-offs. Sample ten pickups and two drop-offs per platform. Use five couriers per platform, capacity 30, 36 km/h, radius 4 km, share 0.3, deadline 720 seconds and 20-second frames.

Select Greedy with random pooling, MRA, ImpGTA and RL-CAPA in that order, with seeds 11 and 42. Expect eight successful runs of 96 batches each. The first three methods share fixed payments in the random pool. ImpGTA can observe future orders. RL-CAPA uses regional fixed payments and has a separate baseline.

| Seed | First differing batch | Parcel-batch disagreements | Greedy OP | MRA OP | ImpGTA OP | RL-CAPA OP | MRA minus Greedy |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 11 | 9 | 7 | 209.3918 | 185.9856 | 209.3918 | 209.3918 | −23.4063 |
| 42 | 4 | 12 | 124.9520 | 124.3548 | 124.9520 | 124.9520 | −0.5972 |

1. Reload during the queue. Pause on a published batch and allow another method to catch up. Confirm the matrix can update its first disagreement while retaining the current batch. Check that a method awaiting a frame shows its status.
2. Open **First pool divergence** on seed 11. At 09:02:40, P2 #03 is RELEASE for Greedy, MRA and ImpGTA, and WAIT for RL-CAPA. Switch the map to RL-CAPA and inspect the score 8.624, threshold 6.6052 and lack of a feasible insertion. Greedy commits in batch 9 and receives confirmation in 15. RL-CAPA commits in 14 and receives confirmation in 20. Each transfer is 3.234. Both trajectories earn 10.1020 on this order.
3. Open **Explain OP gap**. The seed 11 MRA difference consists of −19.9071 on P1 and −3.4992 on P2. P1 #07 and #10 expire under MRA and contribute −8.6359 and −9.9978. The shared two-seed mean is −12.0017. Switch the baseline to MRA and verify the opposite sign for Greedy.
4. Save a finding with the selected order. Restart the workbench and reopen it in a fresh browser. Export HTML, CSV and JSON. Check all four actions and selected earnings. Follow a batch link from the HTML table back to the corresponding method, stage and parcel.
5. Independently group `events.jsonl` by frame and parcel, counting only distinct recorded `decision` actions for the same order. Sum the four utility components of `ledger_delta` by platform and frame. For this sample the total also equals the sum of committed fares less frozen costs, with zero unattributed earnings. Compare unrounded amounts against the exports.

### Query work

Compare `GET /api/runs/{id}/trajectory` with `?scan=true` under identical selection. To measure index construction, use an isolated copy of the workspace with the original blocks and no derived index. Compare the time-aligned cells and divergences. The reference measurement below uses the four seed 11 runs in one process. Times describe one observation per path.

| Path | Replay blocks read | Input bytes | Index bytes written | Query ms |
| --- | ---: | ---: | ---: | ---: |
| Build and query | 40 | 1,255,872 | 46,637 | 357.8 |
| Reuse index | 0 | 46,637 | 0 | 130.6 |
| Scan replay | 40 | 1,255,872 | 0 | 101.7 |

The three timelines agreed. Building the partitions took 341.5 ms of the first query. The small indexed read consumed fewer bytes and took longer than the sequential scan. These figures measure a short functional case on a local filesystem.

### Other sources and protocols

Use the imported New York trips and network on 2016-01-01 from 08:00 to 08:02 in the registered Asia/Shanghai time zone. Use the same shares and partition seed, seven pickups, one drop-off and two couriers per platform, speed 72 km/h, a 30-second step and 720-second deadline. At seed 11, Greedy with random pooling and MRA first diverge in batch 4 on P2 #03. Greedy releases it and MRA keeps it local. The 28-batch totals are 129.9569 and 135.1771.

For an archived target demo, follow Shanghai P1 #283 from the batch 48 commitment to the batch 54 receipt. Payment is 3.30 and origin earnings are 7.70. Keep the original accounting cutoff. For the bundled workload, use `test_engine_adapter.py` for competing bids, candidate draws and receipt timing. Use `test_algorithms.py` for a plugin and frozen CPU inference.

For local checkpoint coverage, use Synthetic with two platforms, five pickups each, seed 11, a one-minute arrival window, 10-second frames and a 120-second deadline. Register `examples/threshold_policy.py`. Run Greedy, PPO with `ppo-cli` and Fare threshold together. Run a separate mixed lineup with P1 using `mixed-cli` and P2 using MRA. Both episode 2 checkpoints complete 18 batches in this configuration. Verify the recorded actions, absent rule explanations for action-only methods and the agreement of ledger and summary amounts.

## Probe one Haikou batch

Run `workbench_tests/test_probe_replay.py` and `workbench_tests/test_probes.py` in a fresh fixture directory. These cover changed capacity at an unchanged vehicle location, altered earlier decisions, missing evidence, a changed ledger, shared matchers, target mode, export and reference deletion.

Create a fresh experiment with the [Haikou configuration above](#compare-pool-decisions-and-profit) and seed 11 only. Use the registered full dataset and directed GraphML. Ask whether Greedy and MRA still disagree about P1 #07 given the same earlier observations. From the 1,034 eligible orders the experiment samples 20 pickups and four drop-offs. All four runs should complete 96 batches. Preserve the run files, experiment metadata and OP gap response for comparison.

1. In **Simulation**, open the first divergence at 09:02:40, batch 9, P2 #03. Use the Greedy reference in **Probe**. Select **Pool actions**, add LocalSum and Fed-LTD, and allow future orders for ImpGTA. Greedy, MRA, ImpGTA and Fed-LTD release. RL-CAPA and LocalSum wait. No branch has an end-of-step outcome. Recent demand shows two pickups in R43 and one in R33.
2. Select P1 #07 at 09:13:20, batch 41. Choose **One batch · platform policy** and allow future orders. Run once per reference in the table. Verify the first 40 batches and the original step before interpreting the alternatives.

| History | Greedy | MRA | ImpGTA | RL-CAPA | Immediate OP |
| --- | --- | --- | --- | --- | ---: |
| Each method's recorded run | LOCAL | RELEASE | LOCAL | LOCAL | Varies by run |
| Greedy reference | LOCAL | LOCAL | LOCAL | LOCAL | 8.63586219 |
| MRA reference | RELEASE | RELEASE | RELEASE | WAIT | 0 |

3. Return to **Recorded batch**. The Greedy run collects this order in batch 57. The MRA run expires it in batch 76. These later observations belong to the original trajectories.
4. With Greedy at batch 31 on P2 #06, select **One batch · global mechanism** and replace random pooling with the paper auction. The actions and P1 courier 03 agree. Payment changes from 3.453 to 3.4512735. P1 earns 0.0017265 less and P2 earns the same amount more. Combined immediate OP remains 10.94686905.
5. Export the four probes as HTML, CSV and JSON. Independently read `events.jsonl` for each reference. Match the selected platform's decisions to its control actions. For complete steps compare all control events except `batch_timing`. Sum the `ledger_delta` entries per branch and compare them with immediate OP. Confirm the four original runs and the OP gap response are unchanged.
6. Restart the server. Open a saved HTML file offline, inspect the payments and use **Reopen this probe** with the server running. The four saved records should still agree with their JSON exports. In this short experiment, all 68 original run files remained byte-identical. The four whole-run ledger totals in method order were 209.391850, 185.985592, 209.391850 and 209.391850.

## Compare controlled Haikou variants

Copy the [Haikou experiment](#compare-pool-decisions-and-profit) with the full dataset, 09:00–09:20 arrivals, two platforms and seeds 11 and 42. Confirm 24 of 1,034 available orders per run. Select only Greedy with random pooling and unlimited detours. Use [Add variant](../docs/workbench.md#compare-controlled-variants) four times. Review five conditions × two seeds. Each run has 96 frames through 09:32.

| Change from baseline | Δ OP at 11 | Δ OP at 42 | First changed match at 11 / 42 |
| --- | ---: | ---: | --- |
| Maximum detour to 1.5 km | −110.4077 | −59.5027 | 5 / 3 |
| Couriers per platform from five to six | +0.6794 | +37.0619 | 48 / 12 |
| Random pool to paper auction | 0.0000 | 0.0000 | Neither |
| Idle courier repositioning to recent demand | −18.1068 | +32.3161 | 29 / 21 |

1. In **Variants**, check baseline OP of 209.3918 and 124.9520. Both seeds should contribute once to each comparison. Compare the catalogs in `shared.json.gz` and the opening vehicles in the first replay chunk. Only the supply intervention changes the initial fleet. Sum the `ledger_delta` profit by platform and compare with each run summary.
2. Select the paper auction at seed 11. Follow the changed payment in batch 9 for P2 #03. The transfer to P1 falls from 3.234 to 3.232383. Across the full run P1 earns 0.0033435 less and P2 earns the same amount more.
3. Select repositioning at seed 11. Open the first movement at batch 11. Four P2 couriers head to R43 and R33. Inspect a courier and enable the ten-minute pickup heatmap. Switch to seed 42, reopen the first match change in batch 21 and switch the map to Baseline. The matrix retains five conditions.
4. Sum `reposition` distances and costs by run. The two seeds travel 32.0720 and 59.8590 km under guidance. Expirations change from 2 to 3 and from 10 to 7. Δ OP after guided cost is −34.1428 and +2.3866. Its mean is −15.8781 with a 95% t interval of [−247.9532, 216.1970]. Use this two-seed case to test the sign reversal and the cost calculation.
5. Save the finding, reproduce the guided condition at seed 11 and reopen the finding. Compare actions, assignments and OP against the original run. Check ten pinned source IDs in JSON, eight pairs in CSV and the batch 11 link in the offline HTML report.

For a separate lineup test, keep P1 on MRA and switch P2 from RL-CAPA to LocalSum. At seed 11 the first different pool action is P2 #03 in batch 14. For frozen inference, pair the episode 2 PPO checkpoint with a compatible release-biased test checkpoint. Check P2 #01 in batch 5 for LOCAL and RELEASE. This fixture exercises model selection and provides no estimate of model quality.

## Archived Haikou sample

1. Open the previously saved 514-order sample. Review the directed graph and source-to-platform mapping. Expect 186 pickups and 78 drop-offs for P1, 181 pickups and 69 drop-offs for P2.
2. In the builder, narrow arrivals to 09:00–09:01 and request 1,000 pickups per platform. The preview caps the counts at 44 and 43. Restore the full window and set ten pickups, two drop-offs and five couriers per platform. Use 18 capacity units, 36 km/h, 4 km, 720 seconds, 0.3 revenue share and 20-second frames. The joint preview should show 24 orders and 51 frames ending at 09:17.
3. Enter seeds 11 and 42. Add MRA to Greedy, align their payment rules and save the spec. Run the four combinations. Compare the catalog and first-frame vehicles within each seed.
4. In **Compare runs**, inspect both seeds. Per-seed differences should use Greedy as the baseline. Open a run, select a parcel and switch methods at the same seed. Check that the frame and parcel stay selected. Follow the auction and settlement events.
5. Reproduce Greedy at seed 11. Check event order and economic values apart from timing, then export the comparison. The new attempt should replace the prior observation in the statistics, keeping two shared seeds. Check the CSV and JSON deltas against the HTML overview, converting rate fractions to percentage points and seconds to milliseconds.
