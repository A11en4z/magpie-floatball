# Magpie Floatball · 桌面悬浮球

**[Magpie](https://usemagpie.ai/) 的 Windows 社区插件**，在桌面上查看套餐额度、模型用量和实时路由。Magpie 管理插件的启停和设置，Electron 绘制置顶悬浮球与磨砂面板。

A community plugin for Magpie on Windows. Hover over the floating meter to see allowances, usage and live routing.

![路由动画预览，使用示例数据](docs/route-demo.gif)

*动图使用示例数据。插件运行时从 Magpie 网关接收路由事件。*

## 安装

准备 Windows、Git、Node.js 22.12 或更高版本、npm 和 [Magpie](https://usemagpie.ai/)。请在 PowerShell 中运行 `magpie status`，确认本机 Magpie 网关已经启动。建议使用 Windows 11 22H2 或以上版本，并开启系统透明效果。

在你希望长期存放插件的目录打开 PowerShell，执行以下命令。

```powershell
git clone https://github.com/A11en4z/magpie-floatball.git
Set-Location magpie-floatball
npm ci --include=dev
npm run setup
magpie plugin add (Get-Location).Path
```

`npm run setup` 会下载 Electron 桌面运行时。Magpie 的 GitHub 发现页只提供插件入口，使用悬浮球还需要本地运行时。请按上面的步骤安装一次，并保留这个目录。Magpie 中的插件名称为 **悬浮球 / Floatball**。

## 使用

| 操作 | 效果 |
| --- | --- |
| 悬停 1 秒 | 展开面板。鼠标离开悬浮球和面板约 0.25 秒后自动收起 |
| 单击悬浮球 | 手动展开或收起。单击展开时，鼠标移开后面板保持可见 |
| 拖动悬浮球 | 移动并记住位置 |
| 点击面板底部的主题名，或右键选择主题 | 同步切换球体和面板，重启后恢复选择 |
| 打开 Magpie 的悬浮球设置页 | 调整球体大小、不透明度和额度刷新间隔 |

悬浮球显示参与计算的额度窗口中最高的已用百分比。**额度**页可切换已用和剩余比例。**用量**页提供今天、近 7 天和近 30 天的请求量、Token、错误数和预估费用。**路由**页显示路由组和请求流向，支持展开组内成员和暂停动画。

湖光采用浅蓝磨砂和渐变进度条。极夜采用深色磨砂、薄荷绿分段刻度和柱状图。云杏采用暖色磨砂和独立额度圆环。系统不支持原生磨砂时，面板使用对应主题的实色背景。

## 更新和卸载

在本仓库根目录执行以下命令更新插件。

```powershell
magpie plugin off (Get-Location).Path
git pull --ff-only
npm ci --include=dev
npm run setup
magpie plugin on (Get-Location).Path
```

在同一目录执行 `magpie plugin rm (Get-Location).Path` 即可从 Magpie 移除插件。该命令保留本地仓库。

## 数据与排查

插件读取本机 Magpie 的网关地址、进程和插件设置。悬浮球向配置的网关请求额度与用量，调用 `magpie groups` 读取路由组。路由页打开时，插件读取应用和供应商名称，并订阅路由事件。关闭面板或切换到其他页签会停止订阅。

若插件已启用但悬浮球没有出现，请在仓库根目录确认 `Test-Path .\node_modules\electron\dist\electron.exe` 返回 `True`，再检查 `magpie status` 和 `magpie plugin`。如需单独调试窗口，可先禁用插件，再执行 `npm start`。

`npm run selftest` 会读取当前网关并在 `AIWorkSpace/screens/` 保存本地截图。截图可能包含账号、余额、套餐和路由信息。公开反馈问题时请先遮盖敏感信息。

## 项目说明

本项目是独立维护的社区插件。Magpie 标志、相关界面样式及图标素材取自 [Magpie](https://github.com/yetone/magpie/tree/v0.1.6366/internal/gui/assets)，相应许可见 [Magpie-LICENSE.txt](renderer/Magpie-LICENSE.txt)。各品牌名称和标志归相应权利人所有。
