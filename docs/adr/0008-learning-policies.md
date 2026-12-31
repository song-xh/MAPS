# 0008. Bind training and frozen evaluation to one algorithm version

## Decision

[The registry](../../maps_workbench/algorithms.py) describes method family, origin, supported profiles, decision points, inference schema, training schema and checkpoint requirements independently. A heuristic can participate alongside a learner. A mixed lineup gives the learner one platform and shares the local matcher and cooperation mechanism. Existing `register(runner)` extensions stay available. [Tiny Pool](../../examples/tiny_policy.py) shows the learning interface.

[Training](../../maps_workbench/training.py) resolves the training and held-out scenarios before queueing a job. The source split, dates and arrival window can differ. All other scenario settings are shared. One worker slot owns the job through checkpoint validation. The registry checks algorithm version, plugin identity, mode and platforms before a model can enter an experiment.

## Consequences

A job can span multiple episodes and survive a browser restart. Per-episode rewards, training losses and diagnostics belong to the job. Only frozen evaluation produces runs, decisions, ledgers and comparison entries. Opening the model from the catalog uses the same saved evaluation draft as opening it from the job.

SQLite records the job, effective specification and asset references. Weights, logs, episode series, orders, road data and replay blocks remain files. Each worker slot can serve one run or one training job. Increasing the worker limit also increases possible simultaneous training resource use.
