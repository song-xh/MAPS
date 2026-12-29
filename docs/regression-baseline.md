# 固定场景回归基线

基准版本 `24d1690`。在仓库根目录运行两个独立协议的短测试。

```powershell
python -m pytest -q workbench_tests/test_baseline.py
```

## 目标平台演示

Synthetic，Test，种子 11，4 个平台，目标 P1。每个平台 10 件取件、0 件送件、2 名配送员。到达窗口 00:00–00:01，帧间隔 30 秒，取件期限 60 秒，服务半径 10 公里，分成比例 0.3。

| 算法 | 本地 | 跨平台 | 窗口截止时已匹配 | AR | OP | 末帧已匹配 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Greedy | 2 | 2 | 4 | 40% | 51.0045 | 10 |
| 规则式 RL-CAPA | 5 | 0 | 5 | 50% | 74.95 | 10 |

两次回放各有 4 个物理帧、20 个阶段。前两帧用于分析。第 3 帧的决策时刻为 60 秒，已到窗口终点。收益绝对误差容限为 `1e-8`，BPT 与墙钟耗时随机器负载变化。

## 全平台研究入口

```powershell
python -m mpcs datasets
python -m mpcs algorithms
python -m mpcs mechanisms
python -m mpcs run --dataset synthetic --split test --seed 11 --methods mra impgta --output output/baseline/cli --no-progress
```

双平台默认场景共 4 件取件、4 件送件、4 名配送员，6 帧。两种算法都本地匹配全部取件。MRA 的 P1、P2 收益分别为 29.90、29.95，合计 59.85。ImpGTA 分别为 30.00、29.95，合计 59.95。每个算法目录的 `events.jsonl` 含 6 条批次记录，`metrics.csv`、`progress.json` 和 `summary.json` 对应最后一帧。

双平台 PPO 检查点在同一场景下以 CPU 冻结推理，6 帧匹配 4 件，收益 59.95。

```powershell
python -m mpcs run --dataset synthetic --split test --seed 11 --methods ppo --ppo-checkpoint output/ppo-cli/checkpoints/episode-000002.pt --output output/baseline/ppo --no-progress
```

## 城市预设

两城的原始清单各有 5 个算法，每算法 216 帧、22 个分块，引用文件齐全。下表来自已有清单和共享路网，分析范围为 P1 的前 180 帧。

| 城市 | 节点 / 有向边 | P1 取件 | Greedy 已匹配 / OP | 规则式 RL-CAPA 已匹配 / OP |
| --- | ---: | ---: | ---: | ---: |
| 成都 | 36,630 / 101,432 | 6,975 | 4,067 / 49,748.5560 | 4,002 / 49,096.1103 |
| 上海 | 96,524 / 283,032 | 1,408 | 1,028 / 11,576.6046 | 1,106 / 12,404.3821 |

上海规则式 RL-CAPA 的 P1 #283 在第 48 批由 P3 中标，支付 3.30，第 54 批的来源方回执记录收益 7.70。该包裹已离开第 54 批的待处理清单。按包裹关联这两个分块可验证跨批回执展示。

## 运行环境

Windows 11，Python 3.12.3，NumPy 1.26.4，SciPy 1.13.1，NetworkX 3.2.1，Matplotlib 3.8.4，Dash 3.4.0，Plotly 5.22.0，pytest 7.4.4，Node 24.19.0，npm 11.19.0。原演示以 `python -m maps_demo.app` 启动，默认地址为 `http://127.0.0.1:8050`。Dash 测试客户端请求首页、布局和回调依赖均返回 HTTP 200。

## 环境限制

本机 Anaconda 基础环境的 PyTorch 会重复加载 OpenMP。上述推理进程通过 `PYTHONPATH` 选择本机 Conda 包目录 `D:/Compiler/Anaconda3/pkgs/pytorch-2.5.1-py3.12_cuda12.1_cudnn9_0/Lib/site-packages`。该环境识别 CUDA 12.1 和 GeForce RTX 4060 Laptop GPU。短测试仅依赖 CPU。
