# 工作台学习插件

[Tiny Pool](../examples/tiny_policy.py) 用一个共享的 PyTorch 网络，根据运费、等待时间和每车待取件数选择本地处理或释放。训练时按网络给出的概率采样，用一轮仿真的经营利润更新权重。联合模式汇总所有平台的利润，混合模式只使用学习平台的利润。评估时冻结权重，按概率阈值决策。

## 运行示例

在算法中心登记可信的本地文件 `examples/tiny_policy.py`，选择 Tiny Pool，使用 Synthetic、两个平台、每平台六件取件、CPU 两轮。训练完成后打开评估草稿。把本地概率阈值设为 0，再加入取值 1 的参数变体，可在批次回放中对照本地请求与释放请求。分池之后，匹配器决定可行的本地插入，跨平台机制选择合作方案，环境负责校验、移动和结算。

以下示例在项目根目录调用已启动的工作台。将 `base` 改为工作台实际地址。

```python
from pathlib import Path
import time
import httpx

base = "http://127.0.0.1:8060/api/"
api = httpx.Client(base_url=base, timeout=120)
api.post("plugins", json={"path": str(Path("examples/tiny_policy.py").resolve())}).raise_for_status()
scenario = {"platforms": 2, "pickups_per_platform": 6}
spec = {
    "name": "Tiny Pool", "algorithm": "tiny-pool", "device": "cpu", "episodes": 2, "seed": 11,
    "scenario": {**scenario, "split": "train"}, "evaluation": {**scenario, "split": "test"},
    "parameters": {"learning_rate": 0.01}, "evaluation_parameters": {"local_threshold": 0.5},
}
api.post("training/validate", json=spec).raise_for_status()
job = api.post("training", json=spec).raise_for_status().json()
while job["status"] in {"queued", "running"}:
    time.sleep(1)
    job = api.get("training/" + job["id"]).raise_for_status().json()
if job["status"] != "succeeded":
    raise RuntimeError(job["error"] or job["message"])
print(api.get("training/" + job["id"] + "/metrics").json())
draft = job["draft"]
print(api.post("algorithms/dry-run", json=draft).raise_for_status().json())
print(api.post("experiments", json=draft).raise_for_status().json()["id"])
```

混合模式下，在提交训练前更新 `spec`，例如让 P2 对阵 MRA。此时每个策略单独配置推理参数，草稿中的模型键为 `mixed`。

```python
spec["profile"] = {
    "mode": "custom_mixed_policy", "learner_platform": "P2",
    "platform_policies": {"P1": "mra", "P2": "tiny-pool"},
    "local_matcher": "km", "cross_mechanism": "paper",
}
spec["evaluation_parameters"] = {"tiny-pool": {"local_threshold": 0.5}}
```

## 插件接口

工作台在独立进程中执行插件的 `register(runner)`。普通分池规则沿用 `runner.register_policy`，参见[运费阈值策略](../examples/threshold_policy.py)。学习策略通过以下接口登记。

```python
def register(runner):
    runner.register_learner("tiny-pool", inspect_checkpoint=inspect_checkpoint,
                            load_policy=load_policy, train=train)
```

模块级字典 `ALGORITHMS` 以策略 ID 为键。`name`、`description`、`framework` 用于展示。`schema` 和 `training_schema` 是推理与训练参数各自的 JSON Schema，根类型为对象。省略的参数按属性的 `default` 补全。学习插件的决策点为 `pool`。默认支持 `all_platform_evaluation` 和 `custom_mixed_policy`，仅支持一种时用 `modes` 列出该模式。联合模式默认使用 `greedy` 本地匹配和 `paper` 合作机制，可通过 `local_matcher` 和 `mechanism` 声明其他实现。混合模式采用阵容的公共配置。

| 函数 | 约定 |
| --- | --- |
| `inspect_checkpoint(path)` | 接收本地 `Path`，验证格式和网络权重，返回含 `schema_version`、`platform_ids` 和可选 `parameters` 的 JSON 对象。联合模型覆盖从 P1 开始的全部平台，混合模型只列学习平台。 |
| `load_policy(path, parameters)` | 加载冻结权重与推理参数，返回 `decide(config, platform_id, observation)`。对每个 `waiting_pickups` 中的包裹，以包裹 ID 为键返回一个 `ParcelAction`。 |
| `train(...)` | 见下表。保存最终权重，返回检查点文件的 `Path`。仅提供推理的插件可以省略该函数和训练参数。 |

训练函数接收以下关键字参数。

| 参数 | 用途 |
| --- | --- |
| `settings`、`config`、`prepared` | 已解析的训练设置、MPCS 配置与固定训练场景。工作台负责关闭场景。 |
| `seed`、`episodes`、`device`、`parameters` | 随机种子、轮数、设备和已校验的训练参数。 |
| `play_episode(policy, seed)` | 在隔离的场景副本中执行一轮，接入与评估相同的对手、匹配器和合作机制。返回含 `profit_by_platform`、`operating_profit`、`assignment_rate` 的摘要。 |
| `check_cancelled()` | 取消时抛出异常。长时间计算中也可调用。 |
| `on_episode(record)` | 每轮按顺序上报一次，`episode` 从 1 开始。可记录 `learner`、`reward`、`operating_profit`、`assignment_rate`、`actor_loss`、`critic_loss`。数值需为有限值。 |
| `output_dir` | 任务专属的本地输出目录。 |

也可用 `POST /api/models` 登记已有权重，请求包含 `path` 和 `algorithm`，省略算法时按 PPO 处理。模型绑定算法 ID、实现版本和平台。重新登记同名插件会创建新版本，已提交的实验沿用原快照。新实验需选择当前版本的模型。

## 限制

插件能执行本地 Python 代码，适用于可信文件。学习插件支持分池决策，不接管环境结算。批次回放保留实际行为，决策探查器无法恢复插件私有历史。Tiny Pool 用于演示训练与推理接口，短训练的收益不代表策略优劣。
