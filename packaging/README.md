# 两款桌面应用的本机打包

从项目根目录运行。构建机为 Apple 芯片 Mac，需有 Node.js 22.12 或更新版、npm、Python 3、Xcode 命令行工具及 macOS 自带签名与图标工具。

```sh
# 首次准备依赖。本机若已准备完成可跳过准备步骤。
npm ci
node node_modules/electron/install.js
npm ci --prefix packaging --ignore-scripts

# 同时生成两款应用，各含 macOS 和 Windows 包。再独立复核一次。
npm run pack
npm run pack -- --verify
```

只处理一款或一种平台时可组合参数。按产品选择 `--product code` 或 `--product text`，按平台选择 `--platform mac` 或 `--platform win`。

```sh
npm run pack -- --product text --platform mac
npm run pack -- --product text --platform mac --verify
npm run pack -- --product code --platform win
npm run pack -- --product code --platform win --verify
```

| 应用 | macOS 13 或更新版，Apple 芯片 | Windows x64 |
| --- | --- | --- |
| 编程验收助手 | `dist/编程验收助手.app` | `dist/编程验收助手-Windows-x64.zip` |
| 改稿校对助手 | `dist/改稿校对助手.app` | `dist/改稿校对助手-Windows-x64.zip` |

macOS 可在本机直接打开应用。Windows 需先完整解压，在同名目录中运行应用程序，保留目录内其他文件。两个应用均自带运行时，打开和使用本机规则无需安装 Node.js 或联网。

## 来源与校验

- 打包使用根目录锁定版本的 Electron。macOS 从本机安装的官方 arm64 运行时构建。首次生成 Windows 包会从 Electron 官方 GitHub 发布页下载 x64 压缩包，使用锁定 npm 包中的 SHA-256 校验值核对，原件缓存在 `.cache/packaging/`。后续构建和校验可复用已通过核对的本地缓存。
- `build.mjs` 指定运行文件清单。仅编程验收助手带项目跟踪模块，两个应用分别使用各自的入口和应用标识。两端保留 Electron、Chromium 及 Lucide 许可文件。更新运行文件时需要同步清单。修改 `packaging/icons/` 下的 SVG 后，运行 `npm run pack -- --icons` 更新托盘图标，再重新打包。
- 先在项目缓存目录构建，按清单逐项比对当前文件内容，校验完毕后再替换本次指定的输出。校验期间如改动源文件，请等待改动稳定后重新打包。请勿并行执行多个构建。
- macOS 编译选区工具并单独签名，应用使用本机临时签名。校验涵盖架构、签名、应用标识、版本、图标、选区工具和运行文件。独立复核会用本机构建工具重新编译选区工具并比较结果，宜在同一台构建机上运行。
- Windows 将图标、中文产品名、版本写入程序资源。校验包括压缩文件完整性、中文路径、运行文件清单、原始运行库大小与校验值、程序架构、图标和版本。脚本输出 Windows 压缩包的 SHA-256 值。
- 这些本地包未办理 Apple 公证或 Windows 代码签名。结构校验不覆盖真实系统下的窗口交互、选区、快捷键与权限，仍需在目标系统上单独验证。打包脚本不会自动启动应用、安装系统服务、修改权限、添加启动项或发布文件。
