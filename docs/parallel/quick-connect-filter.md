# 快速连接范围筛选

第十七轮分支 `parallel/quick-connect-filter`，基线 `b7cc97a`。筛选只在本次打开的快速连接面板内生效。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/QuickConnect.tsx` | 在工具栏加入范围下拉框，搜索框独占首行。零匹配时可分别清除范围和分组 |
| `src/quickConnectFilter.ts` | 从全量汇总生成范围选项，复用原有精确分组和多词搜索，再取范围交集 |
| `scripts/test-quick-connect-filter.mjs` | 新增 11 项假数据测试，覆盖范围重叠、计数、交集、时间边界、空库、零匹配、排序和 2,048 条交错记录 |
| `docs/parallel/quick-connect-filter.md` | 记录行为、验证结果和合并边界 |

## 筛选与操作

| 范围 | 命中条件 | 全量计数 |
| --- | --- | --- |
| 全部连接（默认） | 所有已保存连接 | `summary.total` |
| 收藏 | `favorite` 为真 | `summary.favorites` |
| 已打开 | 连接 ID 在 `openIds` 中 | `summary.opened` |
| 最近使用过 | `Number.isFinite(lastUsedAt)` | `summary.used` |

- `App.tsx` 传入完整默认排名 `ranked` 和连接中、已连接的标签 ID 集合。已断开标签、未保存的 ID 不计入已打开，同一连接打开多个标签只计一次。最近使用过不限天数，含 0、负数和未来时间，排除缺失、`null`、字符串、`NaN` 和正负无穷。三个子范围可以重叠。
- 顶部五项汇总、范围计数和分组选项都取完整列表。组序沿用默认排名中首次出现的顺序。标题的匹配数和结果取范围、分组与关键词的交集。分组仍区分大小写，空组和自定义「未分组」独立。
- 交集经 `sortQuickConnect` 排序后得到 `rows`。高亮、上下循环、回车、点击和页脚操作提示均以可见行确定目标。切换范围、切组和换序后聚焦搜索框并选中首项。标签关闭导致选中项消失时回到首个可见项。
- 零匹配时禁用排序，回车无操作。「清除范围筛选」保留分组、关键词和排序，「清除分组筛选」保留范围、关键词和排序。关闭重开恢复全部连接、全部分组、空关键词和默认排序。

## 本工作树验证

沿用 `HANDOFF.md` 复验 shell，`HARBOR_SSH_DATA="$PWD/.local/data"`，离线使用已有依赖和假数据。Node.js 22.14.0、npm 10.9.2、TypeScript 5.8.3、Vite 6.4.6。

| 命令 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test --test-reporter=spec scripts/test-quick-connect-filter.mjs` | 新增测试 11/11 通过 |
| `node --experimental-strip-types --test --test-concurrency=1 --test-reporter=spec scripts/test-quick-connect-filter.mjs scripts/test-quick-connect.mjs scripts/test-quick-connect-summary.mjs scripts/test-quick-connect-sort.mjs` | 范围 11 项、原有快速连接 5 项、汇总 11 项、排序 10 项，共 37/37 通过，含上行的 11 项 |
| `node --experimental-strip-types --test --test-name-pattern='^quick connect' --test-reporter=spec scripts/test-shortcuts.mjs` | 仅快速连接快捷键 1/1 通过。上述 Node 测试失败、取消、跳过、待办均为 0，有类型剥离实验性提示 |
| `npm run build` | TypeScript 检查通过，Vite 默认加载器写入只读的 `node_modules/.vite-temp` 报 `EROFS`，退出码 1 |
| 下方临时切换加载器的 `npm run build` | 退出码 0。TypeScript 检查和生产构建通过，转换 144 个模块。`dist/` 共 6 个文件、1,040,520 字节。主 JS 529.11 kB，gzip 后 167.20 kB，保留超过 500 kB 的体积提示 |

仅给本次构建的 Vite 子进程追加参数，构建脚本、依赖和配置保持原样。

```bash
NODE_OPTIONS="--import=data:text/javascript,if(process.argv[1]&&process.argv[1].endsWith('/vite/bin/vite.js'))process.argv.push('--configLoader','runner')" npm run build
```

另做两项一次性内存检查，均未计入 Node 测试数。

- **组件交互**　用 esbuild 加载组件，React 静态渲染，模拟状态、焦点和滚动，调用事件处理函数。8/8 组、60 次渲染通过。覆盖全量选项、范围切换、排序后循环选择、回车和点击原对象、两个清除按钮、打开集合动态收缩和恢复、输入法组字、重复回车、空库和重开。每次核对匹配数、选中行、`aria-activedescendant`、排序禁用与页脚提示。
- **750×520 静态核算**　用 PostCSS 读取现有规则，结合组件文字和行内样式估算。4 个范围 × 2 种分组条件 × 5 种排序 × 有无匹配，再加 4 个空库场景，共 84/84 种符合尺寸约束。含 64 字节组名和按 2,048 估算的计数，按非空格字符 1 em、空格 0.4 em 估宽。工具栏可用 576 px，第二行分组、范围、排序分别分得 183、237、140 px，间距合计 16 px。面板限高 416 px，有结果时列表约余 171 px，可内部滚动。零匹配含两个清除按钮时面板估高约 358 px。

## 合并注意事项与未验收边界

- **未生成提交。** 仅对清单中的四个路径尝试一次暂存并提交。`git add` 因 Git 元数据只读而无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。四个文件的改动保留在工作区。
- 仅合并清单中的四个路径，排除原有 `node_modules` 软链、`.local/` 和 `dist/`。未改共享样式、汇总、排序、搜索、侧栏或后端，未增加 IPC、存储或导出。根目录 README 和 HANDOFF 由主线整合会话更新。
- 本工作树没有可用的 Chromium 和浏览器自动化依赖，未安装系统包，未跑浏览器回归。静态核算未测量实际布局。浏览器和原生 WebView 仍需核对 750×520 下长组名截断、范围计数、滚动、键盘焦点和读屏提示。原生桌面和真实主机均未验收。
