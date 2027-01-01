# MAPS · Which decision changed the profit gap?

**Audience challenge** — Pick a recorded order. Find when the methods first differ, whose ledger changes and which explanation survives a controlled intervention.

## Live walkthrough · 4 minutes 30 seconds

Open [the Haikou study](../../workflows/research-evidence.md), seed 11, and the built-in [Synthetic experiment](../../examples/experiment.json). Keep the paired trials, the B15–41 branch and an extracted evidence package available. Use the archived second Haikou seed for the two-receipt example. Keep the study name and seed visible when switching examples.

| Time | Visitor action | Presenter |
| --- | --- | --- |
| 0:00–0:35 | Choose **Largest absolute contribution**, **First pool divergence** or **Same pool action · different handoff**. | “Would you start with lost profit, the earliest disagreement, or two identical releases with different outcomes?” |
| 0:35–1:15 | Select P1 and drag across B11–41 in Haikou. Inspect the OP bars. Select #07, move to B57 and return to B41. Switch the map method. | “This window credits 68.8463 to Greedy and 58.9370 to MRA. This pickup accounts for 8.6359 of the 9.9093 difference. The later pickup confirms the outcome. Watch the window stay fixed.” |
| 1:15–2:10 | Compare all four methods, then Greedy and MRA. Choose **Assignment**, follow courier 1 to B15 and B34. Predict the actions before revealing the two histories. | “The four methods first split at B9. Greedy and MRA first split on pooling at B41. They already use different couriers. Which action would MRA take with Greedy’s fleet? Read across one fixed history. Both choose local service here and release on the other history.” |
| 2:10–3:00 | On Haikou seed 42 choose P1 #04. Follow the P1 → P2 flow to the two ledger entries and B34 receipts. Alternatively use Synthetic #10 on P1. | “Both release this order. MRA commits in B15. Of a 10.59 fare, 3.177 transfers to the provider. The source earns 7.413. After travel the provider earns 1.6846. The two receipts add zero. Greedy’s pickup expires.” |
| 3:00–3:50 | Choose **Short branch** or **Compare reads**. Try an available courier or pick a query and inspect the blocks. | “In the saved branch we change only P1’s courier for #02 in B15. By B41 courier one has 24 free units. The order needs five, and the policy still chooses local service. Which other state would you inspect?” |
| 3:50–4:30 | Save the discovery, reopen the link and open the extracted report offline. Compare the order and platform totals. | “The report keeps the exact pair of trials and the ledger window. You can check both credits offline. Repeating the city experiment requires its registered inputs. You can run the public case in an empty workspace.” |

## Alternative routes

- **Profit first.** In the complete Haikou window the largest loss is P1 #10 at B59. On Greedy’s history both policies choose LOCAL and earn 9.9978 for the batch. On MRA’s history both choose RELEASE and the batch earns zero. Compare with P1 #07.
- **Time first.** At B9 on P2 #03 Greedy releases and RL-CAPA waits. The two ultimately earn 10.1020 each on the order, five batches apart. These methods use different payment mechanisms. Repeat the search with only Greedy and MRA.
- **Handoff first.** The public Synthetic P1 #10 is released by both methods at B3. Greedy assigns P2 at B3 and MRA assigns P4 at B4. The providers differ while the system earns 15 in either case. For an intervention, switch to P1 #04 at B2. Replacing Greedy’s full local policy with MRA on that fixed history changes whole-batch OP from 269.95 to 284.85.
- **Access cost.** Ask which blocks contain the assignment and receipts for P2 #03. Check the scan and the lookup answers, expand the block list and compare with the full order history. The [measurements](../probe-performance.md) separate construction from a fresh process and a repeated lookup.

## Presentation notes

The selected order uses a Haikou trip with generated logistics attributes. ImpGTA has future information. Rule-based RL-CAPA is in a separate payment group. Paired estimates use compatible groups and shared successful seeds. The short intervention tests one recorded history through a chosen end batch. It does not isolate a whole-shift policy effect.

Use the [proposal](proposal.tex) and the [build notes](proposal-build.md) for the submission version. The presenter should record the author narration over the demonstrated interactions. Confirm permission to present any city evidence before release.
