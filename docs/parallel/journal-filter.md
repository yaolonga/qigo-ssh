# systemd 服务日志级别筛选

第十四轮并行开发，分支 `parallel/journal-filter`，基线 `27bfbb7`。本路只在服务日志视图增加前端级别识别和筛选，保留现有服务查询、关键词搜索、统计、复制以及 TXT、CSV 导出协议。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/journalFilter.ts` | 新增纯函数，按显示日志行开头的显式 `ERROR`、`WARN`/`WARNING`、`INFO`、`DEBUG` 或方括号标记识别级别，其他行归 `unknown`。提供完整快照计数和关键词与级别集合的交集筛选。 |
| `src/Services.tsx` | 日志工具栏加入五个级别切换按钮和完整快照计数。现有关键词搜索先按整行字面匹配，再与级别集合取交集。复制、TXT、CSV 和行数状态均继续使用同一个筛选结果数组。 |
| `scripts/test-journal-filter.mjs` | 新增 4 项 Node 测试，覆盖大小写、方括号、未知行、误判防护、交集、完整快照计数和空日志。 |
| `docs/parallel/journal-filter.md` | 记录本路实现、验证、合并注意事项和未验收边界。 |

## 识别与筛选口径

后端服务日志目前只有 `timestamp` 和 `message`。界面先按既有规则拼成 `UTC ISO 时间 + 一个空格 + MESSAGE`。级别识别只检查该行去掉 UTC 时间前缀后的开头，裸标记和方括号标记均忽略大小写。`warning` 与 `warn` 都归为 `warn`。正文中间出现级别词、相似前缀、`TRACE`、数字优先级或没有显式标记的行均归 `unknown`，避免从普通消息猜测优先级。

五个级别按钮初始全选，按钮上的数字始终取完整快照，不随关键词或当前级别选择变化。关闭任意按钮后，关键词搜索结果与所选级别取交集，保留原行序和重复行。复制和两种下载均消费该交集，未改变 `journalExport.ts` 的时间分列、转义、文件名或 BOM 规则。空快照仍显示零计数，按钮和复制、导出按钮按现有规则不可用。

## 本工作树验证

使用项目内 Node.js `v22.14.0`，通过 `PATH=/home/hatch/workspace/tools/node/bin:$PATH` 调用。未安装系统包，`HARBOR_SSH_DATA` 使用本 worktree 下的 `.local/data`，所有测试数据均为虚构行。

| 命令 | 最终实测结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-journal-filter.mjs` | 4/4 通过，0 失败、取消、跳过或待办。 |
| `node --experimental-strip-types --test scripts/test-journal-filter.mjs scripts/test-journal-export.mjs scripts/test-services.mjs scripts/test-service-export.mjs` | 37/37 通过，包含既有日志搜索、服务列表和服务 CSV 回归。 |
| `node node_modules/typescript/bin/tsc --noEmit` | 通过，退出码 0。 |
| `npm run build` | 首次执行在共享 `node_modules/.vite-temp` 写入处因 `EROFS` 失败。随后使用临时 `NODE_OPTIONS` 给同一 Vite 进程追加 `--configLoader runner`，类型检查和生产构建通过，Vite 转换 134 个模块并生成 `dist/` 的 6 个文件。该临时参数没有改动项目文件或依赖。 |
| `node scripts/check-services.mjs` | 未启动。当前 worktree 缺少 `puppeteer-core`，Node 报 `MODULE_NOT_FOUND`。未安装依赖，也未伪造浏览器结果。 |
| `git diff --check` | 通过，退出码 0。 |

## 合并注意事项

- 合并时保留 `src/Services.tsx` 现有的 `journalLines` 和 `journalExport.ts` 口径。级别筛选只作用于前端已经格式化的行，不增加 IPC、远端参数、审计字段、持久化或 MCP 能力。
- 级别识别依赖当前显示行的 ISO UTC 前缀和 `MESSAGE` 正文。如果后续改变 `journalLines` 的时间格式或分隔符，需要同步 `journalFilter.ts` 的时间前缀识别和相关测试。
- 本路未修改 `style.css` 或 `themes.css`。级别按钮使用现有工具栏类与内联紧凑间距，合并后应在具备 Chromium 依赖的环境复跑服务日志布局检查，重点看 750×520 高度和筛选控件换行。
- 本 worktree 的 `node_modules` 是共享依赖软链，保持未跟踪状态，不应提交。
- 已按指定身份尝试一次提交，但共享 worktree 的 Git 元数据只读，创建 `.git/worktrees/journal-filter/index.lock` 时以 `EROFS` 失败。四个改动文件留在工作区，未重复尝试。

## 未验收边界

未验收原生 Tauri/WebView、真实主机和真实 `journalctl` 输出，未验证系统剪贴板实际写入、浏览器实际落盘、表格软件打开 CSV 或不同日志框架的非样本级别格式。服务日志 Chromium 检查因缺少 `puppeteer-core` 未运行。构建使用了交接约定的临时 Vite `--configLoader runner` 复验路径。
