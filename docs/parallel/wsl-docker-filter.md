# 第十三轮 · 本机 WSL 与 Docker 面板筛选

分支 `parallel/wsl-docker-filter`，基线 `00ae37c`。从底部状态栏打开 **本机 WSL 与 Docker**。平台、数据和日志约定见[第十二轮记录](wsl-docker.md)。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/wslDockerFilter.ts` | 发行版按名称筛选，容器按机器状态分组计数，再与关键词匹配取交集 |
| `src/WslDocker.tsx` | 顶部工具栏加入发行版搜索，容器工具栏加入四个状态按钮。显示匹配数与总数，区分空快照与零匹配 |
| `scripts/test-wsl-docker-filter.mjs` | 9 项 Node 测试，覆盖状态、搜索、交集、计数、顺序、输入不可变及两类空态 |
| `docs/parallel/wsl-docker-filter.md` | 本路操作说明、实测结果和合并注意事项 |

## 筛选与操作范围

- 发行版只按名称搜索，保持列举顺序。输入和清除关键词仅改变左侧列表。即使当前发行版被隐藏，右栏标题仍标明操作目标，容器、日志和终端仍属于该发行版。点击另一发行版才切换目标。刷新发行版沿用原来的选择与回退规则。
- WSL 容器没有 `group`。按 `state` 精确归类，`running` 为运行中，`exited` 为已停止，`created`、`paused`、`restarting`、`removing`、`dead` 和未知状态为其他。健康检查和 `status` 说明不参与归类。行内仍显示原来的详细状态，例如「已退出」。
- 两处搜索均忽略大小写和首尾空白。容器名称、镜像逐字段匹配连续子串。为保留浏览器演示，复用 `matchingContainers` 对完整 ID 片段、端口、状态、中文状态名和说明的支持，搜索 `8080` 仍能找到 `local-api`。运行中优先，再按名称自然顺序与完整 ID 排列。
- 状态按钮使用完整容器快照计数。标题显示「匹配数 / 总数」。演示的 Ubuntu-24.04 有 3 个容器，三组各 1 个。搜索 `/build:4` 并选「运行中」显示「没有匹配的容器」，切到「已停止」可看 `local-build` 的两路日志。「开发环境」显示「此发行版暂无容器」。没有发行版与发行版搜索零匹配分别提示安装和「没有匹配的发行版」。
- 「全部」只取消状态限制，搜索框清除按钮只清除对应关键词。刷新容器、查看日志并返回保留容器条件。切换发行版或刷新发行版时按原生命周期重建右栏。筛选只在组件内存中处理，无新增 IPC、审计或持久化。

## 验证记录

2026-12-30，在本工作树套用根目录 HANDOFF 的复验 shell，`HARBOR_SSH_DATA="$PWD/.local/data"`，Node.js 22.14.0，npm 10.9.2。仅使用假数据和本机回环预览。

| 命令或专项检查 | 实际结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-wsl-docker-filter.mjs` | 新增 9/9 通过 |
| `node --experimental-strip-types --test scripts/test-wsl-docker-filter.mjs scripts/test-wsl-docker.mjs` | 新增 9 项与原有 11 项共 20/20 通过，失败、取消、跳过和待办均为 0 |
| `npm run build` | 默认调用的 TypeScript 检查通过，Vite 写共享只读 `node_modules/.vite-temp` 时出现 EROFS，退出码 1。仅为 Vite 构建子进程追加 `--configLoader runner` 后原脚本退出码 0。最终 Vite 6.4.6 转换 131 个模块，生成 6 个产物。压缩后的主 JS 包 505.12 kB，触发 500 kB 提示，gzip 后 159.31 kB |
| Chromium 143.0.7499.0 演示专项 | 4 个发行版、状态和关键词交集、清除条件、两种容器空态、刷新容器、空日志、两路日志与返回、守护进程未启动、缺 CLI、模拟终端和 Esc 关闭均通过 |
| Chromium 模拟 Tauri | 覆盖平台不支持、无发行版、256 个发行版、2,048 个容器、长字段、列表回顶、筛选隐藏选中项与日志目标。核对 7 次 WSL 调用，列举发行版 3 次、容器 1 次、日志 2 次、终端 1 次。日志参数保留原发行版名和完整 64 位 ID。筛选额外调用 0 次 |
| 750×520 | 演示数据在 dark、light、ink、jade 四套主题下，另用大快照在 dark、light 下复核。对话框可用区均为 703×436，两个工具栏分别高 30 和 36 像素，均为单行，容器列表保持 455×248。页面、顶栏、底栏、对话框和工具栏无溢出，筛选控件中心可命中 |
| 320×520 补查 | 大快照初测发现容器工具栏横向溢出 19 像素，顶部工具栏被压缩。改为窄窗换行后，演示和大快照的工具栏均无溢出，内容区保留纵向滚动，容器筛选控件可命中 |

在同一复验 shell 下，可用下面的临时加载参数重跑生产构建，不改项目脚本、依赖清单或共享软链。

```bash
loader="if(process.argv[1]?.endsWith('/vite/bin/vite.js')&&process.argv[2]==='build') process.argv.push('--configLoader','runner')"
NODE_OPTIONS="--import=data:text/javascript,$(node -p 'encodeURIComponent(process.argv[1])' "$loader")" npm run build
```

浏览器专项通过标准输入复用 `scripts/preview-browser.mjs` 的回环预览，临时使用 runner 和工作树 `.local/tmp` 下的 `puppeteer-core@24.43.1`、`@sparticuz/chromium@143.0.4`。仅临时浏览器依赖通过 npm 联网获取，禁用安装脚本，未安装系统包。未跑全量浏览器回归。

## 合并注意事项与未验收项

- 仅合并上列四个文件。保留 `src/wslDocker.ts` 的选择、搜索、排序与日志处理，复用 `src/containerList.ts` 的筛选标签和类型。未改远端容器面板、样式表、根 README 或 HANDOFF。排除 `node_modules` 软链、`.local/` 与 `dist/`。
- Windows 真机、原生桌面 WebView、真实 WSL 和 Docker、独立终端、真实主机及打包均未验收。平台不支持提示与调用参数仅在浏览器模拟验证。
- 已清理临时浏览器依赖和下载缓存。仅对上列四个文件执行了一次暂存与指定身份提交的组合命令。Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128，后续 `commit` 未执行，未重试。改动留在工作区，整合时请一并收取三个新文件。
