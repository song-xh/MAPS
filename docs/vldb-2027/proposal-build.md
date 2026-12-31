# MAPS 英文提案

[英文正文](proposal.tex)、[参考文献](proposal.bib)和[合成案例试算界面](public-trial.png)共用 [PVLDB 第 20 卷格式](https://vldb.org/pvldb/volumes/20/formatting/)。将这三个文件放到[官方模板](https://github.com/vldbproceedings/VLDB-Template)的根目录，与 `acmart.cls`（2.19）、`pvldb.sty` 和 `ACM-Reference-Format.bst` 放在一起。用 TeX Live 编译。

```sh
pdflatex proposal.tex
bibtex proposal
pdflatex proposal.tex
pdflatex proposal.tex
```

图 1、图 3 和表 1 使用[海口短实验](../demo-design/research/amras-comparison.md)。图 4 使用[合成工作负载](../../examples/experiment.json)的种子 11。表 2 来自[隔离副本基准](../../maps_workbench/query_benchmark.py)，单次时间线对照见[已有记录](../probe-performance.md)。

根据[演示征稿要求](https://www.vldb.org/2027/call-for-demos.html)，提案含参考文献共计至多四页。当前作者与单位待填，正式署名后需复核页数。
