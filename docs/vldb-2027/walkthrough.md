# MAPS · Where does the profit gap come from?

**Audience challenge** — On one recorded pickup, Greedy dispatches locally and MRA releases the order. Will the two methods still disagree when we give them the same fleet and pending orders?

## Live walkthrough · 4 minutes 30 seconds

Use [the Haikou study and public contrast](../../workflows/research-evidence.md). Start in **OP gap** with the full window, seed 11 and Greedy as the group baseline. Have a pair saved for each example so the audience can choose a history immediately. Keep the two original runs visible.

| Time | Visitor action | Presenter |
| --- | --- | --- |
| 0:00–0:35 | Pick either the largest contribution or the earliest disagreement. | “Which pickup would you investigate first? We can start from profit or from the first moment the algorithms disagree.” |
| 0:35–1:10 | Inspect P1 #10 and P2 #03. Open a commitment and its later receipt. | “Two pickups account for almost eighty percent of the net difference. The earliest disagreement is on another platform. Its assignments are five batches apart, but each run earns the same amount on that order.” |
| 1:10–1:50 | Select P1 #07, jump to B41, change the map method and inspect the decision matrix. | “Look across this row. Greedy chooses local service. MRA releases the pickup. What do you expect MRA to do if it sees Greedy’s fleet?” |
| 1:50–2:45 | Open the saved pair. Choose which history to inspect first. Expand the courier inputs. | “We replay forty batches and reproduce the recorded decision. We then hold the history fixed and replace one platform’s policy and local matcher. Both methods choose local service on one history and release on the other. Courier one has a different load and route.” |
| 2:45–3:15 | Open the synthetic case at P1 #04, B2. | “Does fixing the history always resolve the disagreement? Here it persists under both histories. You can run this example with the built-in data.” |
| 3:15–3:55 | Return to Haikou. Select any order, inspect its source, run **Compare reads** and open one result. | “The source record distinguishes observed inputs from generated attributes. Now compare the actual records returned by a scan and an indexed query. What does the index cost to build? Which blocks does a second lookup read?” |
| 3:55–4:30 | Save the finding, export it and open the local report in a disconnected browser. | “Your colleague receives the two selected histories, the account entries and the evidence for this decision. This tells us what changed in one batch. To evaluate the whole shift, we return to complete runs.” |

## Rehearsal narration

Read the following over the short screen capture. The screen capture uses existing verified trials. A live visitor can also execute either trial from **Probe this decision**.

**0:00–0:14**

Where does the profit gap come from? In this Haikou experiment, MRA earns about twenty-three units less than Greedy. Both use the same random pool and fixed payments.

**0:14–0:29**

Pickup ten on platform one accounts for nearly ten units. The first disagreement is another order. Two different mechanisms commit five batches apart, yet both earn the same amount on this pickup.

**0:29–0:46**

Follow pickup seven. Greedy collects it. Under MRA it expires. We can trace this order to the source row, see how the fare was generated, and check its distance from the road network.

**0:46–1:02**

At batch forty-one, one map follows Greedy while the matrix compares all four methods. We can use a sequential scan to check the indexed answers and inspect how much data each query reads.

**1:02–1:17**

Would Greedy and MRA disagree with the same inputs? We verified both histories through forty earlier batches. On Greedy’s history, both dispatch locally. On MRA’s, both release.

**1:17–1:33**

Courier one has thirty free units on one history and twenty-four on the other. Now try the built-in example. On pickup four, the disagreement survives both tests.

**1:33–1:45**

Save the two trial records with the question. A colleague can open the report, check the ledger and inspect both histories offline.

**1:45–1:57**

These trials test one batch. To measure profit across the full experiment, compare the completed runs. Which order would you try next?

## Presentation notes

The [proposal](proposal.tex) uses the verified Haikou amounts and the built-in contrast. All four method columns remain visible. Distinguish ImpGTA’s future access and RL-CAPA’s separate payment group when discussing results. The Haikou logistics workload uses adapted trip records. Confirm permission for any displayed city evidence before public release. The synthetic example can be recreated with built-in assets.

The [VLDB 2027 demo call](https://www.vldb.org/2027/call-for-demos.html) requires a listed author to narrate the final video. Keep the submitted video within five minutes and 50 MB. The captioned screen recording is a silent rehearsal copy.
