# systemd 服务列表排序

第十一轮分支 `parallel/service-sort`，基线 `7830e6b`。本路只改以下四个文件。

| 文件 | 改动 |
| --- | --- |
| `src/Services.tsx` | 状态筛选旁增加「默认」「单元名」「状态」，匹配数移至搜索框旁。列表和 CSV 共用排序后的匹配行 |
| `src/serviceSort.ts` | 纯函数切换排序键和方向，按单元名自然序或状态优先级排列匹配行 |
| `scripts/test-service-sort.mjs` | 13 项假数据测试，覆盖排序规则、边界、筛选、汇总、CSV 和日志入口 |
| `docs/parallel/service-sort.md` | 记录行为、实测结果、合并注意事项和验收范围 |

## 操作和排序规则

- **默认**保留最近成功快照中匹配行的原序。点击「默认」可恢复该顺序。选择新键从升序开始，再点同一键切换方向。选中按钮用箭头和辅助标签显示当前方向，悬停提示下一次操作。切换排序回到列表顶部。
- **单元名**比较完整的 `name`，使用固定英语区域的 `Intl.Collator`，忽略大小写、区分重音、按数字段自然排序。例如 `worker-2.service` 升序排在 `worker-10.service` 前。状态同组时始终按单元名自然升序回退。大小写或前导零造成自然序等价时，两种方向都再按原始单元名文本升序比较。完全相同则保留输入顺序。
- **状态**沿用面板的 `serviceState` 分类。升序依次为失败、已停止、运行中、其他，降序反转这四组。为方便排查，升序把失败和已停止放在运行中之前。`active=failed` 算失败，`inactive` 算已停止，只有 `active/running` 算运行中。加载状态 `load` 不影响排名。
- **未知状态**的判断依据是活动状态 `active`。`Service` 的状态字段为字符串，原分类会把未知值也归入「其他」。排序在「其他」中识别 `active` 且子状态非 `running`（如一次性服务的 `exited`），以及源码和既有测试中的 `activating`、`deactivating`、`reloading`。其余未识别或为空的活动状态升降序都排在四组之后，仍按单元名升序，筛选和汇总仍归「其他」。
- **空态和会话**沿用会话内组件状态。首次无快照时不显示排序，CSV 禁用。空快照或零匹配时禁用三个排序按钮及 CSV，保留当前排序和可编辑的筛选条件。刷新中或刷新失败时可继续对上次成功的匹配行排序和导出。筛选和排序同处可换行的工具栏，复用现有 `service-filter` 和 `range` 样式。

## 数据范围核对

- `serviceList` 对搜索词去首尾空白，在单元名或描述中忽略大小写做连续子串匹配，再与状态条件取交集。它按完整快照计数，`serviceSummary` 仍以全部服务数为失败占比的分母。排序只复制并重排匹配行，不修改快照。
- 原列表渲染和下载都使用 `matches`，`serviceCsv` 按传入行序写出。本次仍共用 `matches`，显式排序时 CSV 跟随当前显示顺序，含滚动区外的全部匹配行。单元名、加载状态、活动状态、子状态、描述五列原值及文件名、UTF-8 BOM、CRLF、转义和公式防护均沿用原实现。
- 日志仍按 `supportsJournal(unit.name)` 提供入口，刷新中禁用，点击传递原单元名，返回保留搜索、筛选和排序。没有改动日志读取、过滤或导出。未新增 IPC、审计、持久化或后端改动。

## 本工作树验证

在工作树根沿用 `HANDOFF.md` 的复验 shell，设 `HARBOR_SSH_DATA="$PWD/.local/data-service-sort"`。Node.js 22.14.0、npm 10.9.2，离线使用已有依赖和假数据。

| 命令 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-service-sort.mjs` | 13/13 通过。覆盖默认与恢复、两键双向切换、大小写、多段数字、前导零、超安全整数、同值回退、已知和未知状态、冻结和逆序输入、空数组、单行、零匹配、组合筛选、汇总、CSV 行序、日志入口和 2,048 行 |
| `node --experimental-strip-types --test --test-concurrency=1 scripts/test-services.mjs scripts/test-service-export.mjs scripts/test-journal-export.mjs` | 原有服务和日志 9 项、服务导出 11 项、日志导出 13 项，合计 33/33 通过。两次 Node 专项测试共 46/46，失败、取消、跳过、待办均为 0，Node 提示类型剥离仍为实验功能 |
| `npm run build` | TypeScript 5.8.3 类型检查通过，Vite 默认加载器写入只读的 `node_modules/.vite-temp` 报 `EROFS`，退出码 1 |
| 下方临时加载器命令 | 退出码 0，类型检查和 Vite 6.4.6 生产构建通过。转换 122 个模块，生成 6 个文件，共 982,096 字节 |

构建脚本单独启动 Vite，仅对该进程追加 `--configLoader runner`，未修改构建脚本、配置或共享依赖链接。

```bash
NODE_OPTIONS="--import=data:text/javascript,if(process.argv[1]&&process.argv[1].endsWith('/vite/bin/vite.js'))process.argv.push('--configLoader','runner')" npm run build
```

另用一次性 Node 脚本在内存中做了两项检查。

- 用 esbuild 和 React 静态渲染服务面板，模拟根组件钩子、快照请求和下载链接，调用实际按钮事件。**5/5 组通过**，覆盖首次加载及失败、空快照、默认和两键双向、辅助标签、回到顶部、组合筛选和零匹配、日志入口与返回、两面板隔离、刷新中和失败后的导出。7 份 CSV Blob 的 BOM、列头和行序均通过检查，排序额外请求 0 次。
- 从 `src/preview.ts` 取 Web Production 的 6 条演示服务，遍历全部 **720 种**输入排列。默认和恢复默认均保留输入顺序，完整汇总始终为总数 6、失败 1、已停止 1、运行中 2、其他 2、失败占比 17%。两键双向共 **2,880 次**列表与 CSV 行序检查通过。

## 合并注意事项与未验收边界

- **未生成提交。** 仅对上述四个文件尝试了一次暂存和提交。Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。`HEAD` 仍为 `7830e6b`，`src/Services.tsx` 未暂存，三个新文件未跟踪。
- 主线合并时请纳入上述四个文件，排除原有 `node_modules` 软链。统一更新 README 的「systemd 服务状态」和架构说明、HANDOFF 及全量验证记录。`serviceList.ts`、`serviceExport.ts` 和 `style.css` 均未改动。后续扩展活动状态时请复核「其他」和未知值的排序边界。
- 可用 Web Production 复核。点「状态」后前两行应为 `tide-sync.service`、`beacon-export.service`。再点后前两行应为 `jetty-setup.service`、`shore-worker.service`。点「默认」恢复 `harbor-gateway.service` 在首行。
- 本工作树缺少项目预览所需的 Puppeteer 和 Chromium，未跑浏览器回归。内存检查不覆盖真实排版、焦点、辅助技术朗读或下载落盘。待在 750×520 和 320×520 深浅主题复核筛选与排序行的换行、滚动、键盘操作和 CSV 实际保存。原生桌面、真实 SSH 主机与 systemd 输出、打包安装均未验收。未安装系统包，未连接真实主机。
