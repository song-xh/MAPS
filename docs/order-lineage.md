# Trace an order and compare preparation rules

In **OP gap**, select an order, then expand **Order source and preparation**. The record links a run and parcel to a dataset version, table or worksheet and source row. Files with identical names have separate table numbers. The original order ID is a field on that row and can recur.

Compare the source values with the mapped columns, local clock, service point, graph version, node and matching distance. The field table distinguishes a supplied zero, a missing cell, an unmapped column and a generated value. The import seed controls generated attributes. The partition seed controls daily allocation. The run determines sampling and the initial fleet. Synthetic orders show their generator pool, quotas and graph nodes.

New daily imports store the mapped source values in local Parquet partitions. An older import can use its original file when a recorded row is available. The panel labels values read from that file. A recording without a source reference reports the missing link.

## Compare two versions

In **Data Center**, choose a registered daily import and expand **Copy this version and compare one rule**. The workbench suggests a busy five-minute interval and a threshold with observations on both sides when available. Set a different snap distance, or change the pickup probability when the import generated labels. **Preview comparison** uses the reviewed files, mapping, graph, duplicate policy and import seed.

The raw count includes rows with a parsed arrival on the selected day in the half-open window. Cleaning removes duplicates, invalid records and filtered matches. Two platforms split the day equally by parcel type before applying the window and quotas. Expand **Retained orders** and **Actual sample** to compare common rows, rows on one side only, ownership and attribute changes. Row comparisons require unique source references.

**Save and run both versions** registers the copy and submits two experiments. Each evaluates Greedy and MRA on the same random-pool fixed-payment mechanism. The results table links each experiment to its OP gap. **Save new version** registers the copy for a custom experiment.

## Short local examples

The original New York trip file contains 20,088 rows and 4,574 distinct first-column values. With the [New York settings](workbench.md), **Exact rows** retains two records numbered `42440012` at rows 2 and 28. Both appear when sampling the full 08:00–08:01 window on January 1, 2016. The original file has numbered columns. The derived table uses a header and maps its price to fare.

For Haikou, take the 393 rows of `order_20170508` with local clocks in [09:00, 09:05) across dates. Use Asia/Shanghai, GCJ-02, the directed Haikou graph, **Exact rows**, filtering, import and partition seeds 42 and run seed 11. May 8 has 269 raw candidates. Each platform samples 20 pickups and five drop-offs with five couriers. The baseline uses 1,000 m and a pickup probability of 0.70. Each copy changes one rule from that baseline.

| Condition | Retained | Sampled | Sampled rows shared with baseline | Greedy OP | MRA OP | MRA − Greedy |
|---|---:|---:|---:|---:|---:|---:|
| Baseline | 264 | 50 | 50 | 356.4527 | 334.9600 | −21.4926 |
| 75 m | 138 | 50 | 6 | 321.3820 | 325.4735 | +4.0916 |
| Pickup probability 0.55 | 264 | 50 | 6 | 284.2348 | 292.6280 | +8.3932 |

Both copies change the initial fleet. A different pickup probability can also change subsequent draws for fares and capacity. The OP differences describe the complete input conditions. Isolating an attribute effect would require identical sampled rows and initial fleets.
