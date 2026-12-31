# Train and evaluate a policy

Run this workflow after a change to the learner registry, job queue, checkpoint checks or evaluation draft.

## Prepare the two samples

From **Algorithm Hub → PPO → Train**, select the full Haikou import and its network. Use P1 and P2 with equal shares, partition seed 42, 10 pickups, two drop-offs and five couriers per platform. Use 36 km/h, capacity 30, 4 km radius, a 720 s deadline and 20 s frames. Assign both platforms to 2017-05-08 for training and 2017-05-09 for evaluation, 09:00–09:20 local time. Run joint PPO on CPU, seed 11, two episodes.

Check the review before submitting. The training and evaluation sources should differ and each sample should contain 24 orders. Choosing the same sources and overlapping times should identify the overlap before queueing. For a separate plugin check, follow [Tiny Pool](../docs/learning-plugins.md) on Synthetic.

## Evaluate

Reopen the job from training history. The two episodes identify P1 and P2, with profit, assignment rate and loss data. Open the evaluation draft from the job and from the registered model. Both should restore the May 9 sample, lineup, checkpoint and inference settings.

Add Greedy and rule-based RL-CAPA. Submit seeds 11 and 42. In replay, locate the first divergent pool action and compare it with the decision events for the same parcel and batch. Check each seed's order catalog and opening fleet across methods. Sum ledger deltas and compare to the platform totals, run summary and exported CSV and JSON. Compare PPO and Greedy under the paper auction. Check RL-CAPA under its own mechanism.

## Review

Reproduce PPO once from the run toolbar. Compare its decision actions, assignments and operating profit with the source run. The card should show six completed pairs and one reproduction. Report the training and experiment links, sample sizes, first divergent actions, ledger reconciliation and any missing pairs. This short scenario checks functionality. It supplies no estimate of convergence.

Run the isolated queue and learner tests with `.venv/Scripts/python.exe -m pytest -q workbench_tests/test_training.py workbench_tests/test_learning_plugins.py`.
