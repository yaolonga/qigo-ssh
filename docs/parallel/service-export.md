# systemd 服务状态汇总与 CSV 导出

分支 `parallel/services`，基线 `4f97e6c`。仅改动以下四个文件。

| 文件 | 改动 |
| --- | --- |
| `src/Services.tsx` | 保留原有三个计数，补齐已停止、其他和失败占比。标题栏增加下载按钮，空结果禁用并提示原因，下载发起失败可重试 |
| `src/serviceExport.ts` | 纯函数复用快照计数，计算失败占比，生成五列 CSV 和带日期的文件名 |
| `scripts/test-service-export.mjs` | 新增 11 项 Node 测试，使用虚构服务数据 |
| `docs/parallel/service-export.md` | 记录行为、验证结果和合并注意事项 |

## 统计与导出范围

- 汇总使用 `serviceList` 返回的完整快照 `counts`。仅 `active/running` 算运行中，活动状态为 `failed` 算失败，`inactive` 算已停止，其他包括 `active/exited` 和过渡状态。失败占比为失败数除以总数再乘 100，四舍五入到整数，空快照为 0%。很小的非零比例也可能显示 0%，失败数仍显示实际值。
- 搜索名称或描述、切换状态筛选只改变匹配列表和导出范围。点击标题栏 **导出当前筛选结果为 CSV**，按面板顺序导出全部 `matches`，包括滚动区外的行。刷新中和刷新失败后仍可导出当前显示的上次成功结果。空快照和无匹配分别提示「暂无服务」和「没有匹配的服务」，均说明无法导出 CSV。此时按钮禁用，不发起下载。
- 文件名为 `harbor-services-YYYY-MM-DD.csv`，日期取点击时的本机日历日期。下载使用 UTF-8 BOM 和 CRLF 行尾。五列依次为单元名、加载状态、活动状态、子状态、描述。仅从 `name`、`load`、`active`、`sub`、`description` 取值，保留空描述和原始状态。
- 所有列先防公式注入。以制表符、回车、换行开头，或跳过前导空白和格式字符后以 `=`、`+`、`-`、`@` 及对应全角字符开头的文本，前置单引号。含逗号、双引号、回车或换行的字段再用双引号包裹，内部双引号写两次。
- 浏览器用 Blob 和临时链接发起下载，随后移除链接，1 秒后释放对象 URL。启动抛错时提示检查下载设置。页面无法确认文件最终是否落盘。导出内容可能含内部单元名和描述，共享前请核对。

## 本工作树验证

沿用根目录 `HANDOFF.md` 的复验 shell，设置 `HARBOR_SSH_DATA="$PWD/.local/data-services"`。Node.js 22.14.0、npm 10.9.2，仅用项目现有依赖和假数据。

| 命令 | 实际结果 |
| --- | --- |
| `npm run build` | TypeScript 5.8.3 类型检查和 Vite 6.4.6 生产构建通过，转换 94 个模块，`dist/` 共 6 个文件、907,402 字节 |
| `node --experimental-strip-types --test scripts/test-service-export.mjs` | 11/11 通过，失败、取消、跳过均为 0。覆盖四类状态、组合筛选、占比舍入、空快照与零匹配、五列限定和转义、公式防护、2,048 行及字段字节边界、纽约本地跨年日期 |
| `node --experimental-strip-types --test scripts/test-services.mjs` | 原有服务列表和日志测试 9/9 通过，失败、取消、跳过均为 0。两次 Node 测试均有类型剥离实验性提示 |

另做两项一次性内存检查，未增加脚本文件。

- 用 esbuild 加载组件，配合 React 静态渲染、模拟 Hook 和 DOM、虚构的请求应答、Node Blob 和对象 URL，6/6 组通过。覆盖隐藏与加载、两种空结果、完整汇总与组合筛选、下载字节和行序、链接清理与延迟释放、点击失败后重试、刷新失败保留结果、日志入口与返回。全程只有 3 次模拟 `list_services` 请求，来自首次显示和两次手动刷新。
- 用 Python `csv.reader(strict=True)` 回读导出文本，25 组普通与需防护的样本分别放入五列，125/125 行的列数和逐格内容均符合预期。

## 合并注意事项与未验收边界

- **未生成提交。** 仅尝试提交上述四个文件一次。`git add` 因 Git 元数据目录只读，无法创建 `index.lock`，退出码 128，后续 `git commit` 未执行。未重试。合并时请一并纳入已修改的 `src/Services.tsx` 和表中其余三个未跟踪文件。
- 保持 `serviceList.ts`、`Service` 类型、`useSessionSnapshot`、日志入口及刷新流程不变。无新增 IPC、远端命令、审计或自动存储。合并时统一更新 README/HANDOFF，区分会话内存中的快照与用户主动下载的文件。
- 沿用 `.service-counts` 三个主计数，补充行借用可换行的 `.container-summary`，标题和筛选栏允许换行。未改共享 CSS。合并时用 `scripts/check-services.mjs` 复核原有流程和窄窗布局。演示 Web Production 应显示总数 6、运行中 2、失败 1、已停止 1、其他 2、失败占比 17%。搜索「资源同步」后仅导出 `tide-sync.service`，切换到「已停止」后禁用下载，汇总均保持不变。
- 本工作树没有预备的 Chromium 和 Puppeteer，未实测浏览器窄窗几何、深浅主题、下载落盘或电子表格打开效果。未验收原生桌面、WebView 下载、真实主机和实际 systemd 输出。未安装系统包，未跑全量回归。
