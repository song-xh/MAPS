# 0010. Follow an observed decision and test one alternative

## Decision

A finding identifies a seed, ordered method attempts, a decision time and a half-open interval of ledger postings. Playback can move outside that interval. Changing a map layer or following a receipt leaves the interval intact. A user can extend it explicitly. OP belongs to the platform earning the credit. Assignment rate follows the originating platform. An order filter narrows the displayed attribution and keeps the ledger reconciliation available.

An order key is meaningful across attempts only after the recorded catalogs and source references agree. An assignment key joins commitment and service within one run. Platform transfer and the resulting credits are displayed separately. A later receipt can confirm a service without adding a second credit. The two decompositions of an OP gap, by platform and by order, sum to the same total.

[Trajectory](../../maps_workbench/trajectory.py) aligns physical decision seconds. [Decision evidence](../../maps_workbench/decision_evidence.py) projects independent observations of pool, assignment, feasibility, bid, settlement and fulfillment. The comparison can narrow to a named pair without removing other methods from the matrix. A gap in publication changes what can be claimed about the earliest difference. The [query reader](../../maps_workbench/query_evidence.py) stops the first-hit search at the matching block for aligned clocks. The timeline remains available independently.

[Branch execution](../../maps_workbench/probe_branch.py) extends [verified one-step trials](0006-isolated-probes.md). A control repeats the recorded prefix and every selected batch, ignoring timing. The alternative changes one feasible assignment, policy or mechanism in the first selected batch. It resumes the original decision rules on its own evolving world. The selected end batch is inclusive. Assignment feasibility comes from the original routing constraints. A verification failure stops the trial.

## Consequences

Only observed runs enter paired estimates. The browser opens an isolated ledger explicitly and checks branch frame postings against its stored timeline. Branch records follow the reference run's visibility and lifetime. The experiment queue and original event log remain unchanged. A verified short interval supports a conditional comparison under this initialization and policy history. A whole-shift change requires a [controlled variant](0007-controlled-variants.md).

SQLite stores selection and run metadata. Shared catalogs, compact partitions, replay frames, branch records and exported evidence remain files. The [measurement protocol](../probe-performance.md) reports read paths separately because construction, first open and repeated queries have different costs.
