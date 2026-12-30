# 文件系统使用率分级筛选

第十六轮并行开发，分支 `parallel/disk-filter`，基线 `d4e5fbf`。只在本工作树用假数据验证。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/diskFilter.ts` | 按 `usePercent` 分级，在一次遍历中统计完整快照并筛选原行 |
| `src/Disks.tsx` | 搜索框旁增加使用率下拉框，匹配数移至汇总行。零匹配可清除筛选，未知行不标红、不绘制容量条 |
| `scripts/test-disk-filter.mjs` | 新增 12 项 Node 测试，覆盖分界值、异常输入、搜索交集、快照统计、排序、导出和空数组 |
| `docs/parallel/disk-filter.md` | 记录阈值、验证、合并注意事项与验收边界 |

## 源码核对与使用口径

`diskList.ts` 的 `highUsage` 为 90，原汇总只定义了高使用率下限。本次直接引用该常量，新增 70% 作为中档下限。与 `diskSort.ts` 的使用率校验一致，只接受 0–100 的整数百分比。直接使用 `df` 返回的 `Capacity`，不从容量推算，也不读取或改变主机指标告警阈值。

| 选项 | 纳入范围 |
| --- | --- |
| 全部使用率（默认） | 每个挂载点，含未知 |
| 高 | 90%–100%，与汇总高值数和列表高亮一致 |
| 中 | 70%–89% |
| 低 | 0%–69% |
| 未知 | 缺字段、空值、非数值（含数字字符串）、非有限数、小数及越界值。拒绝隐式数值转换 |

- 五个选项的数量、文件系统总数和高使用率数均取最近成功的完整快照。`diskTotals(snapshot.rows)` 仍以 `BigInt` 逐挂载点累加总容量与可用 KiB，同一来源的不同挂载点分别计入。
- 关键词去首尾空白、忽略大小写，在挂载点或来源单个字段中作连续字面匹配，与分级取交集。`filterDisks` 保留原行和原序，再用 `sortDisks` 排一次。原先的 `diskList` 包含默认排序，且直接比较高值会把某些非法值计入高档，因此面板改用分级后的计数。
- 默认使用率降序，另三键首次选中升序。同键反向，数值并列按挂载点升序。列表和 `diskCsv(matches)` 使用同一份排序结果。仍按来源、挂载点、总容量 KiB、已用 KiB、可用 KiB、使用率导出六列，保留 BOM、CRLF、转义与防公式处理。
- 无匹配行时禁用排序和 CSV。有条件时可点「清除筛选」，同步清空关键词、恢复全部使用率并聚焦搜索框，保留排序。更改条件会回到列表顶部并清除导出错误。刷新和隐藏保留条件，刷新中及失败后仍可使用上次快照。筛选只在当前会话内存中生效，不增加 IPC、审计、持久化或远端命令。

## 本工作树验证

沿用根目录 `HANDOFF.md` 的复验 shell，`HARBOR_SSH_DATA="$PWD/.local/data"`，npm 离线。Node.js 22.14.0，npm 10.9.2。未安装系统包。

| 验证命令 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-disk-filter.mjs` | 12/12 通过，覆盖全部 101 个整数百分比、19 种非法或缺失情况、四键双向 CSV、2,048 行及 4,096 字节路径 |
| `node --experimental-strip-types --test --test-concurrency=1 --test-reporter=spec scripts/test-disks.mjs scripts/test-disk-export.mjs scripts/test-disk-sort.mjs scripts/test-disk-filter.mjs` | 43/43 通过，含原列表 6 项、导出 12 项、排序 13 项及本次 12 项。两组测试失败、取消、跳过和待办均为 0。Node 提示类型剥离为实验功能 |
| `npm run build`（默认加载器） | TypeScript 通过，Vite 写入共享只读目录 `node_modules/.vite-temp` 报 `EROFS`，退出码 1 |
| 下方临时命令 | 退出码 0。TypeScript 5.8.3、Vite 6.4.6，最终转换 142 个模块，`dist/` 共 6 个文件、1,035,102 字节。主包 523.69 kB，Vite 提示超过 500 kB |

`scripts/build.mjs` 不转发参数。仅在本次构建进程中给 Vite 追加 `--configLoader runner`，保留原类型检查和构建脚本。

```bash
NODE_OPTIONS="--import=data:text/javascript,if(process.argv[1]?.endsWith('/vite/bin/vite.js')%26%26process.argv[2]==='build')process.argv.push('--configLoader','runner')" npm run build
```

### 额外假数据检查

以下为一次性 Node 内存检查，未计入 43 项测试。用 esbuild 编译实际组件，模拟 React 钩子、会话请求、下载链接和计时器，调用控件回调并检查静态标记及 Blob 字节。

- **交互**　6 组通过。覆盖首次失败重试、未知行和高亮、交集清除与焦点恢复、四键双向、下载失败、隐藏再显示、重复刷新、刷新失败保留与成功替换、空快照及 2,048 行。6 次模拟 `list_filesystems` 只传会话 ID，检查 10 份 CSV 的 BOM 和完整内容，另模拟 1 次点击失败，11 个临时链接及对象 URL 均清理。
- **演示快照**　另取 `preview.ts` 的两组磁盘数据，2 次模拟读取，6 份 CSV 行序与列表一致。Web Production 显示 4 行，高 2、中 0、低 2、未知 0。搜索 `Vd` 后高档仅 `/data`，低档仅 `/`，中档零匹配。选全部、按挂载点降序为 `/data`、`/`。各次汇总均为 652 GiB 和 110.75 GiB。Database 01 中档命中 75% 的 `/srv/db`。
- **750×520 静态估算**　用 PostCSS 读取现有样式，结合组件文本和内联尺寸核算。按数字 0.62 em、空格 0.32 em、汉字 1 em、下拉箭头 18 px 估算。四位数高值行初算 116.32 px，收紧阈值间距后约 112.64 px，可用 114.5 px。工具栏宽 231 px，选项最长约 118.53 px，下拉框上限 120.12 px，输入区至少约 77.88 px。沿用原搜索行的 30 px 高度，清除按钮在列表空态内。按错误和陈旧时间各两行，标题、错误、汇总、工具栏、排序、时间分别估计 34、38、61、30、32、49 px。面板可用高度取 340–345 px，列表余 96–101 px，最小高度为 90 px。尚无浏览器实测尺寸。

## 合并注意事项和未验收边界

- **尚未提交。** 四个文件的空白检查通过。仅尝试一次定向暂存和提交，`git add` 因 Git 元数据只读无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。工作区保留 1 个已修改文件和 3 个未跟踪的新文件。
- 仅收取清单内四个文件，排除原有 `node_modules` 软链、`.local/` 和 `dist/`。未改 `diskList.ts`、`diskSort.ts`、`diskExport.ts`、共享样式、后端或根文档。主线整合时同步 README 和 HANDOFF 的分级、匹配数位置及清除行为。
- 未知档用于防御异常输入。桌面解析仍要求整批数据合法。CSV 沿用只读的 `diskExport.ts`，直接将原使用率字段加百分号，人工注入的非法值不会在 CSV 中替换成「未知」。
- 本工作树缺少 `.local/browser`、Puppeteer 和 Chromium，未跑浏览器检查。合并后可用 `node scripts/check-disks.mjs` 复核现有磁盘交互，并补验 750×520 下各档、四位数计数、错误和陈旧提示叠加、键盘焦点和实际下载。
- 未跑全量 Node、Rust 或浏览器回归。未验收原生桌面、WebView、真实主机、SSH、下载落盘或表格软件导入。
