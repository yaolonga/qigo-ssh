# 监听端口列表排序

第十一轮并行开发，分支 `parallel/port-sort`，基线 `7830e6b`。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/Ports.tsx` | 在匹配数所在的 `port-summary` 行复用 `range` 按钮组，列表和 CSV 共用排序后的匹配行 |
| `src/portSort.ts` | 用纯函数切换方向、计算主键并稳定排序，绑定范围直接复用 `addressScope` |
| `scripts/test-port-sort.mjs` | 13 项假数据测试，覆盖三键双向、默认与恢复、同值回退、空态、筛选、汇总、CSV 和 2,048 条记录 |
| `docs/parallel/port-sort.md` | 记录本路行为、验证结果、合并事项和验收边界 |

## 操作和排序规则

「默认」直接使用 `portList` 返回的匹配行，TCP 在前，UDP 在后，组内按端口数字和原始地址文本升序，同一端点按可见进程的 PID、名称依次排序。点「默认」只恢复排序，保留搜索词和协议筛选。

| 按钮 | 首次点击或换键 | 再次点击 |
| --- | --- | --- |
| 端口 | 按端口号数值升序，跨协议比较 | 数值降序 |
| 协议 | TCP → UDP | UDP → TCP |
| 范围 | 全部地址 → 仅本机 → 其他 | 仅本机 → 全部地址 → 其他 |

- 只反转主键。同值始终按协议、端口数字、原始地址文本升序回退。三项都相同时保留输入顺序，因此原有进程顺序不变。同一端点的套接字不合并。
- `portRisk.ts` 的 `addressScope` 返回 `wildcard`、`loopback` 或 `other`。指定的非回环地址和无法识别的地址都属于「其他」，两种方向均排最后。分类保留既有的 IPv6、接口后缀和映射回环规则。绑定范围不能说明外部是否可达。
- 排序保存在当前会话的面板内。选中态用 `aria-pressed` 标识，箭头和无障碍名称给出当前方向，悬停说明下一次操作。切换排序让列表回到顶部。首次没有成功快照时不显示排序组，空快照或零匹配时禁用排序和 CSV，保留当前选择。刷新中或失败时仍可对上次成功结果排序、导出。
- 搜索框保持原宽度。排序组替换原来的静态顺序说明，缩小该行上下间距，未增加工具栏行。下载失败时同一行显示「导出失败」和简写的匹配数/总数。

## 筛选、汇总与 CSV

`ListeningPort` 使用 `protocol`、数字 `port`、原始 `address` 和 `processes` 中的名称及 PID。仍由 `portList` 对端口数字、地址或任一进程名做忽略大小写、去首尾空白的子串搜索，并与协议筛选取交集。PID 和常见用途不参与搜索。协议数和 `portExposure` 的分协议绑定范围计数都来自完整快照。

原面板把同一份 `matches` 交给列表和 `portsCsv`，后者按输入顺序逐行写出。现在两者同取 `sortPorts(filtered,sort)` 的全部结果，CSV 继续跟随显示顺序。保留 `protocol,port,address,scope,service_hint,processes` 六列，原地址不改写，一条套接字的多个进程仍在同一格。文件名、UTF-8 BOM、CRLF、转义和公式防护未改。

## 本工作树实测

沿用 `HANDOFF.md` 的离线复验 shell，设置 `HARBOR_SSH_DATA="$PWD/.local/data-port-sort"`。Node.js 22.14.0、npm 10.9.2，使用预置依赖和假数据。

| 命令或检查 | 结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-port-sort.mjs` | 13/13 通过。含同端口多协议、稳定保留重复端点、未知地址和六种排序下的 2,048 条正逆输入 |
| `node --experimental-strip-types --test --test-concurrency=1 --test-reporter=spec scripts/test-ports.mjs scripts/test-port-risk.mjs scripts/test-port-sort.mjs` | 32/32 通过，列表 5 项、绑定范围与导出 14 项、排序 13 项。两次 Node 测试的失败、取消、跳过、待办均为 0 |
| `npm run build` 默认加载器 | TypeScript 检查通过。Vite 向只读的 `node_modules/.vite-temp` 写入临时配置时报 `EROFS`，退出码 1 |
| 下方临时环境下的 `npm run build` | 退出码 0。TypeScript 5.8.3 检查和 Vite 6.4.6 生产构建通过，转换 122 个模块，最终生成 6 个文件，共 982,123 字节 |
| 一次性 Node 内存组件检查 | 最终 5/5 组通过。用 esbuild 在内存中编译面板，模拟快照、React 钩子与下载链接，静态渲染并调用实际回调。覆盖初次加载与失败、空快照、六种排序和辅助标签、筛选及零匹配、隐藏再显示、刷新中与失败后导出、下载失败和恢复默认。核对 8 份 CSV Blob 的 BOM 与行序，额外刷新 0 次 |
| `git diff --check` 及新文件的 `git diff --no-index --check` | 四个文件均无空白错误 |

`scripts/build.mjs` 直接启动 Vite，没有转发命令行参数。以下临时环境仅给 Vite 构建进程追加 `--configLoader runner`，保留原构建脚本和类型检查。

```bash
NODE_OPTIONS="--import=data:text/javascript,if(process.argv[1]?.endsWith('/vite/bin/vite.js')%26%26process.argv[2]==='build')process.argv.push('--configLoader','runner')" npm run build
```

## 合并注意事项与未验收边界

- **未生成提交。** 仅尝试了一次暂存和提交。`git add` 因 Git 元数据目录只读，无法创建 `index.lock`，退出码 128。未进入 `git commit`，未重试。四个文件保留在工作区，尚未暂存。
- 仅合入清单中的四个文件，排除预置的 `node_modules` 软链。未改 `portList.ts`、`portRisk.ts`、`style.css` 或后端，未新增 IPC。README、HANDOFF 和全量验证由主线统一处理。
- 已用 Web Production 演示中的六个假端点核对列表和 CSV。默认端口顺序为 `22, 443, 443, 8080, 53, 546`，端口降序为 `8080, 546, 443, 443, 53, 22`，范围降序为 `8080, 53, 22, 443, 443, 546`。两条 443 都是 `0.0.0.0` 在 `[::]` 前。完整计数为 TCP 4、UDP 2。
- 本工作树缺少预置 Chromium 和 Puppeteer，未跑浏览器回归。合并后请在 750×520 下复核工具栏和列表高度，特别是刷新失败保留旧快照、四位数计数与下载失败提示。实际键盘焦点、读屏、深浅主题和浏览器或 WebView 下载落盘未验收。原生桌面、真实 SSH 主机、远端 `ss` 输出和打包安装均未验收。
