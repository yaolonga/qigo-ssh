# Docker 容器状态汇总与 CSV 导出

分支 `parallel/containers`，基线 `4f97e6c`。本路仅改动以下四个文件。

| 文件 | 改动 |
| --- | --- |
| `src/Containers.tsx` | 状态筛选按钮显示计数和占比，搜索框旁增加 CSV 下载按钮。空结果禁用下载并提示原因，下载发起失败时单独提示 |
| `src/containerExport.ts` | 纯函数计算各组占比、生成七列 CSV 和本地日期文件名 |
| `scripts/test-container-export.mjs` | 新增 11 项假数据测试，组合使用现有列表筛选与新导出函数 |
| `docs/parallel/container-export.md` | 记录行为、测试结果、合并注意事项和验收边界 |

## 汇总和导出范围

- 筛选按钮取 `containerList` 返回的完整快照计数，沿用每行的 `group`。运行中对应 `running`，已停止对应 `exited`，其他包括 `created`、`paused`、`restarting`、`removing`、`dead`。健康检查说明不影响分组。搜索和切换状态只改变列表、显示条数和导出范围。
- 各组占比按组内数量除以快照总数独立四舍五入到整数，三组合计可能为 99%、100% 或 101%。非空快照的「全部」为 100%。空快照四项均为 0 个、0%。极小分组可能显示 0%，仍显示准确个数。
- 点击搜索框旁的 **CSV**，浏览器通过 Blob 下载 `matches` 的所有行，顺序和当前列表一致。刷新中或刷新失败仍可导出正在显示的上次结果。没有成功快照时不显示导出控件。空快照显示「暂无容器，无法导出 CSV」，零匹配显示「没有匹配的容器，无法导出 CSV」，两种情况均禁用按钮。
- 文件名 `harbor-containers-YYYY-MM-DD.csv` 采用点击时的本机日期。下载文件使用带 BOM 的 UTF-8，记录以 CRLF 分隔。依次输出短 ID、名称、镜像、状态、状态说明、创建时间、端口摘要。保留原始 Docker 状态和远端时区，空端口留空。仅导出这七列，文件名不含主机名、会话 ID 或搜索词。
- 含逗号、双引号、回车或换行的字段用双引号包裹，内部双引号写两次。七列都在 CSV 转义前检查公式前缀。前导空白或格式控制字符后的 `=`、`+`、`-`、`@` 及对应全角符号，以及开头的制表符、回车和换行，均在字段最前面加单引号防护。
- 下载使用临时链接，点击后移除，1 秒后释放对象 URL。发起下载抛错时可重试。页面无法确认最终是否保存。**用户主动下载的 CSV 含容器名称、镜像和端口信息**，共享前需检查内容。

## 本工作树验证

在工作树根沿用 `HANDOFF.md` 的复验 shell，设置 `HARBOR_SSH_DATA="$PWD/.local/data-containers"`。Node.js 22.14.0、npm 10.9.2，仅使用已有依赖和假数据，未安装系统包。

| 命令 | 最终结果 |
| --- | --- |
| `npm run build` | TypeScript 5.8.3 类型检查和 Vite 6.4.6 生产构建通过，转换 94 个模块，`dist/` 共 6 个文件、907,435 字节 |
| `node --experimental-strip-types --test scripts/test-container-export.mjs` | 11/11 通过，0 失败、0 取消、0 跳过。覆盖七种状态与健康说明、独立取整、空快照与零匹配、组合筛选和行序、七列与额外字段排除、转义和防公式、2,048 行与长字段、纽约跨年本地日期 |
| `node --experimental-strip-types --test scripts/test-containers.mjs` | 原有容器列表测试 5/5 通过，0 失败、0 取消、0 跳过。两次 Node 测试均提示类型剥离为实验性功能 |

另外用一次性 Node 脚本在内存中通过 esbuild 和 React 静态渲染检查面板，模拟快照、交互状态、链接和计时器，使用 Node 的 Blob 与对象 URL。6/6 组通过，覆盖隐藏与首次读取失败、空快照、组合筛选无匹配、刷新失败后导出 2 行、下载抛错与重试、资源清理。核对了文件名、BOM 和七列正文，移除 3 个临时链接、释放 3 个对象 URL，下载触发 0 次刷新。

## 合并注意事项与未验收边界

- **未生成提交。** 提交前已核对分支、基线和四个文件的改动范围，空白检查通过。按指定身份尝试提交一次，`git add` 因 Git 元数据只读无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。改动保留在本工作树。合并时除 `src/Containers.tsx` 外，还需纳入未跟踪的 `src/containerExport.ts`、`scripts/test-container-export.mjs` 和本文档。
- 保持 `useSessionSnapshot`、`list_containers`、`ContainerRow` 和 `containerList` 不变。没有新增 IPC、查询、审计或自动持久化。合并阶段统一更新 README/HANDOFF，说明完整快照占比和用户主动下载 CSV 的范围，并纳入全量验证。
- 复用现有样式类，百分比在各状态按钮内单独一行，搜索和导出区域可换行。此工作树未预备 Chromium 和 Puppeteer，未跑浏览器回归。合并时用 `node scripts/check-containers.mjs` 复核深浅主题、窄窗布局和 750×520 刷新失败状态。
- 建议用 Web Production 演示数据核对三组分别为 2 个 40%、1 个 20%、2 个 40%。搜索 `fleet:` 再点「已停止」，应只导出 `beacon-export`。切至「运行中」应提示无匹配并禁用 CSV，汇总保持不变。Staging 空快照应显示四个 0%。
- 未实测浏览器下载落盘、电子表格显示、原生桌面或 WebView 下载。未连接真实主机，未验证真实 Docker 输出或打包安装。
