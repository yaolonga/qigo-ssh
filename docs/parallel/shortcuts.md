# 键盘快捷键帮助

第九轮并行开发，分支 `parallel/shortcuts`，基线 `c8bcfa6`。点击顶栏键盘按钮，或按 **Ctrl+/**（macOS 显示 **Cmd+/**）。无需打开终端标签。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/App.tsx` | 顶栏入口、窗口按键处理、复用 `Modal` 的帮助对话框、分组筛选和焦点恢复。侧栏快速连接提示共用平台格式化 |
| `src/shortcuts.ts` | 5 组 18 项操作及适用条件，提供分组、按关键词过滤、组合键显示和帮助按键判定的纯函数 |
| `scripts/test-shortcuts.mjs` | 18 项专项测试，含清单与处理器源码核对、分屏范围、搜索回绕、平台显示、输入法、组合键与空结果 |
| `docs/parallel/shortcuts.md` | 本路实现、验证、合并与待验收事项 |

## 快捷键与适用范围

逐项核对了前端按键监听、原生对话框的取消处理以及桌面入口。按操作和场景计数，同一个 Esc 在不同场景分列。未把浏览器的默认表单提交、按钮点击、演示输入字节或远端 shell 行为列作应用快捷键。

| 分组 | 按键与触发条件 | 核对文件（均在 `src/`） |
| --- | --- | --- |
| 工作区 · 3 项 | Ctrl/Cmd+/ 打开帮助，Ctrl/Cmd+K 打开快速连接。两者均在没有对话框、未核对指纹且未导入导出连接配置时使用。快速连接也可从终端和输入框打开。无应用对话框且 Esc 冒泡到窗口时退出专注终端并收起服务器菜单 | `App.tsx`、`Reachability.tsx` |
| 快速连接 · 3 项 | 在搜索框中用 ↑ 或 ↓ 循环选择，Enter 连接选中项或切换到已有标签。组字、无结果时不选择或连接，重复 Enter 不连接。Esc 关闭并还原焦点 | `QuickConnect.tsx`、`App.tsx` |
| 终端与搜索 · 5 项 | xterm 收到 Ctrl+Shift+C 且有选区才尝试复制，物理键为 `KeyC`，macOS 同样要求 Ctrl。Ctrl/Cmd+F 打开当前终端搜索，再按选中搜索词。搜索框内 Enter 向后、Shift+Enter 向前回绕。Esc 关闭搜索并聚焦终端。搜索和退出会跳过组字、已处理事件、对话框及无关输入框。首末和上下箭头是界面按钮 | `Terminal.tsx`、`TerminalSearch.tsx`、`findMatches.ts` |
| 分屏分隔条 · 3 项 | 分隔条获得焦点后，并排用 ← 或 →，上下排列用 ↑ 或 ↓，每次按 5 个百分点调整第一窗格占比。Home 或 End 移到允许的最小或最大位置，所有调整均受窗格下限约束 | `TerminalArea.tsx`、`terminalLayout.ts` |
| 对话框 · 4 项 | Esc 触发原生取消，按各面板关闭逻辑执行，忙碌时可能需等待。广播发送中只收起，关掉已完成结果会清批次。片段库可关闭，编辑、删除确认和导入预览可返回列表，逐条导入中则请求停止后续保存，当前一条完成后保留已保存项 | `Dialogs.tsx`、`BroadcastPanel.tsx`、`SnippetLibrary.tsx`、`SettingsPanel.tsx`、`TerminalExport.tsx` |

帮助快捷键要求 `key` 为 `/`，Ctrl 和 Meta 只按一个，不带 Alt 或 Shift。忽略重复按键、已阻止的事件、组字和旧式输入法键码 229。事件目标和当前焦点任一位于输入框、下拉框、可编辑区域或终端输入区时，应用不拦截该组合。此时可点击顶栏键盘按钮。另查 `dialog[open]`，避免与独立挂载的连通性汇总叠开。

打开后聚焦筛选框，按分组、功能、使用条件和按键查找，忽略大小写，空白分词取交集。Ctrl 和 Cmd 均可查找接受两种修饰键的操作，也可输入 `⌘K`、`分屏 方向键` 或 `广播 Esc`。无匹配时显示提示，重新打开恢复全部条目。查询只存在于组件状态。

## 本工作树验证

沿用根目录 `HANDOFF.md` 的离线复验 shell，`$PWD` 为本工作树根目录，`HARBOR_SSH_DATA="$PWD/.local/data-shortcuts"`。使用已有依赖、Node.js 22.14.0、npm 10.9.2 和假数据。未安装系统包。

| 命令 | 最终实测结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-shortcuts.mjs` | 18/18 通过，失败、取消、跳过、待办均为 0。仅有类型剥离实验性提示 |
| `npm run build`（下方环境参数） | 通过。TypeScript 5.8.3 检查完成，Vite 6.4.6 转换 114 个模块，`dist/` 共 6 个文件、967,505 字节 |

首次直接执行 `npm run build` 时，TypeScript 通过，Vite 默认加载器写入共享的只读 `node_modules/.vite-temp` 失败，报 `EROFS`，退出码 1。复验时仅向 Vite 的 build 子进程追加官方 `--configLoader runner` 参数，沿用原配置和构建脚本，不写共享依赖。最终复验命令如下。

```bash
node --experimental-strip-types --test scripts/test-shortcuts.mjs
loader="if(process.argv[2]==='build'&&process.argv[1].endsWith('/vite/bin/vite.js'))process.argv.push('--configLoader','runner')"
NODE_OPTIONS="--import=data:text/javascript,$loader" npm run build
```

另用 esbuild 在内存中编译实际的 App、Modal 和图标组件，使用 React DOM、模拟页面和假后端调用事件处理器。以下检查独立于 18 项专项测试。

- 模拟 Linux 和 MacIntel 两个平台。每个平台用快捷键打开 1 次，从模拟终端、终端搜索、侧栏输入及键盘按钮打开 4 次。10/10 次关闭均在卸载前调用原生对话框的模拟 `close()`，焦点回到原元素。验证了筛选、空结果、重开、Ctrl+K 与 Ctrl+F 隔离、终端和搜索组件的阻断参数。两次挂载只调用了 2 次模拟 `list_servers`。
- 另测无活动标签、服务器菜单项焦点恢复、模拟配置导出及指纹核对中禁用入口、登录对话框状态下拒绝再打开。只调用了模拟 `list_servers`、`export_servers`、`inspect_host` 各 1 次。两组均无终端写入调用。

## 合并注意事项与未验收边界

- **未生成提交。** 指定身份的提交命令链只尝试了一次。Git 元数据目录只读，`git add` 无法创建 `index.lock`，退出码 128，未执行后续 `git commit`，未重试。请一并收取改动清单中的 1 个已修改文件和 3 个新文件。原有未跟踪项 `node_modules` 不在提交范围。已核对四文件行尾空白、文档分组计数及 `git diff --check`，`App.tsx` 的 10 处 `api.invoke` 调用与基线一致。
- 保留 `App.tsx` 的 `shortcuts` 对话框分支和 Ctrl+K、Ctrl+F 隔离逻辑。鼠标按下时保留原焦点，帮助打开期间保留可能持有焦点的服务器菜单项。卸载前先关闭原生对话框，以便还原焦点。未改共享 Modal、终端组件、样式表或后端，未新增 IPC、存储或审计。
- 顶栏的键盘、设置和关于按钮可以一起换行。复用现有 `transfer-panel`、`quick-query`、`snippet-results`、`snippet-row` 和 `kbd` 样式。自动化定位帮助时可用 `dialog.shortcuts`。部分测试直接检查处理器片段，后续改键时请同步核对清单、使用条件和断言。
- 未运行全量浏览器回归，未实测浏览器布局、原生桌面或真实主机。合并后需在 750×520 和 320×520 复核深浅主题、顶栏换行、列表滚动和键盘焦点。原生 WebView 的 Esc、系统菜单、中文输入法、不同键盘布局、系统剪贴板和真实 SSH/PTY 输入隔离均待验收。README、HANDOFF 及全量验证由主线统一处理。
