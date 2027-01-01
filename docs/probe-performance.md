# Locating a dispatch decision

On the [four-method Haikou recording](../workflows/stage-acceptance.md#compare-pool-decisions-and-profit), a repeated lookup of the commitments and receipts for P2 #03 read **7 of 40 replay blocks**. Reading its full history needed eight. Finding the first disagreement stopped after just one block per method, at batch 9. When the audience selected only Greedy and MRA, the first pool disagreement moved to **P1 #07 at batch 41**. An earlier assignment difference already existed at batch 9 for P2 #02.

## Nine evidence queries

H11-P2 uses seed 11, Greedy, MRA, ImpGTA and rule-based RL-CAPA, each with 96 batches. Q2, Q3, Q5 and Q7 follow P2 #03. Q4 and Q9 cover both earning platforms over [09:02:40, 09:06:00). Q6 follows P1-Courier0001. Q1, Q6 and Q8 use the published trajectories, including evidence outside the ledger window. Q5 and Q8 flag comparisons across evaluation groups as descriptive. Q9 uses the first eligible baseline within each group. H11-P1 uses only Greedy and MRA, follows P1 #07 and covers the entire ledger.

The [reader](../maps_workbench/query_evidence.py) compares recorded pool actions, assignments, receipts and diagnostics. A sequential OP scan reconstructs credits from `events.jsonl`. The indexed ledger uses projected postings in replay frames. Two receipts can confirm one commitment without adding OP. For both Haikou selections, **all nine answers and diagnostics agreed** across the scan, build, first open and immediate repeat in all three trials.

| H11-P2 question | Scan (ms) | Build and query (ms) | Open (ms) | Repeat (ms) | Build alone (ms) | Added bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Q1 First pool divergence | 189.8 | 203.4 | 76.0 | 4.2 | 187.4 | 17,700 |
| Q2 Order history | 416.2 | 441.4 | 154.1 | 33.5 | 402.7 | 40,122 |
| Q3 Commitment and receipts | 395.7 | 475.9 | 66.9 | 27.3 | 444.7 | 40,120 |
| Q4 Window OP | 228.6 | 244.3 | 91.7 | 4.7 | 232.4 | 16,413 |
| Q5 First match or feasibility change | 178.4 | 193.2 | 45.7 | 5.1 | 179.8 | 17,336 |
| Q6 Courier occupancy | 425.5 | 385.1 | 352.3 | 19.6 | 370.6 | 44,427 |
| Q7 Order to receipts | 406.0 | 411.4 | 71.0 | 28.7 | 372.9 | 40,123 |
| Q8 Same release, different service | 580.5 | 409.3 | 354.4 | 18.3 | 383.3 | 58,036 |
| Q9 Platform gap by order | 218.6 | 301.6 | 98.0 | 4.6 | 281.5 | 16,413 |

Values are medians. The first isolated commitment query took longer to build and answer than a scan. Building the order directory reads all 40 blocks, then retrieves the seven detail blocks. Reuse still checks all 40 directory entries. The same directory serves Q2, Q3 and Q7 when requested together. Q1 stops after covering the first hit across the runs, so both the scan and the build can stop early.

<details>
<summary>Application bytes, replay blocks and repeated index work for the two Haikou selections</summary>

| Query | Scan bytes | Build and query bytes | Open bytes | Repeat bytes | Blocks scan / repeat | Directory checks | Decoded parts |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| H11-P2 Q1 | 842,893 | 842,893 | 17,700 | 0 | 4 / 0 | 0 | 8 |
| H11-P2 Q2 | 453,989 | 547,997 | 98,545 | 94,008 | 40 / 8 | 40 | 4 |
| H11-P2 Q3 | 453,989 | 538,560 | 89,106 | 84,571 | 40 / 7 | 40 | 4 |
| H11-P2 Q4 | 1,693,857 | 896,993 | 16,413 | 0 | 0 / 0 | 0 | 12 |
| H11-P2 Q5 | 842,893 | 842,893 | 17,336 | 0 | 4 / 0 | 0 | 8 |
| H11-P2 Q6 | 453,989 | 453,989 | 44,427 | 0 | 40 / 0 | 0 | 40 |
| H11-P2 Q7 | 453,989 | 547,997 | 98,546 | 94,008 | 40 / 8 | 40 | 4 |
| H11-P2 Q8 | 1,256,974 | 1,256,974 | 58,036 | 0 | 40 / 0 | 0 | 44 |
| H11-P2 Q9 | 1,693,857 | 896,993 | 16,413 | 0 | 0 / 0 | 0 | 12 |
| H11-P1 Q1 | 539,018 | 539,018 | 18,316 | 0 | 10 / 0 | 0 | 12 |
| H11-P1 Q2 | 226,708 | 351,846 | 127,377 | 125,138 | 20 / 8 | 20 | 2 |
| H11-P1 Q3 | 226,708 | 264,381 | 39,916 | 37,673 | 20 / 2 | 20 | 2 |
| H11-P1 Q4 | 850,897 | 628,207 | 12,756 | 0 | 0 / 0 | 0 | 22 |
| H11-P1 Q5 | 539,018 | 539,018 | 18,759 | 0 | 10 / 0 | 0 | 12 |
| H11-P1 Q6 | 226,708 | 226,708 | 22,302 | 0 | 20 / 0 | 0 | 20 |
| H11-P1 Q7 | 226,708 | 351,846 | 127,380 | 125,138 | 20 / 8 | 20 | 2 |
| H11-P1 Q8 | 628,207 | 628,207 | 29,113 | 0 | 20 / 0 | 0 | 22 |
| H11-P1 Q9 | 850,897 | 628,207 | 12,756 | 0 | 0 / 0 | 0 | 22 |

Blocks count original replay blocks. The OP scan reads the event file, so its replay block count is zero. Directory checks count entries examined on repeat. Decoded parts include compressed catalogs, directories and index partitions. The repeat of Q1 decodes four catalogs and four first partitions on H11-P2. H11-P1 requires five partitions per method to reach batch 41.

</details>

In **Simulation → Compare reads**, pin the displayed attempts and choose a question or all nine. Expand a result to inspect its records, read blocks and skipped ranges. A local Chromium session at 1366 × 768 took **619.6 ms** from clicking Run comparison to the frame showing Q2, then **1,749.9 ms** for all nine. Both indexed order histories read eight replay blocks (94,008 bytes). These two observations include a scan, indexed lookup and repeat per question, transfer and rendering. The second click could reuse work from the first.

## Changing the size of the recording

The sparse synthetic workloads vary one factor at a time from two platforms, two methods and 96 batches. Each platform has two couriers and ten pickups. The physical step is ten seconds, with seed 11, 72 km/h and a 60-second pickup deadline. The two methods are Greedy and MRA. The four-method case adds ImpGTA and RL-CAPA. Each workload uses the first P1 order assigned by Greedy, P1-Courier0001 and the full ledger. Each of the six workloads passed the four-way comparison for all nine questions once, followed by three trials of four query paths. The columns show median scan → repeat in milliseconds.

| Platforms | Methods | Batches | Q1 first pool difference | Q3 assignment | Q6 courier | Q9 platform gap | Q3 blocks on repeat / scan |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 2 | 96 | 81.5 → 9.4 | 80.3 → 8.7 | 73.6 → 6.7 | 52.2 → 7.4 | 4 / 20 |
| 4 | 2 | 96 | 257.1 → 10.0 | 220.1 → 15.3 | 231.0 → 9.3 | 67.3 → 8.5 | 4 / 20 |
| 8 | 2 | 96 | 329.5 → 91.7 | 306.8 → 29.6 | 324.6 → 13.2 | 103.9 → 15.8 | 4 / 20 |
| 2 | 4 | 96 | 189.6 → 84.4 | 153.6 → 16.7 | 153.0 → 12.6 | 115.1 → 15.1 | 8 / 40 |
| 2 | 2 | 300 | 318.1 → 107.8 | 242.1 → 12.6 | 283.2 → 17.2 | 166.8 → 19.7 | 4 / 60 |
| 2 | 2 | 600 | 525.3 → 36.5 | 437.6 → 16.3 | 447.2 → 33.9 | 127.9 → 31.8 | 4 / 120 |

At 600 batches, Q3 read four replay blocks while checking 120 directory entries. Its fresh open took 28.8 ms. Opening all 120 Q6 partitions took 963.9 ms, more than twice the 447.2 ms scan. Its repeat took 33.9 ms. Reusing compressed partitions avoids file reads while retaining the cost of decoding their contents.

<details>
<summary>All repeated server timings in milliseconds, by case and question</summary>

Each cell lists three trials in order, then the median and observed range. Synthetic case names give platforms, methods and batches.

| Case | Query | Scan | Build and query | Open | Repeat |
| --- | --- | --- | --- | --- | --- |
| H11-P2 | Q1 | 189.8, 123.9, 216.8 / 189.8 [123.9–216.8] | 233.3, 203.4, 169.9 / 203.4 [169.9–233.3] | 78.7, 76.0, 71.8 / 76.0 [71.8–78.7] | 3.9, 4.2, 4.4 / 4.2 [3.9–4.4] |
| H11-P2 | Q2 | 416.2, 167.5, 443.7 / 416.2 [167.5–443.7] | 334.7, 723.0, 441.4 / 441.4 [334.7–723.0] | 154.1, 154.6, 141.4 / 154.1 [141.4–154.6] | 34.0, 24.7, 33.5 / 33.5 [24.7–34.0] |
| H11-P2 | Q3 | 447.7, 245.1, 395.7 / 395.7 [245.1–447.7] | 475.9, 645.3, 296.5 / 475.9 [296.5–645.3] | 72.9, 58.1, 66.9 / 66.9 [58.1–72.9] | 29.3, 27.3, 26.6 / 27.3 [26.6–29.3] |
| H11-P2 | Q4 | 251.0, 175.3, 228.6 / 228.6 [175.3–251.0] | 245.4, 244.3, 241.1 / 244.3 [241.1–245.4] | 107.1, 88.2, 91.7 / 91.7 [88.2–107.1] | 4.3, 5.4, 4.7 / 4.7 [4.3–5.4] |
| H11-P2 | Q5 | 193.8, 103.5, 178.4 / 178.4 [103.5–193.8] | 157.3, 193.2, 213.9 / 193.2 [157.3–213.9] | 52.9, 45.7, 43.0 / 45.7 [43.0–52.9] | 7.5, 4.7, 5.1 / 5.1 [4.7–7.5] |
| H11-P2 | Q6 | 438.1, 147.7, 425.5 / 425.5 [147.7–438.1] | 385.1, 533.5, 309.2 / 385.1 [309.2–533.5] | 352.3, 354.8, 274.9 / 352.3 [274.9–354.8] | 16.2, 24.4, 19.6 / 19.6 [16.2–24.4] |
| H11-P2 | Q7 | 406.0, 166.7, 442.3 / 406.0 [166.7–442.3] | 367.0, 656.9, 411.4 / 411.4 [367.0–656.9] | 78.4, 71.0, 69.3 / 71.0 [69.3–78.4] | 34.6, 28.7, 20.4 / 28.7 [20.4–34.6] |
| H11-P2 | Q8 | 681.7, 410.1, 580.5 / 580.5 [410.1–681.7] | 373.0, 795.1, 409.3 / 409.3 [373.0–795.1] | 354.4, 459.7, 340.2 / 354.4 [340.2–459.7] | 18.3, 25.4, 18.1 / 18.3 [18.1–25.4] |
| H11-P2 | Q9 | 210.0, 218.6, 372.6 / 218.6 [210.0–372.6] | 220.4, 301.6, 303.5 / 301.6 [220.4–303.5] | 84.6, 98.0, 100.3 / 98.0 [84.6–100.3] | 3.6, 4.6, 4.9 / 4.6 [3.6–4.9] |
| H11-P1 | Q1 | 258.7, 92.4, 221.7 / 221.7 [92.4–258.7] | 144.1, 248.5, 125.1 / 144.1 [125.1–248.5] | 128.8, 98.8, 109.4 / 109.4 [98.8–128.8] | 5.5, 5.5, 6.2 / 5.5 [5.5–6.2] |
| H11-P1 | Q2 | 196.1, 61.4, 215.9 / 196.1 [61.4–215.9] | 172.5, 347.9, 172.0 / 172.5 [172.0–347.9] | 130.4, 116.5, 119.2 / 119.2 [116.5–130.4] | 28.5, 28.1, 28.1 / 28.1 [28.1–28.5] |
| H11-P1 | Q3 | 201.1, 72.4, 225.6 / 201.1 [72.4–225.6] | 226.8, 261.3, 131.9 / 226.8 [131.9–261.3] | 26.3, 31.4, 24.1 / 26.3 [24.1–31.4] | 10.6, 13.4, 8.5 / 10.6 [8.5–13.4] |
| H11-P1 | Q4 | 102.5, 95.1, 179.3 / 102.5 [95.1–179.3] | 276.9, 314.2, 281.4 / 281.4 [276.9–314.2] | 180.9, 179.3, 146.3 / 179.3 [146.3–180.9] | 7.2, 6.7, 6.6 / 6.7 [6.6–7.2] |
| H11-P1 | Q5 | 198.0, 86.1, 176.1 / 176.1 [86.1–198.0] | 114.5, 247.8, 116.8 / 116.8 [114.5–247.8] | 99.5, 120.2, 120.1 / 120.1 [99.5–120.2] | 6.3, 5.5, 5.0 / 5.5 [5.0–6.3] |
| H11-P1 | Q6 | 216.1, 108.4, 204.8 / 204.8 [108.4–216.1] | 125.7, 397.4, 107.2 / 125.7 [107.2–397.4] | 176.2, 202.2, 116.1 / 176.2 [116.1–202.2] | 8.8, 9.5, 10.4 / 9.5 [8.8–10.4] |
| H11-P1 | Q7 | 225.4, 99.8, 191.7 / 191.7 [99.8–225.4] | 266.8, 409.0, 231.5 / 266.8 [231.5–409.0] | 56.5, 62.2, 41.7 / 56.5 [41.7–62.2] | 22.9, 40.8, 23.5 / 23.5 [22.9–40.8] |
| H11-P1 | Q8 | 271.9, 125.5, 278.9 / 271.9 [125.5–278.9] | 208.3, 389.8, 157.0 / 208.3 [157.0–389.8] | 192.7, 229.4, 179.8 / 192.7 [179.8–229.4] | 10.8, 11.7, 8.3 / 10.8 [8.3–11.7] |
| H11-P1 | Q9 | 121.4, 95.1, 113.7 / 113.7 [95.1–121.4] | 305.2, 435.9, 334.8 / 334.8 [305.2–435.9] | 136.9, 149.9, 148.4 / 148.4 [136.9–149.9] | 8.0, 9.6, 6.7 / 8.0 [6.7–9.6] |
| 2-2-96 | Q1 | 81.5, 70.7, 95.4 / 81.5 [70.7–95.4] | 179.8, 140.9, 114.9 / 140.9 [114.9–179.8] | 195.0, 244.1, 193.8 / 195.0 [193.8–244.1] | 8.2, 9.7, 9.4 / 9.4 [8.2–9.7] |
| 2-2-96 | Q3 | 80.3, 40.5, 87.4 / 80.3 [40.5–87.4] | 107.7, 211.1, 106.9 / 107.7 [106.9–211.1] | 104.0, 96.8, 90.3 / 96.8 [90.3–104.0] | 8.3, 9.4, 8.7 / 8.7 [8.3–9.4] |
| 2-2-96 | Q6 | 78.8, 47.2, 73.6 / 73.6 [47.2–78.8] | 127.2, 132.3, 88.9 / 127.2 [88.9–132.3] | 178.0, 176.9, 161.4 / 176.9 [161.4–178.0] | 6.7, 7.1, 6.1 / 6.7 [6.1–7.1] |
| 2-2-96 | Q9 | 49.1, 53.6, 52.2 / 52.2 [49.1–53.6] | 122.0, 215.5, 121.8 / 122.0 [121.8–215.5] | 180.1, 229.4, 155.3 / 180.1 [155.3–229.4] | 6.4, 7.4, 8.1 / 7.4 [6.4–8.1] |
| 4-2-96 | Q1 | 280.4, 70.2, 257.1 / 257.1 [70.2–280.4] | 171.8, 302.7, 183.4 / 183.4 [171.8–302.7] | 205.5, 175.5, 196.5 / 196.5 [175.5–205.5] | 10.5, 10.0, 9.8 / 10.0 [9.8–10.5] |
| 4-2-96 | Q3 | 234.8, 67.0, 220.1 / 220.1 [67.0–234.8] | 162.3, 286.3, 164.1 / 164.1 [162.3–286.3] | 109.5, 87.2, 98.7 / 98.7 [87.2–109.5] | 16.6, 15.3, 13.7 / 15.3 [13.7–16.6] |
| 4-2-96 | Q6 | 235.1, 132.9, 231.0 / 231.0 [132.9–235.1] | 135.5, 323.5, 145.1 / 145.1 [135.5–323.5] | 159.4, 188.5, 201.6 / 188.5 [159.4–201.6] | 8.0, 9.4, 9.3 / 9.3 [8.0–9.4] |
| 4-2-96 | Q9 | 56.3, 68.7, 67.3 / 67.3 [56.3–68.7] | 317.1, 361.4, 702.8 / 361.4 [317.1–702.8] | 147.9, 159.6, 170.1 / 159.6 [147.9–170.1] | 8.5, 8.0, 10.6 / 8.5 [8.0–10.6] |
| 8-2-96 | Q1 | 485.0, 200.0, 329.5 / 329.5 [200.0–485.0] | 296.6, 417.8, 230.8 / 296.6 [230.8–417.8] | 199.6, 219.7, 204.7 / 204.7 [199.6–219.7] | 91.7, 100.5, 91.2 / 91.7 [91.2–100.5] |
| 8-2-96 | Q3 | 306.8, 163.6, 379.1 / 306.8 [163.6–379.1] | 294.7, 462.6, 243.9 / 294.7 [243.9–462.6] | 47.4, 47.9, 45.5 / 47.4 [45.5–47.9] | 29.6, 33.0, 29.6 / 29.6 [29.6–33.0] |
| 8-2-96 | Q6 | 345.5, 158.9, 324.6 / 324.6 [158.9–345.5] | 244.9, 474.3, 235.0 / 244.9 [235.0–474.3] | 176.4, 189.8, 166.8 / 176.4 [166.8–189.8] | 12.4, 17.7, 13.2 / 13.2 [12.4–17.7] |
| 8-2-96 | Q9 | 203.5, 103.0, 103.9 / 103.9 [103.0–203.5] | 402.8, 450.2, 394.2 / 402.8 [394.2–450.2] | 200.0, 174.6, 201.0 / 200.0 [174.6–201.0] | 16.4, 15.8, 14.4 / 15.8 [14.4–16.4] |
| 2-4-96 | Q1 | 240.3, 169.5, 189.6 / 189.6 [169.5–240.3] | 242.7, 256.3, 272.8 / 256.3 [242.7–272.8] | 329.6, 374.0, 307.8 / 329.6 [307.8–374.0] | 84.4, 112.7, 75.9 / 84.4 [75.9–112.7] |
| 2-4-96 | Q3 | 163.2, 85.5, 153.6 / 153.6 [85.5–163.2] | 328.4, 460.3, 230.3 / 328.4 [230.3–460.3] | 61.5, 63.8, 61.5 / 61.5 [61.5–63.8] | 15.1, 16.7, 26.9 / 16.7 [15.1–26.9] |
| 2-4-96 | Q6 | 153.0, 99.1, 189.7 / 153.0 [99.1–189.7] | 194.5, 493.8, 213.1 / 213.1 [194.5–493.8] | 273.1, 340.5, 307.7 / 307.7 [273.1–340.5] | 12.6, 13.6, 11.5 / 12.6 [11.5–13.6] |
| 2-4-96 | Q9 | 88.7, 115.1, 193.1 / 115.1 [88.7–193.1] | 258.4, 397.4, 317.3 / 317.3 [258.4–397.4] | 212.9, 299.9, 257.4 / 257.4 [212.9–299.9] | 15.1, 15.5, 14.3 / 15.1 [14.3–15.5] |
| 2-2-300 | Q1 | 318.8, 132.1, 318.1 / 318.1 [132.1–318.8] | 313.0, 432.2, 346.3 / 346.3 [313.0–432.2] | 603.3, 558.4, 617.1 / 603.3 [558.4–617.1] | 88.3, 108.7, 107.8 / 107.8 [88.3–108.7] |
| 2-2-300 | Q3 | 242.1, 116.1, 353.7 / 242.1 [116.1–353.7] | 435.1, 466.2, 401.3 / 435.1 [401.3–466.2] | 41.8, 28.1, 35.0 / 35.0 [28.1–41.8] | 23.9, 12.6, 12.5 / 12.6 [12.5–23.9] |
| 2-2-300 | Q6 | 354.0, 104.5, 283.2 / 283.2 [104.5–354.0] | 341.7, 400.8, 277.8 / 341.7 [277.8–400.8] | 569.5, 516.5, 535.8 / 535.8 [516.5–569.5] | 18.9, 16.9, 17.2 / 17.2 [16.9–18.9] |
| 2-2-300 | Q9 | 243.2, 88.0, 166.8 / 166.8 [88.0–243.2] | 513.6, 566.8, 378.0 / 513.6 [378.0–566.8] | 535.0, 531.6, 434.5 / 531.6 [434.5–535.0] | 18.4, 22.7, 19.7 / 19.7 [18.4–22.7] |
| 2-2-600 | Q1 | 525.3, 321.3, 571.9 / 525.3 [321.3–571.9] | 739.3, 874.7, 708.9 / 739.3 [708.9–874.7] | 1096.8, 1052.7, 1082.3 / 1082.3 [1052.7–1096.8] | 39.4, 36.5, 35.2 / 36.5 [35.2–39.4] |
| 2-2-600 | Q3 | 437.6, 295.2, 439.0 / 437.6 [295.2–439.0] | 562.2, 767.8, 731.4 / 731.4 [562.2–767.8] | 28.4, 28.8, 33.3 / 28.8 [28.4–33.3] | 14.5, 16.4, 16.3 / 16.3 [14.5–16.4] |
| 2-2-600 | Q6 | 447.2, 324.8, 493.8 / 447.2 [324.8–493.8] | 604.8, 886.2, 595.0 / 604.8 [595.0–886.2] | 961.7, 963.9, 1135.6 / 963.9 [961.7–1135.6] | 35.1, 31.7, 33.9 / 33.9 [31.7–35.1] |
| 2-2-600 | Q9 | 126.4, 231.7, 127.9 / 127.9 [126.4–231.7] | 819.6, 796.1, 837.3 / 819.6 [796.1–837.3] | 689.7, 705.3, 993.4 / 705.3 [689.7–993.4] | 31.8, 35.9, 26.6 / 31.8 [26.6–35.9] |

</details>

## Reproduction

Run the [isolated benchmark](../maps_workbench/query_benchmark.py) with Python 3.12, `PYTHONHASHSEED=11` and `MAPS_HOME` pointing to the workspace. Use the Greedy run ID for the Haikou seed 11 experiment. The reader selects attempts once. Each question and trial starts with a private copy of the run files and database without derived indexes. Trials one and three scan before building. Trial two builds before scanning. A separate worker opens the files for the first time and repeats the same query. The JSON records run IDs, every measurement, block identities, diagnostics, medians and ranges. The scale suite runs short synthetic experiments in temporary directories.

```shell
python -m maps_workbench.query_benchmark RUN_ID --start-s 32560 --end-s 32760
python -m maps_workbench.query_benchmark RUN_ID --methods greedy mra --parcel P1:c0a80164d1f495bd8d2375a7102f0303
python -m maps_workbench.query_benchmark --scales
```

In a separate check on the first 60 frames of the Shanghai RL-CAPA archive, P1 #283 earned 7.70 at batch 48 with a 3.30 payment. Both receipts appear at batch 54. A repeated lookup read two blocks (2,610,923 bytes), compared with six blocks (6,783,772 bytes) for the scan. The archive names the assignment only on the receipt. The viewer labels the link to the award by parcel.

## Timeline query work

The full timeline, including all decisions after the first disagreement, reads a catalog and ten sealed partitions per method. In a separate profile of the first indexed query after building, 44 file opens took 189 of 212 ms. JSON decoding took 4 ms and gzip decompression about 1 ms. The scan read 40 replay blocks and four shared files.

| Query | Replay blocks | File bytes before | File bytes with reuse | Before (ms) | With reuse (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Build and query | 40 | 1,255,872 | 1,255,872 | 325.2 | 323.5 |
| Query immediately after build | 0 | 46,700 | 0 | 129.2 | 7.4 |
| Scan replay | 40 | 1,255,872 | 1,255,872 | 94.4 | 100.7 |
| Open an existing index in a fresh process | 0 | 46,700 | 46,700 | 16.6 | 17.7 |
| Repeat in that process | 0 | 46,700 | 0 | 50.8 | 44.9 |

Both builds wrote 46,700 bytes. Index construction accounted for 309.9 and 309.1 ms respectively. The other queries wrote nothing. `index_bytes` measures the compressed records used or built. `index_read_bytes` counts index file payloads read by the application. `bytes_read` includes those payloads and the replay input.

To reproduce, use Python 3.12 with `PYTHONHASHSEED=11` and an isolated copy of the workspace database and four seed 11 run directories. Omit the derived `index` directories. Select the runs with `study.select_runs` and use `Trajectory(root, selected, scan, experiment).navigation()` with `scan` set to false, false and true in order. In a fresh process, query the same existing index twice. Compare the entire response except `stats`. The sample uses Greedy, MRA, ImpGTA and RL-CAPA, with 96 frames per method. The [trajectory tests](../workbench_tests/test_trajectory.py) cover replacement, missing blocks, delayed receipts and a running publication.

## Where reuse applies

The [frame index](../maps_workbench/frame_index.py) retains the compressed bytes of recently read or published catalogs and sealed partitions. It checks file modification times against both the source and the remembered version. A missing or stale partition rebuilds from its replay block. The live tail and explicit scans read the publication directly. Each request decodes its own rows. Up to 128 files of at most 128 KiB each fit within 16 MiB of compressed payload per process.

The local `fairness` project gives two useful precedents. In `workflows/aftd-full30.md`, a Chengdu batch had 30,912 distinct bid subsets. Sharing exact rankings on fixed candidates preserved the allocation and fairness trajectory. In `ADCTA/trainer.py`, calibration reuse depends on the same starting window and every preceding market action. The first result motivates timing repeated operations on fixed inputs. The second defines a boundary for probe execution.

## One executable batch

Restoring the Greedy run at batch 9 (09:02:40) took 717.8 ms. Scenario preparation accounted for 653.7 ms, including 21.1 ms to load the road artifact. Verifying the recorded action, execution and ledger in an isolated branch took another 92.5 ms including its prefix. The two paths executed 17 steps in total, eight to reach each decision boundary and one to verify the batch.

The [probe reader](../maps_workbench/probe_replay.py) prepared the scenario once. Two calls to `RoadNetwork.fork_runtime` shared the read-only graph arrays and kept independent routing caches. The two reads of the recorded block took 3.1 ms combined. For longer probes, measure scenario preparation and prefix execution separately before choosing additional state to reuse. A repeated map position alone leaves load, pending orders, policy history and random state unresolved.

## A controlled demand experiment

Demand hotspots change dispatch. In `fairness/ADCTA/adcta3/simulation/hotspot.py`, each platform counts recent arrivals by cell, ranks high-demand cells by arrivals divided by one plus local supply and directs idle workers along the road network. The Chengdu experiment used 600 seconds of history and updated targets every 200 seconds. Its first movements and assignment differences appeared in batch 11 (`ADCTA/runs/adcta3-chengdu-road/README.md`).

The [probe inputs](../maps_workbench/probe_trial.py) count each distinct pickup observed by the selected platform in the preceding 600 seconds, including the current observation. Regions use the existing MAPS partition. Supply counts only idle couriers with no load or route. The workbench shows the five highest ratios and the report includes every region with observed demand. Reading this table leaves the fleet in place.

In the Haikou Greedy run at 09:03:20, P2 had seen two pickups in R43 and one in R33. Four of its five couriers were idle with no load or route. P1 had seen no pickups. With [repositioning](../mpcs/core/Reposition.py) enabled, three P2 couriers headed toward R43 and one toward R33. P1 held its idle couriers in place. The first changed match occurred at batch 29, followed by a pool action difference at batch 31.

In the [Haikou comparison](../workflows/stage-acceptance.md#compare-controlled-haikou-variants), seed 11 incurred 32.0720 km of guided travel and seed 42 incurred 59.8590 km. Mean OP increased by 7.1047. Subtracting guided travel at 0.5 per km gave a mean difference of −15.8781.

## Limits

Each repeated query path has three observations on Windows. The browser, full timeline and Shanghai checks use one observation per path. The operating system's file cache remained active. Server timings exclude process startup, copying, run selection, HTTP serialization and policy execution. Bytes count application file payloads and exclude SQLite metadata and file status checks. The live tail is read directly. Window reconciliation requires completed workbench runs with raw events. Two short Haikou samples exercise the repositioning comparison. The adjusted differences have opposite signs and a wide 95% interval.
