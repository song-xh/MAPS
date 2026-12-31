# MAPS demo design

The [experiment workbench](../workbench.md) uses React, FastAPI and a local worker. The [AMRAS comparison and Haikou demonstration](research/amras-comparison.md) follows one order through recorded runs, ledger entries and two saved one-batch probes.

[07-MAPS系统演示设计.md](07-MAPS系统演示设计.md) describes the separate local Dash demo. It has three modules:

1. **Simulation** configures and runs an `mpcs` episode.
2. **Inspection** replays each pending batch through workload, parcel, local decision, auction and settlement on the processed road network.
3. **Analysis** plots the selected arrival window's assignment and ledger results.

Documents `01–06` and their static mockup describe an earlier two-tab CAPA concept. They remain research references. The Dash demo follows the `mpcs` environment and the RL-CAPA CAMA/DAPA adaptation in `maps_demo/capa.py`.
