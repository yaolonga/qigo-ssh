# 第十八轮 · 终端搜索历史

分支 `parallel/terminal-search-history`，基线 `7038035`。只改 `src/TerminalSearch.tsx`，新增 `src/searchHistory.ts`、`scripts/test-search-history.mjs` 和本文。沿用原来的匹配、行数统计、终端和全局样式。

## 使用与边界

- **记录时机**　输入仍逐次搜索。Enter、Shift+Enter、首末及上下匹配按钮、再次按 Ctrl/Cmd+F、选择历史、Esc 或点关闭会确认当前搜索词。无匹配也能确认。逐字输入、切换 Aa 或全词、刷新缓冲区和浏览历史不会把中间状态逐条写入历史。
- **保留内容**　最多 20 条，最新在前。每条只取前 256 个 Unicode 码点，不拆开完整代理对，组合字素可能在码点间截断。截断后空串和全空白跳过，其余按原文精确去重，保留大小写、标点和首尾空格。相同前缀截断后只留一条，重复使用时移到首位。当前输入和搜索不截断，选回历史时使用保存的前缀。
- **历史下拉**　工具栏搜索框左侧的「历史」使用原生下拉框。空历史或组字期间禁用。选中后立即填入、搜索、定位首个匹配并聚焦输入框。沿用当前 Aa 和全词设置。内容宽度不超过 640 像素时统计换行，不超过 360 像素时收紧按钮和输入框间距，沿用原工具栏高度。
- **键盘浏览**　仅搜索输入框内，单独按住 Alt 配合 ↑ 取更旧的词，↓ 返回更新的词。浏览立即搜索，列表顺序保持不变。当前输入等于最新词时先跳过该项。到最旧停止，退过最新项恢复开始浏览前的完整输入。空历史或未浏览时向下不改内容。改词结束浏览，取消组字且文字未变时保留浏览位置和原草稿。
- **匹配导航**　普通方向键保留原行为。Enter 找下一个，Shift+Enter 找上一个，与原上下按钮一样回绕。组字期间暂停历史键和回车。改词回首项，切换开关保留当前序号并限制在匹配范围内。空查询清空统计，无匹配显示「无匹配」，两种状态均禁用四个匹配按钮。
- **关闭与隔离**　Esc 传到搜索条或点击关闭后，焦点回终端，清空查询、高亮和两个开关。历史只放在当前 `TerminalSearch` 的 React 状态中，同一活动会话重开可用。切换活动标签或窗格时，`App.tsx` 的 `key={current}` 让组件重建，切回也不恢复。其他输入框及对话框保留各自快捷键。没有新增 IPC、PTY 输入、审计、日志、持久化或 MCP 操作。

## 工作树实测

在本工作树根目录使用已有依赖、假数据和离线 npm。Node.js 22.14.0、npm 10.9.2、TypeScript 5.8.3、Vite 6.4.6。

| 命令 | 结果 |
| --- | --- |
| `node --experimental-strip-types --test --test-reporter=spec scripts/test-search-history.mjs` | **16/16 通过**。覆盖空白、精确去重、满额淘汰、截断、空历史、双向边界、草稿恢复、组字取消、修饰键组合和 xterm 模拟数据 |
| `node --experimental-strip-types --test --test-concurrency=1 scripts/test-search.mjs scripts/test-search-options.mjs scripts/test-search-summary.mjs scripts/test-search-history.mjs` | **52/52 通过**，包含上面 16 项。失败、取消、跳过和待办均为 0。Node 提示类型剥离仍为实验功能 |
| `npm run build` 默认加载器 | 类型检查通过。Vite 向共享只读的 `node_modules/.vite-temp` 写入临时配置时遇到 `EROFS`，退出码 1 |
| 下方临时参数配合 `npm run build` | 最终类型检查和生产构建通过，退出码 0。转换 148 个模块，`dist/` 共 6 个文件、1,044,871 字节。主 JS 533.46 kB，gzip 后 168.87 kB，保留超过 500 kB 的分块提示 |

直接运行 `tsc --noEmit` 和 `vite build --configLoader runner` 验证加载器可用。最终复验通过原构建脚本，仅给 Vite 构建子进程追加参数，保留原依赖软链和构建配置。

```bash
loader="if(process.argv[2]==='build'&&process.argv[1].endsWith('/vite/bin/vite.js'))process.argv.push('--configLoader','runner')"
NODE_OPTIONS="--import=data:text/javascript,$loader" npm run build
```

另外进行了两组一次性内存检查，不计入 52 项。

- 对 0 至 20 条历史、空输入、新草稿和各已有词枚举长度为 8 的全部上下键组合。64,512 条路径、516,096 步均与独立的位置模型一致。另用 1,000 次记录与按截断结果去重的列表比对，顺序和上限一致。
- 用 esbuild 在内存编译组件，React DOM 挂载到模拟 DOM，直接调用事件处理器。xterm 使用假数据，未挂载渲染器时滚动不改变视口，改用模拟视口和滚动通知验证定位及可见高亮。首次取消组字后无法退回原草稿，修正相同输入的处理并补回归用例后通过。复查了下拉选择、键盘边界、匹配回绕、首末跳转、开关和行数、无匹配、组字、Ctrl/Cmd+F、Esc 与关闭按钮、焦点、会话切换、追加输出和替代缓冲区。观察到 **0 次终端输入事件**。

## 提交与待验收

按四文件清单执行一次提交准备。Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128。后续 `git commit` 未执行，未重试。四个文件保留在工作区，排除已有 `node_modules` 软链和构建产物。

未跑浏览器回归。原生桌面、真实主机、SSH 和真实 PTY 均未验收。还需在实际 WebView 核对窄窗布局、原生下拉展开时的 Esc、输入法、系统 Alt 快捷键、辅助技术与 PTY 行列稳定性。
