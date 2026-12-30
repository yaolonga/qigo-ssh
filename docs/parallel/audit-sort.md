# 第十二轮 · 审计日志排序

分支 `parallel/audit-sort`，基线 `c25eef1`。仅改动以下四个文件。

| 文件 | 改动 |
| --- | --- |
| `src/AuditLog.tsx` | 在匹配数和明细下载之间加入排序按钮。更新表头和无效时间显示，排序时回首页并滚到列表顶部 |
| `src/auditSort.ts` | 提供排序状态切换、毫秒时间校验和三键双向稳定排序 |
| `scripts/test-audit-sort.mjs` | 12 项假数据测试，覆盖排序、筛选、全量汇总和跨页导出 |
| `docs/parallel/audit-sort.md` | 记录交互、数据范围、验证和合并事项 |

## 排序与数据范围

**默认**保留匹配记录在快照中的原序。原生读取按 `timestamp` 倒序，同毫秒内按追加顺序的逆序返回。演示记录由 `journal.unshift` 加入。默认不对时间做第二次排序，表头也不声明固定方向。选择新键从升序开始，再点同一键切换方向，点「默认」恢复原序。选中按钮标明方向，表头同步箭头和 `aria-sort`，窄版的三个键都对应合并后的第一列。

| 排序键 | 升序 | 降序与同值 |
| --- | --- | --- |
| 时间 | 按 Unix 毫秒从早到晚，含 0 和 8,640,000,000,000,000 两端 | 从晚到早。沿用读取端的无符号整数范围，非数字、非有限数、小数和越界值显示「无效时间」，按时间排序时双向置尾 |
| 类别 | 按 `auditCategories` 的 15 个筛选菜单项顺序，未知类别合并为末组「其他」 | 反转组序，「其他」在首组。来源 `source` 和进程 ID 不参与排序 |
| 结果 | 沿用汇总顺序，成功含指标恢复，失败含指标超限，最后是取消。通过 `auditResult` 识别 SFTP 取消上传和下载 | 依次为取消、失败、成功。两个结果筛选仍都排除取消 |

三键均只重排匹配数组的副本。同值和无效时间组内保持原序，重复记录逐条保留。来源仍按写入端区分桌面端和 MCP，与「MCP 工具」类别独立。

- **筛选和分页**　`filterAudit` 先取类别、动作、时间范围、结果和关键词的交集。排序不更改筛选时刻，不发起读取。整份匹配结果排序后再每页切 80 条。筛选、清除筛选、刷新成功和切换排序均回首页。清除筛选和刷新保留排序，关闭再打开恢复默认。
- **明细**　原有 JSON 和 CSV 均按传入数组顺序序列化。表格切页与两个下载按钮共用排序后的 `matches`，下载包含所有匹配页的 15 个事件字段，文件名、转义和防公式规则不变。读取中或没有匹配时禁用排序和明细下载。
- **汇总**　统计和四列汇总 CSV 仍取完整的 `snapshot.events`。成功率以全部已加载记录为分母，含取消和筛选隐藏项。非空快照筛选零匹配仍可下载汇总。清空日志仍需确认，范围仍是全部历史。

## 本工作树验证

沿用 `HANDOFF.md` 的复验 shell，`HARBOR_SSH_DATA="$PWD/.local/data"`。Node.js 22.14.0、npm 10.9.2，离线使用已有依赖和假数据。

| 命令 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-audit-sort.mjs` | 新增 12/12 通过。含三键双向、切换和恢复、同值、重复引用、冻结输入、时间边界、空数组、未知类别、取消、组合筛选、汇总及 165 条匹配记录跨三页导出 |
| `node --experimental-strip-types --test --test-concurrency=1 scripts/test-audit-filter.mjs scripts/test-audit-summary.mjs` | 原有筛选 13/13、汇总 15/15 通过。两次专项测试失败、取消、跳过、待办均为 0。Node 提示类型剥离仍属实验功能 |
| `node --experimental-strip-types --test --test-concurrency=1 --test-reporter=dot scripts/test-audit-filter.mjs scripts/test-audit-sort.mjs scripts/test-audit-summary.mjs` | 三份脚本合跑 40/40 通过，退出码 0 |
| `npm run build` | TypeScript 5.8.3 检查通过。Vite 默认加载器向共享只读目录 `node_modules/.vite-temp` 写入时遇到 `EROFS`，退出码 1 |
| 下方临时加载器命令 | 退出码 0，类型检查及 Vite 6.4.6 生产构建通过。转换 126 个模块，`dist/` 共 6 个文件、1,003,446 字节 |

仅给构建脚本启动的 Vite 进程追加参数，未修改依赖软链、配置或构建脚本。

```bash
NODE_OPTIONS="--import=data:text/javascript,if(process.argv[1]&&process.argv[1].endsWith('/vite/bin/vite.js'))process.argv.push('--configLoader','runner')" npm run build
```

**组件验证**　在内存中用 esbuild 和 React DOM 挂载实际组件，模拟 DOM、媒体查询、IPC 和下载链接。以下检查独立于 40 项 Node 测试。

- 5/5 组交互通过。330 条记录匹配 165 条，三键双向逐页核对 80、80、5 条，再从末页导出。6 份 JSON 和 6 份明细 CSV 与显示顺序一致，8 份汇总 CSV 内容相同。共截取 20 份 Blob。首次打开到完成排序、翻页、下载和清除筛选仅模拟读取 1 次。另覆盖宽窄表头、回到顶部、零匹配、刷新及失败恢复、空快照、取消清空和重开。
- 另一次检查同时开启五项筛选，模拟时钟前进 10 毫秒。切换排序仍排除原筛选时刻后 1 毫秒的事件，刷新后才纳入。时间上下界 2 条正常显示，6 条无效时间保留并置尾。

**750×520 布局估算**　复用可换行的 `process-tools`，收紧筛选控件和间距。按现有样式及上述 330 条假数据估算，弹窗内容宽 678.5 像素，筛选行约 657 像素，含清除筛选、排序和两种明细下载的工具栏约 577 像素。类别占两行时列表约余 122 像素，高于此尺寸下的最小高度 104 像素。估算按中文每字 1 em、数字 0.63 em、拉丁字母 0.8 em 计算。短窗保留正文纵向滚动，标题和分页在正文外。本工作树没有 Chromium 和 Puppeteer，模拟 DOM 无真实排版，仍需浏览器实测。

## 合并注意事项与未验收边界

- **未生成提交。** 四个文件的范围与空白检查通过。仅尝试一次暂存及提交，Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。`HEAD` 仍为 `c25eef1`，`src/AuditLog.tsx` 未暂存，三个新增文件未跟踪。
- 主线收取以上四个文件，排除原有 `node_modules` 软链。由主线统一更新 README、HANDOFF 和全量验证记录。`auditFilter.ts`、`auditSummary.ts`、样式和后端均未修改，未新增 IPC、审计或持久化。
- 建议主线在 750×520 深浅主题用含全部类别、取消、长动作名、清除筛选按钮和分页的快照复核换行、焦点和滚动，并在窄版核对合并表头。自动化可定位「审计日志排序」组和 `data-sort` 的 `timestamp`、`category`、`result`。
- 未跑全量浏览器、全量 Node 或 Rust 回归。原生桌面、真实主机、真实审计文件、下载落盘、表格软件导入和打包安装均未验收。
