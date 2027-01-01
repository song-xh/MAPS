# MAPS 英文提案

[英文正文](proposal.tex)采用 [PVLDB 第 20 卷格式](https://vldb.org/pvldb/volumes/20/formatting/)。将正文、[参考文献](proposal.bib)、[海口地图](haikou-map.png)和[配送员对照](haikou-courier.png)放到[官方模板](https://github.com/vldbproceedings/VLDB-Template)的根目录，与 `acmart.cls`（2.19）、`pvldb.sty` 和 `ACM-Reference-Format.bst` 放在一起。用 TeX Live 编译。

```sh
pdflatex proposal.tex
bibtex proposal
pdflatex proposal.tex
pdflatex proposal.tex
pdfinfo proposal.pdf
```

## 图表和样本

- 图 1 和表 1 取自[海口种子 11 的两次运行](../../workflows/research-evidence.md)。图 1 每行固定一份历史，每列选择一种本地算法。框线表示复现原批，动作针对 P1 #07，OP 覆盖整个批次。表 1 在 P1 的 B11–41 和 B11–57 两个窗口分别核对原值与差额。
- 图 2 说明回放读取与隔离执行的分工。图 3 两张截图来自英文界面的海口存档。进入 Greedy 的 B41，选中 P1 #07 并切换到 Settlement。将比较范围设为 Greedy / MRA，打开 Decision timeline，选择 P1-Courier0001 查看两份批前记录。图 4 对照 Greedy 与规则 RL-CAPA 对 P2 #03 的承接和取件时间。
- 第 3 节的共同释放案例取自[海口种子 42](reading/RESOURCES.md)。27 批分支在海口种子 11 的 Greedy 历史中把 B15 的 P1 #02 从 2 号车改给 1 号车。单批算法替换用[公开合成配置](../../examples/experiment.json)的种子 11，核对 B2 的四个平台与整批收益。
- 表 2 使用[隔离副本基准](../../maps_workbench/query_benchmark.py)的 H11-P2 四方法样本。[查询测量](../probe-performance.md)列出原始时间、范围、读取字节和六组合成规模结果。

按[演示征稿要求](https://www.vldb.org/2027/call-for-demos.html)，提案含参考文献至多四页。当前版本以 TeX Live 2025 编译为四页。作者和单位仍是占位项，完成署名后需复核页数、末页分栏和图表位置。
