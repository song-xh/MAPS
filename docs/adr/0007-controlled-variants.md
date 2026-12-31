# 0007. Give each controlled condition its own identity

## Decision

An experiment can declare a single baseline algorithm or mixed lineup and a list of named changes. [Variant expansion](../../maps_workbench/variants.py) resolves the baseline once per seed. Each change starts from the original inputs, passes through the same algorithm registry and records the effective values before and after. The experiment owns the design. Each run owns its resolved settings and execution artifacts.

Within an experiment, variant ID and seed identify the condition and run ID identifies the attempt. Ordinary experiments continue to select methods by algorithm ID. A saved finding pins attempts across seeds. The map, batch matrix, ledger, probe and [paired analysis](../../maps_workbench/contrasts.py) use these identities so that two configurations of Greedy can appear together.

Compare each intervention directly to its baseline. Validate the declared setting and its derived values against both runs, check the sampled orders and check the initial fleet. Supply interventions permit the fleet to change. A deadline intervention permits exactly the specified shift in pickup deadlines. The first difference search uses shared decision times within both evaluation windows. A pair can have a changed payment without a changed match or pool action.

The [repositioning policy](../../mpcs/core/Reposition.py) lives in the physical step. Its observation history and remaining paths belong to the episode. Local and cross-platform commitments take priority over new idle travel. When a courier receives an assignment partway along a directed edge, the remaining distance to the next node enters the committed route once. The replay records actual idle movement. A separate adjusted measure subtracts guided travel cost from ledger OP.

## Consequences

Each variant can have a different set of complete pairs. Exclusions stay visible. Mechanism changes and differing fleet sizes are explicit interventions and remain outside the ordinary algorithm ranking. A probe evaluates a decision at a fixed history. A controlled run measures the outcome after the subsequent trajectories evolve independently.

See [workbench usage](../workbench.md#compare-controlled-variants) and [Haikou acceptance](../../workflows/stage-acceptance.md#compare-controlled-haikou-variants).
