# Locating a decision for a policy probe

On the [four-method Haikou case](../workflows/stage-acceptance.md#compare-pool-decisions-and-profit), the first timeline query after an index build took **7.4 ms** with in-process reuse and **129.2 ms** with file reads. All 96 decision times, method cells, disagreements, account deltas and diagnostics agreed with the original replay scan.

## Four evidence queries

With a reusable index, the four Haikou methods read **7 of 40 replay blocks** for the commitment and receipts of P2 #03. All four answers agreed across the scan, build, fresh open and repeat in each of three trials. The [comparison](../maps_workbench/query_evidence.py) checks all recorded actions and method states for the first divergence, the parcel's time-ordered decisions and events, the run-local assignments and receipts, and the platform and order credits for OP. The OP window covers both platforms from 09:02:40 inclusive to 09:06:00 exclusive. The sequential OP reader reconstructs the ledger from `events.jsonl`. The indexed reader projects commitment and delivery credits from the corresponding replay frames. Receipts add no OP.

In **Simulation → Compare reads**, select one question or all four. The parcel defaults to the first divergence and follows the selected matrix row. **Run comparison** pins the displayed attempts for the scan, index lookup and repeat. Expand a result to inspect the records and measurements. Server times include any work to build missing indexes. Browser time spans the click through rendering the comparison. The independent benchmark below starts each question on its own workspace copy without derived indexes.

| Question | Scan (ms) | Build and query (ms) | Open (ms) | Repeat (ms) | Build alone (ms) | Added bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| First divergence | 345.5 | 221.8 | 205.5 | 9.3 | 201.7 | 46,700 |
| Parcel history | 242.5 | 189.1 | 39.9 | 15.5 | 160.5 | 40,041 |
| Commitment and receipts | 237.9 | 211.2 | 36.6 | 18.8 | 192.4 | 40,037 |
| Window OP | 141.2 | 129.6 | 41.7 | 2.2 | 122.8 | 13,952 |

Values are medians. The parcel and commitment lookups share a directory when run together. The first build of each in isolation reads all 40 blocks to create the directory and then opens the matching detail blocks. Opening an existing index decodes 40 timeline partitions for the first divergence, one directory per run for parcel and commitment queries, or eight OP partitions for the window. A single batch query uses only the initial fleet partition and the requested partition, which can coincide.

| Question | Scan bytes | Build and query bytes | Open bytes | Repeat bytes | Replay blocks on repeat |
| --- | ---: | ---: | ---: | ---: | ---: |
| First divergence | 1,255,872 | 1,255,872 | 46,700 | 0 | 0 |
| Parcel history | 455,361 | 549,670 | 98,798 | 94,309 | 8 |
| Commitment and receipts | 455,361 | 540,145 | 89,269 | 84,784 | 7 |
| Window OP | 1,691,399 | 894,820 | 13,952 | 0 | 0 |

<details>
<summary>Server query times from three trials in order (ms)</summary>

| Question | Scan | Build and query | Open | Repeat |
| --- | --- | --- | --- | --- |
| First divergence | 355.7, 345.5, 319.0 | 217.8, 221.8, 233.6 | 205.5, 225.0, 168.2 | 9.3, 10.0, 9.2 |
| Parcel history | 228.4, 301.0, 242.5 | 210.8, 189.1, 175.7 | 39.9, 39.9, 37.3 | 15.5, 20.0, 12.2 |
| Commitment and receipts | 237.9, 255.5, 225.5 | 202.8, 215.0, 211.2 | 44.2, 36.6, 34.5 | 18.8, 20.2, 18.8 |
| Window OP | 170.3, 141.2, 129.8 | 130.5, 129.6, 127.1 | 38.6, 42.3, 41.7 | 2.2, 3.3, 2.2 |

</details>

Run the [isolated benchmark](../maps_workbench/query_benchmark.py) with Python 3.12 and `PYTHONHASHSEED=11`. Use a seed 11 run from the four-method experiment. The command selects the other attempts once, scans each copy before building, and opens the copy in a separate process for the last two measurements. Its JSON includes each sample, medians, diagnostics and the cited run IDs. Use `--parcel` to select a different order or `--platform` to restrict OP.

```shell
python -m maps_workbench.query_benchmark RUN_ID --start-s 32560 --end-s 32760
```

In the first 60 frames of the Shanghai RL-CAPA archive, P1 #283 earned 7.70 at batch 48 with a 3.30 payment. Both receipts appear at batch 54. A repeated lookup read two blocks (2,610,923 bytes), compared with six blocks (6,783,772 bytes) for the scan. The archive names the assignment only on the receipt. The viewer labels the link to the award by parcel.

## Timeline query work

The timeline reads a catalog and ten sealed partitions per method. In a separate profile of the first indexed query after building, 44 file opens took 189 of 212 ms. JSON decoding took 4 ms and gzip decompression about 1 ms. The scan read 40 replay blocks and four shared files.

| Query | Replay blocks | File bytes before | File bytes with reuse | Before (ms) | With reuse (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Build and query | 40 | 1,255,872 | 1,255,872 | 325.2 | 323.5 |
| Query immediately after build | 0 | 46,700 | 0 | 129.2 | 7.4 |
| Scan replay | 40 | 1,255,872 | 1,255,872 | 94.4 | 100.7 |
| Open an existing index in a fresh process | 0 | 46,700 | 46,700 | 16.6 | 17.7 |
| Repeat in that process | 0 | 46,700 | 0 | 50.8 | 44.9 |

Both builds wrote 46,700 bytes. Index construction accounted for 309.9 and 309.1 ms respectively. The other queries wrote nothing. `index_bytes` measures the compressed records used or built. `index_read_bytes` counts index file payloads read by the application. `bytes_read` includes those payloads and the replay input.

To reproduce, use Python 3.12 with `PYTHONHASHSEED=11` and an isolated copy of the workspace database and four seed 11 run directories. Omit the derived `index` directories. Select the runs with `study.select_runs` and use `Trajectory(root, selected, scan, experiment).navigation()` with `scan` set to false, false and true in order. In a fresh process, query the same existing index twice. Compare the entire response except `stats`. The sample uses Greedy, MRA, ImpGTA and RL-CAPA, with 96 frames per method. The [trajectory tests](../workbench_tests/test_trajectory.py) cover replacement, missing blocks, delayed receipts and a running publication.

## Where reuse applies

The [frame index](../maps_workbench/frame_index.py) retains the compressed bytes of recently read or published catalogs and sealed partitions. It checks file modification times against both the source and the remembered version. A missing or stale partition rebuilds from its replay block. The live tail and explicit scans read the publication directly. Each request decodes its own rows. Up to 128 files of at most 128 KiB each fit within 16 MiB of compressed payload per process.

The local `fairness` project gives two useful precedents. In `workflows/aftd-full30.md`, a Chengdu batch had 30,912 distinct bid subsets. Sharing exact rankings on fixed candidates preserved the allocation and fairness trajectory. In `ADCTA/trainer.py`, calibration reuse depends on the same starting window and every preceding market action. The first result motivates timing repeated operations on fixed inputs. The second defines a boundary for probe execution.

## One executable batch

Restoring the Greedy run at batch 9 (09:02:40) took 717.8 ms. Scenario preparation accounted for 653.7 ms, including 21.1 ms to load the road artifact. Verifying the recorded action, execution and ledger in an isolated branch took another 92.5 ms including its prefix. The two paths executed 17 steps in total, eight to reach each decision boundary and one to verify the batch.

The [probe reader](../maps_workbench/probe_replay.py) prepared the scenario once. Two calls to `RoadNetwork.fork_runtime` shared the read-only graph arrays and kept independent routing caches. The two reads of the recorded block took 3.1 ms combined. For longer probes, measure scenario preparation and prefix execution separately before choosing additional state to reuse. A repeated map position alone leaves load, pending orders, policy history and random state unresolved.

## A controlled demand experiment

Demand hotspots change dispatch. In `fairness/ADCTA/adcta3/simulation/hotspot.py`, each platform counts recent arrivals by cell, ranks high-demand cells by arrivals divided by one plus local supply and directs idle workers along the road network. The Chengdu experiment used 600 seconds of history and updated targets every 200 seconds. Its first movements and assignment differences appeared in batch 11 (`ADCTA/runs/adcta3-chengdu-road/README.md`).

The [probe inputs](../maps_workbench/probe_trial.py) count each distinct pickup observed by the selected platform in the preceding 600 seconds, including the current observation. Regions use the existing MAPS partition. Supply counts only idle couriers with no load or route. The workbench shows the five highest ratios and the report includes every region with observed demand. Reading this table leaves the fleet in place.

In the Haikou Greedy run at 09:03:20, P2 had seen two pickups in R43 and one in R33. Four of its five couriers were idle with no load or route. P1 had seen no pickups. With [repositioning](../mpcs/core/Reposition.py) enabled, three P2 couriers headed toward R43 and one toward R33. P1 held its idle couriers in place. The first changed match occurred at batch 29, followed by a pool action difference at batch 31.

In the [Haikou comparison](../workflows/stage-acceptance.md#compare-controlled-haikou-variants), seed 11 incurred 32.0720 km of guided travel and seed 42 incurred 59.8590 km. Mean OP increased by 7.1047. Subtracting guided travel at 0.5 per km gave a mean difference of −15.8781.

## Limits

The four-query measurements use three observations per path on Windows. The separate timeline and Shanghai measurements use one observation per path. The operating system's file cache remained active, so the order of scans and builds can affect their relative times. Query time excludes process startup, copying, run selection, HTTP serialization and policy execution. Bytes count application file payloads and exclude SQLite metadata and file status checks. The live tail is read directly. Window reconciliation requires completed workbench runs with raw events. Two short Haikou samples exercise the repositioning comparison. The adjusted differences have opposite signs and a wide 95% interval.
