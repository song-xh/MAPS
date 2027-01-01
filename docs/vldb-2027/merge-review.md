# 研究工作台合并审查

审查范围为 `git diff 4d4ee46...e7c8e6e` 的 21 个提交。后续 `8f99420` 更新了项目说明。以下为代码路径及本地存档核对，复现和修复列在 [R0](investigation-plan.md)。行号以该范围终点为准。

## Standards

**规范冲突**

1. [packages.py 140–149](../../maps_workbench/packages.py#L140) 的 `options = view["profit"] if view["tab"] in ("profit", "probe") else {}` 丢掉[分析页](../../web/src/Analysis.tsx#L1159)保存在 `overview[run.id]` 中的选择。海口框选第 11–41 批并保存发现，ZIP 的 OP 仍使用全时段、全部平台。与[已保存的发现及实验包](../../CONTEXT.md)对分析选择和独立复核的定义冲突。导出应读取该运行保存的时段与平台。
2. [study.py 244–249](../../maps_workbench/study.py#L244) 仅在 `if body.tab == "probe":` 下补记默认基线。普通收益发现若沿用默认基线，回收该方法唯一运行后，[analysis.py 128–132](../../maps_workbench/analysis.py#L128) 的 `else next(iter(methods))` 会改选其余方法。与 [ADR 0009](../adr/0009-finding-packages.md) 缺失引用显式展示的原则冲突。应固定各组实际基线，缺失时留空差值。
3. [external.py 247](../../maps_workbench/external.py#L247) 的 `row.get("source_order_id", row["order_id"])` 会把旧海口固定窗分区的 `anon-…` 当成来源编号。旧分区也缺少 `source_values`，[lineage.py 90–94](../../maps_workbench/lineage.py#L90) 的 `if raw is not None:` 无法纠正。按[订单来源](../../CONTEXT.md)和 [ADR 0003](../adr/0003-daily-order-allocation.md)，不能核实的原始编号应显示缺失。[空编号输入用例](../../workbench_tests/test_imports.py#L147)及本机旧资产 `f926a26a` 确认这种情况可达，514 行中有 4 个生成编号，两列来源字段均缺失。

**判断项**

- 可能的 Duplicated Code。[ProbeHistory.tsx 54–60](../../web/src/ProbeHistory.tsx#L54) 的 `query.set('peer', second.id)` 与 [Research.tsx 115–125](../../web/src/Research.tsx#L115) 的 `query.set('peer', second.probe_id)` 各自组装同一套双历史参数。[DecisionFinder.tsx 45–46](../../web/src/DecisionFinder.tsx#L45) 再次列出五项。可集中到 [study.ts](../../web/src/study.ts)。

## Spec

依据本地 `.scratch/vldb-2027-demo-delivery/spec.md` 与[研究交付说明](../research-delivery.md)。

1. **同一发现的两个入口可能打开不同试算。** 需求第 36 行要求“参照试算编号与顺序不变”。海口 B41 新增第三份兼容试算后，发现链接和订单追踪仍打开原配对，但收益页“分歧在两次试算中消失”按最新优先，每单只留首对。该入口应优先使用已保存的引用。见 [probes.py 114–122](../../maps_workbench/probes.py#L114)、[decision_finder.py 78–115](../../maps_workbench/decision_finder.py#L78) 和 [DecisionFinder.tsx 43–46、87–90](../../web/src/DecisionFinder.tsx#L43)。
2. **分析页的时间窗和平台未用于离线账本。** 交付说明第 2 项要求“由同一份事实产生交互视图和离线报告”。选 P1、刷选第 11–41 批并保存，ZIP 仍按全时段全平台计算，还可能带入上次仿真选择的订单。导出应读取当前运行的 overview。见 [Analysis.tsx 1158–1175](../../web/src/Analysis.tsx#L1158)、[packages.py 27–34](../../maps_workbench/packages.py#L27) 和 [139–148](../../maps_workbench/packages.py#L139)。
3. **普通收益发现未固定默认基线。** 需求第 33 行要求保存“分组基线”。从 MRA 保存收益发现，未手动切换默认 Greedy 基线时，回收 Greedy 后重新导出会改用剩余首个方法。应保存实际显示的基线，缺失时停算差值。见 [study.py 244–249](../../maps_workbench/study.py#L244)、[analysis.py 126–132](../../maps_workbench/analysis.py#L126) 和 [packages.py 178–180](../../maps_workbench/packages.py#L178)。
4. **城市存档复制的收益链接无法再保存发现。** 交付说明第 1、2 项要求“保留自由实验和城市预设”“保存方法运行”。复制链接带上 `selection`，保存时直接读取预设没有的 `exp["spec"]`，会触发 `KeyError`。见 [Profit.tsx 790–803](../../web/src/Profit.tsx#L790)、[replay.py 108–115](../../maps_workbench/replay.py#L108) 和 [study.py 211–215](../../maps_workbench/study.py#L211)。

未发现范围外行为。

Standards 共 4 项，首要问题是分析选窗与离线 OP 口径不一致。Spec 共 4 项，首要问题是已保存发现的配对入口指向新增试算。
