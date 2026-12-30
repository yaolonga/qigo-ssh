# 快速连接列表排序

第十四轮分支 `parallel/quick-connect-sort`，基线 `27bfbb7`。排序在本次打开的快速连接面板内生效。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/QuickConnect.tsx` | 在现有搜索和分组筛选行复用 `range`，加入默认、名称、分组三个按钮。列表、键盘选择和点击使用同一组排序结果 |
| `src/quickConnectSort.ts` | 实现方向切换、数字段自然排序、稳定并列和空分组置尾 |
| `scripts/test-quick-connect-sort.mjs` | 新增 10 项假数据测试，含 2,048 条交错记录、冻结输入、空库、零匹配、分组与搜索交集 |
| `docs/parallel/quick-connect-sort.md` | 记录规则、验证结果和合并边界 |

## 排序与原有行为

- **默认**沿用 `App.tsx` 传入的 `ranked` 在筛选后的顺序。收藏优先，已收藏和未收藏的连接各自按最近使用时间从新到旧排列，时间相同时按忽略大小写的名称升序。点「默认」只恢复顺序，保留关键词和分组。
- **名称、分组**分别比较 `Profile.name` 和原始 `Profile.group`，沿用其他连接列表的 `Intl.Collator('zh-CN',{numeric:true})`。首次或换键升序，再点同键反转。只排序匹配数组的副本，比较等价的行在两个方向均保留原匹配顺序，包括「节点02」和「节点2」。地址、ID 和另一键不参与并列比较。
- **空分组**仅按分组排序时双向置尾，空串、缺失、`null` 和纯空白在尾部保序。用户自定义的「未分组」按实际名称排列。纯空白仅在排序时作防御性处理，未改分组值、标签、显示和筛选规则。
- **搜索与统计**仍由只读的 `quickConnectSummary.ts` 处理。先精确筛组，再由 `quickMatches` 匹配名称、用户名、主机、含端口的登录地址、分组显示名和标签。连接总数、收藏、已打开、分组、最近使用过及下拉选项顺序始终取全量列表。已打开按 `openIds` 计，最近使用过按有限的 `lastUsedAt` 计，含 0。
- **操作**箭头和无障碍名称标当前方向，悬停提示下次操作。换序选中首项，沿用滚动到选中项的逻辑并聚焦搜索框。搜索、切组、清除分组保留排序。空库或零匹配禁用排序，关闭重开恢复默认。复用原连接或切换标签回调，未新增查询、存储、导出或 IPC。

## 本工作树验证

沿用 `HANDOFF.md` 复验 shell，`HARBOR_SSH_DATA="$PWD/.local/data"`。离线使用已有依赖和假数据，Node.js 22.14.0，npm 10.9.2。

| 命令 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-quick-connect-sort.mjs` | 新增测试 10/10 通过 |
| `node --experimental-strip-types --test --test-concurrency=1 --test-reporter=spec scripts/test-quick-connect-sort.mjs scripts/test-quick-connect.mjs scripts/test-quick-connect-summary.mjs` | 排序 10 项、原有快速连接 5 项、汇总和筛选 11 项，合计 26/26 通过，包含上行的 10 项 |
| `node --experimental-strip-types --test --test-name-pattern='^quick connect' --test-reporter=spec scripts/test-shortcuts.mjs` | 仅快速连接快捷键 1/1 通过。上述 Node 测试失败、取消、跳过和待办均为 0，有类型剥离实验性提示 |
| `npm run build` | TypeScript 检查通过，Vite 默认加载器写入只读的 `node_modules/.vite-temp` 报 `EROFS`，退出码 1 |
| 下方临时切换加载器的 `npm run build` | 退出码 0，TypeScript 5.8.3 和 Vite 6.4.6 生产构建通过。转换 134 个模块，`dist/` 生成 6 个文件，共 1,022,681 字节。主 JS 分块 511.27 kB，超过 500 kB 提示阈值，gzip 后 161.38 kB |

仅对本次构建的 Vite 子进程追加参数，保留项目构建脚本与依赖软链。

```bash
NODE_OPTIONS="--import=data:text/javascript,if(process.argv[1]&&process.argv[1].endsWith('/vite/bin/vite.js'))process.argv.push('--configLoader','runner')" npm run build
```

另做以下一次性内存检查，未计入 Node 测试数。

- **组件交互**用 esbuild 和 React 静态渲染，模拟状态、焦点和滚动，调用组件事件处理函数。8/8 组、54 次渲染通过，覆盖排序切换和提示、分组与关键词、零匹配恢复、键盘循环、输入法与重复回车保护、并列行点击、数据更新、取消与重开。已核对高亮行、回车和点击传递的原对象以及「切换标签」提示。
- **750×520 静态核算**用 PostCSS 读取现有样式并取组件实际文字和行内样式。5 种排序 × 有无分组限制 × 有无匹配，再加空库，21/21 种可放入原行。工具栏可用宽度 576 px，三个控件的基准宽度连间距共 532 px，分配后约为 302、118、140 px。按每字及箭头 1 em、空格 0.4 em 估算按钮文字。排序组约高 32.6 px，原搜索框约高 45.7 px，预计不增加行高，列表可用高度约 217 px。

## 合并注意事项与未验收边界

- **未生成提交。** 仅对上述四个文件尝试一次暂存并提交。Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。HEAD 仍为 `27bfbb7`，一个修改文件和三个新文件留在工作区，均未暂存。
- 合并只取清单内四个路径，排除已有的 `node_modules` 软链、`.local/` 和构建产物。保留 `quickConnectSummary.ts`、`connectionList.ts`、共享样式及侧栏逻辑。主线整合时请将 README 中快速连接的收藏优先和保留原序注明为默认行为，补充两键排序与清除筛选的行为，统一更新 HANDOFF。
- 本工作树缺少可用浏览器及自动化依赖，未安装系统包，未跑浏览器回归。静态核算未测量实际布局。待在浏览器和原生 WebView 复核 750×520 下的控件尺寸、长组名、滚动、键盘焦点与读屏提示。原生桌面和真实主机均未验收。
