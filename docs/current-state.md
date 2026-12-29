# MAPS 与 MPCS 的现有执行入口

基准版本 `24d1690`。两个入口共享 MPCS 的时钟、路网、任务、车辆和账本。实验能否比较取决于决策主体、数据与车队、时间窗和支付规则。固定场景和实测结果见[回归基线](regression-baseline.md)。

```mermaid
flowchart TD
    Dash[maps_demo.app] --> Demo[maps_demo.engine]
    CLI[mpcs.cli] --> Workflow[experiments.Workflow]
    Workflow --> Runner[experiments.Runner]
    Demo --> Prep[experiments.Presets / data.Adapters]
    Runner --> Prep
    Prep --> Env[core.Framework.Environment]
    Env --> Step[匹配 / 竞价 / 行驶 / 结算]
    Step --> Replay[演示快照与五阶段回放]
    Step --> Report[experiments.Reporting]
    Replay --> Preset[maps_demo.presets]
    Replay --> Figures[maps_demo.figures]
```

| 能力 | MAPS 演示 | MPCS 独立基线 |
| --- | --- | --- |
| 执行范围 | 目标平台执行所选策略，合作平台先处理自身订单再承接释放单 | 全部平台执行所选算法 |
| 分析时段 | 决策时刻早于到达窗口终点，回放保留后续帧 | 完整仿真期 |
| OP 与 AR | 目标平台账本收益和已匹配取件占其采样取件之比 | 全平台收益之和与全平台取件分配率 |
| BPT | 目标平台非空批次平均决策耗时，界面显示毫秒 | 每帧按有待分配取件的平台平均，记录秒 |
| 算法 | Greedy、规则式 RL-CAPA、ImpGTA、MRA、RamCOM | LocalSum、RL-CAPA、MRA、ImpGTA、Fed-LTD |
| RL-CAPA | 固定帧长、规则式 CAMA 与封顶 DAPA | 区域固定支付 |
| 产物 | 自定义回放 `output/maps-demo/latest.json`，城市预设按帧分块 | 每个方法独立保存事件、指标、进度、摘要和图表 |

## 复用边界

- 直接复用 `Environment.reset/step`、场景准备、路网与路径缓存、插单、车辆推进和结算。领域对象见 [MPCS 架构](architecture.md)。
- 通过适配器接入演示的目标平台决策、研究端独立算法、共享匹配的分池策略和跨平台机制。CLI 的 `greedy` 本地匹配器与演示中的 Greedy 策略承担不同职责。混合实验可选 `greedy` 或 `km`，跨平台机制有 `paper`、`regional-fixed` 和 `pool-random`。
- 复用 `maps_demo.presets.PresetSteps` 的按需读取和 `mpcs.experiments.Reporting` 的批次记录。实例级订单、竞价、账本关联需要演示回放中的明细。研究端批次汇总只记录聚合量。
- PPO 检查点通过冻结策略推理接入。训练、混合训练和流水线由原研究端提供。

## 本机资产

| 资产 | 相对仓库根目录的位置 |
| --- | --- |
| Synthetic | `mpcs.config.synthetic_experiment_config`，内存生成两节点路网 |
| 成都 | `dataset/Didichuxing/Chengdu/` 下的 `parcel_v2/` 和 `roadnetwork/map_ChengDu` |
| 上海、上海 16 平台 | `dataset/LaDe/Shanghai/` 下的 `parcel_v2/`、`parcel_v2_independent16_v2/`，共用 `roadnetwork/osm_shanghai_drive.graphml` |
| 城市回放 | `output/presets/{chengdu,shanghai}/` 下的 `manifest.json.gz`、`shared.json.gz` 及清单引用的分块 |
| 双平台 PPO | `output/ppo-cli/checkpoints/episode-000002.pt`，另有两份 workflow 及五份 mixed 或验证目录中的同名检查点 |

## 已知限制

研究端上海和上海 16 平台仅开放 Test。演示允许用户手选日期，不能据此推断研究数据含训练划分。演示每次比较使用一个随机种子。跨批次取件回执保存在取件帧的 `details` 中，按当前待处理清单展示会漏掉早先成交的包裹。

Git 跟踪 `demo_tests/`，本机 `tests/`、`dataset/`、`output/` 和检查点受忽略规则约束。新检出仓库可直接使用 Synthetic。城市回放按原始清单解析路径，`output/presets/adjust/` 保存假设数据，不能作为实测结果。
