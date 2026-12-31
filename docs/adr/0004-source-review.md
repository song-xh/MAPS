# 0004. Review sources by layout before linking orders to a graph

## Decision

Inspect order files independently of network preparation. Group tables by format, header mode and ordered column names. The same table reader, time conversion and mapping implementation serve inspection and preparation. Suggestions carry their evidence and can be changed. A mapping template stores reusable settings separately from the files, row samples and experiment design.

Use the reviewed layout, source day and owner as the scope for identity. A repeated identifier can describe distinct arrivals. Recommend exact rows for ambiguous identifiers and show the impact of ID matching. Source parcel codes can differ across layouts. Generate only the selected attributes with the import seed. Preserve a zero fare as a valid amount in local settlement.

A network adapter describes its columns, direction, coordinate reference and distance source before compiling the routing graph. Sample coverage guides selection. Verification matches every retained order to the selected graph. A saved version pins the graph and records the transformation, rules, source paths and profile location. Permanent SQLite tables contain metadata and bounded display data. Day partitions, graph arrays and detailed profiles are files.

## Consequences

New files with known structures use the same flow as existing cities. An ambiguous field, CRS or network requires review. Reusing a template requires checking that column semantics still match. A weighted allocation includes orders without a platform and applies the same daily partition before windowing as [ADR 0003](0003-daily-order-allocation.md).
