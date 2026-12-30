# 监听端口协议与绑定范围筛选

第十五轮并行开发，分支 `parallel/port-filter`，基线 `8ad9570`。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/Ports.tsx` | 在搜索行加入范围选择，标题栏和零匹配提示提供清除入口。排序和 CSV 共用筛选后的匹配行 |
| `src/portFilter.ts` | 按快照统计协议与范围，组合筛选条件，复用 `portList`、`addressScope` 和 `portExposure` |
| `scripts/test-port-filter.mjs` | 13 项假数据测试，覆盖 16 种协议与范围组合、搜索、未知值、计数、清除、刷新、排序与导出 |
| `docs/parallel/port-filter.md` | 记录行为、复验结果和合并边界 |

## 操作和数据口径

- `ListeningPort` 的 `protocol` 只定义了 `tcp`、`udp`。通常显示「全部、TCP、UDP」。快照含意外协议字符串或仍选着该组时显示「其他」，避免刷新后丢失当前筛选。意外协议计入总数和对应范围，不混入 TCP、UDP 的暴露面汇总。
- 范围选择包括「不限范围、全部地址、仅本机、其他」。「全部地址」沿用 `wildcard` 通配绑定，不能据此判断外部可达。回环地址归「仅本机」，指定的非回环地址及无法识别的地址归「其他」。分类、排序和 CSV 沿用 `portRisk.ts` 的规则，地址保留方括号和接口后缀。
- 协议按钮、范围选项和原有两行 TCP、UDP 汇总都按完整快照逐套接字计数。重复端点逐条计，多个进程共享一条只计一次。关键词与两维取交集，按端口数字、地址或任一可见进程名做连续子串匹配，忽略大小写及首尾空白。PID 和用途不参与搜索。
- 「全部」只清协议，「不限范围」只清范围，清空输入只清关键词。标题栏「清除全部筛选」和空态「清除筛选」同时清三项，焦点回到搜索框。筛选变化保留排序，恢复默认排序保留筛选。空快照与零匹配提示不同，两者均禁用排序和下载。刷新中或失败时仍可筛选和导出旧快照。
- `sortPorts` 接收筛选后的行，列表与 `portsCsv` 同取全部排序结果，仍为 `protocol,port,address,scope,service_hint,processes` 六列。Web Production 假数据共 6 条，TCP 4、UDP 2，全部地址 3、仅本机 2、其他 1。选 TCP、全部地址并搜 `worker`，只剩 `[::]:443`，CSV 保留两个进程。改选仅本机后零匹配，改回不限范围恢复这一行。

## 本工作树复验

沿用 `HANDOFF.md` 的离线复验 shell，`HARBOR_SSH_DATA="$PWD/.local/data"`，Node.js 22.14.0、npm 10.9.2。只使用预置依赖和假数据。

| 命令或检查 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-port-filter.mjs` | 13/13 通过。2,048 条快照中有 512 条符合协议、范围与关键词，逐行核对了降序 CSV |
| `node --experimental-strip-types --test --test-concurrency=1 --test-reporter=spec scripts/test-ports.mjs scripts/test-port-risk.mjs scripts/test-port-sort.mjs scripts/test-port-filter.mjs` | 45/45 通过，含列表 5、范围及导出 14、排序 13、本次筛选 13。两次测试的失败、取消、跳过、待办均为 0。Node 提示类型剥离仍属实验功能 |
| `npm run build` 默认加载器 | TypeScript 检查通过。Vite 写入只读共享目录 `node_modules/.vite-temp` 遇到 `EROFS`，退出码 1 |
| 下方命令临时使用 Vite runner | 退出码 0。TypeScript 5.8.3 和 Vite 6.4.6 生产构建通过，转换 138 个模块，6 个产物共 1,029,465 字节。主脚本 518.06 kB，gzip 后 163.76 kB，有超过 500 kB 的体积提示 |
| 一次性 Node 内存组件检查 | esbuild 在内存编译 `Ports.tsx`，用 React DOM、模拟 DOM 节点和模拟快照接口调用实际回调。首次模拟节点缺少 `append`，补齐后 7/7 组通过。覆盖加载与失败、空快照、交集和清除、隐藏恢复、刷新期间及失败后导出、下载失败恢复、意外协议与 2,048 条快照。核对 5 份 CSV Blob 的文件名、BOM 和内容。仅初次加载及 6 次主动刷新触发模拟查询 |
| `git diff --check` 和新文件的 `git diff --no-index --check` | 四个文件无空白错误。两张记录表列数和构建产物总字节数已复核 |

构建脚本直接启动 Vite。以下命令只在该次构建的 Vite 进程追加 `--configLoader runner`，不改脚本、依赖或配置。

```bash
NODE_OPTIONS="--import=data:text/javascript,if(process.argv[1]?.endsWith('/vite/bin/vite.js')%26%26process.argv[2]==='build')process.argv.push('--configLoader','runner')" npm run build
```

## 合并注意事项与未验收边界

- **未生成提交。** 仅尝试一次暂存并提交四个文件。Git 元数据目录只读，`git add` 无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。四个文件留在当前工作树，均未暂存。
- 仅合入清单中的四个文件，排除预置的 `node_modules` 软链、`.local/` 和 `dist/`。未改 `portList.ts`、`portSort.ts`、`portRisk.ts`、样式表及后端。筛选只用面板内存，不增加 IPC、审计、持久化或 MCP 权限。根文档和全量回归由主线整合。
- 范围选择与搜索框共用 `service-filter snapshot-tools` 行，清除按钮复用标题栏和列表空态，没有新增工具栏行。当前工作树缺少 Chromium 和 Puppeteer，模拟 DOM 不计算像素布局。**750×520 实际溢出情况待验收**，建议核对四位数计数、排序箭头、刷新失败和陈旧提示同时出现时的列表高度与滚动。
- 未跑全量浏览器回归。原生桌面、真实主机与远端 `ss`、实际键盘和读屏操作、浏览器或 WebView 下载落盘、打包安装均未验收。
