# 广播目标筛选

第十三轮并行开发，分支 `parallel/broadcast-target-filter`，基线 `00ae37c`。

**隐藏的已选目标也会收到广播。** 换词或清除筛选保留原勾选。只想向筛选结果发送时，先清除筛选、清空可见勾选，再筛选并勾选需要的目标。点「核对并发送」会列出全部已选的在线会话，最后点「确认发送」才提交。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/BroadcastPanel.tsx` | 草稿区增加筛选、清除筛选、三个批量按钮及计数。隐藏已选数大于零时突出显示「确认后也会发送」，核对按钮关联计数说明 |
| `src/broadcastTargetFilter.ts` | 纯函数返回可见行、可操作的会话 ID、隐藏已选数，按操作复制并更新勾选集合 |
| `scripts/test-broadcast-target-filter.mjs` | 13 项假数据测试，覆盖名称、端点、多词、字段范围、批量变换、空态、隐藏计数、断开与重连 |
| `docs/parallel/broadcast-target-filter.md` | 记录交互、验证、合并和待验事项 |

## 筛选和发送范围

- 按连接名 `profile.name` 或显示的登录地址 `address(profile)` 忽略大小写做连续子串匹配，地址含用户名、主机和端口，IPv6 带方括号。空白分词，每个词都要在同一标签的名称或地址里出现。空白筛选显示全部，保持原标签顺序。筛选不读取命令、片段、终端内容、分组或标签文本。
- 「可选」统计全部已连接会话。「可见」显示匹配行数与全部标签数，含连接中和已断开的禁用行。「已选」为全部勾选的在线会话数，「隐藏已选」为其中被筛选隐藏的数量。滚动区外的匹配行仍算可见。
- 「全选可见」「反选可见」「清空可见勾选」只作用于匹配且 `phase==='live'` 的会话。无可操作行时三个按钮均禁用。已全选时禁用全选，没有可见勾选时禁用清空。当前标签与其他标签规则相同，同一连接的不同会话独立操作。
- 筛选只在草稿中显示。核对时仍用完整的 `broadcastTargets(tabs,checked)`，按会话 ID 取目标，按标签顺序排列。取消核对保留筛选和草稿。确认前断开会剔除勾选，核对中断开会退回编辑。重连的新会话不继承选择。确认后沿用原名单、发送锁、逐项结果、入队成功率和整批报告。未新增 IPC、审计、持久化或日志。

## 本工作树验证

沿用 `HANDOFF.md` 复验 shell，`HARBOR_SSH_DATA="$PWD/.local/data"`，Node.js 22.14.0、npm 10.9.2，使用已有依赖离线执行。

| 命令 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-broadcast-target-filter.mjs` | 新增测试 13/13 通过 |
| `node --experimental-strip-types --test --test-concurrency=1 scripts/test-broadcast-target-filter.mjs scripts/test-broadcast.mjs scripts/test-broadcast-report.mjs` | 合计 31/31 通过，包含上述 13 项、原有广播 6 项和报告 12 项。失败、取消、跳过、待办均为 0。Node 提示类型剥离为实验功能 |
| `npm run build` | TypeScript 通过，Vite 默认加载器写入共享只读的 `node_modules/.vite-temp` 时报 `EROFS`，退出码 1 |
| 下方临时加载器命令 | 退出码 0。TypeScript 5.8.3 和 Vite 6.4.6 生产构建通过，131 个模块，6 个产物共 1,017,303 字节。Vite 提示主 JS 经最小化后为 505.89 kB，超过 500 kB |
| `git diff --check` 和四文件检查 | 无空白错误。排除已有依赖软链后，改动路径与约定的四个文件一致 |

仅向构建脚本启动的 Vite 进程追加参数，保留原脚本和依赖软链。

```bash
NODE_OPTIONS="--import=data:text/javascript,if(process.argv[1]&&process.argv[1].endsWith('/vite/bin/vite.js'))process.argv.push('--configLoader','runner')" npm run build
```

以下为额外的一次性内存检查，未计入 31 项 Node 测试。

- 枚举 4 个会话的三种连接阶段、匹配子集和勾选子集。20,736 种状态、62,208 次集合变换通过，逐一比对可见行、可操作 ID、隐藏已选数、原集合和核对顺序。
- 用 esbuild、React DOM 和模拟 DOM 挂载实际面板，调用控件事件，8/8 组通过。覆盖空列表、混合阶段、批量与单项操作、零匹配核对和取消、隐藏目标断开重连、输入拒绝、重复确认与收起重开、完成后新草稿。模拟双击后仅向原两个会话各提交一次，成功 1、失败 1，成功率 50%，仅一份审计回执，载荷只有连接 ID 与成功布尔值。筛选和批量操作额外调用 0 次。
- 对照 `00ae37c`，`useBroadcast`、断开剔除、提交、确认与结果区、命令输入校验代码保持原样。`broadcast.ts`、`broadcastReport.ts`、两份样式表和两份根文档逐字节未变。
- **750×520 静态尺寸核算**　用 PostCSS 读取现有样式并核对草稿区内联尺寸。按汉字宽 1 em、各行不换行估算，含清除按钮的工具栏需 424 px，内容区宽 524 px。新增约 36.15 px 高，原间距缩减 37 px。列表达到上限且无额外提示时面板约 433.25 px，低于 478.4 px 上限。断开提示、片段加载失败和输入错误同时各占一行时，列表仍可在约 94 px 内滚动。以上为样式推算，未测量真实浏览器布局。

## 合并和验收边界

- **未生成提交。** 按指定身份准备提交时，`git add` 无法在只读 Git 元数据目录创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。`HEAD` 仍为 `00ae37c`，面板改动未暂存，另外三个文件未跟踪。
- 仅整合以上四个文件，排除已有的 `node_modules` 软链与构建产物。主线需同步 README 的「终端分屏」「多终端命令广播」及架构说明，更新「逐个勾选」表述，补充批量只作用于可见在线项、隐藏勾选仍会发送的说明，并整合 HANDOFF。
- 可用演示数据打开 Web Production、Dev Sandbox 和 Database 01。筛选 Web 并全选可见，再筛选 Database 并全选可见。此时可见 1/3、已选 2、隐藏已选 1。清空可见勾选后，核对名单应只剩 Web Production。取消后清除筛选，核实原勾选仍在。
- 工作树未预置 Chromium 和 Puppeteer。待在浏览器和原生 WebView 复核 750×520 的实际高度、长名称和 IPv6、滚动、焦点、读屏提示和不同主题。未跑全量浏览器、全量 Node 或 Rust 回归，未安装系统包，未启动原生桌面，未连接真实主机，未验收真实 SSH、PTY、审计落盘和报告下载。
