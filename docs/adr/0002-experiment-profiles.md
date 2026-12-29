# Shared MPCS execution and explicit evaluation profiles

Status: Accepted

## Decision

The workbench and `mpcs experiment` persist the same experiment specification and resolve one run per method and seed. An independent local worker prepares a scenario, runs an MPCS session and records physical frames. The browser reads these frames at its own pace. Closing a browser or pausing playback leaves the worker running.

The default joint profile covers all platforms through the end of simulation. A mixed profile uses the same scope with one pool policy per platform, a common matcher and a common cross-platform mechanism. The target profile preserves the [demo rules and arrival-window cutoff](0001-target-platform-algorithms.md).

## Consequences

Only runs in the same experiment with the same evaluation scope, target and cooperation mechanism share a statistical comparison group. Paired statistics use their common successful seeds. The full ledger remains available in the replay even when the evaluation cutoff precedes the last physical frame.
