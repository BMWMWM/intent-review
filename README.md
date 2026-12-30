# Intent Review · 改稿校对与编程验收

两款独立的中文桌面工具，帮你检查 AI 改过的内容。选一款就能开始，基础功能可以离线用，免注册、免密钥，不需要安装编程插件。

- **改稿校对助手**　对照原稿、改稿和修改要求，发现数字、条件、责任人和承诺的变化。可以只恢复改错的一处。
- **编程验收助手**　把开发要求与实际测试结果对应起来，找出失败、漏测或改代码后需要重跑的项目。

## 在 Mac 上接入 Codex

**编程验收助手 v0.2.0** 支持一键接入 Codex、Cursor、Claude Code 和 Qwen Code。已安装 v0.1.0 的用户先复制要保留的记录、完全退出旧版，再用下方 Mac 新包替换原应用。替换时尽量保持应用路径不变。无需更换改稿校对助手。

1. 点 **接入开发工具 → 选择文件夹**，选择 Codex 打开的同一个项目根目录。
2. 在 Codex 一行点 **一键接入 → 确认接入**。助手合并项目通知配置，无需手改文件。
3. 回到 Codex，打开 **设置 → Hooks**，核对并信任本助手的命令。新开一个本地对话，把助手提供的验证语句发过去。
4. 看到 **已收到 Codex 的新指令** 后点 **查看开发记录**。只想试连可以忽略这条指令，正式要求需核对后加入清单。

[查看接入截图、停用方式和故障排查](docs/code-guide.md#connect) · [下载编程验收助手 Mac 版](https://github.com/BMWMWM/intent-review/releases/download/v0.2.0/intent-code-macos-arm64.zip)

## 下载安装

直接点击对应系统的下载链接。**第一次使用建议先试改稿校对，内置示例约一分钟就能走完。**

| 应用 | Mac · Apple 芯片 | Windows · x64 | 图文说明 |
| --- | --- | --- | --- |
| 改稿校对助手 | [下载 Mac 版](https://github.com/BMWMWM/intent-review/releases/download/v0.1.0/intent-text-macos-arm64.zip) | [下载 Windows 版](https://github.com/BMWMWM/intent-review/releases/download/v0.1.0/intent-text-windows-x64.zip) | [如何核对和恢复文稿](docs/text-guide.md) |
| 编程验收助手 | [下载 Mac 版](https://github.com/BMWMWM/intent-review/releases/download/v0.2.0/intent-code-macos-arm64.zip) | [下载 Windows 版](https://github.com/BMWMWM/intent-review/releases/download/v0.2.0/intent-code-windows-x64.zip) | [如何从失败走到通过](docs/code-guide.md) |

[下载订单练习包](https://github.com/BMWMWM/intent-review/releases/download/v0.2.0/order-example.zip) · [全部下载与版本说明](https://github.com/BMWMWM/intent-review/releases/tag/v0.2.0) · [SHA-256 校验值](https://github.com/BMWMWM/intent-review/releases/download/v0.2.0/SHA256SUMS.txt)

1. **Mac** 使用 Apple 芯片和 macOS 13 或以上版本。双击 ZIP 解压，打开同名应用。需要接入编程客户端时，先把应用移到固定位置，避免以后配置路径失效。
2. **Windows** 右键选择“全部解压”。打开解压后的文件夹，运行同名 `.exe`，保留旁边的文件和目录。
3. **如果看到一堆代码**，你可能下载了 GitHub 的 `Source code` 或 `Code → Download ZIP`。请返回上面的表格，直接点蓝色的应用下载链接。

> Mac 包已在 Apple 芯片设备实际启动，采用本地签名，未经 Apple 公证。Windows 便携包未经商业签名，已检查压缩结构与资源，尚未在 Windows 真机运行。如果系统提示开发者无法验证，请先核实来源和所在组织的安装政策，保持系统防护开启。

## 试一次改稿校对

1. 打开改稿校对助手，点右上角 **查看示例 → 交付通知**。
2. 原稿约定收到预付款后 5 个工作日内发货。要求只把 5 改为 3，改稿却变成“3 天内到货”。
3. 确认数字修改已保留，再对起算条件、时间单位和履行动作分别点 **恢复此处**。
4. 检查“当前改稿”中是否出现 **收到预付款后 3 个工作日内发货**，再点 **复制当前改稿**。

![改稿校对示例，保留数字调整并定位其余三处变化](docs/images/text-review.png)

换成自己的两份文稿，修改要求可以不填。每份最多 1,200 个字符。复杂语义与隐含条件仍需人工复读。[查看详细教程和快捷键设置](docs/text-guide.md)

## 试一次编程验收

**只看报告，无需编程环境。** 解压[订单练习包](https://github.com/BMWMWM/intent-review/releases/download/v0.2.0/order-example.zip)，把 `结果.xml` 拖进编程验收助手。应该看到 3 条用例中有 1 条失败。练习故意留下一个问题，列表只有市场部的 3 条订单，导出却带出了全部 5 条。

**想验证修复是否有效？** 按[订单练习教程](docs/code-guide.md)在练习副本里登记“导出保留部门筛选”，跟踪报告、绑定同名用例，自己执行测试，修正一行代码再运行一次。完成后会看到下面的结果。只有这个练习的重跑环节需要 Node.js。

![订单练习复验结果，保留上一次失败和本次通过的依据](docs/images/code-proof.png)

接入开发工具是可选项。Mac 版可按项目启用 Claude Code、Qwen Code、Codex、Cursor 桌面端或本机命令行。其他客户端可用选区、粘贴或报告导入。Windows 版支持本地项目和报告跟踪，暂不接收客户端事件。[查看接入范围和停用方法](tracker/README.md)

## 使用边界

- **保留结果。** 完全退出会清除本轮文稿、清单和证据，退出前请复制需要保留的内容。一键接入会保留本机授权记录和项目级通知配置。重新选择原项目时，若配置和应用路径未变，可自动恢复接收。停用或移除请在“接入工具”中操作。
- **保护资料。** 默认不读取历史会话、剪贴板历史或整台电脑。只选择允许读取的项目和文本。文件名过滤及内容遮盖无法识别所有敏感信息，请先脱敏。
- **按需启用模型。** 本地规则可以独立工作。只有在设置中选择本机 Ollama 后，主动点击模型功能才会向该服务提交当次材料。请确认本机服务可信且已关闭云端功能。
- **理解验证范围。** 编程助手不会替你执行仓库里的命令。测试报告和文件快照只能说明已关联的检查，业务预期和用例质量仍需由人确认。客户端事件按公开协议用合成输入验证，具体版本请先用练习项目检查。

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
