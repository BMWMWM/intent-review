# 满 100 元减 20 元

订单满 100 元立减 20 元，不满 100 元按原价支付。括号里是订单金额，返回值是实际应付金额，单位都是元。

1. 准备好本机 Python 3，用[编程验收助手 v0.4.0](https://github.com/BMWMWM/intent-review/releases/tag/v0.4.0)单独打开含 `discount.py` 的练习副本。点 **添加要求**，粘贴下面三行。

```text
discount.py 的 payable(99) 应返回 99
discount.py 的 payable(100) 应返回 80
discount.py 的 payable(101) 应返回 81
```

2. 点 **整理要求 → 确认更新清单 → 生成可执行测试**。核对预期后点 **生成测试文件**，再核对运行环境和报告路径，点 **允许自动运行**。
3. 首次只有 100 元这笔未通过，实际收了 100 元。把 `discount.py` 中的 `total > 100` 改为 `total >= 100`，保存后等自动复验。三笔订单都应通过。
