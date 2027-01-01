# 跨平台收益读图资料

## Knowledge

- [记录与核算约定](../../adr/0005-decision-evidence.md)。按成交批记账，在同一次运行内按分配编号追踪后续回执。
- [海口与合成实验](../../../workflows/research-evidence.md)。另一个种子下的动作、承接与收益对照，供迁移练习。
- [Catcher 图 3 所在页](https://www.vldb.org/pvldb/vol17/p4389-li.pdf#page=3)。参考时间选区与对象详情联动。[AMRAS 的任务视图](https://www.vldb.org/pvldb/vol15/p3690-li.pdf#page=3)展示从任务到执行者的观察路径。
- [一单两种结局](lessons/0001-follow-a-parcel.html)、[统计窗口与事件游标](lessons/0002-keep-the-window.html)与[核算速查](reference/settlement.html)。在浏览器中打开本地文件。

## H11 逐批账本

读取本机 `output/workbench/runs/<运行>/events.jsonl`。Greedy 为 `4b37161f1069435b82629f52bcb7330c`，MRA 为 `7b5c05f100f146f18b646637c7aacc10`。两次运行均为 `93142d2` 的海口种子 11，各有 96 批、两个收款平台。每批每平台恰有一条 `ledger_delta`。图中保存各批非零 `delta_profit`，其余已核实为零。样例中的 P1 #07 和 #10 按[原工作流](../../../workflows/research-evidence.md)定位。账本增量由批次归属，游标显示该批的决策开始时间。

## H42 原始证据

本地实验 `405999b6f6b54bf687a2f9c6bd67c5ec`，代码 `33bd7c1`，海口短窗，种子 42，固定分成。P1 #04 为场景显示名，位于 R43。下列位置均相对本机 `output/workbench/runs/<运行>/`。原始数据及位置坐标保留在本机。

- Greedy 运行 `11a9d2d3516c464ebda97790bdb2334e` 的 `events.jsonl` 第 177、791 行对应 B11 释放、B46 失效。
- MRA 运行 `cdd9d019c33b4e4d97592666938a5a63` 的 `events.jsonl` 第 171、291、309、676、681 行对应释放、分配、来源金额、来源回执与服务回执。B15 分配的 `assignment_id` 与两份 B34 回执相同。B43 卸载由该单生命周期记录确认。
- 该运行 `shared.json.gz` 的目录给出显示名和区域。按批次减一再整除 10 定位 `frames-NNNN.json.gz`，读取对应帧的 after 状态。B11、B15、B34、B46 的时间标签均为决策开始时间，B34 取件实际发生在 09:11:13。
- 票价 10.59，合作支付 3.177，行驶成本 1.4924054176317376。P1 记 7.413，P2 记 1.6845945823682624。单笔合计 9.097594582368262。样例的小数按原数值计算后舍入。示意图仅表达对象关系及事件顺序。
