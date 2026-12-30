# Intent Review · 改稿校对与编程验收

两款独立的中文桌面工具，帮你检查 AI 改过的内容。选一款就能开始，基础功能可以离线用，免注册、免密钥，不需要安装编程插件。

- **改稿校对助手**　对照原稿、改稿和修改要求，发现数字、条件、责任人和承诺的变化。可以只恢复改错的一处。
- **编程验收助手**　把开发要求与实际测试结果对应起来，找出失败、漏测或改代码后需要重跑的项目。

## 编程验收助手 v0.3.0

首次确认要求、用例和可信脚本后，继续在原来的工具里改代码。助手会等文件变化稳定后自动复验，列出失败和缺少依据的要求。默认只读，也可以一直自己运行测试。

1. **选项目。** 在 Mac 上点 **接入开发工具 → 选择文件夹**，选择与 Codex 相同的项目根目录。点 **一键接入 → 确认接入**，在 Codex 的 **设置 → Hooks** 逐项核对命令并信任，再新开本地对话。也可以在 Mac 或 Windows 直接选项目、粘贴要求。
2. **核对要求和用例。** 助手折叠重复内容和操作说明。确认清单后点 **批量关联**，选项目里已有的 JUnit XML 报告，一次核对多条要求。名称相近的用例需要自己选择。
3. **选运行方式。** 点 **登记并设置自动复验**，选已检查的 Node.js 脚本，核对项目、脚本和报告路径后点 **允许自动运行**。确认后立即跑一次。想自己运行就点 **登记等候报告**，下次改完点 **一键登记复验** 再重跑。

**从旧版升级**　先复制要保留的记录，完全退出旧版，在原位置替换编程验收助手。重新选择原项目，在 **接入工具** 检查 Codex。看到“需要更新”时点 **更新配置 → 确认接入**，回到 Codex 重新审核变更的结束通知，再开新对话。手工添加的通知请按[接入说明](tracker/README.md)自行核对。改稿校对助手无需更换。

[查看接入截图、停用方式和故障排查](docs/code-guide.md#connect) · [下载编程验收助手 Mac 版](https://github.com/BMWMWM/intent-review/releases/download/v0.3.0/intent-code-macos-arm64.zip)

## 下载安装

直接点击对应系统的下载链接。**第一次使用建议先试改稿校对，内置示例约一分钟就能走完。**

| 应用 | Mac · Apple 芯片 | Windows · x64 | 图文说明 |
| --- | --- | --- | --- |
| 改稿校对助手 | [下载 Mac 版](https://github.com/BMWMWM/intent-review/releases/download/v0.1.0/intent-text-macos-arm64.zip) | [下载 Windows 版](https://github.com/BMWMWM/intent-review/releases/download/v0.1.0/intent-text-windows-x64.zip) | [如何核对和恢复文稿](docs/text-guide.md) |
| 编程验收助手 | [下载 Mac 版](https://github.com/BMWMWM/intent-review/releases/download/v0.3.0/intent-code-macos-arm64.zip) | [下载 Windows 版](https://github.com/BMWMWM/intent-review/releases/download/v0.3.0/intent-code-windows-x64.zip) | [如何从失败走到通过](docs/code-guide.md) |

[下载订单练习包](https://github.com/BMWMWM/intent-review/releases/download/v0.3.0/order-example.zip) · [全部下载与版本说明](https://github.com/BMWMWM/intent-review/releases/tag/v0.3.0) · [SHA-256 校验值](https://github.com/BMWMWM/intent-review/releases/download/v0.3.0/SHA256SUMS.txt)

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

**只看报告，无需编程环境。** 解压[订单练习包](https://github.com/BMWMWM/intent-review/releases/download/v0.3.0/order-example.zip)，把 `结果.xml` 拖进编程验收助手。应该看到 3 条用例中有 1 条失败。练习故意留下一个问题，列表只有市场部的 3 条订单，导出却带出了全部 5 条。

**想验证修复是否有效？** 按[订单练习教程](docs/code-guide.md)在副本里登记三条要求，批量关联同名用例，授权运行 `运行.mjs`。看到两项通过、一项失败后，把 `订单.mjs` 中的 `const selected = orders` 改成 `const selected = filter(dept)`。保存后等自动复验，预期三项都通过。用桌面助手运行这份练习无需另装 Node.js。

接入开发工具是可选项。Mac 版可按项目启用 Claude Code、Qwen Code、Codex、Cursor 桌面端或本机命令行。其他客户端可用选区、粘贴或报告导入。Windows 版支持本地项目和报告跟踪，暂不接收客户端事件。[查看接入范围和停用方法](tracker/README.md)

## 使用边界

- **授权运行。** 只选择可信的本地脚本。脚本及其依赖以当前账户权限运行，可读写文件、访问网络。暂停跟踪、改动入口脚本、重新选择报告、切换或关闭项目、退出应用会撤销授权。随时可在 **运行与留存** 停用。接入客户端不会授予运行权限。
- **本机留存。** 默认完全退出会清空本轮材料。编程助手可在 **运行与留存 → 开启本机留存** 为每个项目保留一份清单摘要，含每项最近 15 条结果。重开项目后可恢复原关联报告的只读跟踪，运行脚本需重新授权。30 天未更新的摘要在启动或下次读取时清理。原始对话、手工备注、完整报告和运行授权不保存。项目接入配置单独保留，可在 **接入工具** 停用或移除。
- **保护资料。** 默认不读取历史会话、剪贴板历史或整台电脑。只选择允许读取的项目和文本。文件名过滤及内容遮盖无法识别所有敏感信息，请先脱敏。
- **按需启用模型。** 本地规则可以独立工作。只有在设置中选择本机 Ollama 后，主动点击模型功能才会向该服务提交当次材料。请确认本机服务可信且已关闭云端功能。
- **理解验证范围。** 客户端的结束通知只用于安排复验。若已收到指令和相关文件变化，迟迟没有结束通知，自动模式会在 15 秒无新变化后按文件快照复验。是否通过仍看新报告、关联用例与受测版本。业务预期、断言质量和外部依赖需要另行核实。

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
