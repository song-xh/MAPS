# 0003. Store daily order partitions and assign platforms before windowing

## Decision

SQLite records asset locations, versions, preparation settings, day counts, bounded display samples, experiment designs and run summaries. Full matched orders live in local Parquet files. Routing arrays, model snapshots, events and replay chunks also live in the workspace file tree. Restoring a workspace requires these files and any referenced local sources.

For newly imported data, the arrival timestamp in the selected time zone determines the source day. The importer freezes any generated labels, fares and capacity units. A dataset version references the network used to map its orders.

An experiment selects one source per platform. When original owners are retained, each platform uses its own orders on the chosen day. Otherwise the partition seed determines a disjoint split within each source day and parcel type. Whole-order quotas follow the largest remainder rule, with ties resolved by platform number. The arrival window and per-platform caps apply after the split. The run seed controls sampling and fleet generation.

## Consequences

Changing the time window or run seed preserves ownership before sampling. A narrow interval can have different proportions from the full day. Preview and execution share the same assignment and selection rules.

The original city presets retain their service bounds, station preparation and source semantics. Custom city splits use the full deduplicated daily pool and build stations on the registered routing network. The workbench identifies this change of scope when selecting a split. Existing fixed-window snapshots keep their stored attributes and coverage.
