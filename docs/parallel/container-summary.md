# 第二十二轮 · 远端 Docker 容器状态组合汇总

分支 `parallel/container-summary`，基线 `09edd0d`。改动限于 `src/Containers.tsx`、`src/containerSummary.ts`、`scripts/test-container-summary.mjs` 和本文。复用当前会话的 `list_containers` 快照和已有样式。未改共享模块、根文档、本机 WSL 面板或后端，未新增查询、持久化、审计字段或 MCP 权限。

## 面板操作

1. 展开列表顶部的 **状态 × 健康**，查看完整快照的 3 列运行分组和 5 行健康档位。15 格都显示数量，含零值。点数字会同时选择分组与健康档位，解除原始状态限制，保留搜索词、仓库、映射和排序，收起表格并将焦点返回标题。
2. 要区分「其他」中的暂停和重启等状态，在搜索框旁的健康下拉框里选 **原始运行状态 × 健康** 下的组合。这里按快照中实际出现的组合计数。选普通健康档位会解除原始状态限制，选 **健康不限** 会一起解除这两个条件。顶部运行分组始终独立生效。
3. 在下一行选镜像仓库和有无端口映射。仓库选项先显示容器数，再显示名称。长名称可悬停查看完整选中值。折叠标题里也能看到有映射、无映射各多少个容器。
4. 搜索、分组、健康、原始状态、仓库和映射取交集。改条件或排序回到列表顶部。空快照提示「暂无容器」，零匹配提示「没有匹配的容器」，均禁用排序和 CSV。空态的 **清除筛选** 重置全部条件、聚焦搜索框并保留排序。

## 字段与计数

对照 `src/api.ts` 的 `ContainerRow`、`crates/ops-ssh/src/containers.rs` 和 `src/preview.ts`。每行有七个展示字段和后端派生的 `group`。所有汇总均按最近一次成功的完整快照逐容器计数，包含当前隐藏行。

| 字段 | 统计和筛选口径 |
| --- | --- |
| `group`、`state` | 顶部按钮、占比和交叉表按 `group`。后端将 `running` 归运行中、`exited` 归已停止，其余五种归其他。原始组合和状态排序取 `state`，因此 `paused` 和 `restarting` 可分别查看。 |
| `status` | 沿用 `containerHealth` 识别健康、不健康、启动中、无健康检查和未知。「无健康检查」仅表示已识别的说明未显示健康标记。运行中的不健康容器仍归运行中。 |
| `image` | 去首尾空白，先去掉 `@digest`，再去掉最后一个斜杠之后的 `:tag`。例如 `registry.invalid:5000/team/api:2@sha256:abc` 和 `registry.invalid:5000/team/api:3` 同归 `registry.invalid:5000/team/api`。保留路径、大小写、注册表端口及 IPv6 方括号，不补默认注册表。按容器数降序，同数按仓库名文本升序。 |
| `ports` | 将端口摘要按逗号分项。任一项有主机端口到容器端口的 `->` 映射即计一次。支持带地址、端口范围及 TCP、UDP、SCTP，端口取 1–65535，范围起点不大于终点。仅有 `6379/tcp`、空摘要或没有可识别映射均计无映射。只解释展示文本，不判断实际可达性。 |
| `name`、`image`、`id` | `containerList` 沿用忽略大小写、去搜索词首尾空白的连续子串匹配。搜索和按镜像排序仍用含标签、摘要的原镜像。 |

**异常字段**　非字符串按空文本处理。分组异常才按原始状态回退。空镜像、`<none>`、裸 `sha256:` 加十六进制值、12 或 64 位纯十六进制串以及空路径段等残缺引用归「未知仓库」，可单独筛选。裸 ID 是根据展示文本做的判断，无法区分恰好同形的仓库名。仓库提取不做完整 Docker 引用校验。合法行保留原对象，不改快照。

**行序和导出**　`filterSummaryContainers` 复用 `containerList` 和 `filterContainerHealth` 后按原始状态、仓库和映射保序筛选。组件用 `sortContainers` 得到列表与下载共用的 `matches`。七列仍为短 ID、名称、镜像、状态、状态说明、创建时间 `createdAt` 和端口摘要。保留时区、BOM、CRLF、转义和公式防护，不增加汇总列。

**刷新和会话**　刷新中或失败后仍能筛选、排序、导出上次成功结果。刷新成功后按字段值保留选择，已经消失的原始组合和仓库显示 0，重新出现后自动匹配。隐藏面板时保留会话内的选择，断开后随组件销毁。

## 本工作树验证

使用 Node.js 22.14.0、npm 10.9.2 和已有依赖，离线串行运行。按根目录 HANDOFF 的「本工作区复验 shell」将各线程池限制为 1，使用 `taskset` 每次限定一个 CPU。只用假数据。

| 验证 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test --test-concurrency=1 --test-reporter=spec scripts/test-container-summary.mjs` | 新增 **18/18 通过**。包括 35 种原始状态与健康组合、仓库标签和摘要、IPv6、映射范围、空快照、异常字段、刷新和 CSV。对照 6,048 组筛选排序结果，另在 2,048 行中逐条核对 1,024 行导出。 |
| 原有容器专项 | 列表 5 项、导出 11 项、健康 14 项、排序 11 项，共 **41/41 通过**。 |
| 最终合跑下列五份脚本 | **59/59 通过**，失败、取消、跳过、待办均为 0。Node 提示类型剥离仍为实验功能。 |
| `npm run build` | 退出码 0。TypeScript 5.8.3 的 `tsc --noEmit` 通过，Vite 6.4.6 转换 **162 个模块**，内存生成 **6 个产物、1,085,229 字节**。主 JS 573,820 字节，gzip 后 182,361 字节，压缩前仍超过 500 kB。 |

```bash
taskset -c 2 node --experimental-strip-types --test --test-concurrency=1 --test-reporter=spec \
  scripts/test-containers.mjs scripts/test-container-export.mjs scripts/test-container-health.mjs \
  scripts/test-container-sort.mjs scripts/test-container-summary.mjs
```

构建沿用 HANDOFF 第二十轮的内存加载方式，仅给 Vite 子进程注入内存配置。复用原项目配置，设置 `envFile=false`、`build.write=false`，核对主包中的组件与 `containerSummary`、`containerHealth`、`containerList`、`containerSort`、`containerExport`。未写入共享依赖或 `dist/`，未验证默认加载器写盘。

### 额外检查和验收范围

- **组件模拟**　用 esbuild 内存编译实际组件和演示数组，配合 React 静态渲染、模拟钩子、会话请求和下载链接，调用 JSX 回调，**6/6 组通过**。覆盖首次失败重试、交叉表点击与焦点、排序和清除、双会话隔离、刷新中与失败、下载重试、空快照、消失选项恢复以及 2,048 个仓库中的 512 字符镜像。7 次模拟查询均只带会话 ID，12 份 CSV Blob 的文件名、BOM 和内容与预期相符。这些检查未计入 59 项。
- **演示复核**　Web Production 共 5 个容器，仓库 `demo.invalid/fleet` 和 `demo.invalid/shore` 各 2 个，`demo.invalid/coral` 1 个。有映射 1 个，无映射 4 个。搜 `fleet:`，选 fleet 仓库、无映射和无健康检查，镜像降序的列表和 CSV 依次为 `tide-worker`、`beacon-export`。点「其他 × 无健康检查」只余前者，改点「运行中 × 无健康检查」零匹配，完整计数不变。
- **750×520 静态估算**　右栏内宽 243 像素，筛选行可用 231 像素。下拉框允许收缩，长名称省略，交叉表放在列表滚动区。表头覆盖全局第三列固定宽度，按滚动条预留 12 像素后，首列和各数字列内容宽约 74 和 50 像素。按面板高 340 或 345 像素、刷新错误 0/2/3 行、时间栏 1/2 行、下载正常或失败共 24 组估算。调整固定区域后，两行错误均可放下，4 组三行错误需要提示区独立滚动，列表内容区下限 91 像素。无错误且时间一行时至少约 141 像素。
- **未验收**　工作树没有可用的 Chromium 和浏览器自动化依赖，未实测 750×520 的实际字体、弹层、滚动、键盘、读屏或文件落盘。未跑全量浏览器回归、Rust 或 Tauri 构建。原生桌面与 WebView、真实 SSH 主机与 Docker、真实数据库均未验收。

## 提交状态

仅对开头四个文件尝试暂存并提交一次。Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。四个文件留在工作区，未暂存，原有 `node_modules` 软链已排除。
