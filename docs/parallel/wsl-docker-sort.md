# 第十五轮 · 本机 WSL 与 Docker 容器排序

分支 `parallel/wsl-docker-sort`，基线 `8ad9570`。入口为底部状态栏的「本机 WSL 与 Docker」。沿用[容器筛选与发行版选择](wsl-docker-filter.md)。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/WslDocker.tsx` | 在容器搜索、状态筛选与刷新所在行复用 `range` 排序按钮组。状态计数放在各自标签下方，切换排序让列表回顶 |
| `src/wslDockerSort.ts` | 三键方向切换和稳定排序纯函数，默认沿用筛选结果，显式排序使用数组副本 |
| `scripts/test-wsl-docker-sort.mjs` | 16 项假数据测试，含两种方向、并列、空值、数字段、空数组、单行、组合筛选和 2,048 行 |
| `docs/parallel/wsl-docker-sort.md` | 本路规则、验证结果、合并与验收说明 |

## 列表与操作目标

- **默认**沿用 `filterWslContainers` 返回的顺序。运行中优先，其余状态合为一组，组内按名称自然升序，同名按完整 ID 升序。点「默认」保留状态筛选和关键词。
- **名称、镜像、状态**首次选择或换键从升序开始，再点同键反转。箭头和无障碍名称标明当前方向，悬停提示下次操作。空快照或零匹配时禁用四个按钮，保留当前排序。
- **名称和镜像**分别比较 `name` 和完整的 `image`。沿用 WSL 名称比较的英语自然顺序，忽略大小写和重音，数字段按数值比较，如 `app:1.9` 在 `app:1.10` 前。并列行在两个方向均保留原匹配顺序。三键的空串、纯空白、缺失和 `null` 均稳定置尾。
- **状态**按 Docker 的 `state` 排列，沿用远端容器面板的七种状态顺序。升序为 `running → restarting → paused → created → exited → removing → dead`，降序反转。非空未知状态在这七种之后按原文自然排序，空值仍在最后。健康和 `status` 说明不参与排序。
- **计数与筛选**仍按完整快照统计全部、运行中、已停止和其他。仅对状态与关键词的交集排序。标题显示匹配数 / 总数。刷新容器、读取失败后重试、从日志返回均保留条件和排序。切换或刷新发行版、关闭重开会重建右栏并恢复默认。
- **日志**沿用所点行的原对象、完整 64 位 ID 和当前发行版名。发行版搜索隐藏当前项仍保留右栏目标。排序只改前端显示顺序，无新增查询、存储、审计或 MCP 权限。

## 本工作树验证

在工作树根目录沿用 `HANDOFF.md` 复验 shell，`HARBOR_SSH_DATA="$PWD/.local/data"`。离线使用已有依赖，Node.js 22.14.0，npm 10.9.2。

| 命令 | 实际结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-wsl-docker-sort.mjs` | 新增 16/16 通过 |
| `node --experimental-strip-types --test --test-concurrency=1 --test-reporter=spec scripts/test-wsl-docker.mjs scripts/test-wsl-docker-filter.mjs scripts/test-wsl-docker-sort.mjs` | 共 36/36 通过，含原有 11 项、筛选 9 项和上述排序 16 项。失败、取消、跳过和待办均为 0。Node 提示类型剥离为实验性功能 |
| `npm run build` | TypeScript 检查通过，Vite 默认加载器向共享只读目录 `node_modules/.vite-temp` 写入时报 `EROFS`，退出码 1 |
| 下方临时切换加载器的 `npm run build` | 退出码 0。TypeScript 5.8.3 检查与 Vite 6.4.6 生产构建通过。转换 138 个模块，生成 6 个文件，共 1,029,470 字节。主 JS 分块 518.06 kB，gzip 后 163.26 kB，触发 500 kB 提示 |

临时参数只传给 Vite 构建子进程，保留构建脚本和共享依赖。

```bash
loader="if(process.argv[1]?.endsWith('/vite/bin/vite.js')&&process.argv[2]==='build') process.argv.push('--configLoader','runner')"
NODE_OPTIONS="--import=data:text/javascript,$(node -p 'encodeURIComponent(process.argv[1])' "$loader")" npm run build
```

以下专项检查通过 Node 标准输入在内存中运行，未计入 36 项测试。

- **组件交互**用 esbuild 打包实际组件，React DOM 挂载到模拟 DOM，配合假后端调用事件处理函数。核对三键升降序、恢复默认、回顶、行节点保留、提示、筛选交集、零匹配、隐藏选中发行版、日志读取与刷新、返回、容器刷新与失败重试、空快照、停止的发行版、切换与重开。共 13 次模拟调用，发行版 3 次、容器 8 次、日志 2 次，排序与筛选额外调用 0 次。
- **同名容器**另测两行名称、镜像、状态相同且 ID 仅最后一位不同的容器。七种排序下行节点均保留，分别点日志时传入各自的完整 ID。切换发行版后旧日志回复未显示。
- **750×520 静态核算**按 PostCSS 读取的现有样式和实际组件渲染的文字、行内样式计算。中文和箭头按 1 em、空格按 0.5 em、数字按 0.75 em 估算。4 行、2,048 行全部归其他、2,048 行混合状态分别覆盖 7 种顺序和空关键词、有匹配、零匹配，另加空快照，共 64/64 组可放入一行。容器栏可用宽度约 454.75 px，控件基准宽度含间距最多 452 px，预计工具栏仍高 36 px，列表可用高度约 248.65 px。此处为静态估算，未测量浏览器像素。

## 合并注意事项与未验收边界

- **未生成提交。** 对四个文件执行了一次暂存与指定身份提交的组合命令。Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128，后续 `git commit` 未执行，未重试。HEAD 仍为 `8ad9570`，一项修改和三个新文件均留在工作区，未暂存。`git diff --check`、四文件空白检查、文档链接、表格列数和构建命令语法检查通过。
- 只收取清单中的四个文件，排除预置的 `node_modules` 软链、`.local/` 和 `dist/`。未改 `src/wslDocker.ts`、`src/wslDockerFilter.ts`、共享样式、后端或根文档。保留 `App.tsx` 的 `./WslDocker.jsx` 导入。单独用 esbuild 检查时须让 `.ts` 先于 `.tsx` 解析，避免混淆组件与同名工具模块。
- 主线整合时请同步 README 的「列表排序与导出」「Windows 本机 WSL 与 Docker」及 HANDOFF。演示中点「镜像」升序可依次看到 `local-build`、`local-cache`、`local-api`，点「默认」恢复运行中优先。WSL 面板仍无导出入口。
- 工作树缺少可用浏览器和自动化依赖。未跑全量浏览器回归，750×520 下实际字体、缩放、焦点、点击与滚动仍待实测。未安装系统包，未连接真实主机。原生桌面、Windows 真机、真实 WSL、Docker、日志和独立终端均未验收。
