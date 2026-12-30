# 磁盘挂载分类汇总与筛选

第二十轮，分支 `parallel/disk-group`，基线 `e510720`。改动限于 `src/Disks.tsx`、`src/diskGroup.ts`、`scripts/test-disk-group.mjs` 和本文。

## 快照与分类

核对了 `src/api.ts` 的 `Filesystem`、`Disks.tsx` 的 `list_filesystems`、`crates/ops-ssh/src/filesystems.rs` 和只读的四个磁盘辅助模块。每行的 `source` 是文件系统来源，`mountPoint` 是挂载点，`totalKib`、`usedKib`、`availableKib` 依次是总容量、已用和可用的整数 KiB。分级、排序和容量条沿用 `df` 返回的整数百分比 `usePercent`。保留空间和取整会影响各字段的关系，不从总容量反推使用率。

仅按挂载点的完整第一段分类，区分大小写。下表中的目录包含自身和子目录，系统根只匹配单个斜杠。允许单个末尾斜杠。来源名称不影响分类。

| 分类 | 路径规则 | 边界示例 |
| --- | --- | --- |
| 系统根 | 仅 `/` | `/boot` 归其他 |
| 用户家目录 | `/home`、`/root` | `/home/a/.cache` 命中，`/Home`、`/home2` 归其他 |
| 数据与服务 | `/data`、`/srv`、`/var`、`/opt`、`/mnt`、`/media` | `/var/tmp` 仍按 `/var` 分类 |
| 临时与运行时 | `/tmp`、`/run`、`/dev`、`/proc`、`/sys` | `/dev/shm` 命中，`/runtime` 归其他 |
| 其他 | 未列出的顶层目录及异常挂载点 | 相对路径、空值、非字符串、空白、控制或双向控制字符、重复斜杠、独立的 `.` 和 `..` 路径段 |

异常路径不做本机解析或修正。前端遇到非字符串挂载点时，以空字符串参与搜索和 CSV，列表显示「未知」，仍能按来源搜索。桌面端原有的整批校验未变。

## 面板行为

- 「挂载分类汇总」默认折叠，选中分类后标题显示该类的完整数量和总容量。展开可看全部五类，含零值。每个挂载点分别计数，每行先将 `totalKib` 转为 `BigInt` 再相加。按 1024 进制显示到 ZiB，悬停分类容量可查精确 KiB。同一来源的不同挂载点重复计入。
- 分类汇总、下拉框计数、总容量和总可用空间始终取完整快照。`filterGroupedDisks` 先用 `filterDisks` 统计各档，按来源或挂载点字面搜索并叠加使用率，再筛分类。`sortDisks` 只排一次，列表与 `diskCsv(matches)` 共用结果。CSV 保留原六列、原始 KiB、百分号、UTF-8 BOM、CRLF 和转义规则。
- 零匹配禁用 CSV 和四个排序按钮。「清除筛选」重置三项条件、聚焦搜索框并保留排序。切换分类回到滚动区顶部并清除导出错误。隐藏和刷新保留条件，刷新中和失败后仍使用上次成功快照。筛选不新增远端查询、审计或存储。
- 以 Web Production 的四行假数据为例，系统根 1 项 100 GiB，数据与服务 2 项 550 GiB，临时与运行时 1 项 2 GiB，其余两类为零。搜 `Vd`，选高使用率和数据与服务，仅显示并导出 `/data`。完整快照仍有 4 项、高使用率 2 项、总容量 652 GiB、总可用 110.75 GiB。

## 本工作树验证

使用 Node.js 22.14.0、npm 10.9.2 和已有依赖。npm 离线，`GOMAXPROCS`、`RAYON_NUM_THREADS` 和 `UV_THREADPOOL_SIZE` 均为 1。只用假数据。

| 验证命令 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test --test-concurrency=1 --test-reporter=spec scripts/test-disk-group.mjs` | **17/17 通过**。覆盖五类边界、异常路径、同源挂载、精确大整数、保留空间、交集、未知分级、四键双向排序与 CSV、空快照、刷新、2,048 行与 4,096 字节路径 |
| `node --experimental-strip-types --test --test-concurrency=1 --test-reporter=spec scripts/test-disks.mjs scripts/test-disk-export.mjs scripts/test-disk-sort.mjs scripts/test-disk-filter.mjs` | **43/43 通过**。两组共 **60/60**，失败、取消、跳过和待办均为 0。Node 提示类型剥离仍为实验功能 |
| `npm run build` | **退出码 0**。TypeScript 5.8.3 类型检查通过。Vite 6.4.6 转换 154 个模块，内存生成 6 个产物，共 1,056,194 字节。主 JS 544,785 字节 |

为避免向共享依赖和 `dist/` 写入文件，构建时用进程内的 Node 加载钩子给 Vite 子进程追加 `--configLoader native`，以 `--experimental-strip-types` 加载项目原配置，设置 `build.write=false`。最终通过 Rollup 的 `generateBundle` 统计输出字节。未修改构建脚本或配置，未验证产物落盘。

以下额外检查未计入 60 项 Node 测试。

- **组件模拟**　用 esbuild 在内存编译实际组件，模拟 React 钩子、快照响应、焦点、滚动和下载链接。34 次渲染、6 次模拟读取，核对 12 份 CSV 的 BOM、六列和列表行序，另模拟 1 次点击失败。13 个链接均移除，13 个对象 URL 均释放。覆盖首次失败重试、隐藏恢复、重复刷新、失败保留、成功替换、清除筛选、未知值及空快照。
- **750×520 静态估算**　用 PostCSS 读取现有样式并结合组件标记核算，面板内部约 243×345 px。按汉字 1 em、数字 0.62 em、下拉箭头 20 px 估算，四位数使用率和分类选项分别需 110.55 和 118.80 px，可用 112 和 120 px。调整标题间距后，四位数计数和 `1023.99 GiB` 连同滚动条估计需 226.61 px，可用 231 px。分类明细与列表共用滚动区，正常约 156 px 高，两行错误和两行时间提示叠加时约 100 px 高。

本工作树没有可用的 Chromium 和 Puppeteer。未实测浏览器像素布局、原生桌面或 WebView 的字体与滚动、真实下载落盘。未连接或验收真实主机、SSH、数据库，未运行全量浏览器回归、全量 Node 或 Rust 测试。未安装系统包，未改根文档、共享样式或只读模块。

**提交状态**　仅尝试一次定向暂存及提交。Git 元数据只读，`git add` 创建 `index.lock` 失败，退出码 128，后续 `git commit` 未执行。四个文件保留在工作树，未暂存，未重试。预置的 `node_modules` 软链未纳入。
