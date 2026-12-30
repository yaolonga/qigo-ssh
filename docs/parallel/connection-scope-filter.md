# 侧栏连接范围筛选

第十七轮，分支 `parallel/connection-scope-filter`，基线 `b7cc97a`。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/connectionFilter.ts` | 从完整的已排序连接列表收集范围计数、分组和标签选项，按四项条件筛选，返回匹配行和是否需要显示清除按钮 |
| `src/App.tsx` | 侧栏在原有 `server-filters` 行增加「筛选连接范围」，四项共用更新和清除逻辑 |
| `scripts/test-connection-filter.mjs` | 新增 16 项假数据测试，复用现有地址格式、分组、排序、汇总和 CSV 函数 |
| `docs/parallel/connection-scope-filter.md` | 记录筛选规则、实测结果、合并注意事项与待验收项 |

## 筛选与清单

- 「全部」为默认范围。「收藏」看 `favorite`，「经跳板」看已配置的 `jumpProfileId`，「MCP 已授权」看已保存的 `mcp` 开关。跳板 ID 为空串、`null` 或缺失的连接视为直连，非空但失效的引用仍计入经跳板。顶栏 MCP 另有登录条件和路径校验，数量可能不同。
- 每个选项显示全库条数。一条连接可同时计入多个范围。分组和标签选项按全库排名中首次出现的顺序去重。关键词去掉首尾空白后，在名称和登录地址拼成的字符串中忽略大小写做连续匹配。分组和标签区分大小写，空组与自定义「未分组」分开。四个条件须命中同一条连接。
- 改变条件会展开分组。匹配行沿用收藏、最近使用时间和名称的全局排序，续组共用组内匹配数和折叠状态。零匹配或取消最后一条收藏后仍可点「清除筛选」，一次恢复全部条件并展开分组。
- 窄栏下分组、标签的默认显示缩短为「分组」「标签」，提示和无障碍名称保留「全部分组」「全部标签」。长选项沿用现有省略样式，可展开下拉框或悬停查看完整值和范围计数。
- 仅侧栏列表使用匹配行。汇总和十列 CSV 仍用原始 `servers`，折叠和零匹配时均可按加载顺序导出全库。空库禁用下载。快速连接仍接收完整的 `ranked`，检测全部仍接收 `servers`。没有新增 IPC、存储或授权逻辑。

## 本工作树验证

沿用 `HANDOFF.md` 的复验 shell，在工作树根目录设置 `HARBOR_SSH_DATA="$PWD/.local/data"`，使用已装依赖、Node.js 22.14.0、npm 10.9.2 和假数据。

| 命令 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-connection-filter.mjs` | **16/16 通过**，失败、取消、跳过和待办均为 0。Node 提示类型剥离仍属实验功能 |
| `npm run build` 默认加载器 | TypeScript 检查通过。Vite 尝试写入共享只读的 `node_modules/.vite-temp` 时遇到 `EROFS`，退出码 1 |
| `npm run build` 临时使用 `--configLoader runner` | 退出码 0。TypeScript 5.8.3 与 Vite 6.4.6 生产构建通过，转换 144 个模块，6 个产物共 1,040,511 字节。主 JS 529.10 kB，gzip 后 167.30 kB，保留超过 500 kB 的体积提示 |

构建脚本自行启动 Vite，复验时仅对本次 Vite 构建子进程追加加载器参数。构建脚本、依赖和软链均未修改。

```bash
loader="if(process.argv[1]?.endsWith('/vite/bin/vite.js')&&process.argv[2]==='build') process.argv.push('--configLoader','runner')"
NODE_OPTIONS="--import=data:text/javascript,$(node -p 'encodeURIComponent(process.argv[1])' "$loader")" npm run build
```

另用 Node 标准输入在内存中完成以下检查，未计入 16 项测试。

- **基线比对**　从 `git show b7cc97a:src/App.tsx` 提取原侧栏筛选代码，用 48 条假连接交叉检查 10 个关键词、7 个分组选项、5 个标签选项、2 种折叠状态和 4 个范围。2,800/2,800 组匹配行、选项顺序、范围计数、清除状态与分段结果符合预期。
- **组件交互**　用 esbuild 和 React 静态渲染模拟状态、接口调用和下载链接。首次直接打包时 esbuild 混淆了 WSL 同名模块，随后在内存检查中将无关的 WSL 组件设为外部依赖。20 次渲染通过，含未加载、续组折叠、切换范围、四项交集、零匹配、清除、取消最后一条收藏和空库。折叠、仅匹配一条、零匹配时的 3 份 CSV Blob 均有 BOM、十列和原序 4 条数据，3 个链接与对象 URL 均清理。模拟调用仅有 2 次读取列表和 1 次取消收藏。
- **窄窗静态核算**　PostCSS 读取现有样式，结合组件的内联尺寸检查默认状态和 1,024 条假连接下四个范围的零匹配状态，含 64 字节组名、32 字节标签。750×520 和 320×520 共 10/10 组通过。筛选行可用宽度分别为 189、219 px，扣除连通性按钮 28 px 和三处 3 px 间距，三个下拉框估算宽度分别为 45/45/62 和 54/54/74 px。沿用单行、30 px 高控件、`min-width:0` 和清单内部滚动。以上为静态估算。

## 合并注意事项与未验收边界

- **未生成提交。** 指定身份的提交命令链只尝试一次。`git add` 因 Git 元数据只读无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。合并时请收取上表的 1 个修改文件和 3 个未跟踪的新文件，排除原有的 `node_modules` 软链。
- 合并 `App.tsx` 时保留 `.sidebar > .server-filters` 的层级，`Reachability.tsx` 会在同一行追加连通性汇总按钮。保留 `ServerList` 的全库输入、已有 `resetFilters()` 调用点和 `serverSections` 的共享折叠逻辑。未修改共享样式、只读模块、根文档、终端、标签页、快捷键帮助或对话框。
- 本工作树没有 `.local/browser/` 环境，未跑浏览器回归。仍需在 Chromium 和原生 WebView 实测两个尺寸下的溢出、长选项截断、键盘焦点和按钮命中，并检查实际下载落盘。未启动原生桌面，未连接真实主机。
