# 连通性汇总列表排序

第十三轮分支 `parallel/reachability-sort`，基线 `00ae37c`。本路仅调整汇总弹窗的显示和 CSV 行序。

## 改动清单

| 文件 | 内容 |
| --- | --- |
| `src/Reachability.tsx` | 在搜索、清除筛选和导出所在的 `snippet-tools` 行内复用 `process-tools`，增加原序、延迟、名称和状态按钮 |
| `src/reachabilitySort.ts` | 从 `reachabilitySnapshot` 推导行类型，实现切换方向、稳定排序和无效值置尾 |
| `scripts/test-reachability-sort.mjs` | 新增 15 项 Node 测试，覆盖三键双向、并列、缺项、空数组、复测、组合筛选及 CSV |
| `docs/parallel/reachability-sort.md` | 记录排序规则、实际验证、合并事项和验收边界 |

## 操作与数据口径

默认「原序」取 `index.values()` 中已完成且匹配的连接顺序。换键或首次点击从升序开始，再点同键反转。箭头和无障碍名称表示当前方向，悬停提示下次操作。显式排序只重排匹配数组的副本，主键相同或同属末尾组时，两个方向均保留输入顺序。

| 排序键 | 升序及置尾规则 |
| --- | --- |
| 延迟 | 按 `latencyMs` 数值升序。后端以整数毫秒返回，0 ms 和不可达时的耗时均有效。无回复、缺失、非数字、负数、非有限、非整数及非安全整数双向置尾 |
| 名称 | 取连接名 `name`，使用 `Intl.Collator('zh-CN',{numeric:true})` 自然排序。已完成但状态未知的连接仍可按名称查找。空白、缺失或非字符串名称双向置尾 |
| 状态 | 按状态卡片顺序，可达 → 不可达 → 未知。降序交换前两组，未知始终排最后 |

- 切换排序或筛选会让列表回到顶部并清除下载失败提示。「原序」保留筛选，「清除筛选」保留排序。检测结果逐条更新时沿用当前排序。无结果或零匹配时排序和下载均禁用，关闭重开恢复原序和全部结果。
- 原有快照按全部已保存连接的 ID 取 `done`。未检测、排队和检测中只计进度，复测时旧值退出汇总、列表和 CSV。排序函数对直接传入的未检测及异常状态也做了双向置尾。完成后有回复按 `reachable` 归类，无回复记为未知，三类占比分母仍为全部已完成数。
- 状态与关键词取交集。关键词仍按连接名、目标地址与端口、入口名或错误摘要匹配。先调用 `filterReachability`，再排序。全量汇总、手动检测队列、侧栏顺序和 IPC 均未改动。
- 已核对只读的 `src/reachabilityExport.ts`。列表的 `matches.map` 和下载的 `reachabilityCsv(matches)` 取同一数组，按当前顺序导出全部匹配行。九列仍为连接名、目标地址、目标端口、状态、延迟、UTC 检查时间、错误摘要、检测范围、入口名称。跳板连接保留目标地址和端口，延迟对应最外层入口。下载保留 UTF-8 BOM、CRLF、转义和公式防护。无效值处理仅影响排序，未改写导出字段。

## 本工作树验证

沿用 `HANDOFF.md` 的复验 shell，`HARBOR_SSH_DATA="$PWD/.local/data"`，离线使用已有依赖和假数据。Node.js 22.14.0，npm 10.9.2，TypeScript 5.8.3，Vite 6.4.6。

| 命令 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-reachability-sort.mjs` | 新增 15/15 通过，含 2,048 行中数字段等价的名称稳定排序与全量 CSV |
| `node --experimental-strip-types --test --test-concurrency=1 --test-reporter=spec scripts/test-reachability-sort.mjs scripts/test-reachability-export.mjs` | 排序 15 项、原有汇总与导出 14 项，合计 29/29 通过。失败、取消、跳过和待办均为 0。Node 提示类型剥离为实验性功能 |
| `npm run build` | 首次类型检查通过，Vite 默认加载器写只读的 `node_modules/.vite-temp` 时出现 `EROFS`，退出码 1 |
| 下方临时切换加载器的 `npm run build` | 退出码 0。最终版本类型检查和生产构建通过，转换 131 个模块，`dist/` 共 6 个文件、1,016,786 字节。主 JS 分块在 gzip 前为 505.38 kB，超过 Vite 的 500 kB 提示阈值，gzip 后为 159.43 kB |

仅对本次构建的 Vite 子进程追加 `--configLoader runner`，保留原构建脚本和依赖软链。

```bash
NODE_OPTIONS="--import=data:text/javascript,if(process.argv[1]&&process.argv[1].endsWith('/vite/bin/vite.js'))process.argv.push('--configLoader','runner')" npm run build
```

另做以下一次性内存检查，未计入 29 项 Node 测试。

- **组件交互**　用 esbuild 和 React 静态渲染，模拟状态钩子、列表、链接和对象 URL，调用弹窗的实际事件处理函数。检查空库、待检测、三键双向与方向提示、恢复原序、筛选交集、零匹配、清除筛选、复测、回顶、关闭重开和下载失败重试。13 份 Blob 的 BOM、九列和列表行序均吻合。另模拟 2 次下载失败，合计移除 15 个链接、释放 15 个对象 URL。
- **演示数据**　单独调用本地 `preview` 的 4 条模拟检测，首条完成时切到延迟降序，逐条核对后续回复。最终依次为 Dev Sandbox、Staging、Database 01、Web Production，对应 33、26、19、12 ms。按名称、状态和「不可达」叠加搜索 `dEV` 复核，最后仅匹配 Dev Sandbox。该组 4 份 Blob 的行序均与列表一致。
- **750×520 静态估算**　用 PostCSS 读取现有样式并取组件实际按钮文字，按每个字符 1 em，组合原序及三键双向、有无「清除筛选」，14/14 组可放入同一行。弹窗内宽 679 px，工具栏按搜索框 220 px 基准宽度计算最多需 636 px。排序组高 26 px，原工具栏约 36.15 px，预计不增加高度。两处汇总及下载失败提示各按两行估算，列表仍可用约 183.7 px，高于 90 px 最小高度。未测量浏览器实际布局。

## 合并注意事项与未验收边界

- **未生成提交。** 仅对上述四个路径尝试一次暂存并提交。Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。HEAD 仍为 `00ae37c`，1 个已修改文件与 3 个新文件均留在工作区，未暂存。
- 合并仅取清单内四个文件，排除已有的 `node_modules` 软链及构建产物。原检测、弹窗入口、筛选、列表行、下载函数和 `reachabilityExport.ts` 已与基线比对。未改共享样式、根文档、后端或依赖。主线整合时请将 README「连通性汇总与导出」的原顺序注明为默认行为，并补充排序、清除筛选和 CSV 行序，统一更新 HANDOFF。
- 本工作树缺少可用的浏览器及自动化依赖，未安装系统包，未跑浏览器回归或后端测试。待浏览器和原生 WebView 复核 750×520、320×520 下的实际换行、点击、滚动、键盘焦点、读屏提示和下载落盘。原生桌面、真实主机与跳板均未验收。
