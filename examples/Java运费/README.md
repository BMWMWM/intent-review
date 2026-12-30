# 满 50 元包邮

订单满 50 元免运费，不满 50 元收 6 元运费。括号里是订单金额，返回值是运费，单位都是元。

1. 准备好 JDK 11 或更高版本，用[编程验收助手 v0.5.0](https://github.com/BMWMWM/intent-review/releases/tag/v0.5.0)单独打开含 `Shipping.java` 的练习副本。点 **添加要求**，粘贴下面三行。

```text
Shipping.java 的 fee(49) 应返回 6
Shipping.java 的 fee(50) 应返回 0
Shipping.java 的 fee(51) 应返回 0
```

2. 点 **整理要求 → 确认更新清单 → 生成可执行测试**。核对预期后点 **生成测试文件**，再核对运行环境和报告路径，点 **允许自动运行**。
3. 首次只有 50 元这笔未通过，多收了 6 元运费。把 `Shipping.java` 中的 `total > 50` 改为 `total >= 50`，保存后等自动复验。三笔订单都应通过。
