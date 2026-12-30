# 第十九轮 · Docker 容器健康状态筛选与汇总

分支 `parallel/container-health`，基线 `54df241`。本路只涉及 `src/Containers.tsx`、`src/containerHealth.ts`、`scripts/test-container-health.mjs` 和本记录。沿用现有容器快照、排序和七列 CSV。未修改共享样式、根文档或后端。

## 操作和数据口径

健康下拉框与搜索框同行，默认「健康不限」。下拉框中每项的数字取最近一次成功的完整快照。每个容器只进入一个健康档位。选「健康不限」保留关键词和顶部状态分组。

| 档位 | Docker `status` 示例 | 判定 |
| --- | --- | --- |
| 健康 | `Up 2 days (healthy)` | 末尾完整标记为 `healthy` |
| 不健康 | `Up (unhealthy)` | 完整匹配，避免把 `unhealthy` 计入健康 |
| 启动中 | `Up 4 seconds (health: starting)` | 指健康检查启动中，也识别 `Up (starting)` |
| 无健康检查 | `Up 5 hours`、`Up 1 day (Paused)`、`Exited (0) 4 hours ago`、`Restarting (1) 8 seconds ago`、`Created`、`Dead`、`Removal In Progress` | 已知状态未显示健康标记。仅凭这段文本无法确定容器是否配置了健康检查 |
| 未知 | 空白、`Up (health: pending)`、`Up (healthy`、`Up (healthy) (unhealthy)` | 未识别的状态、异常或矛盾的健康说明 |

解析时忽略大小写及多余空白，允许括号内带 `health:` 前缀。列表和 CSV 保留原始状态说明。

- **完整汇总**　`containerList` 仍按 `group` 统计全部、运行中、已停止、其他，`containerSummary` 计算各组占比。健康异常的运行中容器仍计入运行中。`containerHealthCounts` 单独按整份快照的 `status` 计数。零匹配不改变任一汇总。
- **匹配与导出**　原有名称、镜像和短 ID 搜索与分组筛选先由 `containerList` 处理。`filterContainerHealth` 保留其中符合健康档位的行及原顺序，再由 `sortContainers` 排序。状态排序仍取 `state`。列表与标题栏 **CSV** 共用同一份 `matches`，按显示顺序导出短 ID、名称、镜像、状态、状态说明、创建时间和端口摘要。
- **清除与刷新**　空快照提示「暂无容器」，零匹配提示「没有匹配的容器」，两者均禁用排序和 CSV。有条件时，空态的「清除筛选」恢复全部分组和健康不限，清空关键词并聚焦搜索框，保留排序。改变条件回到列表顶部。按在线会话保留条件，刷新期间或失败后仍可筛选和导出上次成功的结果。筛选不增加查询、审计、持久化或 MCP 权限。

## 工作树复验

使用已有依赖，Node.js 22.14.0、npm 10.9.2、TypeScript 5.8.3、Vite 6.4.6。离线运行，限制构建并发，只使用假数据。

| 命令 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test --test-concurrency=1 --test-reporter=spec scripts/test-container-health.mjs` | 新增 **14/14 通过**，含五档解析、异常标记、交集、计数、排序、空态与清除、刷新、七列 CSV 和公式防护。2,048 行样例中 1,024 行匹配，导出逐行对照 ID |
| `node --experimental-strip-types --test --test-concurrency=1 --test-reporter=spec scripts/test-containers.mjs scripts/test-container-export.mjs scripts/test-container-sort.mjs` | 原有列表 5 项、导出 11 项、排序 11 项，**27/27 通过**。两组共 **41/41 通过**，失败、取消、跳过、待办均为 0。Node 提示类型剥离仍为实验功能 |
| `npm run build` 默认加载器 | TypeScript 检查通过。Vite 写入只读共享目录 `node_modules/.vite-temp` 时遇到 `EROFS`，退出码 1 |
| 下方命令临时使用 Vite runner | 最终复验退出码 0。类型检查与生产构建通过，转换 150 个模块。6 个产物共 1,048,748 字节，主脚本 537.34 kB，gzip 后 170.00 kB，仍有超过 500 kB 的提示 |

以下命令只给本次构建的 Vite 子进程追加 `--configLoader runner`，保持项目脚本、配置和依赖链接不变。

```bash
NODE_OPTIONS="--import=data:text/javascript,if(process.argv[1]&&process.argv[1].endsWith('/vite/bin/vite.js'))process.argv.push('--configLoader','runner')" npm run build
```

### 补充检查与验收边界

- **面板交互**　用 esbuild 在内存编译组件，结合 React 静态渲染、模拟钩子、会话请求和下载链接调用实际回调。首次检查下载错误恢复时，模拟器在 effect 更新后少渲染一次，补齐后复验 **6/6 组通过**。覆盖首次失败重试、五档切换、清除与焦点、两种排序方向、两会话隔离、刷新与下载失败叠加、空快照和 2,048 行导出。6 次模拟请求均只带会话 ID，筛选未发起查询。核对了 12 份 CSV Blob 的文件名、BOM、七列表头和行序。
- **预置假数据**　另用 `src/preview.ts` 的两份容器数组复验。Web Production 共 5 行，健康 1、无健康检查 4，其余为 0。选「无健康检查」并搜 `fleet:`，按镜像降序后列表和 CSV 均为 `tide-worker`、`beacon-export`。改选「运行中」后零匹配，清除恢复 5 行并保持镜像降序。Database 01 共 2 行，均归无健康检查。
- **750×520 静态估算**　复用 `service-filter snapshot-tools`，下拉框最多占筛选行的 55%，CSV 移到标题栏。下载失败提示与匹配数共用一块区域，清除按钮放在列表空态。按现有样式和组件行内尺寸，右栏内宽 243 像素，筛选行可用 231 像素。按面板高 340 或 345 像素、刷新提示 0/2/3 行、时间栏 1/2 行和下载成功或失败估算，24 组中列表可用高度最小约 91.3 像素，原下限 90 像素。
- **未验收**　当前工作树没有 Chromium 与 Puppeteer，未跑浏览器回归。上述估算没有实测像素，仍需核对 750×520 的实际字体、下拉宽度、滚动和键盘操作。原生 Tauri 桌面、真实 SSH 主机和 Docker、下载落盘均未验收，未连接数据库。

## 交付状态

仅对开头列出的四个文件尝试一次暂存并提交。Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。四个文件保留在工作区，均未暂存。构建前没有 `dist/`，核对大小后已清理本次生成的 6 个文件和空目录。原有 `node_modules` 软链保持未跟踪。
