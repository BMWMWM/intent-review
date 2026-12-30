# Intent Review · 改稿校对与编程验收

两款独立的中文桌面工具，帮你检查 AI 改过的内容。选一款就能开始，基础功能可以离线用，免注册、免密钥，不需要安装编程插件。

- **改稿校对助手**　对照原稿、改稿和修改要求，发现数字、条件、责任人和承诺的变化。可以只恢复改错的一处。
- **编程验收助手**　把开发要求与实际测试结果对应起来，找出失败、漏测或改代码后需要重跑的项目。

## 编程验收助手 v0.6.0

已有测试全部通过，恰好满 100 元的订单却没有打折。现在可以让 Codex 或 Claude Code 在原会话里补写这条边界测试，由助手在本机跑完整套测试。**如果你允许，新增用例失败时，助手会请原会话只修一次业务代码，再独立复验。**

### 在 Mac 上开启一轮 AI 协作

1. 在 **接入工具** 启用 Codex 或 Claude Code。旧版先更新配置，再到原工具逐项审核提交和结束通知，新开本地对话。
2. 点 **工程测试**，在当前版本跑通 pytest、Maven 或 Gradle。点 **AI 协作**，选择本轮使用的工具，按需勾选失败后允许一次修复，再点 **启用本轮协作** 并确认。
3. 回到同一项目的目标会话提出开发或验收需求。如果客户端未传来用户原文，在 **等待开发任务** 时点 **查看本轮说明 → 复制本轮说明**，随任务一起发给该会话。说明含本轮专用标记，请勿公开或复用。

每次只处理一个项目的一轮任务，20 分钟内有效。默认只补测。原工具按自己的权限写文件，助手不会替你授予额外权限或回滚修改。客户端版本、审核状态和实际送达情况会影响协作。[查看完整步骤与停止条件](docs/code-guide.md#collaboration)

### 其他验收方式

先点 **选择项目**，打开项目根目录。Mac 和 Windows 都能点 **添加要求** 粘贴原文。Mac 上想直接接收 Codex 等工具的新指令，可先按[接入步骤](docs/code-guide.md#connect)完成项目授权和客户端审核。

| 现在想做什么 | 在助手中怎么选 |
| --- | --- |
| 查找现有测试可能漏掉的情况 | 点 **源码分析**，按来源文件和关键词筛选。先查 **待核对场景**，再到 **可生成测试** 核对有明确预期的例子。[试一次边界检查](docs/code-guide.md#analysis) |
| 运行项目原有的测试套件 | 点 **工程测试**，选择检测到的 pytest、Maven 或 Gradle，核对环境与报告路径后再授权。[准备本机环境](docs/code-guide.md#framework) |
| 先把对话整理成可检查的要求 | **对话验收 → 仅自动整理**。明确的新要求会加入清单，歧义、替换和撤回留给你核对。此操作不授予测试运行权限。 |
| 项目已有可运行的测试 | **对话验收 → 开启自动验收**。没有唯一推荐时点 **选择其他入口**。核对脚本、运行环境和报告路径，再允许自动运行。 |
| 只有业务函数，还没有测试 | 用“`discount.py 的 payable(100) 应返回 80`”这样的句子写明输入和预期。确认清单后点 **生成可执行测试**，分别确认创建文件和运行测试。 |
| 继续用原来的测试流程 | 点 **批量关联**，用已有的 JUnit XML 匹配用例。选 **登记等候报告** 后，再自行运行测试。 |

**普通对话验收只收到状态时**，可以在 **补充原指令** 中粘贴要求，或从 **对话验收 → 只收到状态时怎么办？** 复制给 Codex 的说明。回复中的候选要求仍需你确认。这份说明不能替代 AI 协作的本轮专用说明。[查看回复格式](tracker/README.md#reply)

**从旧版升级**　先复制要保留的记录，完全退出旧版，在原位置替换编程验收助手。重新打开原项目，在 **接入工具** 检查 Codex 或 Claude Code。看到“需要更新”时点 **更新配置 → 确认接入**。新版的提交和结束通知都采用同步回传，两项都要重新审核。手工添加的通知请按[接入说明](tracker/README.md#manual)自行更新。改稿校对助手无需更换。

[查看接入截图、停用方式和故障排查](docs/code-guide.md#connect) · [下载编程验收助手 Mac 版](https://github.com/BMWMWM/intent-review/releases/download/v0.6.0/intent-code-macos-arm64.zip)

## 下载安装

直接点击对应系统的下载链接。**第一次使用建议先试改稿校对，内置示例约一分钟就能走完。**

| 应用 | Mac · Apple 芯片 | Windows · x64 | 图文说明 |
| --- | --- | --- | --- |
| 改稿校对助手 | [下载 Mac 版](https://github.com/BMWMWM/intent-review/releases/download/v0.1.0/intent-text-macos-arm64.zip) | [下载 Windows 版](https://github.com/BMWMWM/intent-review/releases/download/v0.1.0/intent-text-windows-x64.zip) | [如何核对和恢复文稿](docs/text-guide.md) |
| 编程验收助手 | [下载 Mac 版](https://github.com/BMWMWM/intent-review/releases/download/v0.6.0/intent-code-macos-arm64.zip) | [下载 Windows 版](https://github.com/BMWMWM/intent-review/releases/download/v0.6.0/intent-code-windows-x64.zip) | [如何从失败走到通过](docs/code-guide.md) |

[下载订单练习包](https://github.com/BMWMWM/intent-review/releases/download/v0.6.0/order-example.zip) · [下载多语言练习合集](https://github.com/BMWMWM/intent-review/releases/download/v0.6.0/examples-multilang.zip) · [版本说明](https://github.com/BMWMWM/intent-review/releases/tag/v0.6.0) · [SHA-256 校验值](https://github.com/BMWMWM/intent-review/releases/download/v0.6.0/SHA256SUMS.txt)

1. **Mac** 使用 Apple 芯片和 macOS 13 或以上版本。双击 ZIP 解压，打开同名应用。需要接入编程客户端时，先把应用移到固定位置，避免以后配置路径失效。
2. **Windows** 右键选择“全部解压”。打开解压后的文件夹，运行同名 `.exe`，保留旁边的文件和目录。
3. **如果看到一堆代码**，你可能下载了 GitHub 的 `Source code` 或 `Code → Download ZIP`。请返回上面的表格，直接点蓝色的应用下载链接。

> Mac 包采用本地签名，未经 Apple 公证。Windows 便携包未经商业签名，尚未在 Windows 真机验证。若系统提示开发者无法验证，请先核实来源和所在组织的安装政策，保持系统防护开启。

## 试一次改稿校对

1. 打开改稿校对助手，点右上角 **查看示例 → 交付通知**。
2. 原稿约定收到预付款后 5 个工作日内发货。要求只把 5 改为 3，改稿却变成“3 天内到货”。
3. 确认数字修改已保留，再对起算条件、时间单位和履行动作分别点 **恢复此处**。
4. 检查“当前改稿”中是否出现 **收到预付款后 3 个工作日内发货**，再点 **复制当前改稿**。

![改稿校对示例，保留数字调整并定位其余三处变化](docs/images/text-review.png)

换成自己的两份文稿，修改要求可以不填。每份最多 1,200 个字符。复杂语义与隐含条件仍需人工复读。[查看详细教程和快捷键设置](docs/text-guide.md)

## 试一次编程验收

**只看报告，无需编程环境。** 解压[订单练习包](https://github.com/BMWMWM/intent-review/releases/download/v0.6.0/order-example.zip)，把 `结果.xml` 拖进编程验收助手。应该看到 3 条用例中有 1 条失败。练习故意留下一个问题，列表只有市场部的 3 条订单，导出却带出了全部 5 条。

**想验证修复是否有效？** 按[订单练习教程](docs/code-guide.md)在副本里登记三条要求，授权运行推荐的 `运行.mjs`。看到两项通过、一项失败后，把 `订单.mjs` 中的 `const selected = orders` 改成 `const selected = filter(dept)`。保存后等自动复验，预期三项都通过。桌面包自带 Node.js。

**想找到已有测试漏掉的临界值？** 解压[多语言练习合集](https://github.com/BMWMWM/intent-review/releases/download/v0.6.0/examples-multilang.zip)，单独打开 [Maven 阶梯折扣](examples/Maven阶梯折扣/) 或 [Gradle 配送费](examples/Gradle配送费/) 的副本。先跑原有测试，再生成文档中写明的临界值测试，最后改一行代码复验。需要本机 JDK 17 及以上版本和相应构建工具，运行时可能联网下载依赖。

**想从零生成测试？** 合集中的 [Python 折扣](examples/Python折扣/) 和 [Java 运费](examples/Java运费/) 只带一个业务文件和三行可粘贴的要求。分别需要本机 Python 3 或 JDK 11 及以上版本，适合先体验单文件测试。

接入开发工具是可选项。Mac 版可按项目启用 Claude Code、Qwen Code、Codex、Cursor 桌面端或本机命令行。其他客户端可用选区、粘贴或报告导入。Windows 版支持本地项目和报告跟踪，暂不接收客户端事件。[查看接入范围和停用方法](tracker/README.md)

## 使用边界

- **授权运行。** 只选择可信的本地脚本。脚本及其依赖以当前账户权限运行，可读写文件、访问网络。暂停跟踪、改动入口脚本、重新选择报告、切换或关闭项目、退出应用会撤销授权。随时可在 **运行与留存** 停用。接入客户端不会授予运行权限。
- **工程测试。** 每次授权后首次运行最多 5 分钟，后续复验最多 2 分钟。同次授权内可复用下载的构建依赖。助手不读取个人仓库凭据，私有依赖可能需要在原环境自行运行。
- **源码分析。** 仅在本机静态读取，不执行项目、不上传源码。静态线索不能证明测试覆盖率。开启 AI 协作后，开发工具仍按其自身权限和数据处理方式工作。
- **本机留存。** 默认关闭项目会清空本轮材料。点 **运行与留存 → 开启本机留存** 可为每个项目保留一份摘要，含每项最近 15 条结果。重开时可恢复原关联报告的只读跟踪，运行需重新授权。想暂时用空清单，选 **对话验收 → 保留历史，另开一轮**。30 天未更新的摘要在启动或下次读取时清理。原始对话、手工备注、完整报告和运行授权不存入摘要。
- **保护资料。** 默认不读取历史会话、剪贴板历史或整台电脑。只选择允许读取的项目和文本。文件名过滤及内容遮盖无法识别所有敏感信息，请先脱敏。
- **按需启用模型。** 本地规则可以独立工作。只有在设置中选择本机 Ollama 后，主动点击模型功能才会向该服务提交当次材料。请确认本机服务可信且已关闭云端功能。
- **理解验证范围。** 普通自动验收只自动关联符合条件的唯一同名用例。等待开发工具结束时，15 秒没有新变化，助手会按文件快照复验。请核实测试实际检查的内容。使用其他框架、自定义命令或特殊环境的项目，可自行运行并导入 JUnit XML。[支持的入口和报告](docs/code-guide.md#runtimes)

## 从源码运行

仅开发者需要本节。使用 Node.js 22.12 及以上版本和 npm，在项目根目录执行以下命令。

```sh
npm ci
node node_modules/electron/install.js
npm run text
```

启动编程验收助手用 `npm run code`，运行自动化测试用 `npm test`。Mac 从源码启动并需要使用选区快捷键时，另执行以下命令。已打包的 Mac 应用内含选区工具。

```sh
mkdir -p .cache
swiftc -O desktop/selection.swift -o .cache/selection-helper
```

[编译与打包](packaging/README.md) · [编程工具接入](tracker/README.md) · [练习源码](examples/订单导出/)

提交问题时请附操作系统、应用版本、操作步骤、预期和实际结果。请使用虚构样例，避免在公开讨论里上传真实文稿、项目日志、密钥或个人信息。
