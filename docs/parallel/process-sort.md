# 进程列表排序

第十二轮分支 `parallel/process-sort`，基线 `c25eef1`。本路只改动以下四个文件。

| 文件 | 改动 |
| --- | --- |
| `src/Processes.tsx` | 在原工具栏增加「进程名」，标明当前方向和下次操作。匹配集供汇总使用，排序后的行供表格和 CSV 使用 |
| `src/processSort.ts` | 实现四键双向排序、并列回退和无效数值置后，排序时复制数组 |
| `scripts/test-process-sort.mjs` | 新增 14 项假数据测试，覆盖四键、边界值、原顺序兼容性、搜索、排名和 CSV |
| `docs/parallel/process-sort.md` | 记录行为、验证、合并事项和验收边界 |

## 操作与口径

| 按钮 | 切换到该列 | 比较规则 |
| --- | --- | --- |
| CPU | 降序，也是初始顺序 | 生命周期平均 CPU%，多核可超过 100% |
| 内存 | 降序 | 先比内存百分比，相等时按同一方向比较精确的 RSS KiB |
| PID | 升序 | 按进程号的数值比较 |
| 进程名 | 升序 | 按 `name` 中收到的完整 `comm` 自然排序。沿用容器面板的英语区域、忽略大小写、区分重音，`worker-2` 先于 `worker-10`，不读取命令参数 |

再次点击当前列反转方向。箭头、按钮的辅助标签和表头 `aria-sort` 表示当前方向，悬停提示下次操作。并列时始终按 PID 升序，仍相等则保留输入顺序。比较数值时，缺失、非数值、非有限和超出快照取值范围的项在两个方向都排在合法值之后。只有合法内存百分比相等时才比较 RSS。异常值防护限于排序函数，原有快照校验、显示和导出格式不变。

- **搜索和汇总**　原 `processList` 已支持进程名、用户或 PID 子串搜索，忽略首尾空白和大小写。非空查询沿用该函数，空查询直接使用快照。匹配数与完整快照总数仍分开显示。原 `processSummary` 从匹配行分别按 CPU、内存降序取前三，切换表格排序不重算排名。
- **CSV**　原 `processCsv` 依次写入传入的行。现在 `tbody` 和 `downloadProcesses` 仍共用同一个 `matches`，即全部匹配行的当前显示顺序。九列依次为 PID、父 PID、用户、CPU%、内存%、RSS、状态、运行时长、进程名。文件名、UTF-8 BOM、CRLF、转义和公式防护均沿用原实现。
- **空态和会话**　首次成功前不显示排序，CSV 禁用。空快照或零匹配时禁用四个按钮和 CSV，保留选择。换序回到列表顶部。已有快照时，刷新中或失败后仍可排序和导出。沿用在线会话的组件状态，隐藏保留，断开销毁。没有新增 IPC、远端查询、审计或持久化。

## 本工作树验证

在工作树根沿用 `HANDOFF.md` 复验 shell，设 `HARBOR_SSH_DATA="$PWD/.local/data"`，离线使用现有依赖和假数据。Node.js 22.14.0，npm 10.9.2。

| 命令 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-process-sort.mjs` | 14/14 通过。覆盖方向切换、旧键顺序、数字段与重音、PID 和 RSS 回退、无效值、冻结输入、空数组、单行及 2,048 行 |
| `node --experimental-strip-types --test scripts/test-processes.mjs scripts/test-process-export.mjs` | 原列表 6 项、导出 11 项，17/17 通过。两次测试均为 0 失败、0 取消、0 跳过、0 待办，Node 提示类型剥离为实验性功能 |
| `npm run build` | TypeScript 检查通过。Vite 默认加载器向只读的 `node_modules/.vite-temp` 写临时文件时报 `EROFS`，退出码 1 |
| 下方临时切换加载器的 `npm run build` | 退出码 0。TypeScript 5.8.3 和 Vite 6.4.6 生产构建通过。最终版本转换 126 个模块，`dist/` 共 6 个文件、1,002,541 字节 |

构建脚本自行启动 Vite，仅给该子进程追加 `--configLoader runner`，未改脚本、配置或依赖链接。

```bash
NODE_OPTIONS="--import=data:text/javascript,if(process.argv[1]&&process.argv[1].endsWith('/vite/bin/vite.js'))process.argv.push('--configLoader','runner')" npm run build
```

另用一次性 Node 脚本在内存中复核，以下数字不计入 31 项 Node 测试。

- **行序对照**　2,048 行假数据、7 个搜索条件下，原三键双向与旧实现逐行对照 42/42 通过。四键双向在正反两种输入顺序下对照 56/56 通过。
- **组件交互**　通过 esbuild 和 React 静态渲染，模拟快照、状态钩子和下载链接，调用实际按钮事件。6/6 组通过，涵盖隐藏和首次失败、空快照和默认顺序、四键双向与辅助标签、搜索和零匹配恢复、刷新中与失败保留、下载失败重试与清理。12 份成功生成的内存 Blob 均核对了 BOM、九列表头和全部 PID 行序，额外刷新 0 次。
- **750×520 空间估算**　复用 `process-tools`，计数可换行，四个按钮保持一行，保留列表的 86 像素最小高度。按现有样式、两组假设字宽、四位数计数、有无两行告警和一至两行时间提示估算，8 组都能容纳工具栏与列表。此项仅为静态估算，未测量浏览器布局。

## 合并注意事项与未验收边界

- **未生成提交。** 已按指定身份尝试一次暂存并提交。Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。改动留在工作区，三个新文件均未跟踪。
- 合并时只收取上述四个文件，排除工作树已有的 `node_modules` 软链。由主线统一更新 README 的「远程进程状态」和 HANDOFF。保留只读的 `processList.ts` 与 `processExport.ts`，共享样式、后端和依赖均无改动。
- 可在 Web Production 演示中搜索 `TiDe`，点击「进程名」。升序表格和 CSV 的 PID 应为 `4102、5711、320`，再点一次应为 `320、5711、4102`。两组排名第一均为 `tide worker`。切换到 PID 并再点一次，降序仍为 `5711、4102、320`。
- 本工作树未备有 Chromium 和 Puppeteer，未运行浏览器回归。整合时可用 `node scripts/check-processes.mjs` 复核原行为，另查新按钮、键盘操作、深浅主题、750×520 下长计数和刷新失败叠加陈旧提示时的实际尺寸与滚动。
- 未验收原生桌面、真实 SSH 主机和远端进程输出、浏览器或原生 WebView 下载落盘、电子表格导入及打包安装。
