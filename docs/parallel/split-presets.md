# 终端分屏比例预设与百分比

第九轮并行开发，分支 `parallel/split-presets`，基线 `c8bcfa6`。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/splitPresets.ts` | 定义五档比例、最近匹配、百分比格式化和按现有几何计算的实际比例与选中状态 |
| `src/TerminalArea.tsx` | 仅在分屏时显示预设按钮组与当前百分比，增加分隔条的无障碍比例说明，点击预设后聚焦分隔条 |
| `scripts/test-split-presets.mjs` | 新增 14 项 Node 专项测试，使用合成尺寸与比例 |
| `docs/parallel/split-presets.md` | 记录交互、验证、合并事项与待验收边界 |

## 使用与计算口径

- 并排按左 / 右、堆叠按上 / 下排列，切换活动窗格不交换比例。五档依次为 `3:7`、`1:2`、`1:1`、`2:1`、`7:3`。每档提示包含方向与当前尺寸下可达到的百分比，受限时注明原因。
- 当前布局和各预设都调用 `terminalLayout.ts` 的 `splitGeometry`。分隔条占 10px。非紧凑模式下，终端区宽度至少 610px 时并排，每格至少 300px 宽。终端区更窄或应用传入 `compact` 时堆叠，每格至少 124px 高。初始未测量或两格刚好达到最小尺寸时平分。
- 先把第一格的实际份额四舍五入到 0.1 个百分点，第二格取补数，省略末尾的零。两侧合计 100%。显示与分隔条的 `aria-valuetext` 使用同一结果。拖动或键盘调整时按未舍入的比例匹配最近档，默认容差含两侧各 0.5 个百分点，等距取较小档，匹配不改变实际位置。受限档不标记为选中。
- 终端区宽 810px 时，可分配宽度 800px。点 `3:7` 或 `1:2` 均得到 300px 和 500px，显示 `37.5% / 62.5%`，没有选中档。宽 910px 时点 `3:7` 恰好达到 `1:2`，只选中 `1:2`。宽 609px、高 410px 时点 `7:3`，上下两格显示 `69% / 31%`。
- 点击预设沿用拖动的处理方式，记住点击时可达到的实际比例。单纯缩放会重新计算当前可显示的比例，保留此前偏好。按钮按下时阻止鼠标默认聚焦，点击后调用分隔条的 `focus({preventScroll:true})`。可继续用方向键、Home 和 End 调节，也可点击原活动窗格继续输入。无窗格激活或终端输入调用。
- 复用 `range`、`tag` 和现有标题样式。控件沿窗格的网格线绝对定位，标题内预留空间，保留 10px 拖动区。并排时百分比和按钮分列分隔条两侧。堆叠时按钮在下格标题右侧，终端区宽度至少 500px 时百分比在按钮旁，更窄时移到上格标题右侧。短标题区把连接状态换到第二行，按钮组允许换行。

## 本路验证

在本 worktree 根沿用 `HANDOFF.md` 的复验 shell，设置 `HARBOR_SSH_DATA="$PWD/.local/data-split-presets"`，使用已备依赖、离线 npm 和假数据。Node.js 22.14.0，npm 10.9.2。

| 命令 | 实际结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-split-presets.mjs` | 退出码 0，14/14 通过，失败、取消、跳过、待办均为 0 |
| `node --experimental-strip-types --test scripts/test-split.mjs` | 退出码 0，原有分屏专项 6/6 通过，失败、取消、跳过、待办均为 0 |
| `npm run build` 默认配置加载方式 | 退出码 1。TypeScript 检查完成后，Vite 向只读依赖链接下的 `node_modules/.vite-temp` 写入临时文件时遇到 `EROFS` |
| `npm run build` 使用下方临时环境变量 | 退出码 0。TypeScript 5.8.3 检查和 Vite 6.4.6 生产构建通过，转换 114 个模块，`dist/` 共 6 个文件、963,857 字节 |

Node 对类型剥离给出实验性功能提示。专项覆盖五档值、容差边界与等距情况、非法输入、百分比舍入与互补、两种朝向、紧凑模式、宽高临界值、多个预设落到同一限制、受限值接近预设、未测量与小数尺寸。

本 worktree 的 `node_modules` 是预置符号链接。`scripts/build.mjs` 固定调用 Vite，未透传命令行选项。下列命令只给 Vite 的 build 进程追加内置的 `--configLoader runner`，在内存中加载原配置。未修改构建脚本、依赖或链接，TypeScript 检查仍执行。

```bash
loader=$(node -p "encodeURIComponent(\"if (process.argv[1]?.endsWith('/vite/bin/vite.js') && process.argv[2]==='build') process.argv.push('--configLoader','runner')\")")
NODE_OPTIONS="--import=data:text/javascript,$loader" npm run build
```

以下为一次性 Node 内存检查，未计入上述 Node 专项数量。

- 按像素独立计算 20 种宽度、16 种高度和两种 `compact` 状态，640 组布局的 3,200/3,200 个档位结果通过。1,712 个档位受限，156 组只能平分。核对方向、实际份额、选中状态、两格百分比合计和舍入误差。
- 用 esbuild 加载组件，React 静态渲染、PostCSS 解析局部样式并模拟 Hook、尺寸观察器、指针和键盘事件，8/8 组通过。核对单屏与分屏切换、五档按钮、受限提示、方向切换、拖动、双击、方向键、Home、End、观察器清理及传入的窗格子节点引用。9 次模拟按钮点击均调用分隔条聚焦。

## 合并注意事项与未验收边界

- 提交流程尝试一次。`git add` 因 Git 元数据目录只读，无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。HEAD 保持在 `c8bcfa6`，请一并收取未暂存的 `src/TerminalArea.tsx` 及清单中的三个未跟踪新文件。
- 只合并清单中的四个文件，保留已有 `node_modules` 链接在版本控制之外。`terminalLayout.ts`、`Terminal.tsx`、`style.css`、后端和根文档均未修改。沿用原有窗格父节点、会话 key、网格轨道和 PTY 尺寸同步路径，无新增 IPC 或持久化字段。README、HANDOFF 和全量验证由主线整合。
- 局部样式依赖现有 27px 窗格标题和终端内容顶部 32px 的间距。合并时若改动标题高度或网格线，需同步复核控件预留空间。建议用 750×520、320×520、长连接名、断开只读和重新连接按钮检查换行、点击命中、深浅主题和键盘焦点。
- 本 worktree 缺少浏览器脚本所用的 Puppeteer 与 Chromium 缓存。未运行浏览器回归，内存模拟不验证实际排版、遮挡、浏览器焦点、xterm 实例复用或 PTY 行列。未安装系统包，未连接真实主机。原生桌面、真实 SSH、PTY 输入隔离、回溯和尺寸同步均未验收。
