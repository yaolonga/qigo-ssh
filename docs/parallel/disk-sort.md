# 文件系统列表排序

第十二轮并行开发，分支 `parallel/disk-sort`，基线 `c25eef1`。本路只使用工作树内的预置依赖和假数据。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/Disks.tsx` | 复用搜索、汇总、排序行和下载回调。匹配数移到搜索框旁，原排序行放四个按钮。列表和 CSV 共用排序后的匹配行 |
| `src/diskSort.ts` | 纯函数切换排序方向，比较原始字段，固定并列和无效值的顺序 |
| `scripts/test-disk-sort.mjs` | 13 项专项测试，覆盖四键双向、同值、空结果、容量边界、搜索、汇总、CSV 和 2,048 行上限 |
| `docs/parallel/disk-sort.md` | 记录核对结果、验证、合并事项及未验收范围 |

## 源码核对与排序规则

`Filesystem` 的来源为 `source`，挂载点为 `mountPoint`，容量字段为 `totalKib`、`usedKib`、`availableKib`，使用率为 `usePercent`。原先 `diskList` 已按使用率降序排列，支持切换可用空间。保留该默认顺序和原有两键的操作习惯。

| 按钮 | 初始或从其他键切入 | 比较依据 |
| --- | --- | --- |
| 使用率 | 降序 | 直接使用 `df` 返回的整数百分比，保留空间不参与重算 |
| 总容量 | 升序 | 原始 `totalKib`，显示时才换算单位 |
| 可用空间 | 升序 | 原始 `availableKib`，磁盘已满时的 0 KiB 有效 |
| 挂载点 | 升序 | 原始路径按 UTF-16 码元比较，区分大小写 |

- 再点当前键只反转主键。数值相同固定按挂载点升序，挂载点也相同则保留输入顺序。排序只修改副本。箭头与无障碍名称表明当前方向，悬停提示下次操作。切换排序让列表回到顶部。
- 四键均将非正或非安全整数的总容量置于末尾。按使用率排序时，非整数或超出 0–100 的值也置尾。按可用空间排序时，非安全整数、负数或超过总容量的值也置尾。末尾组两向均按挂载点升序。0% 和 100% 有效。异常数值是排序函数的防御性测试，面板汇总仍使用后端已校验的整数快照。
- `diskList` 对挂载点或来源做去首尾空白、忽略大小写的连续匹配。计数来自完整快照，使用率 ≥ 90% 计为高使用率。`diskTotals` 用 `BigInt` 对完整快照逐挂载点求总容量和总可用，同一来源多次挂载会重复计入。切换排序复用筛选结果，搜索和排序均不改变汇总。
- `matches.map` 和 `diskCsv(matches)` 共用同一数组，所有匹配行按显示顺序导出。六列依次是来源、挂载点、总容量 KiB、已用 KiB、可用 KiB、使用率。保留整数 KiB、百分号、UTF-8 BOM、CRLF、转义和公式防护。零匹配或空快照禁用排序和 CSV，保留当前键与方向。刷新中或失败后仍可排序和导出上次成功的快照。

## 本工作树验证

沿用 `HANDOFF.md` 的复验 shell，`HARBOR_SSH_DATA="$PWD/.local/data"`，npm 离线，Node.js 22.14.0，npm 10.9.2。未安装系统包。

| 命令或检查 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-disk-sort.mjs` | 13/13 通过 |
| `node --experimental-strip-types --test --test-concurrency=1 --test-reporter=spec scripts/test-disks.mjs scripts/test-disk-export.mjs scripts/test-disk-sort.mjs` | 31/31 通过，含列表 6 项、导出 12 项、排序 13 项。两次测试的失败、取消、跳过和待办均为 0。Node 提示类型剥离为实验功能 |
| `npm run build` 默认加载器 | TypeScript 检查通过。Vite 写入只读共享依赖下的 `node_modules/.vite-temp` 时遇到 `EROFS`，退出码 1 |
| 下方临时环境下的 `npm run build` | 退出码 0，TypeScript 5.8.3 和 Vite 6.4.6 生产构建通过。最终转换 126 个模块，`dist/` 6 个文件共 1,002,408 字节 |
| 一次性 Node 内存组件检查 | esbuild 编译实际面板，模拟 React 钩子、IPC、下载链接和计时器，静态渲染并调用按钮回调。4 组检查通过，4 次模拟 `list_filesystems` 均只传会话 ID。覆盖首次失败与恢复、八种行序、筛选和隐藏重开、重复刷新、刷新中及失败保留、空快照、下载失败重试。核对 14 份 CSV Blob 的 BOM、六列内容与行序，另模拟 1 次链接点击失败，15 个临时链接和对象 URL 均清理 |

`scripts/build.mjs` 直接启动 Vite，未转发额外参数。以下临时设置只给 Vite 的构建命令追加 `--configLoader runner`，保留原类型检查。

```bash
NODE_OPTIONS="--import=data:text/javascript,if(process.argv[1]?.endsWith('/vite/bin/vite.js')%26%26process.argv[2]==='build')process.argv.push('--configLoader','runner')" npm run build
```

用 Web Production 的四行假数据核对，默认列表及 CSV 均为 `/var/log`、`/data`、`/`、`/run`。总容量升序为 `/run`、`/var/log`、`/`、`/data`。搜索 `Vd` 后按挂载点降序为 `/data`、`/`。完整汇总一直是 4 行、2 行高使用率、652 GiB 总容量和 110.75 GiB 总可用。

**750×520 静态估算**　用 PostCSS 读取现有样式，并从组件取按钮文本与内联尺寸。244 px 右栏扣除边框和左右边距后，排序行可用 227 px。按每个字符 1 em、计入箭头、按钮内边距和间隔，估算占 223.5 px。按交接记录同尺寸面板可用高度 340 px，假定刷新错误和陈旧时间各两行，标题、错误、汇总、搜索、排序、时间分别按 34、38、61、30、32、49 px 计，列表剩余 96 px，高于 90 px 的最小高度。这是基于样式的估算，实际字体与换行仍需浏览器复核。

## 合并注意事项和未验收边界

- **尚未提交。** 四个文件的空白检查通过。仅尝试一次暂存和提交，Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。改动保留在工作区，合并时需一并纳入 1 个已修改文件和 3 个未跟踪文件。
- 只纳入清单中的四个文件，排除 `node_modules` 软链。未修改 `diskList.ts`、`diskExport.ts`、共享样式、后端、README 或 HANDOFF。未新增 IPC、持久化、审计或远端命令。
- 主线整合时更新 README 和 HANDOFF 的磁盘排序说明及源码索引。本工作树缺少 Chromium 和 Puppeteer，未运行浏览器回归。合并后可用 `node scripts/check-disks.mjs` 复验原有交互和刷新失败时的 750×520 布局，并补验总容量和挂载点双向、四位数计数、深浅主题、焦点和实际下载顺序。
- 未跑全量 Node、Rust 或浏览器回归，未验收原生桌面、WebView、真实主机、SSH、下载落盘和表格软件导入。
