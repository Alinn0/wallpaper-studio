# Wallpaper Studio

在 VS Code 背景中渲染图片、视频与 Wallpaper Engine 场景包（`.pkg`）。

扩展 ID：`Alin0907.wallpaper-studio`　｜　版本：`1.0.7`　｜　协议：MIT

---

## 功能特性

- **多格式背景**：支持图片（png / jpg / webp / gif / bmp / svg）、视频（mp4 / webm / ogg / mov / m4v，静音循环）及 Wallpaper Engine 场景包（`scene.pkg`，WebGL 实时渲染并支持鼠标交互）。
- **三种互斥来源模式**：本地文件 / 目录媒体 / Wallpaper 播放列表，切换、随机与自动轮播均限制在当前模式内。
- **Wallpaper Engine 播放列表**：自动识别当前账号，按已命名并保存的播放列表下拉切换。
- **逐壁纸与窗口定制**：每张壁纸独立保存配置项与视角（X/Y）；不同工作区窗口独立显示背景，透明度/模糊度/FPS 全局共享。
- **热更新与远程支持**：切换壁纸即时生效；桌面端通过 Remote - SSH / WSL / Dev Containers / Tunnels 连接远程服务器时，扩展默认运行在本机 UI 端，图片、视频与场景包均本地读取渲染，无需在远程安装。

---

## 安装

### 环境要求

- VS Code `^1.60.0`
- Windows / macOS / Linux
- 首次应用补丁需要**管理员权限**（因需写入 VS Code 安装目录下的 workbench 文件）

### 从 VSIX 安装

- **图形界面**：扩展面板（`Ctrl+Shift+X`）→ 右上角 `…` → **从 VSIX 安装…** → 选择 `wallpaper-studio-1.0.7.vsix` → **重载窗口**。
- **命令行**：

```powershell
code --install-extension ".\releases\current\wallpaper-studio-1.0.7.vsix" --force
```

### 首次运行

1. 点击左侧活动栏的 **Wallpaper Studio** 图标，或右下角状态栏的 🖼 图标打开面板。
2. 首次设置背景时，按提示点击 **应用 / Apply**；若提示权限不足（`EPERM`），关闭 VS Code 后右键以管理员身份运行再试一次。
3. 补丁首次写入后按提示重载 / 重启 VS Code，之后切换背景均热更新生效。

---

## 使用指南

### 打开面板与快捷键

- **打开面板**：活动栏 **Wallpaper Studio** 图标 / 状态栏 🖼 图标 / 命令面板 `Wallpaper Studio - start`
- **随机换一张**：`Ctrl+Shift+F7`（或命令面板 `Wallpaper Studio - refresh`）
- 面板右上角可切换 **界面主题** 与 **语言**（中文 / English）。

### 三种来源模式

在「首页 → 壁纸播放模式」中切换：

1. **本地文件**：在「壁纸列表」点击选择图片 / 视频 / `.pkg` 场景包导入。
2. **目录媒体**：在「壁纸列表」添加本地目录，自动扫描其中支持的媒体文件。
3. **Wallpaper 播放列表**：读取本机 Wallpaper Engine 中**已命名并保存**的播放列表（不读取未保存的临时播放列表）。

#### Wallpaper 播放列表使用步骤

1. 打开 Wallpaper Engine，在「已安装」中将想用的壁纸加入底部播放列表。
2. 点击底部播放列表栏右侧的**保存图标**，输入名称并保存播放列表。
3. 回到 VS Code，在 Wallpaper Studio 的「壁纸列表」切换到 **Wallpaper 播放列表** 模式。
4. 首次使用时点击 **选择 config.json**，选中 `<Steam>/steamapps/common/wallpaper_engine/config.json`。
5. 在下拉框中选择已保存的列表；如需恢复通过垃圾桶从列表排除的壁纸，点击 **恢复排除项** 即可（不会修改 `config.json`）。

### 面板操作说明

- **首页**：
  - 预览当前壁纸，支持 **上一张 / 随机** 切换。
  - 调节 **壁纸可见度**（`0 ~ 0.8`，默认 `0.2`，`0` 为隐藏）、**模糊度**（`0 ~ 100`）、**目标 FPS**（`15` 起，上限为当前屏幕刷新率，点输入框右侧按钮可重新检测）。
  - 展开 **壁纸设置** 可实时调整当前场景包的 Wallpaper Engine 项目配置项及视角 **X / Y**（`0 ~ 200`，默认 `100`）。
- **壁纸列表**：
  - 支持按标题/描述/路径搜索，当前壁纸固定置顶。
  - 点击行立即切换背景；点击 **图钉** 可固定当前壁纸并暂停自动轮播；点击 **垃圾桶** 仅从插件列表隐藏（不删原文件、不改 `config.json`）；右键行可在文件资源管理器中定位源文件。
- **高级**：
  - 配置 **自动随机** 开关与轮播间隔（3 ~ 3600 秒）、**尺寸模式**。
  - **打开缓存目录**（默认 `~/.wallpaper-studio`）或 **清除所有缓存与配置**（重置前会自动备份现有配置，不删除原始壁纸文件）。

---

## 常见问题

- **提示写入失败 / 权限不足**：关闭 VS Code，右键以管理员身份运行后再设置一次（macOS / Linux 会自动触发 `sudo` 提权）。
- **VS Code 提示「安装似乎损坏」**：**不要点「还原 / Restore」**，关闭后重新打开等待插件自动恢复即可；VS Code 升级后如提示补丁过旧，点击 **应用 / Apply** 重新应用。
- **Wallpaper 播放列表为空**：确认已在 Wallpaper Engine 中**命名并保存**播放列表（仅加入临时列表栏不会显示），保存后在下拉框中选择；若此前误用垃圾桶排除了全部条目，可点击 **恢复排除项** 恢复；注意网页/应用程序类型壁纸不支持，会自动过滤。
- **卸载与还原**：执行 `code --uninstall-extension Alin0907.wallpaper-studio` 会自动还原 workbench 文件。若因权限未能还原，可手动将 `<VS Code 安装目录>/resources/app/out/vs/workbench/workbench.desktop.main.js.bak` 覆盖回 `workbench.desktop.main.js`，并删除同目录下的 `css-wallpaper-studio*.css`、`js-wallpaper-studio.js`、`wallpaper-studio-scene.html`；如需清理用户数据，删除 `~/.wallpaper-studio` 即可。

---

## 从源码构建

### 前置依赖

- Node.js `^20.19.0` 或 `>=22.12.0`、npm 9+

> **自行从源码构建前请先修改 `webwallgl` 依赖**：当前仓库的 [package.json](./package.json) 中 `dependencies.webwallgl` 指向作者本机相邻目录 `"file:../webwallgl/webwallgl/dist/lib"`（从插件市场或 `.vsix` 安装不受影响，已内置打包）。自行克隆源码构建时，请二选一：
> 1. **改用 npm 官方包（推荐）**：打开 `package.json`，将 `"webwallgl": "file:../webwallgl/webwallgl/dist/lib"` 改为 `"webwallgl": "^3.2.0"`，然后执行 `npm.cmd install`（不要用 `npm ci`，因为 `package-lock.json` 锁定的是本地路径）；
> 2. **使用本地源码构建的 WebWallGL**：将 [WebWallGL](https://github.com/oneincase/webwallgl) 克隆到本仓库同级的 `../webwallgl/webwallgl` 目录并运行 `npm.cmd run build:lib`，再回到本仓库安装依赖。

```powershell
npm.cmd install
npm.cmd --prefix webview ci
```

> Windows 下建议使用 `npm.cmd`，避免 PowerShell 执行策略拦截 `npm.ps1`。

### 一键编译并安装

在 VS Code 中按 `Ctrl+Shift+B`（或在任务列表运行 **一键编译并安装插件**），会自动完成清理、构建 Webview、编译宿主、打包到 `releases/current/` 并覆盖安装到本地 VS Code；完成后执行 `Developer: Reload Window` 生效。

### 常用命令

| 命令 | 说明 |
|---|---|
| `npm.cmd run build` | 构建 Vue Webview 并编译扩展宿主 |
| `npm.cmd run build:webview` | 仅构建前端面板（`vue-tsc` + Vite 单文件输出到 `webview-dist/`） |
| `npm.cmd run compile` | 仅编译 TypeScript 宿主代码到 `out/` |
| `npm.cmd run watch` | 增量编译宿主代码 |
| `npm.cmd run watch:webview` | 监听面板源码变动并重新输出 `webview-dist/` |
| `npm.cmd run test:unit` | 编译并运行全部回归测试 |
| `npm.cmd run check` | 运行 TSLint 静态检查 |
| `npm.cmd run package` | 完整构建并打包 VSIX 到 `releases/current/` |

### 本地调试与手动打包安装

- **F5 调试**：用 VS Code 打开本仓库，按 `F5` 运行 **Run Extension**（自动执行 `npm: build`）。
- **手动打包安装**：

```powershell
npm.cmd run build
npm.cmd run test:unit
npm.cmd run package
code --install-extension ".\releases\current\wallpaper-studio-1.0.7.vsix" --force
```

---

## 开源协议

本项目基于 **MIT License** 开源，详见 [LICENSE](./LICENSE) 与 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。本项目不包含任何 Wallpaper Engine 壁纸资源。

## 致谢

感谢以下开源项目为本项目提供的支持与灵感：

- [WebWallGL](https://www.npmjs.com/package/webwallgl)（Wallpaper Engine `.pkg` 场景渲染引擎）
- [Vue 3](https://github.com/vuejs/core)、[Element Plus](https://github.com/element-plus/element-plus)、[Vite](https://github.com/vitejs/vite) 与 [vite-plugin-singlefile](https://github.com/richardtallent/vite-plugin-singlefile)
- [Google Material Symbols](https://fonts.google.com/icons)
- [AShujiao/vscode-background-cover](https://github.com/AShujiao/vscode-background-cover) 与 [shalldie/vscode-background](https://github.com/shalldie/vscode-background)
- `fs-extra`、`proper-lockfile`、`ws`、`@vscode/sudo-prompt`
