# From a profit gap to two verified histories

In a new four-method Haikou experiment, two pickups account for **79.61%** of the signed MRA minus Greedy profit gap. On one of them, the two methods choose different actions in the recorded runs and agree under each of two fixed histories. A reproducible synthetic case gives the opposite result.

## Open a study

In **Experiments → Investigate a question**, enter “Can the same pickup lead to a different decision when we hold the history fixed?” Keep full-platform evaluation. For a public trial use **Test an alternative decision**. For Haikou use the [daily source workflow](../docs/order-lineage.md) and the directed city graph. The local run used the full registered 31-file dataset with a short sample.

| Control | Haikou setting |
| --- | --- |
| Allocation | Both platforms use May 8, 2017, split by weight 60 to 40. Partition seed 42, sample and run seed 11. |
| Input | Asia/Shanghai, arrival in column 2, GCJ-02 to EPSG:4326, 1,000 m limit. Import seed 42, pickup probability 0.7, generated fare and capacity. |
| Workload | 09:00–09:20 arrivals, 10 pickups and 2 drop-offs per platform. Deadline 720 s, step 20 s. Evaluation ends at 09:32 after 96 batches. |
| Supply | 5 couriers per platform, 30 units each, 36 km/h, 4 km service radius, sharing rate 0.3. |
| Methods | Greedy with `pool-random`, MRA, ImpGTA and rule-based RL-CAPA. Keep the last method in its own payment group. ImpGTA can inspect future orders. |

Review the parameters, run all four methods and open **Analysis**. Choose P1 and drag across batches 11–41 to select [09:03:20, 09:13:40). Open **Explain OP gap**. The selected recipient and boundaries follow the investigation. Greedy receives 68.8463 and MRA receives 58.9370. Select P1 #07. Its −8.6359 contribution and the other entries’ −1.2734 explain the −9.9093 difference.

Follow Greedy’s B57 pickup. **Back to B41** retains the selected postings. **Extend window** includes B57 and changes the P1 totals to 95.1668 and 85.2576. The difference happens to be unchanged. Check both totals before resetting to the full time range and all ledgers.

## Follow the money and the clock

The new runs recorded 209.3918 OP for Greedy, 185.9856 for MRA and 209.3918 each for ImpGTA and rule-based RL-CAPA. Subtract unrounded amounts. MRA minus Greedy totals **−23.4063**. Grouping by earning platform gives −19.9071 for P1 and −3.4992 for P2. Grouping by order gives the decomposition below. These are two views of one ledger.

| Order | Greedy | MRA | Signed contribution |
| --- | --- | --- | ---: |
| P1 #10 | Local B59, collected B78 | Released B59, expired B94 | −9.9978 |
| P1 #07 | Local B41, collected B57 | Released B41, expired B76 | −8.6359 |
| Other orders | | | −4.7726 |

Use **Largest absolute contribution → Show first** for #10, then **Next order** for #07. Open **Order source and preparation**. The selected order came from row 6477 of `order_20170508`, 47.528 m from the matched road node. Its fare was generated as 10.31, with a five-unit load.

Choose **Different actions · same selected OP** for P2 #03. This is the first pool divergence across the four methods. Greedy releases and commits at B9, with pickup at B15. RL-CAPA waits at B9, commits at B14 and collects at B20. Both credit 7.5460 to the origin and 2.5560 to the serving platform, including the 3.2340 transfer exactly once on each side. The order yields 10.1020 in both runs. The payment mechanisms differ.

## Challenge the interpretation

In **Simulation**, locate P1 #07 at B41. Select a map method and inspect the four decision columns. Select **Greedy / MRA**. The first pool difference is now B41. Change the axis to assignment. P2 #02 already changes couriers at B9. At B41 use **Decision timeline** to inspect P1 courier 1. Its commitments to P1 #02 and #03 lead back to B15 and B34. Both methods chose LOCAL at both times, assigning courier 2 under Greedy and courier 1 under MRA.

In **Compare reads**, select a courier and run all available questions. Each answer links back to its physical batch. Return to all methods to see the earlier B9 divergence. Q4 and Q9 constrain earnings by decision time and recipient. The remaining queries follow observed evidence across the run. The [read measurements](../docs/probe-performance.md) show differences between a new index, opening it again and repeating a query.

Open **Explain OP gap → Probe this decision**. Use **One batch · platform policy**, target P1 and save a trial with Greedy as the reference. Keep future access disabled for the two-method check. Repeat with MRA as the reference. Each trial verifies the preceding 40 batches and reproduces the original batch before applying the alternative.

| Compared input | Greedy action | MRA action | Whole-batch OP for each |
| --- | --- | --- | ---: |
| Greedy history | LOCAL | LOCAL | 8.6359 |
| MRA history | RELEASE | RELEASE | 0.0000 |

**Compare courier inputs** shows courier 1 with 30 free units and no stops on the Greedy history. On the MRA history the same courier has 24 free units, one stop and 2.163 km remaining on the current leg. The trial substitutes P1's policy and local matcher. Other platforms and the cooperation rule stay fixed.

Return to **OP gap → Disagreement disappears in both probes → Open verified pair**. Save the pair in **Question & findings**. Reopen its link in another browser and switch languages. The acceptance run added a third trial for the same pickup and batch. A new browser reopened the original Greedy and MRA histories in their saved order. The two outcome links led back to Greedy B57 and MRA B76 respectively.

## Change one dispatch

Select Greedy, P1 #02 and B15. In **Short branch**, select a feasible replacement for courier 2, choose courier 1 and end at B41. Replaying the preceding 14 batches and all 27 control batches verifies the reference. Only the initial assignment changes. System OP for B15–41 moves from 76.9033 to 78.1862. P1 gains 1.2829, P2 stays at 8.0570 and three orders are affected.

In B41 courier 1 has 24 free units in the branch. With no remaining stop the algorithm still chooses LOCAL on #07. The order requires five units. The observed MRA route differs. **Check branch ledger** reads the branch’s own entries. A separate controlled variant is needed to change the policy across the run.

## Inspect a handoff

On the archived Haikou seed 42 select **Same pool action · different handoff** and P1 #04. Both methods release at B11. At B15 MRA assigns P2. The origin receives 7.4130 from a 10.59 fare after a 3.1770 transfer. P2 earns 1.6846 after 1.4924 of travel. The B34 receipts add no further OP. The order unloads at B43. Under Greedy it expires at B46. Expand the order history to see every auction attempt.

In **Analysis**, switch the flow width between pickup count and payment. Select a link to open its assignments. A heat cell lists arrivals under the chosen region and type. Open one row to inspect its location. These spatial filters leave the recipient ledger intact.

## Audit the package

Extract **Evidence ZIP** into another directory. Disconnect the browser and open `index.html`, then `histories.html` and `ledger.html`. Follow the run and assignment references into `events.jsonl` and `ledger.csv`. The package contains selected evidence. Use each original run's full event stream for an independent system total.

For the Haikou acceptance run, four indexed queries agreed with scans. The first divergence, order history, assignment and receipts, and OP window are checked separately in `queries.json`. See [query measurements](../docs/probe-performance.md) for build and reuse costs. Independent reconstruction matched the API and export across 768 platform ledger entries, 96 order totals and 57 events for the three highlighted orders. Sum the four utility components in each `ledger_delta`. Order credits explain this total. Receipts document later execution without adding profit.

For a self-contained rerun, extract the public synthetic package and run from the project root with a new output directory.

```sh
python -m mpcs experiment --spec public-offline/experiment.json --output output/public-repeat
```

The public study used four platforms with ten pickups and two couriers each, seed 11. The clean rerun recovered Greedy 584.75 and MRA 598.50. At B2 on P1 #04, Greedy releases and MRA chooses local dispatch under **both** histories. This contrast can be inspected without access to city assets.

## Interpretation

These are short functional examples with a single seed. Haikou trips are adapted into logistics tasks. Full Haikou reruns need the compatible local dataset and graph. The one-batch results establish how an action changes under two observed histories. They cannot establish the effect of a single courier attribute or predict profit over the rest of the run. For an input sensitivity experiment, compare [reviewed versions](../docs/order-lineage.md) and check the sampled rows and initial fleets.

## R0–R5 acceptance · 2027-01-01

The clean application revision `c8183a3` produced the four Haikou runs, two public Synthetic runs per seed and the Shanghai archive export. The Haikou UI imported 31 headerless files and a directed GraphML network into a separate workspace. The importer saw 186 calendar dates in the timestamps. File names alone do not describe the observed days.

| Import result | Count |
| --- | ---: |
| Raw orders | 3,526,555 |
| Duplicate records | 40,053 |
| Unmatched points | 12,797 |
| Retained orders | 3,473,705 |
| Retained on 2017-05-08 | 55,274 |
| Input / retained network nodes | 10,397 / 10,321 |
| Retained directed arcs | 23,186 |
| Offline name anchors | 6,707 |

The full UI import and first submission took 529 seconds on this machine. For the release run we used a private copy of these registered assets. We set the local graph path in the copy’s Parquet metadata and checked that every table’s rows stayed identical. The short experiment kept the selected day, proportions, clock, quotas, seeds and fleet above. The observation period covers 96 batches per method. Input and output files are local.

| Method | Run prefix | Future access | System OP | P1 B11–41 | P1 B11–57 |
| --- | --- | --- | ---: | ---: | ---: |
| Greedy | `a8a3d20a` | No | 209.3918 | 68.8463 | 95.1668 |
| MRA | `df13c7ce` | No | 185.9856 | 58.9370 | 85.2576 |
| ImpGTA | `7b420499` | Yes | 209.3918 | 68.8463 | 95.1668 |
| RL-CAPA | `17a56057` | No | 209.3918 | 62.1041 | 97.7228 |

[The replay check](../workbench_tests/verify_haikou.py) ran each frozen input again. It compared the event sequence excluding computation time, summed all four operating utility components independently, then matched order credits to 768 platform postings and all four system totals. Both P1 #07 at B41 and #10 at B59 gave LOCAL for both policies on Greedy’s history and RELEASE for both on MRA’s history. Whole-batch earnings were 8.6359 and 9.9978 respectively on Greedy’s history and zero in the two MRA-history trials. These trials used no future-order access.

The [browser check](../workbench_tests/browser_investigation.py) followed a heat cell to a parcel that arrived after B14 opened. It traced P1 #07 outside the window, extended and restored it, inspected the preceding commitments, checked the nine answers against sequential reads and independently reopened a Chinese view. The branch ledger for B15–41 agreed with its 27 published frames. The saved branch `2cb94ce8` changed the three recorded histories of P1 #02, #03 and #07, with 15 unfinished orders on both sides.

Using **Reproduce** created Greedy attempt `390378c5`. Its complete event stream matched `a8a3d20a` after excluding timings. In a second browser, finding `f4733be0` still opened its original ordered references, P1 #07 and [09:03:20, 09:13:40). English WebGL and Chinese Canvas displayed offline road labels at B41. The extracted Haikou report preserved the ledger window, verified histories, source row and both contribution charts. A separate archive exercise confirmed that adding a third compatible trial retained the pair, and hiding a referenced trial required an explicit replacement.

The [performance report](../docs/probe-performance.md) uses separately timed archive and scale experiments.

The public runs used seeds 11 and 17. Fresh workspaces produced identical Greedy totals of 584.75 and 584.60 and MRA totals of 598.50 and 598.40. On Synthetic P1 #10, both methods released at B3. The assigned courier came from P2 at B3 under Greedy and P4 at B4 under MRA. For Shanghai P1 #283, the archived payment of 3.30 and origin utility of 7.70 at B48 linked to the B54 receipt. The nine available batches in its chain matched the exported evidence. Both packages opened offline at 1366 × 768 and 1920 × 1080.

### Local reproduction

With an isolated workbench running, the [UI import script](../workbench_tests/browser_haikou.py) accepts `--orders`, `--graph` and `--url`. Use `--dataset` to reuse the registered input for a short run. Pass the resulting experiment ID to `verify_haikou.py`, recording the output with `--output`. Pass the Greedy run ID and that file via `--checks` to `browser_investigation.py`. All three commands accept the same workbench URL.

### Limits

This is a functional study on adapted travel records. Use the [public experiment](../examples/experiment.json) without city inputs. Shanghai has no complete per-order log. The archived report exposes the available trace and batch ledger. The [live script](../docs/vldb-2027/walkthrough.md) still needs an independent first-time visitor and a listed author to narrate the submission. Author details and final submission remain with the authors.
