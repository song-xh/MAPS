# 0006. Rebuild a decision from a verified reference history

## Decision

Use one completed run, physical batch and platform as the reference. The [probe service](../../maps_workbench/probes.py) resolves the selected attempts, versions, input permissions and replacement factor. A separate process prepares the frozen scenario once. The [replay reader](../../maps_workbench/probe_replay.py) opens independent MPCS episodes on that graph through the same session and step functions as a regular run. Each episode owns its routing cache, policy state, random streams, release tokens and ledger.

Replay earlier frames from reset. Check the catalog, clock, opening state, actions, execution, receipts and ledger against the published replay, excluding elapsed computation time. A mismatch identifies the affected frame or input and stops the probe. Reconstruct candidate policy history only where the recorded observation sequence supplies the necessary inputs. An unavailable candidate keeps its reason in the comparison.

The [trial](../../maps_workbench/probe_trial.py) can stop after the pool decision. For a complete step it first reproduces the original batch. Each alternative starts at the verified boundary and changes one platform policy or one global mechanism. A complete local algorithm brings its matcher. A mixed lineup retains the shared matcher. A mechanism change preserves platform decisions and existing release identities.

Join actions from other recorded trajectories by decision time and parcel identity after the trial finishes. The comparison distinguishes the recorded action on each method's own history from its action on the selected history.

## Consequences

Probe reports live under `probes/<reference-run>/<probe-id>.json`. SQLite stores a small listing with the reference ID. Recycling, restoring and purging the reference controls access to its probes. The experiment queue, event files, paired samples and OP summaries contain only actual runs. Each saved report remains readable without rerunning its policies.

Replaying the prefix for each executing branch trades time for independent state. The [measurements](../probe-performance.md) support sharing the prepared graph and bounded immutable index data. They give no basis for sharing mutable policy or fleet state. A single step measures immediate outcomes. A whole-run effect requires a separate controlled experiment.
