# 独立外观补丁与统一 ASAR 应用器

构建顺序：原始 tar → `tools/asar-patches/apply.js`（`settings-shadow` + `startup-appearance` + 可选 `--icon`）→ RPM。

两个外观补丁相互独立、修改文件互不重叠，均直接锚定官方原始 ASAR，可单独选择或任意组合应用。

`archive.js` 提供 ASAR 读取、头部编码、追加替换与分块完整性计算；`apply.js` 负责输入输出安全校验（禁止覆盖源 ASAR、软硬链接别名或已存在／悬空输出）、应用元数据校验、PNG 图标替换、逐文件校验与报告输出。当前代码契约基线为 Antigravity 2.38.0。

| 补丁 / 选项 | 修改内容 | ASAR 文件 |
| --- | --- | --- |
| `settings-shadow` | 移除设置面板 `.settings-modal-container` 的 `box-shadow`，保留遮罩、圆角与边框 | `dist/preload.js` |
| `startup-appearance` | 读取本机启动亮／暗主题种子；对齐启动页自绘窗口按钮位置与缩放并继承配色；统一内容层圆角、同步加载页尺寸与主题交接 | `dist/utils.js`、`dist/loadingOverlay.js`、新增 `dist/startupAppearance.js` |
| `--icon <png>` | 校验 PNG 文件头并替换应用图标 | `icon.png` |

主要行为与实现细节：

- **启动主题与系统跟随**：沿用上游 `getThemeMode()`，继承系统模式时也会选取对应的亮／暗种子。自定义背景色与前景色仅接受 `#RRGGBB` 格式的六位十六进制值，缺失或无效时回退为默认配色；配置在每次运行时从本机读取。加载视图存活期间监听 `nativeTheme.updated`：仅当配置为跟随系统（`themeMode` 包含 `INHERIT`）时重新读取种子，并同步更新原生视图背景、加载页背景、Logo 与自绘按钮颜色（非自绘窗口则同步更新原生 `titleBarOverlay` 背景与符号色）；若加载页尚未完成导航，先暂存最新配色并在 `did-finish-load` 后应用，视图释放时移除监听。
- **启动页自绘窗口按钮对齐与缩放**：上游 2.38.0 在 `dist/loadingOverlay.js` 中为自绘按钮硬编码了 `top: 11px`（仅匹配开启 `windows-titlebar-redesign` 时的 46px 顶栏），而在默认 Linux 30px 菜单栏中主界面自绘按钮实际位于 `top: 1px`，导致交接时向上跳动 10px。本补丁通过 `loadingControlsLayout()` 读取 `appStorage` 中的 `windows-titlebar-redesign`（遵循 `customFlagOverrides` 布尔覆盖优先级）与已保存的 `zoomLevel`（缩放系数限幅在 `0.25–5`），在加载页中动态设置按钮位置与右上角锚定缩放，并将 `.window-controls a` 颜色改为 `inherit`（悬停底色改为 `color-mix(in srgb, currentColor 10%, transparent)`）以跟随系统亮暗切换。
- **多视图结构与圆角**：本地 Hub 的内容视图和临时加载视图使用 8 DIP 原生圆角，最大化或全屏时为 0。默认布局中的全窗背景层 `curtainView` 同步圆角；启用 `enable-wcv-three-layer-stack` 时只对全窗内容和加载视图设置圆角，浏览器区域的 `clipView` 和输入视图保持上游行为。Hub 的原生背景沿用上游的透明度切换。
- **加载页布局对齐**：加载视图以 `win.contentView.getBounds()` 为尺寸来源，并监听 `win.contentView` 的 `bounds-changed` 事件。在 Wayland 下，窗口的 `resize` 事件可能早于原生内容布局完成并读到旧尺寸，若仅监听 `resize`，加载页在分数缩放或桌面重新配置窗口时会与实际窗口尺寸脱节，表现为 Logo 偏移。该修复保留原有的 Flex 居中布局与 SVG，不按分辨率添加偏移，也不额外乘以设备缩放系数。
- **主题就绪交接与清理**：本地 Hub 内容触发 `did-finish-load` 后，通过 `getHubWebContents(win)` 等待主页面出现 `[data-testid="title-menu-bar"]` 或 `[data-testid="custom-window-controls"]` 且 `body` 背景色连续两个动画帧匹配当前目标主题，再调用上游 `cleanupOverlay()`。等待期间临时禁用主页面后台节流，结束后恢复原值；若等待途中目标主题发生变化，则按新目标重新核对，总等待上限为 10 秒。超时或执行异常时记录警告并释放加载视图，避免永久遮挡应用。SSH 窗口在页面加载完成时直接交接，远端页面可以使用自己的主题。
- **释放幂等与关闭保护**：`cleanupOverlay()` 保留上游的幂等检查与窗口关闭保护，以空值安全方式解绑 `view.webContents?.off?.('will-navigate', onWillNavigate)`，再由保存了稳定引用的幂等清理函数统一关闭加载内容与外观监听器，避免窗口提前关闭后访问已清空的 `view.webContents`。

> 注：前端页面当前使用 `--background` 绘制 `body`；设置面板在普通窗口下仍使用 `shadow-2xl`，由独立的 `settings-shadow` 补丁覆盖其阴影。

命令行用法（输入为官方原始 `app.asar`，输出必须为新路径）：

```bash
node tools/asar-patches/apply.js /tmp/original.asar /tmp/complete.asar --icon assets/icon.png
node tools/asar-patches/apply.js /tmp/original.asar /tmp/shadow-only.asar settings-shadow
node tools/asar-patches/apply.js /tmp/original.asar /tmp/startup-only.asar startup-appearance
```

输入／输出代码与本地 payload 均锁定 SHA-256，遇到未知漂移或半补丁混合状态立即失败，不提供跳过校验的选项。重复应用自身补丁可保持逐字节幂等（同时保留原文件权限位）。`bash build.sh` 默认一次性应用全部补丁与图标替换，输出 `patches.json` 记录本次改动，最终产物统一命名为 `app.asar`。

默认测试覆盖独立应用、组合应用、图标替换、漂移与混合状态拒绝、源文件保护、幂等性、按钮对齐与缩放、内容布局同步以及延迟主题清理；`npm run test:browser` 在真实浏览器中验证设置阴影、加载页按钮几何／缩放／配色继承及主题就绪检测。

`test/appearance-electron.cjs` 为独立的 Electron GUI 回归入口，要求设置 `APPEARANCE_TEST_ASAR`（最终 `app.asar` 的绝对路径）与 `APPEARANCE_TEST_PROFILE`（临时配置目录）。该脚本基于 `BaseWindow` 与 Hub `WebContentsView` 测试原生 API、补丁加载与生命周期，隔离了完整应用的服务依赖，因此不替代完整业务界面的视觉验收。测试覆盖自绘加载按钮对齐、4:3 初始窗口、尺寸调整、页面 133% 缩放与最大化／还原时的 Logo 居中及内容视图尺寸、启动期间连续亮暗切换后的背景与按钮配色、主题交接以及沙箱 preload 下的设置面板阴影移除；另可向隔离的 Electron 进程传入 `--force-device-scale-factor=1.33` 验证分数设备缩放（注意区分设备缩放与页面缩放）。
