# qigo-ssh（栖构 SSH）v1 交接 · 第四十五轮整合收尾

## 总目标与验收

qigo-ssh（栖构 SSH）是基于 Tauri 2、Rust ssh2、React、TypeScript、Vite 和 xterm.js 的个人 SSH 运维桌面客户端。目标是支持多会话运维，并通过独立的 stdio MCP 进程向获授权的 AI 客户端提供受限只读工具。接手先读根目录 `AGENTS.md`、`BRIEF.md`、`HANDOFF.md`、`README.md`。

仓库名为 `qigo-ssh`，主线目录仍为 `/home/hatch/workspace/ssh-ops-client`。更名范围限于两份根文档，不迁移已有数据。

**兼容标识**　应用标识 `dev.harbor.ssh`、环境变量 `HARBOR_SSH_DATA`、`harbor-settings` 和 `harbor-snippets` 等格式名、`harbor-*.csv` 等下载文件名、`harbor-ssh.` 开头的存储键、MCP 示例服务键 `harbor-ssh` 及 SFTP 临时文件 `.harbor-*.part` 均保留。详见[更名与数据兼容](README.md#更名与数据兼容)。

**主线 session66**　`master` 的 `983a74b` 已合入第四十五轮[远端容器、文件系统、网络接口和进程加固](#第四十五轮记录与提交核对)。[合并后巡检](#第四十五轮巡检与主线复验)实跑 `npm run build` 通过，`ops-core` 102 通过、1 忽略，`ops-ssh` 1,139 通过，`ops-mcp` 24 通过。session66 仅更新 `README.md` 和 `HANDOFF.md`，单核离线构建通过。第三十七轮 `ops-ssh` 的 664 次通过仍待核对巡检范围。最近的全量 Node 记录仍是第十八轮的 890/890。

**接入与验收**　桌面仍逐行读取服务日志，未接入[折叠摘要](README.md#服务日志折叠摘要)。`ops-mcp` 尚未接入 `mcp::classify`。Windows 桌面仍用 `decode_list` 解码，再调用加固后的 `parse_distros`，未切换到 `parse_distros_bytes`。原生桌面、Windows 真机、实际 WSL/Docker、外部 MCP 客户端、真实主机与真实数据库均未验收。Windows 打包 workflow 待用户手动添加。qigo 栖构集成和遗留问题见[下一步](#未完成与下一步第一条指令)。Gemini 暂停。

## 已完成改动

第二轮合并后的 `8ed7913` 已包含 RGBA 图标 `f5fe51e`、[审计筛选](docs/parallel/audit-filter.md) `cf4d174`、[服务日志](docs/parallel/journal.md) `40f6fb7`、[指标历史](docs/parallel/metrics-export.md) `9dd2193` 和[片段导入导出](docs/parallel/snippet-io.md) `4e06322`。其后主线纳入以下改动。

| 主线提交 | 功能与记录 | 已核对的行为 |
| --- | --- | --- |
| `1ff0897` | [审计空状态修复](src/AuditLog.tsx) | 工具栏和「没有匹配的操作记录」共用清除筛选按钮，读取中和「暂无操作记录」不显示该按钮 |
| `d90d35e` | [转发规则](docs/parallel/forward-filter.md) · `2ddca58` | 当前连接合并活动规则，关键词、类型与状态取交集，按类型导出匹配规则 JSON |
| `ec65b95` | [主机指纹](docs/parallel/fingerprint-filter.md) · `d49bf91` | 搜索登录地址、连接名和有效指纹片段，叠加固定状态，按匹配行导出五字段 JSON 或 CSV |
| `20eead1` | [进程状态](docs/parallel/process-export.md) · `2aeae78` | 匹配行按 CPU 和内存分别取前三名，九列 CSV 跟随表格排序 |
| `4f97e6c` | [监听端口](docs/parallel/port-risk.md) · `4687eac` | 完整快照按协议统计绑定范围，按端口号提示用途，按匹配套接字导出六列 CSV |
| `4f68ff9` | [Docker 容器状态汇总与 CSV](docs/parallel/container-export.md) | 四组完整快照计数和独立四舍五入占比，七列 CSV 按当前列表顺序导出 |
| `a2060a3` | [文件系统容量汇总与 CSV](docs/parallel/disk-export.md) | 完整快照逐挂载点累计总容量和可用空间，使用率高值计数，六列 CSV 跟随当前排序 |
| `5ffcdd6` | [网络接口汇总与 CSV](docs/parallel/interface-export.md) | 完整快照统计接口、UP、IPv4 和 IPv6 地址条目，地址展开为七列 CSV |
| `398fe35` | [systemd 服务汇总与 CSV](docs/parallel/service-export.md) | 完整快照统计五类状态并计算失败占比，五列 CSV 按当前服务列表导出 |
| `229223c` | 第四轮文档整合 | 已纳入上一轮 README 与 HANDOFF，前轮关于接口展开的说明仍适用，CSV 展开由 `interfaceExport.ts` 负责，界面按接口展示 |
| `16c5256` | [传输队列汇总与 CSV](docs/parallel/transfer-export.md) · `b524531` | 全队列五类状态占比和字节汇总，按匹配任务导出九列 CSV |
| `06c663d` | [连通性汇总、筛选与 CSV](docs/parallel/reachability-export.md) · `10ea267` | 已完成检测分三类，复测排除旧结果，九列 CSV 区分目标与入口 |
| `e5b4b9f` | [服务日志统计与 TXT、CSV](docs/parallel/journal-export.md) · `c206c8f` | 完整快照按正文统计种数与重复行，复制和两种下载共用过滤结果 |
| `504fde1` | [应用设置 JSON 导出与导入预览](docs/parallel/settings-io.md) · `98fcfac` | 只导出生效的六项偏好，差异预览确认后整份保存，失败可重试 |
| `22bf312` | 第五轮文档整合 | 已收录传输队列、连通性、服务日志和设置导入导出，上一轮全量 Node 为 263/263 |
| `e31bee7` | [广播结果汇总与 TXT、CSV 报告](docs/parallel/broadcast-report.md) · `2063fa8` | 整批按目标统计入队成功率，报告逐项保留确认顺序和脱敏原因，不含广播命令 |
| `77f5570` | [快速连接汇总与分组筛选](docs/parallel/quick-connect-summary.md) · `027c864` | 五项全量汇总，分组与关键词取交集，零匹配时可只清分组 |
| `61199bf` | [OpenSSH 导入预览汇总与清单 CSV](docs/parallel/ssh-config-summary.md) · `79c4978` | 完整预览四类状态，行警告另计，七列 CSV 取跨页匹配行，确认仍含隐藏的可导入项 |
| `fb0eced` | [片段库汇总与目录 CSV](docs/parallel/snippet-stats.md) · `fb9f100` | 全部个人片段六项统计，三列目录仅列名称、说明和命令字符数，JSON 保留命令原文 |
| `9c39d03` | 第六轮文档整合 | 已收录广播、快速连接、OpenSSH 预览和片段库，上一轮全量 Node 为 310/310 |
| `a58b937` | [SFTP 文件浏览汇总与清单 CSV](docs/parallel/file-list-summary.md) · `1910ad5` | 只合计普通文件大小，勾选另计，四列清单按顺序导出已加载的全部条目 |
| `edef79d` | [审计日志汇总与汇总 CSV](docs/parallel/audit-summary.md) · `8949ef6` | 已加载事件按结果、来源和类别计数，成功率分母含取消，四列汇总独立于明细筛选 |
| `8885680` | [终端搜索行数与首末跳转](docs/parallel/search-summary.md) · `d01db9e` | 按匹配起点统计物理行数与首末行号，首末按钮按匹配项定位 |
| `c9408a1` | [告警阈值汇总与 JSON](docs/parallel/threshold-summary.md) · `a565a1d` | 草稿按开关计数，只比较启用项，导出全部三项的开关和阈值 |
| `27546eb` | 第七轮文档整合 | 已收录审计汇总、终端搜索、阈值草稿和 SFTP 目录清单，上一轮全量 Node 为 364/364 |
| `c739b61` | [侧栏连接汇总与清单 CSV](docs/parallel/connection-summary.md) · `11b2e72` | 汇总与十列清单均取全部已加载连接，直接跳板失效按引用条数计，筛选零匹配也可下载 |
| `9755bef` | [连接编辑即时校验](docs/parallel/editor-validation.md) · `c01ff4a` | 六个字段逐项提示，底部列出问题字段，提交前复查并生成规范化副本 |
| `05cd304` | [指标历史汇总与 JSON](docs/parallel/history-stats.md) · `ac76c96` | 按已加载的趋势点分别计算三项使用率统计和最早峰值时间，JSON 保留原始采样数 |
| `c8bcfa6` | [终端文本导出统计](docs/parallel/terminal-export-stats.md) · `2e824e7` | 按保留快照统计码点、空行、非空行、含制表符行、最长行及非空行平均长度 |
| `a5ad6b4` | 第八轮文档整合 | 已收录连接清单、编辑校验、历史汇总和终端文本统计，全量 Node 为 411/411。两项待核对与修正见下文 |
| `18279ed` | [键盘快捷键帮助](docs/parallel/shortcuts.md) · `8bf54c3` | 顶栏或 Ctrl/Cmd+/ 打开，5 组 18 项按场景筛选，保护输入焦点并隔离其他对话框 |
| `510fb22` | [SFTP 文件排序与已选汇总](docs/parallel/file-sort.md) · `c108ba3` | 表格和四列清单共用排序，勾选按普通文件字节计算占比，批量下载仍按原序入队 |
| `af1bb02` | [只读面板快照新鲜度](docs/parallel/snapshot-age.md) · `0708e22` | 六个列表与服务日志显示上次成功时间，超过 5 分钟提示手动刷新 |
| `9ff4edc` | [分屏比例预设](docs/parallel/split-presets.md) · `0f36b6d` | 五档按实际空间限制比例，显示互补百分比，点击后聚焦分隔条 |
| `0dd3970` | 第九轮文档整合 | 已收录快捷键帮助、SFTP 排序与已选汇总、分屏预设和快照新鲜度，全量 Node 为 471/471 |
| `3727a7d` | [Docker 容器排序](docs/parallel/container-sort.md) · `25b96ef` | 默认运行中优先，名称、完整镜像按自然顺序排，状态按七种原始值排，七列 CSV 随列表 |
| `dace46a` | [网络接口排序与仅 UP](docs/parallel/interface-sort.md) · `bf2a08d` | 管理状态筛选与链路排序分开，按匹配接口排序后再按地址展开 CSV |
| `c0ea0b6` | [命令片段收藏与收藏优先](docs/parallel/snippet-favorites.md) · `c438c25` | 本地只存收藏 ID，搜索后稳定分组，汇总、查重及两种导出仍用完整个人库 |
| `7830e6b` | [传输队列显示排序](docs/parallel/transfer-sort.md) · `d61dbf2` | 四键双向排序只影响匹配任务的列表和九列 CSV，执行与冲突处理仍按原队列 |
| `2c0b790` | 第十轮文档整合与 Chromium 回归修复 | 已纳入第十轮记录及容器、网络接口布局调整，原失败的三项模拟检查复验通过 |
| `3b2b9f1` | [监听端口排序](docs/parallel/port-sort.md) · `07a9118` | 按端口、协议或绑定范围排列套接字，范围排序时「其他」始终最后，六列 CSV 随列表 |
| `ab4a2b9` | [systemd 服务排序](docs/parallel/service-sort.md) · `4cd188c` | 单元名自然排序，状态升序先列失败，五列 CSV 随列表，日志返回保留排序 |
| `a6804c1` | [转发规则排序](docs/parallel/forward-sort.md) · `dcc2b36` | 合并后筛选，按名称、类型或运行状态排列，JSON 随列表，启停仍按规则 ID |
| `5a45ea0` | [主机指纹排序](docs/parallel/fingerprint-sort.md) · `e433b16` | 连接名、完整登录地址和自身固定状态双向排序，JSON 与 CSV 同序，隐藏异常仍阻止写入 |
| `c25eef1` | [工作区重排](README.md#工作区导航)与[四套可持久化主题](README.md#应用设置) · `8165e83` | 顶栏集中连接操作，三处汇总可展开。深海蓝、晴空白、曜石黑、竹青绿四选一，本机记住当前配色，界面和所有终端同步变色 |
| `d5bea45` | 第十一轮文档整合 | 端口、服务、转发、指纹四项排序和工作区、主题已写入根文档，全量 Node 为 576/576 |
| `59d46bf` | [Windows 本机 WSL 与 Docker](docs/parallel/wsl-docker.md) · `50dd9ec` | 底栏打开本机面板，列举发行版、查询容器、分开显示两路日志，可请求独立 WSL 控制台 |
| `2889e5c` | [进程排序](docs/parallel/process-sort.md) · `32ace03` | CPU、内存、PID、进程名四键双向排序，九列 CSV 跟随表格，匹配进程的两组前三名独立计算 |
| `0a533b1` | [磁盘排序](docs/parallel/disk-sort.md) · `1736355` | 使用率、总容量、可用空间、挂载点四键双向排序，六列 CSV 跟随列表，容量汇总仍取完整快照 |
| `00ae37c` | [审计排序](docs/parallel/audit-sort.md) · `2ea4e48` | 匹配事件按时间、类别或结果稳定排序再分页，明细 JSON 和 CSV 跨页同序，汇总包含隐藏项 |
| `1d3c3f4` | 第十二轮文档整合 | 已收录本机 WSL 与 Docker、进程、磁盘和审计排序，全量 Node 为 626/626。原失败的四项本地 Chromium 检查已复验通过 |
| `0577af3` | [连通性排序](docs/parallel/reachability-sort.md) · `48074eb` | 已完成结果先筛选，再按延迟、名称或状态稳定排序，九列 CSV 与列表同序 |
| `4290faa` | [WSL 与 Docker 筛选](docs/parallel/wsl-docker-filter.md) · `3e64013` | 按名称筛发行版，隐藏选中项仍保留目标。容器状态与关键词取交集，按钮始终显示完整快照计数 |
| `9230859` | [终端搜索选项](docs/parallel/search-options.md) · `bb05ed5` | 区分大小写和全词匹配可组合，改词回首项，切换开关保留序号并限制在有效范围内 |
| `27bfbb7` | [广播目标筛选](docs/parallel/broadcast-target-filter.md) · `4e46cf0` | 按名称和登录地址筛选，批量操作只改可见在线项，核对和发送包含隐藏的已选在线会话 |
| `c58238f` | 第十三轮文档整合 | 已收录连通性排序、本机 WSL 与 Docker 筛选、终端搜索选项和广播目标筛选，全量 Node 为 680/680 |
| `3aa7a86` | [快速连接排序](docs/parallel/quick-connect-sort.md) · `e5dff29` | 对匹配项按名称或分组双向自然排序，键盘和点击使用同一列表，全量统计和分组选项顺序不变 |
| `309b477` | [个人片段排序](docs/parallel/snippet-sort.md) · `4bb7ebe` | 按名称或命令码点数排序后再按收藏稳定分组，内置示例保序，导出仍用完整个人库原序 |
| `d575e2f` | [服务日志级别筛选](docs/parallel/journal-filter.md) · `ae2a6bf` | 按消息开头显式标记分五类，计数取完整快照，显示、复制、TXT 和 CSV 共用级别与关键词的交集 |
| `8ad9570` | [设置项关键词筛选](docs/parallel/settings-search.md) · `0bf5747` | 搜索六项固定文本，保留隐藏草稿与保存队列，导出、导入确认和重置仍覆盖整份设置 |
| `6914dfc` | [OpenSSH 导入预览排序](docs/parallel/sshconfig-sort.md) · 合并于 `d4e5fbf` | 原序、别名、主机和状态四种顺序只作用于筛选匹配行，分页和七列清单 CSV 共用排序结果，确认导入仍覆盖隐藏行 |
| `4519657` | [监听端口协议与绑定范围筛选](docs/parallel/port-filter.md) · 合并于 `d4e5fbf` | 协议、绑定范围和关键词取交集，完整快照计数保留意外协议与未知地址，排序和六列 CSV 只取匹配套接字 |
| `26c1b55` | [进程状态筛选](docs/parallel/process-filter.md) · 合并于 `d4e5fbf` | 按 `STAT` 首字符分组，状态计数取完整快照，关键词、排名、表格和九列 CSV 共用匹配进程 |
| `4c04ae4` | [WSL/Docker 容器排序](docs/parallel/wsl-docker-sort.md) · 合并于 `d4e5fbf` | 默认运行中优先，名称、完整镜像和 Docker 状态可双向排序，同值稳定保序，日志仍使用原容器对象和完整 ID |
| `ae3e4d7` | 第十五轮文档整合 | 已收录 OpenSSH 预览排序、监听端口和进程状态筛选、WSL/Docker 容器排序，全量 Node 为 771/771 |
| `8fd38a9` | [文件系统使用率分级筛选](docs/parallel/disk-filter.md) · `4ce2492` | 全快照按挂载点分高、中、低、未知，分级与挂载点或来源关键词取交集，表格和六列 CSV 同序 |
| `7628605` | [网络接口地址族筛选](docs/parallel/interface-filter.md) · `826eb10` | 地址族、仅 UP、关键词按接口取交集，下拉框计接口，顶部计地址，七列 CSV 展开匹配接口的全部地址 |
| `b40a3d5` | [SFTP 文件类型筛选与名称搜索](docs/parallel/file-filter.md) · `5fd322e` | 表格和四列清单只取匹配条目，目录汇总、全选和按原序批量下载仍覆盖隐藏项 |
| `b7cc97a` | [审计日志来源筛选](docs/parallel/audit-source-filter.md) · `d4df76e` | 来源与其余五项条件取交集，明细按排序跨页导出，汇总及其 CSV 保留全部已加载事件 |
| `6d63515` | 第十六轮文档整合 | 已收录文件系统、网络接口、SFTP 文件浏览和审计来源筛选，全量 Node 为 803/803 |
| `61dfccf` | [快速连接范围](docs/parallel/quick-connect-filter.md) · `3b3322e` | 按收藏、已打开或最近使用过筛选，叠加分组和多词搜索，键盘和点击使用排序后的可见项 |
| `aab42b3` | [侧栏连接范围](docs/parallel/connection-scope-filter.md) · `14296bf` | 范围与搜索、分组、标签取交集，全库计数、检测全部及清单 CSV 包含隐藏连接 |
| `ad37e6a` | [个人片段说明](docs/parallel/snippet-filter.md) · `e6f17ae` | 个人片段按说明和关键词筛选，内置示例只看关键词，查重和两种导出使用完整个人库 |
| `7038035` | [设置只看已修改](docs/parallel/settings-changed-filter.md) · `ca57fb1` | 逐项对照当前生效值，无效草稿计入差异，保存生效后自动移出，筛选不改变保存和导入导出范围 |
| `7a00bf5` | 第十七轮文档整合与更名 | 保留已有兼容标识，Node 856/856 |
| `3e27bc3` | [连通性状态筛选](docs/parallel/reachability-filter.md) · `57c163f` | 五类计数覆盖全部连接，九列 CSV 包含匹配的未完成项 |
| `54df241` | [终端搜索历史](docs/parallel/terminal-search-history.md) · `8357154` | 最近 20 条仅存内存，切换活动会话清空 |
| `2bd49a9` | 第十八轮文档整合与快捷键测试 | 两份根文档及 `scripts/test-shortcuts.mjs` 已提交，全量 Node 为 890/890 |
| `956bb68` | [广播命令历史](docs/parallel/broadcast-history.md) · `f40809f` | 整批至少一个目标入队后在内存保留原文，最近 20 条可回填，仍需确认 |
| `1cb646f` | [远端容器健康档位筛选](docs/parallel/container-health.md) · `070f752` | 五档按状态说明计数，与运行状态和关键词取交集，七列 CSV 随列表 |
| `0d934e7` | [指标采样缺口](docs/parallel/metric-gaps.md) · `f905c9e` | 在线和离线共用已加载趋势点，按不同时间点算缺口、最大间隔和覆盖率 |
| `e510720` | [传输 ETA](docs/parallel/transfer-eta.md) · `d2f851e` | 按任务平滑速度，单项与整队分别估时，九列 CSV 保留原始 B/s |
| `f39e3f1` | 第十九轮文档整合 | session40 的两份根文档已提交，新增 Node 专项 56/56 |
| `5132e25` | [转发风险检查](docs/parallel/forward-health.md) · `b493ddc` | 当前连接按完整合并清单分四档，本机监听跨连接判重，JSON 只取匹配规则 |
| `3d7554c` | [连通性延迟分级](docs/parallel/reachability-bands.md) · `bfafb15` | 七档占比按全部连接，状态占比按已完成数，九列 CSV 保留原字段 |
| `04e4113` | [磁盘挂载分类](docs/parallel/disk-group.md) · `4c39582` | 按挂载点首段分五类，全快照统计数量和容量，分类、使用率与关键词取交集 |
| `b9ce5b3` | [指标超限时段](docs/parallel/metric-episodes.md) · `0ff385b` | 已加载趋势点按最近确认的阈值逐项估算超限段数、总时长与最长段 |
| `bb6ac4b` | 第二十轮文档整合 | session41 的两份根文档已提交，新增 Node 专项 71/71 |
| `8f4ba8b` | [审计按日趋势](docs/parallel/audit-trend.md) · `7dac59b` | 按成功读取时的本地日期统计七天，显示总量峰值和最长连续有失败记录的时段 |
| `c9bf463` | [网卡地址分类](docs/parallel/interface-address.md) · `9e7802b` | 每类分列地址条目数和接口数，四项条件按接口取交集，七列 CSV 展开所有匹配接口的全部地址 |
| `f61aea5` | [端口协议与绑定汇总](docs/parallel/port-summary.md) · `4938206` | 按协议、IP 版本、端口段和绑定范围统计套接字，另计不同端口号，六列 CSV 保留匹配行 |
| `09edd0d` | [服务状态组合汇总](docs/parallel/service-summary.md) · `cc14ff9` | 按加载与活动状态组合计数，异常总数按服务去重，五列 CSV 跟随三项交集和排序 |
| `8c53b8a` | [远端容器状态组合汇总](docs/parallel/container-summary.md) | 完整快照按运行分组与健康档位交叉计数，支持原始状态组合、镜像仓库和端口映射筛选 |
| `0c07c59` | 第二十一轮文档整合 | session42 的两份根文档已提交，新增 Node 专项 69/69 |
| `0482685` | [进程资源汇总](docs/parallel/process-summary.md) · `c6e30d4` | 完整快照统计用户、异常、档位和前三名占比，五项条件筛出匹配排名与九列 CSV |
| `6e8ee97` | [传输队列当前结果汇总](docs/parallel/transfer-summary.md) · `61c760e` | 按匹配任务的方向与状态统计项数和字节，区分任务完成率和字节完成率 |
| `e0be8ee` | [连通性检测汇总](docs/parallel/reachability-summary.md) · `6358ac1` | 全库统计有效耗时的中位数、P95、最慢目标和已完成结果的过期数 |
| `cd294c6` | 第二十二轮文档整合 | session43 的两份根文档已提交，新增 Node 专项 68/68 |
| `579a59d` | [磁盘容量汇总](docs/parallel/disk-summary.md) · `3bc92aa` | 完整快照逐挂载点累计三列容量，分别列出使用率最高和可用空间最少的三个挂载点 |
| `667e63c` | [网络接口汇总](docs/parallel/interface-summary.md) · `03f03c0` | IPv4 和 IPv6 按四类合计条目与接口，管理状态和无 MAC 可与地址族、分类、关键词叠加 |
| `e4f915d` | [审计分类汇总](docs/parallel/audit-category-summary.md) · `6e407e4` | 类别与来源分别统计组内成功率，按失败条数列前三类，单个汇总行与六项明细条件取交集 |
| `73ca276` | [主机指纹状态汇总](docs/parallel/fingerprint-summary.md) · `3b0632b` | 全库统计自身指纹状态占比，可同时筛选经跳板、未固定或异常的连接，隐藏异常仍阻止写入 |
| `452d6a8` | [指标趋势分析](docs/parallel/metric-trend.md) | 在线与离线共用已加载趋势点，逐项显示方向、段数、斜率、P50、P95、突变次数和最近一次突变 |
| `8cea4c3` | 第二十三轮文档整合 | session44 的两份根文档已提交，新增 Node 专项 65/65 |
| `bf6aa7f` | [端口绑定风险与多绑定](docs/parallel/port-summary.md) · `b8d5e38` | 完整快照逐套接字分级，按协议和端口号统计多绑定组，七项筛选与六列 CSV 共用匹配行 |
| `6f1c0a9` | [会话快照汇总](docs/parallel/snapshot-summary.md) · `b549d46` | 六个只读列表按会话统计完整度、新鲜度、缺失和异常，可复制 12 行摘要 |
| `783fde6` | [本机 WSL 与 Docker 状态汇总](docs/parallel/wsl-docker-summary.md) · `c929aaf` | 两栏按各自快照统计运行中占比、状态和异常，可与关键词及容器分组组合筛选 |
| `2c967b0` | 第二十四轮文档整合 | session45 两份根文档已提交，新增 Node 专项 59/59，四份脚本合计 74/74 |
| `9f4a507` | [连接编辑校验加固](docs/parallel/profile-validation-hardening.md) · `d19ff7e` | 分组与标签独立校验，修复第八轮发现的跨字段漏报。六项校验覆盖渲染与提交 |
| `dfc1037` | [MCP 核心加固](docs/parallel/mcp-core-hardening.md) · `636834d` | `validate` 先匹配工具名，新增已解码请求的分类入口 `classify`，尚未接入 stdio 服务 |
| `95908c6` | [审计存储加固](docs/parallel/audit-store-hardening.md) · `940adcf` | 限制批量字段及序列化行大小，按锁等待剩余时间重试，读取时跳过位置数组 |
| `aa241cf` | [WSL 发行版解析加固](docs/parallel/wsl-parse-hardening.md) · `ba24c95` | 桌面复用更严格的文本分列与校验，核心另提供原始字节解析入口 |
| `a335904` | 第二十五轮文档整合 | session46 两份根文档已提交，六份 Node 脚本 79/79 |
| `4cbdfb2` | [终端核心加固](docs/parallel/terminal-core-hardening.md) · `f368b23` | 约束行列和广播长度，短写后按偏移续写，拒绝异常读写计数，输入未写完遇 EOF 报错 |
| `5b6aa6a` | [主机状态解析加固](docs/parallel/status-parse-hardening.md) · `5d9cae0` | 校验七行 Linux 采样的字段、换行、计数增量及容量，异常整批拒绝 |
| `b9c9786` | [端口转发加固](docs/parallel/forwards-hardening.md) · `78c0866` | 本地转发严格校验数字点分目标，保存和启动都复查活动监听冲突 |
| `b795b79` | [服务日志解析加固](docs/parallel/journal-parse-hardening.md) · `d23d0fb` | JSONL 检查末尾 LF、行长、时间戳、消息和可选优先级，保留空消息及重复行 |
| `6773bbe` | [远端容器解析加固](docs/parallel/containers-hardening.md) | 限制 JSON 行长，按解码后的短 ID 判重，逐项校验端口摘要 |
| `f34d89e` | 第二十六轮文档整合 | session47 的两份根文档已提交，记录了第二十六轮巡检与内存构建结果 |
| `0c768b4` | [文件系统解析加固](docs/parallel/filesystems-hardening.md) · `09991e1` | 来源和挂载点拒绝指定零宽格式字符，按路径原文判重，保留合法的取整差异 |
| `8a866b5` | [网络接口解析加固](docs/parallel/interfaces-hardening.md) · `d37236b` | 解码后检查名称和额外字段，按链路类型检查地址，逐项校验标志 |
| `b561e01` | [进程解析加固](docs/parallel/processes-hardening.md) · `56da96c` | 表头和数据行含填充各限 1,024 字节，拒绝零宽空格，保留零宽连接符 |
| `8d0c7d2` | 第二十七轮文档整合 | session48 的两份根文档已提交，记录了第二十七轮巡检与内存构建结果 |
| `2eb7b63` | [监听端口解析加固](docs/parallel/ports-hardening.md) · `0dafa2b` | 拒绝点目录形式的接口名及异常进程名，保留重复套接字 |
| `27e18c6` | [系统服务解析加固](docs/parallel/services-hardening.md) · `dc4cf6f` | 支持 Unicode 单元名，解码后判重，检查附加字段及嵌套重复键 |
| `3dd40f5` | [连通性检测加固](docs/parallel/reachability-hardening.md) · `2f9379b` | 只测第一跳，拒绝有歧义的数字地址，去重后按剩余时间逐一尝试 |
| `a39a96d` | [SFTP 传输队列加固](docs/parallel/transfer-hardening.md) · `064943b` | 入队前整批检查路径，区分取消与提交，修正超大队列进度计算 |
| `bb17bff` | 第二十八轮文档整合 | session49 的两份根文档已提交，记录了第二十八轮巡检与内存构建结果 |
| `46d14c6` | [审计日志加固](docs/parallel/audit-hardening.md) · `1231986` | 按行校验时间和文本，统一来源分组，限制快照中的工具信息 |
| `1994589` | [服务日志加固](docs/parallel/journal-hardening.md) · `67d5a8f` | 校验时间戳位数、可选优先级和不可见字符，坏行使整批失败 |
| `e423ded` | [跳板机桥接加固](docs/parallel/bridge-hardening.md) · `334d1b9` | 开通道前校验下一跳，检查读写计数，保留短写进度并移除底层诊断 |
| `af994af` | [本地连接存储加固](docs/parallel/store-hardening.md) · `08a0e42` | 读写各限 2 MiB，校验完整候选列表后再替换文件 |
| `1ffd3e7` | 第二十九轮文档整合 | session50 的两份根文档已提交，记录了第二十九轮巡检与内存构建结果 |
| `94ecb50` | [远端容器解析再加固](docs/parallel/containers-hardening2.md) · `40eec21` | 要求映射两端端口数量相同，检查原始行和解码后文本中的不可见字符 |
| `7c03c2f` | [进程解析再加固](docs/parallel/processes-hardening2.md) · `18e45b4` | 按数值拒绝自身作为父进程，拒绝仅含空白或零宽连接字符的名称 |
| `69f8975` | [网络接口解析再加固](docs/parallel/interfaces-hardening2.md) · `5534432` | 检查接口名和附加字段文本，校验可选 MTU 及两种位宽的收发计数 |
| `586cc8b` | [文件系统解析再加固](docs/parallel/filesystems-hardening2.md) · `1be5183` | 来源和挂载点各增查 15 个不可见字符，保留合法路径原文 |
| `bf21497` | [监听端口解析再加固](docs/parallel/ports-hardening2.md) | 进程名增查 15 个不可见字符，同一端点的多条监听仍按原序保留 |
| `e353e51` | 第三十轮文档整合 | session51 的两份根文档已提交，记录了第三十轮巡检与内存构建结果 |
| `7dc4523` | [系统服务解析再加固](docs/parallel/services-hardening2.md) · `2851b1f` | 桌面校验完整响应后缩短超长描述，严格入口仍拒绝超限 |
| `d38ddd7` | [连通性检测再加固](docs/parallel/reachability-hardening2.md) · `6857aef` | 先校验第一跳再计算时限，按同一计时结果判断到期和记录耗时 |
| `fbd146b` | [SFTP 传输队列再加固](docs/parallel/transfer-hardening2.md) · `66026bb` | 复核路径末尾和文件名，总进度逐项限制计入量，补充按原始速度估时的方法 |
| `2daa767` | 第三十一轮文档整合 | session52 的两份根文档已提交 |
| `4dd9a26` | [审计读取再加固](docs/parallel/audit-hardening2.md) · `2834220` | 跳过顶层键重复的行，扩展敏感标记检查 |
| `97f6ba9` | [服务日志再加固](docs/parallel/journal-hardening2.md) · `249fd7e` | 两种解析入口增查不可见字符，Rust 可单独生成折叠摘要 |
| `63ccd45` | [跳板机桥接再加固](docs/parallel/bridge-hardening2.md) · `cd7f072` | 在共享校验前先按原始字节数拒绝超长主机 |
| `b9ca303` | [本地连接存储再加固](docs/parallel/store-hardening2.md) · `0567142` | 解析错误提示位置或记录，明确名称的 128 字节上限 |
| `b39bdaa` | 第三十二轮文档整合 | session53 的两份根文档已提交 |
| `3363e58` | [容器解析第三轮加固](docs/parallel/containers-hardening3.md) · `9702239` | 扩大不可见字符检查，判断报错时跳过以左花括号开头的记录 |
| `416043d` | [文件系统解析第三轮加固](docs/parallel/filesystems-hardening3.md) · `51cd180` | 来源与挂载点增查 106 个码点，仍按原文判重挂载点 |
| `21a9242` | [网络接口解析第三轮加固](docs/parallel/interfaces-hardening3.md) · `89e2eb7` | 校验发送队列长度和地址有效期，扩展接口名及元数据的字符检查 |
| `fe2d9aa` | [进程解析第三轮加固](docs/parallel/processes-hardening3.md) · `e419b5a` | 整行增查 121 个码点，限制两列名称的内容，按退出码和独立诊断区分错误 |
| `0c57ff5` | 第三十三轮文档整合 | session54 的两份根文档已提交 |
| `b90a826` | [监听端口解析第三轮加固](docs/parallel/ports-hardening3.md) · `b6825b2` | 拒绝含指定不可见字符或缺少可见内容的进程名，优先看退出码，按行排除进程名中的诊断文字 |
| `8fd1141` | [系统服务解析第三轮加固](docs/parallel/services-hardening3.md) · `1e5743f` | 检查解码后作业编号的类型与范围，扩大完整描述和各层元数据的字符检查 |
| `3aaafce` | [连通性检测第三轮加固](docs/parallel/reachability-hardening3.md) · `1eb2f15` | 校验第一跳显示名和残缺数字地址，按期限取地址，IPv6 去重保留作用域 |
| `148e77d` | [SFTP 传输第三轮加固](docs/parallel/transfer-hardening3.md) · `0658434` | 下载对话框前检查远程路径，复核改名后全长、读写计数及改名协商与响应 |
| `e2bc1d5` | 第三十四轮文档整合 | session55 的两份根文档已提交 |
| `964fb51` | [审计记录第三轮加固](docs/parallel/audit-hardening3.md) · `593094f` | 拒绝指定格式控制字符，识别被连接字符或变体选择符隔开的显式敏感标记 |
| `0a4a161` | [跳板机桥接第三轮加固](docs/parallel/bridge-hardening3.md) · `97a9c6c` | 正常零读后停止两侧读取，最多用 1 秒续写反方向已缓冲的余量 |
| `8b6873b` | [服务日志第三轮加固](docs/parallel/journal-hardening3.md) · `15d2162` | 校验可选计数器和更多不可见字符，修正 Rust 折叠摘要误并独立行的问题 |
| `e2789ec` | [本地连接存储第三轮加固](docs/parallel/store-hardening3.md) · `8002a35` | 统一连接字段的控制字符和长度校验，最终 ID 与跳板引用复核，损坏文件保持原样 |
| `ccf753c` | 第三十五轮文档整合 | session56 的两份根文档已提交 |
| `15c73e4` | [容器解析第四轮加固](docs/parallel/containers-hardening4.md) · `ee20bc9` | 校验镜像、状态说明和可选时区名，区分同一行的诊断前缀和 JSON 数据 |
| `b0668ca` | [文件系统解析第四轮加固](docs/parallel/filesystems-hardening4.md) · `ccdcfba` | 来源与挂载点增查 18 个码点，按原始路径判重 |
| `162aea0` | [网络接口解析第四轮加固](docs/parallel/interfaces-hardening4.md) · `5132715` | 主名和别名在整批内判重，校验可选的链路索引和地址度量值 |
| `e08557d` | [进程解析第四轮加固](docs/parallel/processes-hardening4.md) · `e3c2db7` | 用户名和进程名不能仅由填充符等组成，显式检查百分比为有限值 |
| `aa9ec39` | 第三十六轮文档整合 | session57 的两份根文档已提交，提交标题中的轮次见下文 |
| `e5b9061` | [监听端口解析第四轮加固](docs/parallel/ports-hardening4.md) · `9cac117` | 校验进程名的可见内容，识别缺少命令时检查 `ss` 前的字符 |
| `e10a4b4` | [系统服务解析第四轮加固](docs/parallel/services-hardening4.md) · `13ddebe` | 分别检查单元名前缀和实例，按退出码和双引号外的诊断分类 |
| `24c12d7` | [连通性检测第四轮加固](docs/parallel/reachability-hardening4.md) · `cc89e49` | 校验入口显示名，跳过零端口结果，每次取地址前复查期限 |
| `87d41cb` | [SFTP 传输第四轮加固](docs/parallel/transfer-hardening4.md) · `a9d7de0` | 下载项须为对象，检查路径段、改名扩展名和版本及响应长度 |
| `01546ba` | 第三十七轮文档整合 | session58 的两份根文档已提交，标题中的轮次见下文 |
| `f1cb616` | [审计记录第四轮加固](docs/parallel/audit-hardening4.md) · `a8a3104` | 全文检查新增格式字符，识别被填充符隔开的显式敏感标记 |
| `d478f5d` | [服务日志第四轮加固](docs/parallel/journal-hardening4.md) · `9ba6e47` | 校验字段名与可选的 `_PID`，细化 Rust 折叠时的栈帧识别 |
| `630ba87` | [跳板机桥接第四轮加固](docs/parallel/bridge-hardening4.md) · `1655122` | 读到数据后、写入前复查停止标志，已取消时丢弃本次读取的数据 |
| `5187c80` | [本地连接存储第四轮加固](docs/parallel/store-hardening4.md) · `6bfdffd` | 七类文本增查 139 个码点，拒绝仅含修饰或填充字符的非空字段 |
| `4b2bb8d` | 第三十八轮文档整合 | session59 的两份根文档已提交 |
| `2f8669b` | [远端容器解析第五轮加固](docs/parallel/containers-hardening5.md) · `ff5daac` | 镜像、状态说明和可选时区名分别检查填充符和空白盲文 |
| `dd39c9f` | [文件系统解析第五轮加固](docs/parallel/filesystems-hardening5.md) · `ae63ebf` | 来源和挂载点按斜杠分段检查，拒绝看似空白的非空段 |
| `bdafd78` | [网络接口解析第五轮加固](docs/parallel/interfaces-hardening5.md) · `937b3dd` | 检查主名与别名中的填充符，校验可选地址标签和收发队列数 |
| `475301a` | [进程解析第五轮加固](docs/parallel/processes-hardening5.md) · `af52424` | 整行增查 18 个码点，判断缺少 `ps` 时检查命令名前的字符 |
| `05a4315` | 第三十九轮文档整合 | session60 的两份根文档已提交 |
| `0d1084b` | [监听端口解析第五轮加固](docs/parallel/ports-hardening5.md) · `46b84a7` | 检查进程名中的不可见字符及七个诊断短语的边界 |
| `4dd7e73` | [系统服务解析第五轮加固](docs/parallel/services-hardening5.md) · `9fb5c3b` | 统一混合换行计数与诊断分行，校验命令名前缀和解码后的字段 |
| `183591f` | [连通性检测第五轮加固](docs/parallel/reachability-hardening5.md) · `4b05d8b` | 校验入口显示名，跳过未指定地址，按 IP、端口和作用域去重 |
| `f41b429` | [SFTP 传输第五轮加固](docs/parallel/transfer-hardening5.md) · `396e2ba` | 收紧冲突选择与路径校验，清除重开前的旧大小，逐次核对改名通道收发字节数 |
| `77fbd14` | 第四十轮文档整合 | session61 的两份根文档已提交 |
| `51bc0f1` | [本地审计第五轮加固](docs/parallel/audit-hardening5.md) · `89ec5a5` | 增查不可见字符、带引号或空白的敏感标记及 URI 用户信息中的密码分隔符 |
| `b4d61bd` | [服务日志第五轮加固](docs/parallel/journal-hardening5.md) · `e51ba83` | 校验用户和组编号及不可见字符，按来源分组，检查栈帧和调用中的括号与引号 |
| `5d637be` | [跳板机桥接第五轮加固](docs/parallel/bridge-hardening5.md) · `9b34109` | 写入后清零已接收的前缀，读取计数越界或销毁时清零整块 |
| `89ed244` | [本地连接存储第五轮加固](docs/parallel/store-hardening5.md) · `3b20aee` | 七类文本增查 3,773 个码点，缺失跳板机按输入序号定位 |
| `e8f70e3` | 第四十一轮文档整合 | session62 的两份根文档已提交 |
| `305ed04` | [远端容器解析第六轮加固](docs/parallel/containers-hardening6.md) · `29cc1c0` | 原始 JSON 行与解码后的镜像、状态说明和时区名增查不可见字符 |
| `ebf92d0` | [文件系统解析第六轮加固](docs/parallel/filesystems-hardening6.md) · `63a3c2a` | 来源和挂载点增查不可见字符，保留按段检查和按原路径判重 |
| `63b0b64` | [网络接口解析第六轮加固](docs/parallel/interfaces-hardening6.md) · `01ff02f` | 解码后的文本增查不可见字符，校验接口说明和 MTU 上下限 |
| `bfa4e66` | [进程解析第六轮加固](docs/parallel/processes-hardening6.md) · `dab1b6b` | 整行增查不可见字符，检查八个非零退出诊断短语的边界 |
| `59f4be2` | 第四十二轮文档整合 | session63 的两份根文档已提交 |
| `b9bfafa` | [监听端口解析第六轮加固](docs/parallel/ports-hardening6.md) · `c6fe6b9` | 非零退出时识别单独 CR 后的诊断，进程名拒绝 66 个 Unicode 非字符 |
| `5bffe7b` | [系统服务解析第六轮加固](docs/parallel/services-hardening6.md) · `d18f294` | 检查 21 个诊断短语的两端，跳过局部匹配后继续查找 |
| `4a03998` | [连通性检测第六轮加固](docs/parallel/reachability-hardening6.md) · `fc1896f` | 入口显示名拒绝非字符，去重前跳过组播和 IPv4 有限广播 |
| `c45c131` | [SFTP 传输第六轮加固](docs/parallel/transfer-hardening6.md) · `f700bd9` | 下载解码错误不回显异常文本，失败重试清除旧大小，校验改名响应文本 |
| `b14d070` | 第四十三轮文档整合 | session64 的两份根文档已提交 |
| `20653f8` | [本地审计第六轮加固](docs/parallel/audit-hardening6.md) · `a796019` | 检查 66 个非字符，识别全角、混排和弯引号中的显式敏感标记 |
| `f9f1805` | [服务日志第六轮加固](docs/parallel/journal-hardening6.md) · `c1592b5` | 校验三项来源编号，细分折叠来源，检查异常续行，限制解码错误回显 |
| `db2987c` | [跳板机桥接第六轮加固](docs/parallel/bridge-hardening6.md) · `2852f6e` | 短读保留报告的前缀，零读、报错或计数越界时按需清零整块 |
| `b85dad8` | [本地连接存储第六轮加固](docs/parallel/store-hardening6.md) · `7be7671` | 拒绝 66 个非字符，限制逐跳提示中的名称，空用户名只报位置 |
| `7d6a3df` | [远端容器第七轮加固](docs/parallel/containers-hardening7.md) · `4ff6b84` | 拒绝非字符，按 CR 或 LF 分段诊断，检查 24 个短语的边界 |
| `7bd287e` | [文件系统第七轮加固](docs/parallel/filesystems-hardening7.md) · `1eb81fb` | 来源和挂载点拒绝非字符，按原文判重挂载点 |
| `9cc6358` | [网络接口第七轮加固](docs/parallel/interfaces-hardening7.md) · `d7a4037` | 拒绝非字符，校验两项链路引用名和两项模式引用计数 |
| `983a74b` | [进程第七轮加固](docs/parallel/processes-hardening7.md) · `8029669` | 整行拒绝非字符，按 CR 或 LF 分段识别进程行和诊断 |

## 第四十五轮记录与提交核对

四个分支均从 `b85dad8` 分出。主线提交 session65 文档 `6f09d2d` 后，依次合入容器、文件系统、网络接口和进程。上表链接后的提交均为对应合并的第二父提交。分支记录中的提交受阻发生在各自工作树，主线 `983a74b` 已包含四项改动。

`git log --stat` 显示四个分支各改一个 `ops-ssh` 模块，新增一份集成测试和一份并行记录。session66 依据四份记录和 Git 摘要核对[功能边界](#第四十五轮功能口径)，未通读源码。固定只读命令、返回结构和既有限额不变。

## 第四十四轮记录与提交核对

四个分支都从 `c45c131` 分出。主线提交 session64 的文档 `b14d070` 后，依次合入审计、日志、桥接和存储。上表各链接后的提交均为对应合并的第二父提交。分支记录中的提交受阻发生在各自工作树，主线 `b85dad8` 已包含四项改动。

`git log --stat` 显示前三个分支各改一个 `ops-ssh` 模块，存储分支涉及存储和路由。各分支均新增一份集成测试和一份并行记录。session65 按四份记录和 Git 摘要核对[功能边界](#第四十四轮功能口径)，未通读源码。审计与连接文件格式、日志查询命令和权限、桥接短写重试及端口转发半关闭规则沿用原有行为。

## 第四十三轮记录与提交核对

四个分支均从 `bfa4e66` 分出。主线提交 session63 的文档 `59f4be2` 后，依次合入上表四项。链接后的提交均为对应合并的第二父提交。分支记录中的提交受阻发生在各自工作树，主线 `c45c131` 已包含四项改动。

`git log --stat` 显示前三个分支各改一个 `ops-ssh` 模块，传输分支改动传输、改名及单测文件。各分支均新增一份集成测试和一份并行记录。session64 依据四份记录和 Git 摘要核对[功能边界](#第四十三轮功能口径)，未通读源码。查询命令、返回字段和原有限额不变。[验证明细](#第四十三轮巡检与主线复验)分列巡检、分支实测与本次复验。

## 第四十二轮记录与提交核对

四个分支均从 `89ed244` 分出。主线先提交 session62 的文档 `e8f70e3`，再按上表顺序合入四个分支。各行链接后的提交是对应合并的第二父提交。分支记录中的提交受阻发生在各自工作树，主线 `bfa4e66` 已包含四项改动。

`git log --stat` 显示各分支分别修改一个 `ops-ssh` 解析模块，新增一份集成测试和一份并行记录。session63 依据四份记录和 Git 摘要核对[功能边界](#第四十二轮功能口径)，未通读源码。固定只读查询、返回字段和原有限额不变。[验证明细](#第四十二轮巡检与主线复验)区分合并后巡检、分支测试与本次主线复验。

## 第四十一轮记录与提交核对

四个分支都从 `f41b429` 分出。主线先提交 session61 的文档 `77fbd14`，再按上表顺序合入四个分支。各行链接后的提交为对应合并的第二父提交。日志和存储分支记录中的提交受阻发生在各自工作树，主线已包含四项改动。

`git log --stat` 显示审计、日志和桥接各改一个 `ops-ssh` 模块，存储涉及主模块、路由和备份。每个分支各新增一份集成测试和一份并行记录。session62 按这四份记录与 Git 摘要核对[功能边界](#第四十一轮功能口径)，未通读源码。审计与连接文件格式、日志查询命令和桥接通道保持不变。[验证明细](#第四十一轮巡检与主线复验)分列巡检、主线复验和分支测试。

## 第四十轮记录与提交核对

四个分支均从 `475301a` 分出。主线先提交 session60 的文档 `05a4315`，再按表中顺序合入四个分支。各行链接后的提交均为对应合并的第二父提交。分支记录中的提交受阻描述的是当时的工作树，主线已包含四项改动。

`git log --stat` 显示端口、服务和连通性各改一个 `ops-ssh` 模块，传输涉及主模块、改名通道及单测。四个分支各新增一份集成测试和一份并行记录。session61 仅按这四份记录与 Git 摘要核对[功能边界](#第四十轮功能口径)，未通读源码。固定只读查询、检测返回字段和传输快照字段保持不变。[验证明细](#第四十轮巡检与主线复验)区分巡检、分支测试和本次复验。

## 第三十九轮记录与提交核对

四个分支均从 `5187c80` 分出。主线先提交 session59 的文档 `4b2bb8d`，再按表中顺序合入四项加固。各行链接后的提交均为对应合并的第二父提交。分支记录中的中断或提交受阻是当时工作树的状态，主线已包含四项改动。

`git log --stat` 显示每个分支改动一个 `ops-ssh` 模块，并各新增一份集成测试和一份并行记录。session60 只依据四份记录与 Git 摘要核对[功能边界](#第三十九轮功能口径)，未通读源码。四类查询沿用固定只读命令，未增加面板或导出字段。[验证明细](#第三十九轮巡检与主线复验)分列合并后巡检、本次构建与分支测试。

## 第三十八轮记录与提交核对

四个分支均从 `87d41cb` 分出。`git log --first-parent` 显示主线先提交 `01546ba`，再依次合入审计、日志、桥接和存储。`01546ba` 标题写作「第三十八轮整合文档（session58）」，其内容记录到第三十七轮。按四份并行记录和合并顺序，本轮归入 session59。表中四个分支提交分别为相应合并的第二父提交。

Git 摘要显示每个分支改动对应的 `ops-ssh` 模块，新增一份集成测试和一份并行记录。session59 据此核对[功能边界](#第三十八轮功能口径)，未通读源码。审计与连接存储沿用原文件格式，日志查询和权限不变，桥接未新增远程操作。[验证明细](#第三十八轮巡检与主线复验)分别列出合并后巡检、主线复验与分支结果。

## 第三十七轮记录与提交核对

四个分支均从 `e08557d` 分出。`git log --first-parent` 显示，主线先提交 session57 的两份根文档（`aa9ec39`），再依次合入端口、服务、连通性和传输。该文档提交标题写作「第三十七轮整合文档（session57）」，合并前的文档内容记录到第三十六轮。本轮按四份并行记录和合并顺序归入 session58。表中四个分支提交分别是对应合并提交的第二父提交。

Git 摘要显示，每个分支均涉及相应的 `ops-ssh` 模块、一份新增集成测试和一份并行记录。传输另涉及 `transfer/files.rs` 和 `transfer/replace.rs`。session58 依据以上记录核对[功能边界](#第三十七轮功能口径)，未通读源码。端口和服务沿用固定只读查询及原有字段，连通性保留六个返回字段和并发限制，传输没有新增远程请求或写操作。[验证明细](#第三十七轮巡检与主线复验)分列巡检、主线构建和各分支实测结果。

## 第三十六轮记录与提交核对

四个分支均从 `e2789ec` 分出。`git log --first-parent` 显示，主线在 session56 文档提交 `ccf753c` 后依次合入容器、文件系统、网络接口和进程。表中四个分支提交分别为对应合并提交的第二父提交。按 Git 摘要，每个分支各改动一个 `ops-ssh` 模块，新增一份集成测试和一份并行记录。

session57 依据四份并行记录和 Git 摘要核对[功能边界](#第三十六轮功能口径)，未通读源码。四条只读查询、返回字段与整批失败规则不变。[验证明细](#第三十六轮巡检与主线复验)分列合并后巡检、主线构建和分支实测。

## 第三十五轮记录与提交核对

四个分支均从 `148e77d` 分出。`git log --first-parent` 显示，主线在 session55 文档提交 `e2bc1d5` 后依次合入审计、跳板机桥接、服务日志和本地连接存储。上表各分支提交均为对应合并提交的第二父提交。Git 摘要中每个分支各涉及一个 `ops-ssh` 模块、一份新增集成测试和一份并行记录。session56 仅依据四份记录与 Git 摘要整理，未通读源码。

四项继续使用既有查询、权限、返回字段和存储格式，没有新增远端命令、写操作或 MCP 权限。审计、日志、桥接和存储的边界及其专项计数见[第三十五轮功能口径](#第三十五轮功能口径)与[第三十五轮巡检与主线复验](#第三十五轮巡检与主线复验)。

## 第三十四轮记录与提交核对

四个分支均从 `fe2d9aa` 分出。按 `git log --first-parent`，主线在 session54 文档提交 `0c57ff5` 后依次合入端口、服务、连通性和传输。上表四个分支提交分别是对应合并提交的第二父提交。Git 摘要显示每个分支都改动了对应的 `ops-ssh` 模块，并新增一份集成测试和一份并行记录。传输还涉及 `transfer/` 下的文件处理、改名和模块测试。

session55 依据四份并行记录和 Git 摘要核对[功能边界](#第三十四轮功能口径)，未通读源码。[验证明细](#第三十四轮巡检与主线复验)分列合并后巡检、本次构建和分支实测。

## 第三十三轮记录与提交核对

四个分支均基于 `b9ca303`。按 `git log --first-parent`，主线在 session53 文档提交 `b39bdaa` 后依次合入容器、文件系统、网络接口、进程。上表各分支提交分别是对应合并提交的第二父提交。四份 Git 摘要各列出一个 `ops-ssh` 模块、一份新增集成测试和一份并行记录。

session54 仅依据这四份并行记录和 Git 摘要整理[功能边界](#第三十三轮功能口径)，未通读源码。[验证明细](#第三十三轮巡检与主线复验)分列合并后巡检、主线构建和分支实测。

## 第三十二轮记录与提交核对

四个分支均基于 `fbd146b`。按 `git log --first-parent`，主线在 session52 文档提交 `2daa767` 后依次合入上表四项。每行的分支提交是对应合并提交的第二父提交。各分支的 Git 摘要均列出一个 `ops-ssh` 模块、一份新增集成测试和一份并行记录。

session53 依据四份并行记录和 Git 摘要整理[功能边界](#第三十二轮功能口径)，未通读源码。[验证明细](#第三十二轮巡检与主线复验)分列合并后巡检、主线构建和分支实测。

## 第三十一轮记录与提交核对

四项均从 `586cc8b` 开出。按 `git log --first-parent`，端口提交 `bf21497` 直接位于主线上，是 session51 文档提交 `e353e51` 的父提交。随后依次合入服务、连通性和传输，表中这三行的分支提交均为相应合并提交的第二父提交。四项各涉及一个 `ops-ssh` 模块、一份新增集成测试和一份并行记录。

session52 依据上表四份并行记录和 Git 摘要整理[功能边界](#第三十一轮功能口径)，未通读源码。[验证明细](#第三十一轮巡检与主线复验)分别列出分支测试、合并后巡检和本次构建。

## 第三十轮记录与提交核对

四个分支均从 `af994af` 开出。按 `git log --first-parent`，主线在 session50 文档提交 `1ffd3e7` 后依次合入上表四项。各行分支提交均为对应合并提交的第二父提交。四次合并的文件摘要各含一个 `ops-ssh` 解析模块、一份新增集成测试和一份并行记录。

session51 依据四份并行记录与 Git 摘要整理[功能边界](#第三十轮功能口径)，未通读源码。四项沿用原查询和返回字段，单项异常均拒绝整批。[验证明细](#第三十轮巡检与主线复验)区分分支测试、合并后巡检和本次构建。

## 第二十九轮记录与提交核对

四个分支均从 `a39a96d` 开出。按 `git log --first-parent`，主线在 session49 文档提交 `bb17bff` 后依次合入上表四项。各行分支提交均为相应合并提交的第二父提交。每次合并的文件摘要均包含对应的 `ops-ssh` 模块、集成测试和并行记录。

session50 按四份并行记录和 Git 摘要整理[功能边界](#第二十九轮功能口径)，未通读源码。分支专项、整包结果、合并后巡检与本次构建[分开记录](#第二十九轮巡检与主线复验)。

## 第二十八轮记录与提交核对

四个分支均基于 `b561e01`。按 `git log --first-parent`，主线在 session48 文档提交 `8d0c7d2` 后依次合入上表四项，每行的分支提交均为对应合并提交的第二父提交。

session49 只按四份并行记录和 Git 摘要整理[功能边界](#第二十八轮功能口径)，未通读源码。各分支的专项、过滤后回归或整包结果与主线巡检、本次构建[分开记录](#第二十八轮巡检与主线复验)。

## 第二十七轮记录与提交核对

四项加固都基于 `b795b79`。按 `git log --first-parent`，容器提交 `6773bbe` 本身就在主线上，随后是 session47 文档提交 `f34d89e`。文件系统、网络接口和进程依次合入，表中这三行的分支提交分别是对应合并提交的第二父提交。

session48 按四份并行记录和 Git 摘要核对[解析边界](#第二十七轮功能口径)，未通读源码。四个 `Remote::list_*` 查询与各自的假数据集成测试共用 `parse_output(&str, i32)`，输入为 UTF-8 文本和退出码。分支测试、合并后巡检和本次复验[分开记录](#第二十七轮巡检与主线复验)。

## 第二十六轮记录与提交核对

四个分支提交都基于 `aa241cf`。按 `git log --first-parent`，主线在 `a335904` 后依次合入上表四项，每行的分支提交均为对应合并提交的第二父提交。并行记录中的提交受阻描述的是当时的工作树，无需重复合并。

session47 根据四份并行记录和 Git 提交摘要整理[功能边界](#第二十六轮功能口径)，未重新审阅源码。合并后巡检、分支专项和本次构建的结果[分开列出](#第二十六轮巡检与主线复验)。

## 第二十五轮记录与源码核对

四个功能提交的父提交均为 `783fde6`。`git log --first-parent` 显示主线在 session45 文档 `2c967b0` 后按上表顺序合并，表中各分支提交均为对应合并提交的第二父提交。逐路比对实现、测试和并行记录，共 13 个文件均与 `aa241cf` 及工作区一致。并行记录中的提交受阻情况只反映当时的工作树，四项无需重新合并。

| 功能 | 已核对的调用路径与限制 |
| --- | --- |
| [连接编辑](README.md#新建和编辑连接) | `src/Dialogs.tsx` 的 `Editor` 渲染和提交共用 `src/profileValidation.ts` 的 `validateProfile`。无有效副本或正在保存时不调用 `save_server`。桌面依次经过 `ensure_idle`、`Store::save` 和 `save_profile`，仍会校验用户名、主机、私钥路径和引用关系 |
| [MCP 核心](README.md#mcp-核心与服务接入范围) | `crates/ops-core/src/mcp.rs` 的 `validate` 和 `classify` 共用工具匹配与参数校验。`crates/ops-mcp/src/main.rs` 的 `serve` 仍从 `read_frame` 取帧并解码为 `serde_json::Value`，由 `respond`、`tool_call`、`call` 分发，使用 `negotiate`、`validate`，未使用 `classify` |
| [共享审计](README.md#审计文件的大小与读取) | 桌面与 MCP 共用 `crates/ops-ssh/src/audit.rs`。广播名单由 `Target::broadcast` 合并，导入摘要由 `Event::new` 组装。`append` 在加锁前用 `Event::line` 校验整行，`read` 在锁内取两代字节、锁外逐行解码。事件字段与文件名不变 |
| [WSL 列表](README.md#发行版列表解析) | `src-tauri/src/main.rs` 的 `local_wsl::distros` 调用 `decode_list`，单独处理英中未安装提示，再把普通列表交给 `crates/ops-core/src/wsl.rs` 的 `parse_distros`。`parse_distros_bytes` 仅为新增核心入口。`src/WslDocker.tsx` 依据 `src/wslDocker.ts` 的 `distroState` 决定是否自动查询 |

四项均未扩展 MCP 权限，未添加命令、依赖或桌面 IPC。具体规则见[第二十五轮功能口径](#第二十五轮功能口径)。

## 第二十四轮记录与源码核对

四个功能提交的父提交均为 `73ca276`。`git log --first-parent` 显示指标趋势 `452d6a8` 直接在主线上，随后是 session44 文档 `8cea4c3`。端口、会话快照、WSL 与 Docker 依次合并，三个合并提交的第二父提交见上表。逐路比对组件、计算模块、专项测试和并行记录，共 16 个文件均与 `783fde6` 及工作区一致。并行记录中的本地提交失败描述各工作树当时的状态，四项无需重新合并。

| 功能 | 源码与数据范围 |
| --- | --- |
| [指标趋势分析](README.md#指标趋势分析) | `Metrics.tsx` 在 `HistoryExport` 之后、`HistoryEpisodes` 之前渲染 `HistoryTrend`。`metricTrend.ts` 读取 `metricReport.rows` 中的时间与三项使用率，复用 `metricGaps` 的中位间隔。实时明细不参与计算 |
| [绑定风险与多绑定](README.md#绑定风险与多绑定) | `Ports.tsx` 用 `portSummary.ts` 的 `summarizePorts` 先建立完整快照的多绑定索引，再由 `filterSummaryPorts`、`filterPorts` 和 `sortPorts` 筛选排序。列表和 `portsCsv` 共用 `matches` |
| [会话快照汇总](README.md#会话快照汇总) | `SessionSnapshot.tsx` 的 `useSessionSnapshot` 在 React 提交后发布条数、成功时间和忙碌、失败标记。`SnapshotTime` 按成功时刻的 Date 对象找到会话。`snapshotSummary.ts` 复用 `snapshotAge` 分级，`snapshotSummaryText` 生成复制文本 |
| [发行版与容器状态汇总](README.md#发行版与容器状态汇总) | `WslDocker.tsx` 将两份完整快照交给 `wslDockerSummary.ts`。名称搜索后用 `filterDistroState`，容器搜索和分组后用 `filterDockerState`，再调用 `sortWslContainers`。操作目标由 `selectedDistro` 和点击的原容器行决定 |

四项只在前端复用已读数据，未新增后端命令、主机查询、轮询、持久化、审计或 MCP 权限。桌面复制摘要由用户主动触发。详见[第二十四轮功能口径](#第二十四轮功能口径)。

## 第二十三轮记录与源码核对

四个功能提交均从 `e0be8ee` 分出。`git log --first-parent` 显示，主线在 session43 文档 `cd294c6` 之后依次合入磁盘、网络接口、审计分类、主机指纹。表中各合并提交的第二父提交对应功能提交。逐路比对组件、汇总模块、新增测试和并行记录，共 16 个文件，均与 `73ca276` 及当前工作区一致。并行记录末尾的提交失败只描述当时的工作树，四项无需重新合并。

| 功能 | 汇总、筛选和下载使用的数据 |
| --- | --- |
| [磁盘容量汇总](README.md#磁盘容量汇总) | `Disks.tsx` 将最近成功的完整快照交给 `diskSummary.ts` 的 `summarizeDisks`。`matchingDisks` 先调用 `filterGroupedDisks` 再调用 `sortDisks`，列表和 `diskCsv` 共用结果 |
| [接口与地址汇总](README.md#接口与地址汇总) | `Interfaces.tsx` 通过 `interfaceSummary.ts` 的 `summarizeInterfaces` 统计完整快照。`filterSummaryInterfaces` 按接口筛选，`sortInterfaces` 排序后由 `interfaceCsv` 展开全部地址 |
| [主机指纹状态汇总](README.md#主机指纹状态汇总) | `Fingerprints.tsx` 以 `index.values()` 和 `pinned` 构造完整列表。`fingerprintSummary.ts` 的 `fingerprintSummary` 统计全库，异常数控制写入。`fingerprintList`、`filterFingerprintSummary` 和 `sortFingerprints` 依次决定列表与两种导出的行序 |
| [审计分类汇总](README.md#审计分类汇总) | `AuditLog.tsx` 用 `auditCategorySummary.ts` 的 `auditCategorySummary` 统计 `snapshot.events`。`filterAudit` 与 `filterAuditGroup` 依次筛选，`sortAudit` 排序后供分页和两种明细下载使用。`auditSummaryCsv` 仍用全量汇总 |

四项均在前端复用已有数据，未新增后端命令、联网请求、审计写入、持久化或 MCP 权限。详见[第二十三轮功能口径](#第二十三轮功能口径)。

## 第二十二轮记录与源码核对

四个功能提交的父提交均为 `09edd0d`。按 `git log --first-parent`，容器提交 `8c53b8a` 直接在主线上，其后是 session42 文档 `0c07c59`，再依次合入进程、传输和连通性。后三次合并的第二父提交与表中对应。逐路核对了组件、纯函数、新增测试和并行记录，共 16 个文件，均与 `e0be8ee` 及当前工作区一致。四份记录末尾的提交失败只描述当时的工作树，无需重新合并。

| 功能 | 从快照到列表与下载 |
| --- | --- |
| [进程资源汇总](README.md#进程资源汇总) | `Processes.tsx` 用 `processSummary.ts` 的 `summarizeProcessResources` 处理完整快照，`processIssues` 取 `filterProcesses` 的全量计数。`filterProcessResources` 继续筛选搜索与状态的匹配行，匹配排名独立于 `sortProcesses`，表格和 `processCsv` 共用排序结果 |
| [容器状态组合汇总](README.md#容器状态组合汇总) | `Containers.tsx` 用 `containerSummary.ts` 的 `summarizeContainers` 生成交叉表和选项。`filterSummaryContainers` 复用 `containerList` 与 `filterContainerHealth`，再按原始状态、仓库、映射筛选。`sortContainers` 决定列表与 `containerCsv` 的行序 |
| [传输队列当前结果汇总](README.md#传输队列当前结果汇总) | `Transfers.tsx` 把 `transferList` 筛选、`sortTransfers` 排序后的 `matches` 交给列表、`transferSummary.ts` 的 `summarizeTransfers` 和 `transferCsv`。顶部状态按钮仍用 `transferExport.ts` 的 `transferSummary` 处理全队列计数 |
| [连通性检测汇总](README.md#连通性检测汇总) | `Reachability.tsx` 把 `reachabilityView` 补齐的完整视图交给 `reachabilitySummary.ts` 的 `reachabilitySummary`，另用 `expiredReachabilityCount` 统计过期数。`filterReachabilityRows` 与 `filterReachabilityBands` 只决定列表和 `reachabilityViewCsv` 的匹配行 |

四项均在前端复用已有数据，未新增后端命令、远端请求、审计字段、持久化或 MCP 权限。连通性的本地计时只更新过期提示。详见[第二十二轮功能口径](#第二十二轮功能口径)。

## 第二十一轮记录与源码核对

四个功能提交的父提交均为 `b9ce5b3`。主线先纳入第二十轮文档 `bb6ac4b`，再按上表顺序合并四路。已核对 `git log`、各合并提交的第二父提交及文件差异。每路组件、纯函数、专项测试、并行记录各一份，与 `09edd0d` 和本次工作区内容一致，共 16 个文件，覆盖 `bb6ac4b..09edd0d` 全部变更。分支记录中的未提交状态只描述当时的工作树，无需重复合并。

| 功能 | 主线实现与数据范围 |
| --- | --- |
| [审计按日趋势](README.md#审计按日趋势) | `AuditLog.tsx` 在 `read_audit` 成功时保存 `loadedAt`，把 `snapshot.events` 和该时刻传给 `auditTrend.ts` 的 `auditTrend`。明细筛选时钟 `now` 独立更新。汇总 CSV 仍由 `auditSummary.ts` 生成。 |
| [网卡地址分类](README.md#网卡地址分类) | `Interfaces.tsx` 对完整快照调用 `interfaceAddress.ts` 的 `summarizeInterfaceAddresses`。`filterInterfaces` 先取关键词、仅 UP 与地址族交集，`filterInterfaceAddresses` 再按接口筛分类。`sortInterfaces` 的结果同时供列表和 `interfaceCsv` 使用。 |
| [端口协议与绑定汇总](README.md#端口协议与绑定汇总) | `Ports.tsx` 用 `portSummary.ts` 的 `summarizePorts` 处理完整快照。`filterSummaryPorts` 先排除不匹配的版本、端口段和细分绑定，再经 `filterPorts` 和 `sortPorts` 得到列表与 `portsCsv` 共用的行。 |
| [服务状态组合汇总](README.md#服务状态组合汇总) | `Services.tsx` 调用 `serviceSummary.ts` 的 `serviceCombinationSummary` 统计完整快照，`runningPercent` 复用 `serviceList` 的全量计数。`filterServiceCombination` 筛选状态和搜索的匹配项，`sortServices` 决定列表与 `serviceCsv` 的行序。 |

四项只在前端处理已读数据，未新增 IPC、远端请求、轮询、审计字段、持久化或 MCP 权限。各项计数和筛选边界见[第二十一轮功能口径](#第二十一轮功能口径)。

## 第二十轮记录与源码核对

四个功能提交都基于 `e510720`，在第十九轮文档提交 `f39e3f1` 后依次合并。已按 `git log` 核实上表四次合并的第二父提交。每路组件、纯函数、测试和分支记录与 `b9ce5b3` 逐文件相同，四路共 16 个文件，覆盖 `f39e3f1..b9ce5b3` 的全部改动。分支记录中的 Git 只读和未提交描述各自当时的工作树。四项均复用已有数据和接口，未增设后端命令、远端探测、轮询、审计字段、持久化或 MCP 权限。

| 功能 | 主线实现与数据范围 |
| --- | --- |
| [转发风险检查](README.md#转发风险检查) | `Forwards.tsx` 调用 `forwardHealth.ts` 的 `forwardHealth` 合并快照、索引监听端点并统计当前连接。`filterForwardHealth` 用处理过的异常字段搜索，叠加风险和原三键排序后按 ID 取回原规则。启停、编辑、删除和 JSON 使用原对象。 |
| [连通性延迟分级](README.md#连通性延迟分级) | `Reachability.tsx` 把 `reachabilityView` 补齐的全库行交给 `reachabilityBands.ts` 的 `reachabilityBandSummary`。状态和搜索经 `filterReachabilityRows` 筛选排序后，`filterReachabilityBands` 保序取交集，列表和 `reachabilityViewCsv` 共用结果。 |
| [磁盘挂载分类](README.md#磁盘挂载分类) | `Disks.tsx` 用 `diskGroup.ts` 的 `summarizeDiskGroups` 汇总完整快照。`filterGroupedDisks` 复用 `filterDisks` 的使用率计数和搜索，再筛分类。`sortDisks` 只排一次，列表与 `diskCsv` 共用结果。 |
| [指标超限时段](README.md#指标超限时段) | `Metrics.tsx` 的 `MetricPanel` 用 `metricReport.rows` 计算 `metricGaps`，供数据质量和 `HistoryEpisodes` 共用。`LimitDialog` 通过按后端对象隔离的内存快照同步阈值。`metricEpisodes.ts` 逐项计算，结果不进入区间统计、CSV、汇总 JSON 或实时告警。 |

## 第十九轮记录与源码核对

四个功能提交都基于 `54df241`，主线在 `2bd49a9` 之后依次合并。逐路比对了组件、纯函数、新增测试和并行记录，四组共 16 个文件与 `e510720` 一致，覆盖 `2bd49a9..e510720` 的全部差异。并行记录中的只读 Git 和提交失败描述的是当时的工作树，四项均已在主线。四项复用原有输入结果或快照，没有新增 IPC、远端查询、持久化、审计字段或 MCP 权限。

| 功能 | 主线实现与关键边界 |
| --- | --- |
| [广播命令历史](README.md#广播命令历史) | `App.tsx` 在弹窗外调用 `useBroadcast`。`BroadcastPanel.tsx` 在 `dispatchBroadcast` 处理完所有目标后，将成功入队数传给 `broadcastHistory.ts` 的 `recordBroadcast`。关闭结果或切换活动标签都保留广播历史。终端搜索历史仍按活动会话隔离。 |
| [容器健康](README.md#容器健康档位筛选) | `Containers.tsx` 用 `containerHealth.ts` 的 `containerHealthCounts` 统计完整快照的 `status`。`containerList` 先按 `group` 和关键词筛选，再经 `filterContainerHealth`、`sortContainers` 得到列表与 CSV 共用的 `matches`。状态排序取 `state`。本机 WSL/Docker 面板未变。 |
| [指标缺口](README.md#指标采样缺口) | `Metrics.tsx` 的 `HistorySummary` 只把 `metricReport.rows` 的时间戳交给 `metricGaps.ts`。质量统计去重不改动原行、图表断线规则或两种导出。区间统计的使用率仍取全时段样本，汇总与 JSON 用已加载趋势点。 |
| [传输 ETA](README.md#传输剩余时间与速度) | `Transfers.tsx` 的 `useTransfers` 仅在接纳最新响应时调用 `transferEta.ts` 的 `smoothTransferSpeeds`。单项取任务 ID 对应的速度，`queueEta` 取未筛选的 `rows`。排序和筛选不产生新速度样本，轮询、冲突处理和执行顺序未改。 |

## 第十八轮记录与源码核对

两路均基于 `7038035`。各自的组件、纯函数、测试及并行记录与合入版本一致，共 8 个文件。旧轮次的连通性列表与导出范围、搜索条布局以本轮为准。

- [连通性汇总](README.md#连通性汇总与导出)由 `reachabilityView` 补齐连接，`reachabilitySnapshot` 仅按完成数算占比。非法阶段归未发起，结束但 `reachable` 非布尔值归未知。`filterReachabilityRows` 对非法筛选回退全部并保留关键词，未完成项清除旧回复后参与搜索与排序。列表和 `reachabilityViewCsv` 共用 `matches`。
- [终端搜索历史](README.md#终端搜索历史)由 `TerminalSearch` 持有，`App.tsx` 用 `key={current}` 隔离。`recordSearch` 先截取再去重，`navigateHistory` 保留草稿。`FindBar` 关闭后重置搜索选项。统计在内容宽度不超过 640 像素时换行，360 像素及以下收紧控件。
- `scripts/test-shortcuts.mjs` 原用例有两处过期断言。窗口处理器跳过搜索条外的输入框、文本区、下拉框和可编辑区域，当前终端文本区例外。`.terminal-find` 内允许搜索框和历史下拉。输入框先排除已处理事件、组字、键码 229 和未提交的组字草稿，再分流历史键与 Enter。未改应用源码。

## 第十七轮记录与源码核对

四个功能提交都基于 `b7cc97a`。本轮逐一比对各路组件、筛选函数、专项测试和并行记录，每路 4 个文件与 `7038035` 一致，合计 16 个文件，互不重叠，正好覆盖 `6d63515..7038035`。各路记录中的待收取文件、只读 Git 和 Vite 临时加载器反映分支当时的环境。主线已合并，使用默认构建脚本。

| 范围 | 主线依据 | 数据流与边界 |
| --- | --- | --- |
| [快速连接](README.md#快速连接范围与操作) | `App.tsx`、`QuickConnect.tsx`、`quickConnectSummary.ts`、`quickConnectFilter.ts`、`quickConnectSort.ts` | `ranked` 是完整默认排名，`openIds` 取未断开标签的连接 ID 集合。`quickConnectScopes` 取全量汇总，`filterQuickConnect` 先沿用分组与多词匹配，再限制范围。`sortQuickConnect` 的结果决定高亮、回车、点击和页脚提示。 |
| [侧栏](README.md#侧栏连接范围) | `App.tsx`、`connectionFilter.ts`、`connectionList.ts`、`connectionSummary.ts`、`api.ts` | `filterConnections` 从 `ranked` 统计所有选项，只把 `matches` 交给 `serverSections`。`updateFilters` 展开分组。`ServerList`、`connectionCsv` 和检测全部仍取 `servers`，快速连接仍取 `ranked`。 |
| [个人片段](README.md#按说明筛选个人片段) | `SnippetLibrary.tsx`、`snippetFilter.ts`、`snippetStats.ts`、`snippetSort.ts`、`snippetFavorites.ts`、`snippet.ts` | `filterSnippets` 分开返回个人匹配项和示例。前者经 `sortSnippets` 后可用 `favoritesFirst` 稳定分组。`snippetSummary`、收藏清理、导入查重、JSON 和目录 CSV 始终读取完整 `rows`。 |
| [设置](README.md#筛选设置项) | `SettingsPanel.tsx`、`settingsChanged.ts`、`settingsSearch.ts`、`settings.ts`、`settingsIo.ts` | `filterSettings` 以生效的 `settings` 和 `palette` 计算整份 `changed`，按开关限制 `matchingSettings` 返回的 `matches`。`apply` 在写入成功后更新基准。导出和导入预览使用生效值，筛选不参与序列化。 |

四项筛选只改变前端显示，不增加远端请求、IPC、审计、持久化或 MCP 权限。具体边界见[第十七轮筛选口径](#第十七轮筛选口径)。

## 第十六轮记录与源码核对

四个功能提交均基于 `d4e5fbf`。逐个比对各自的面板、筛选函数、专项测试和并行记录，每路 4 个文件均与 `b7cc97a` 一致，互不重叠，合计 16 个文件，正好覆盖 `ae3e4d7..b7cc97a`。并行记录中的待收取、Git 只读、Bun 兼容运行和 Vite 临时加载器描述各路当时的环境。主线已合并，使用现有 Node 和默认构建脚本即可。

| 范围 | 主线依据 | 数据流与边界 |
| --- | --- | --- |
| [文件系统](README.md#远程文件系统容量) | `Disks.tsx`、`diskFilter.ts`、`diskList.ts`、`diskSort.ts`、`diskExport.ts`、`crates/ops-ssh/src/filesystems.rs` | 面板从 `diskList.ts` 复用 90% 常量。由 `filterDisks` 计数和筛选，再用 `sortDisks` 排一次，列表与 `diskCsv` 共用结果。`diskTotals` 直接按完整快照累加 KiB。未知档只处理前端意外输入，桌面端仍校验整批数据。 |
| [网络接口](README.md#远程网络接口) | `Interfaces.tsx`、`interfaceFilter.ts`、`interfaceSort.ts`、`interfaceExport.ts`、`crates/ops-ssh/src/interfaces.rs` | `filterInterfaces` 按地址数组是否为空计接口，`interfaceSummary` 累加地址条目。先对匹配接口排序，再由 `interfaceCsv` 展开两族地址。显示和按地址数排序时均保留该接口的全部地址。 |
| [SFTP 文件浏览](README.md#按类型和名称筛选) | `Panels.tsx`、`fileFilter.ts`、`fileSort.ts`、`fileListSummary.ts`、`crates/ops-ssh/src/lib.rs` | `filterFiles` 的匹配项经 `sortFiles` 后交给表格和清单。`fileListSummary` 取完整已加载目录。`fileSelection` 按原目录取可勾选项和已选项，只用匹配集计算隐藏数。单行下载传该行，批量下载传全部已选普通文件。 |
| [审计日志](README.md#审计汇总与明细导出) | `AuditLog.tsx`、`auditFilter.ts`、`auditSort.ts`、`auditSummary.ts`、`crates/ops-ssh/src/audit.rs` | `auditSourceKey` 统一来源分组，`auditSource` 提供标签。`filterAudit` 后按 `sortAudit` 排序，明细下载在分页前取数，原始来源字段不改写。`auditSummary` 始终读 `snapshot.events`。 |

四项都在前端内存处理。筛选、排序、清除条件和导出不增加远端请求、IPC、审计、持久化或 MCP 权限。SFTP 的路径提交、刷新和实际传输仍走原调用。

## 第十五轮记录与源码核对

四项功能均以 `8ad9570` 为基线，分别由 `6914dfc`、`4519657`、`26c1b55` 和 `4c04ae4` 完成，并在当前主线 `d4e5fbf` 合入。每路均为四个文件，包含面板、纯函数、专项 Node 测试和并行记录，范围互不重叠。合并后逐项对照组件调用、匹配数组、排序副本、分页、导出和空态，未发现并行记录与主线实现的口径差异。四项都只在前端内存处理，没有新增 IPC、持久化、审计或 MCP 权限。

| 范围 | 主线依据 | 核对结果 |
| --- | --- | --- |
| [OpenSSH 预览排序](README.md#预览汇总与清单) | `SshConfigPanel.tsx`、`sshConfigSummary.ts`、`sshConfigSort.ts` | 完整预览先按状态和警告筛选，再按原序、最终名称、主机地址或四组状态排序，最后每页 80 行。显式排序使用副本，同值和空值组双向稳定。列表、页脚和七列 CSV 保留原始下标，CSV 覆盖所有匹配页，隐藏的可导入项仍可全选和确认。 |
| [监听端口筛选](README.md#远程监听端口) | `Ports.tsx`、`portFilter.ts`、`portList.ts`、`portRisk.ts`、`portSort.ts` | 协议、绑定范围和端口/地址/可见进程关键词在同一套接字上取交集。TCP、UDP、其他协议以及全部地址、仅本机、其他范围的计数来自完整快照，意外协议不会进入 TCP/UDP 暴露面汇总。筛选后的行同时供排序和六列 CSV，清除按钮分别或一次清空条件，空快照和零匹配都禁用排序和下载，旧快照失败时仍可操作。 |
| [进程状态筛选](README.md#远程进程状态) | `Processes.tsx`、`processFilter.ts`、`processList.ts`、`processSort.ts`、`processExport.ts` | 只看 `STAT` 首字符，`R/S/D/Z/T/t` 分别归运行、睡眠、不可中断、僵尸、停止，其余含未知和空值归其他。状态下拉计数和总数取完整快照，显示集合是状态与名称/用户/PID 字面关键词交集，排名、表格排序和九列 CSV 都只取该集合。零匹配可清除两项条件，刷新失败保留旧快照。 |
| [WSL/Docker 容器排序](README.md#windows-本机-wsl-与-docker) | `WslDocker.tsx`、`wslDockerFilter.ts`、`wslDockerSort.ts`、`wslDocker.ts` | 默认保留筛选结果的运行中优先、名称自然序和完整 ID 收尾。名称、完整镜像和七种 Docker 状态可双向排序，未知非空状态在已知状态后自然排序，空值稳定置尾，同值保留输入顺序。排序只改当前匹配显示，状态计数、关键词、刷新、日志对象和完整 ID 不变，切换发行版或重开恢复默认。 |

四项的假数据专项测试分别为 13/13、13/13、13/13 和 16/16，已包含三键或多条件交集、未知值、空快照、零匹配、分页或 2,048 条上限、排序与 CSV 行序等边界。桌面、真实主机、原生文件选择器、实际下载落盘和 Windows WSL/Docker 尚未验收。

## 第十四轮记录与源码核对

四个功能提交均基于 `27bfbb7`。按各自的提交清单与 `8ad9570` 比对，每路 4 个文件内容一致且互不重叠，合计 16 个文件，恰为 `c58238f..8ad9570` 的全部变更。并行记录中的 Git 只读、待收取文件、临时 Vite 加载器及浏览器依赖缺失只描述各路当时环境。主线无需重新收取或合并。

| 范围 | 主线依据 | 核对结果 |
| --- | --- | --- |
| [快速连接](README.md#连接收藏最近使用与快速连接) | `App.tsx`、`connectionList.ts`、`quickConnectSummary.ts`、`quickConnectSort.ts`、`QuickConnect.tsx` | `ranked` 供全量汇总和分组选项使用。先筛选再排序，`active`、上下键、回车和点击都从 `rows` 取目标 |
| [个人片段](README.md#个人片段排序) | `SnippetLibrary.tsx`、`snippetSort.ts`、`snippetFavorites.ts`、`snippetStats.ts` | 搜索后调用 `sortSnippets`，再按开关调用 `favoritesFirst`。汇总、导入查重、JSON 和 CSV 全部读取 `rows` |
| [服务日志](README.md#查看服务日志) | `Services.tsx`、`serviceList.ts`、`journalFilter.ts`、`journalExport.ts`、`scripts/check-services.mjs` | `allLines` 供分级统计，`lines` 供行数、列表、复制与两种下载。原脚本正确检查了日志面板本身的溢出 |
| [设置项](README.md#筛选设置项) | `SettingsPanel.tsx`、`settingsSearch.ts`、`settings.ts`、`settingsIo.ts` | `matchingSettings` 只控制编辑项显示。草稿、校验、保存、导入预览、导出和重置均独立于可见集合 |

**实测与并行记录的差异**　日志读取成功但返回零行时仍有 `snapshot`。五项计数都是 0，级别开关仍可操作，复制、TXT 和 CSV 禁用。无成功快照、正在读取或复制时才禁用级别开关。主线按现有行为记录，未改动数据处理或禁用条件。

**主线修复**　仅调整 `src/Services.tsx` 内 `Journal` 的布局。搜索和匹配数同行，五个级别按钮复用 `range` 等宽排列，计数放在名称下方。行数和两个下载按钮同行，「导出匹配行」移至悬停提示，保留下载图标、格式名、无障碍名称和敏感信息警告。收紧标题及错误提示留白。未改 `journalFilter.ts`、检查脚本、超时、列表最小高度或共享样式。

## 第十三轮记录与源码核对

四个功能提交均基于 `00ae37c`。按各自的提交清单与 `27bfbb7` 比对，每路 4 个文件内容一致且互不重叠，合计 16 个文件，恰为 `1d3c3f4..27bfbb7` 的全部变更。各路记录中的 Git 只读、待收取文件和临时 Vite 加载器只描述当时的独立环境，主线无需重新收取或合并。

| 范围 | 主线依据 | 核对结果 |
| --- | --- | --- |
| [连通性汇总](README.md#连通性汇总与导出) | `Reachability.tsx`、`reachabilityExport.ts`、`reachabilitySort.ts` | 汇总先取完整快照，`filterReachability` 之后才排序。列表和 `reachabilityCsv` 共用 `matches` |
| [本机 WSL 与 Docker](README.md#windows-本机-wsl-与-docker) | `WslDocker.tsx`、`wslDocker.ts`、`wslDockerFilter.ts`、`preview.ts` | `selectedDistro` 用全部发行版。容器筛选随 `DistroPanel` 保留或重置，计数先于关键词匹配 |
| [终端搜索](README.md#终端内搜索) | `TerminalSearch.tsx`、`findMatches.ts`、`searchSummary.ts` | 在逻辑行检查两侧字符，物理单元格确定高亮和行号。选项切换沿用当前序号，只有改词主动归零 |
| [广播目标](README.md#筛选与勾选广播目标) | `BroadcastPanel.tsx`、`broadcastTargetFilter.ts`、`broadcast.ts`、`broadcastReport.ts` | 草稿列表用 `visible`，勾选按会话 ID 更新。核对用完整 `broadcastTargets(tabs,checked)`，报告用整批结果 |

## 第十二轮记录与源码核对

四个功能提交都基于 `c25eef1`。逐个取提交文件清单与 `00ae37c` 比对，分别为 10、4、4、4 个文件，内容一致且互不重叠，合计 22 个文件，恰为 `d5bea45..00ae37c` 的全部变化。各路记录中的 Git 只读、待收取文件和 Vite 临时加载器属于各自当时的环境。四路已进入主线，无需重新收取。

| 核对范围 | 主线依据 | 结论 |
| --- | --- | --- |
| 本机 WSL | `App.tsx`、`WslDocker.tsx`、`wslDocker.ts`、`api.ts`、`preview.ts`、`src-tauri/src/main.rs`、`crates/ops-core/src/wsl.rs` | 底栏和独立对话框对应四条本机命令。区分真实 Windows 调用、其他平台提示和浏览器内存演示。核对启动条件、固定参数、编码、限额和日志显示 |
| 进程 | `Processes.tsx`、`processList.ts`、`processSort.ts`、`processExport.ts` | 先由匹配集计算排名，表格和 CSV 共用排序后的 `matches`。进程名取收到的 `comm`，内存并列比较精确 RSS |
| 磁盘 | `Disks.tsx`、`diskList.ts`、`diskSort.ts`、`diskExport.ts` | 先筛选再按原始字段排列，整数 KiB 独立于格式化。列表和 CSV 共用 `matches`，计数和总量按完整快照逐挂载点计算 |
| 审计 | `AuditLog.tsx`、`auditFilter.ts`、`auditSort.ts`、`auditSummary.ts`、`crates/ops-ssh/src/audit.rs` | 读取端按毫秒倒序，同毫秒后追加的在前。默认保留读取顺序，显式排序不更新筛选时刻。明细导出在分页之前取数，汇总直接用 `snapshot.events` |

## 第十一轮及界面改版核对

四条排序提交的基线均为 `7830e6b`。逐条按提交文件清单与 `c25eef1` 比对，每路 4 个文件均一致，共 16 个文件，恰为 `2c0b790..5a45ea0` 的全部变化。UI 提交 `8165e83` 的 17 个文件与主线一致。各路记录中的 Git 只读、待收取文件、共享依赖和临时加载器处理均属当时的独立环境，主线无需重新收取或合并。

| 核对范围 | 主线依据 | 核对结果 |
| --- | --- | --- |
| 端口与服务 | `Ports.tsx`、`portList.ts`、`portSort.ts`、`portRisk.ts`、`Services.tsx`、`serviceList.ts`、`serviceSort.ts`、`serviceExport.ts` | 端口默认按端点和进程排序，服务默认按快照原序。各自的列表和 CSV 共用 `matches`，全量计数、服务日志入口和请求逻辑独立 |
| 转发与指纹 | `Forwards.tsx`、`forwardList.ts`、`forwardSort.ts`、`Fingerprints.tsx`、`fingerprintList.ts`、`fingerprintSort.ts` | 转发先合并规则再筛选和排序，指纹先从完整索引生成地址和核验结果。导出均复用排序后的匹配行，状态不可用与缺项有别 |
| 工作区 | `App.tsx`、`Icon.tsx`、`Panels.tsx`、`Metrics.tsx`、`Reachability.tsx`、`style.css` | 核对顶栏按钮名和提示、窄窗布局、当前标签与菜单滚入视野、连接清单、目录汇总、历史汇总与导出。监控刷新时间移至标题旁，趋势填色保留断采空隙 |
| 主题 | `SettingsPanel.tsx`、`settings.ts`、`settingsIo.ts`、`themes.css`、`Terminal.tsx`、`scripts/check-settings.mjs` | 核对四个本地配色标识与两种设置值的映射、读写异常、导入与重置、终端初始值和原实例更新 |

## 第十轮记录与源码核对（保留）

四条功能提交均基于 `9ff4edc`。按各自提交的文件清单与 `7830e6b` 比对，每路 4 个文件均一致，合计 16 个文件，恰为 `0dd3970..7830e6b` 的全部变更。各路记录中的 Git 只读、待收取文件和构建加载器调整只描述当时的独立环境。第九轮文档与第十轮功能都已进入主线，无需重新合并。

| 并行记录 | 主线核对点 | 结果 |
| --- | --- | --- |
| `container-sort.md` | `Containers.tsx`、`containerList.ts`、`containerSort.ts`、`containerExport.ts`、`test-container-sort.mjs` | 默认取已分组的字典序，显式排序重排匹配副本。列表与下载共用 `matches`，统计仍用完整计数 |
| `interface-sort.md` | `Interfaces.tsx`、`interfaceList.ts`、`interfaceSort.ts`、`interfaceExport.ts`、`test-interface-sort.mjs` | 搜索后按 `up` 过滤，按 `operState` 等键排序。汇总直接取 `snapshot.rows`，仅 CSV 展开地址 |
| `snippet-favorites.md` | `SnippetLibrary.tsx`、`snippetFavorites.ts`、`snippet.ts`、`snippetStats.ts`、`preview.ts`、`store/snippets.rs`、`test-snippet-favorites.mjs` | 新建分配 UUID，编辑保留 ID。收藏优先只重排个人搜索结果，导出、汇总和查重直接取 `rows`。星标在编辑按钮之前 |
| `transfer-sort.md` | `Transfers.tsx`、`transferList.ts`、`transferSort.ts`、`transferExport.ts`、`previewTransfers.ts`、`test-transfer-sort.mjs` | 列表和 CSV 共用已排序的 `matches`。首项冲突取 `rows.find`，已传字节按整队统计，进度条沿用快照 |

**第十轮修复**　在 `src/Containers.tsx` 把匹配数和排序按钮并排，当前方向由箭头和无障碍名称标明，默认规则见按钮提示。`src/Interfaces.tsx` 与容器共用搜索行布局。`src/style.css` 只调整这两个面板，在高度不超过 580 像素时收紧标题、提示、搜索和计数区。保留完整告警、时间、排序按钮和列表滚动。未改 `scripts/check-*.mjs`、`scripts/snapshot-layout.mjs` 或列表最小高度。

**片段检查过期**　新建时已能填入名称并保存。旧检查的两处 `.snippet-actions button` 都点中了新增的第一个按钮「收藏片段」，因此没有打开编辑器，下一步才在 `form label:first-child input` 超时。只把本地 `.local/browser/snippets-check.mjs` 的两处点击改为精确匹配 `aria-label="编辑 Test"` 和 `aria-label="编辑 Own"`，保留原来的输入框选择器、等待时限和断言。该脚本由 Git 忽略，不提交。其他环境若沿用旧脚本，需同步这两处定位。`src/SnippetLibrary.tsx` 未改。

## 第九轮记录与源码核对（保留）

第九轮四条功能提交都基于 `c8bcfa6`。按各自提交的文件清单与 `9ff4edc` 比对，四路各 4 个文件均与主线一致，合计 16 个文件，恰为 `a5ad6b4..9ff4edc` 的全部变更。并行记录中的 Git 只读和待收取文件描述的是各路当时的情况，主线无需重新收集或合并。

四份记录的功能描述与主线实现一致。以下为核对依据和容易混淆的边界。各路的单独构建、模拟和提交尝试仅作历史记录。

| 并行记录 | 主线核对点 | 核对结果 |
| --- | --- | --- |
| `shortcuts.md` | `App.tsx`、`shortcuts.ts`、`Dialogs.tsx`、`test-shortcuts.mjs` 及各面板按键处理器 | 清单、分组、平台显示、筛选及 Esc 场景吻合。指纹限制看是否正在核对，已固定指纹不妨碍打开。连通性汇总独立挂载，帮助另查 `dialog[open]` |
| `file-sort.md` | `Panels.tsx`、`fileSort.ts`、`fileListSummary.ts`、`test-file-sort.mjs`、`preview.ts` 与桌面列表和入队实现 | 表格顺序、CSV、占比和勾选范围吻合。原序取 `Listing.files`，桌面 `list_files` 返回前已按目录优先、名称升序排列。前端接受有效负时间，桌面 `modified` 为 `Option<u64>` |
| `split-presets.md` | `TerminalArea.tsx`、`splitPresets.ts`、`terminalLayout.ts`、`Terminal.tsx`、`test-split-presets.mjs` | 档位、分隔条尺寸、最小宽高、容差、选中与聚焦逻辑吻合。预设与拖动共用几何限制，切换窗格不交换位置。实际排版、点击命中及 PTY 同步待验 |
| `snapshot-age.md` | `SessionSnapshot.tsx`、`snapshotAge.ts`、`Services.tsx` 等六个列表组件、`test-snapshot-age.mjs` | 七处均用 `SnapshotTime`。六个列表的 `useSessionSnapshot` 与基线逐字一致。日志独立请求，回执优先。界面只对陈旧状态额外提示，分级不随显示取整或跨日改变 |

对照 `c8bcfa6`，四个改动组件的 `api.invoke` 调用行未变，`App.tsx` 10 处、`Panels.tsx` 3 处、`SessionSnapshot.tsx` 1 处、`TerminalArea.tsx` 0 处。四项均未新增 IPC、存储、审计或 MCP 权限。

## 第八轮记录与源码核对（保留）

**后续进展**　以下为历史记录。第二十五轮已[修复分组与标签跨字段漏报](#第二十五轮功能口径)，历史汇总的待核对项仍保留。

第八轮在 `c8bcfa6` 上只读核对 `docs/parallel/` 四份记录、对应面板、纯函数与专项测试。另沿 `api.ts`、`preview.ts`、`src-tauri/src/main.rs`、`crates/ops-core/src/lib.rs` 和 `crates/ops-ssh/src/` 查验数据来源与桌面端边界。

| 并行记录 | 主线核对点 | 结果 |
| --- | --- | --- |
| `connection-summary.md` | `App.tsx`、`connectionSummary.ts`、`connectionList.ts`、`test-connection-summary.mjs` | 一致。`ServerList` 取 `servers`，筛选和排序另用 `ranked`、`visible`。十列与空值、直接跳板名、导出范围和按钮状态吻合。桌面初次加载的 `desktop_profiles` 本身已排序，不能据此推断磁盘顺序 |
| `editor-validation.md` | `Dialogs.tsx`、`profileValidation.ts`、`store.rs`、`test-profile-validation.mjs` | 六项提示、提交、标签上限与去重规则吻合。孤立代理码元检查有下述跨字段例外。桌面保存仍会另查用户名、主机、路径与引用关系 |
| `history-stats.md` | `Metrics.tsx`、`historyStats.ts`、`metricsExport.ts`、`store/metrics/history.rs`、`test-history-stats.mjs` | 统计来源、精度、并列规则和 JSON 示例吻合。汇总区位置与「读取中」禁用范围见下文 |
| `terminal-export-stats.md` | `App.tsx`、`TerminalExport.tsx`、`terminalExportStats.ts`、`terminalText.ts`、`test-terminal-export-stats.mjs` | 一致。入口先拦空白快照，面板按整份保留文本计数，预览独立截短。复制、保存和审计请求未附加统计 |

**记录与实现的差异**　第九轮复读了 `profileValidation.ts` 和 `Metrics.tsx`。第十轮未改动下述两处实现。第十一轮界面改版后，历史区增加折叠入口，两项待核对问题仍保留。

- **表单边界**　`validateProfile` 先在 `rawGroup + tagText` 上检测控制字符等，再决定是否分字段检查。假数据分别给分组末尾一个孤立高代理码元 `\uD800`、标签开头一个孤立低代理码元 `\uDC00`，单独出现时各能报错。两者同时位于拼接边界时会组成一个码点，其他内容合法时实测 `issues` 为空。此为前端纯函数结果，未验证原生输入或实际保存。旧版 `organization` 也先拼接检查。
- **历史汇总**　记录称汇总在导出工具下方，实际 `HistoryExport` 先渲染 `HistorySummary`，再渲染「区间统计」「导出 CSV」「导出汇总 JSON」。`loading` 为 `!history && !issue`。尚无当前时段快照且无查询错误时提示读取中，查询失败清空快照。刷新同一时段期间不会预先清掉原快照，原有有效汇总仍可导出。旧提示「使用率按全部采样统计」适用于区间统计，新增汇总和 JSON 只按已加载点计算。

## 已运行验证与真实结果

### 第四十五轮巡检与主线复验

**合并后巡检**　按本轮交接提供的主线实跑结果，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **1,139 通过**，`ops-mcp` **24 通过**。session66 未复跑 Rust 测试。

**session66 构建**　在 `983a74b` 使用 Node.js 22.14.0、npm 10.9.2 和已有依赖，按[本工作区复验 shell](#本工作区复验-shell)限定 CPU 0，设置 `CARGO_BUILD_JOBS=1`、`npm_config_jobs=1`。离线执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，用时 6.94 秒。设置 `envFile=false`、`build.write=false`，内存中生成 6 个产物，共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。未比对 `dist/` 清单。

**分支验证**　四份记录均报告 `ops-ssh` 离线开发构建通过。各分支整包均含 84 个集成测试目标，0 失败、0 忽略、0 过滤。专项已计入各自整包。新增测试只用内存假输出或模拟读取流，整包包含既有本机回环测试。

| 分支记录 | 专项通过（单元及七轮集成） | 整包通过（单元 + 集成 + 文档） | 第七轮集成修正与扩充 |
| --- | --- | --- | --- |
| [远端容器](docs/parallel/containers-hardening7.md) | 14 + 11 + 8 + 10 + 10 + 8 + 7 + 9 = **77** | 209 + 898 + 1 = **1,108** | 2/7 → 7/7 → 9/9 |
| [文件系统](docs/parallel/filesystems-hardening7.md) | 14 + 14 + 10 + 10 + 10 + 9 + 9 + 9 = **85** | 210 + 898 + 1 = **1,109** | 1/4 → 9/9 |
| [网络接口](docs/parallel/interfaces-hardening7.md) | 14 + 14 + 14 + 13 + 11 + 11 + 12 + 12 = **101** | 209 + 901 + 1 = **1,111** | 6/12 → 12/12 |
| [进程](docs/parallel/processes-hardening7.md) | 16 + 11 + 10 + 10 + 9 + 9 + 8 + 8 = **81** | 210 + 897 + 1 = **1,108** | 2/8 → 8/8 |

**计数核对**　以[第四十四轮的 1,099 次通过](#第四十四轮巡检与主线复验)为基线。文件系统和进程各增加 1 项单测，四项集成分别增加 9、9、12、8 项，合计增加 **40** 项。推算合并后为 211 项单元、927 项集成和 1 项文档测试，共 **1,139** 项，与巡检一致。

**文档复验**　按 Git 摘要核对合并顺序与主线增量。Node.js 按 Unicode 16.0 逐个标量核对 66 个非字符，用假数据检查 JSON 转义、UTF-8 字节数、CR 与 LF 分段、512 KiB 和整数边界。仅检查文档示例，未调用 Rust 实现。恢复写权限后按实际差异复核 34 处本地链接、8 个分支算式、11 行表格、两份文档的巡检数字与 6 个构建产物的字节总数，`git diff --check` 通过。

session66 未运行 Tauri、全量 Node 或浏览器回归。默认构建落盘、原生桌面与 IPC、Windows 真机及打包安装、真实主机、实际远端 Docker、`df`、`ip`、`ps` 输出及真实数据库均未验收。Windows 打包的 GitHub Actions workflow 待用户手动添加。

### 第四十四轮巡检与主线复验

**合并后巡检**　按本轮交接提供的主线实跑结果，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **1,099 通过**，`ops-mcp` **24 通过**。session65 未复跑 Rust 测试。

**session65 构建**　重启中断的构建未取得退出码，不计入结果。恢复后在 `b85dad8` 使用 Node.js 22.14.0、npm 10.9.2 和已有依赖，按[本工作区复验 shell](#本工作区复验-shell)限定 CPU 0，设置 `CARGO_BUILD_JOBS=1`、`npm_config_jobs=1`。离线执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，用时 7.83 秒。设置 `envFile=false`、`build.write=false`，内存中生成 6 个产物，共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。未比对 `dist/` 清单。

**分支验证**　四份记录均报告 `ops-ssh` 离线开发构建通过。各分支整包均含 80 个集成测试目标，0 失败、0 忽略、0 过滤。专项已计入各自整包。新增测试只用隔离假数据、内存读写器和模拟回调，整包包含既有本机回环测试。

| 分支记录 | 专项通过（按分支统计范围） | 整包通过（单元 + 集成 + 文档） | 第六轮集成修正前后 |
| --- | --- | --- | --- |
| [本地审计](docs/parallel/audit-hardening6.md) | 原审计及六轮集成 17 + 22 + 7 + 10 + 10 + 10 + 10 = **86** | 208 + 857 + 1 = **1,066** | 6/10 → 10/10 |
| [服务日志](docs/parallel/journal-hardening6.md) | 单元及六轮集成 18 + 14 + 14 + 15 + 12 + 12 + 12 = **97** | 209 + 859 + 1 = **1,069** | 3/12 → 12/12 |
| [跳板机桥接](docs/parallel/bridge-hardening6.md) | 六轮集成 15 + 11 + 16 + 13 + 9 + 10 = **74** | 208 + 857 + 1 = **1,066** | 4/10 → 10/10 |
| [本地连接存储](docs/parallel/store-hardening6.md) | 六轮集成 14 + 11 + 12 + 11 + 11 + 10 = **69** | 208 + 857 + 1 = **1,066** | 2/10 → 3/10 → 10/10 |

**计数核对**　以[第四十三轮的 1,056 次通过](#第四十三轮巡检与主线复验)为基线。服务日志增加 1 次单测，四项集成分别增加 10、12、10、10 次，合计增加 **43** 次。推算合并后为 209 次单元、889 次集成、1 次文档测试，共 **1,099** 次，与巡检一致。桥接每轮集成通过 `#[path]` 重跑 2 项既有单测，第六轮 10 次中有 8 项新增。巡检保留重复执行次数。存储首跑误把长 ID 放进标签，修正夹具后原实现通过 3/10，余下 5 项非字符和 2 项名称回显问题修复后全部通过。

**文档示例复验**　用 Node.js 按 Unicode 16.0 逐个核对 66 个非字符和 3,769 个默认可忽略的保留码点及其 JSON 转义。内存假数据覆盖审计 1,024 字节与 64 KiB 后的非字符、5 MiB 窗口切进四字节字符、日志编号与来源分组、单行 16 KiB 和 500 条共 1 MiB、双向 16 KiB 缓冲区的前缀和余量、连接字段字节数、2 MiB 文件及逐跳名称。示例检查通过，未调用 Rust 实现。

**文档一致性**　对照 Git 摘要核对共同基线、合并顺序和第二父提交，复算上表 8 个算式、合并增量与 6 个产物的字节总数。两份根文档的巡检和构建数字一致。新增或修改行的 43 处本地链接均可定位，两张改动表格各行列数一致，原有 24 个代码块未改动。`git diff --check` 通过。

session65 未运行 Tauri、全量 Node 或浏览器回归。默认构建落盘、原生桌面与 IPC、Windows 真机及打包安装、真实主机与跳板、实际 `journalctl` 输出、真实数据库均未验收。Windows 打包的 GitHub Actions workflow 待用户手动添加。

### 第四十三轮巡检与主线复验

**合并后巡检**　按本轮交接提供的主线实跑结果，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **1,056 通过**，`ops-mcp` **24 通过**。session64 未复跑 Rust 测试。

**session64 构建**　在 `c45c131` 使用 Node.js 22.14.0、npm 10.9.2 和已有依赖，按[本工作区复验 shell](#本工作区复验-shell)限定 CPU 0，设置 `CARGO_BUILD_JOBS=1`、`npm_config_jobs=1`。离线执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，用时 17.39 秒。设置 `envFile=false`、`build.write=false`，内存中生成 6 个产物，共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。未比对 `dist/` 清单。

**分支验证**　四份记录均报告 `ops-ssh` 离线开发构建通过。各分支整包均含 76 组集成测试，0 失败、0 忽略、0 过滤。专项已计入各自整包。新增用例使用假数据、模拟读取或内存通道，整包包含既有本机回环测试。

| 分支记录 | 专项通过（单元 + 第一至六轮集成） | 整包通过（单元 + 集成 + 文档） | 第六轮集成修正前后 |
| --- | --- | --- | --- |
| [监听端口](docs/parallel/ports-hardening6.md) | 16 + 15 + 8 + 10 + 10 + 9 + 7 = **75** | 203 + 826 + 1 = **1,030** | 3/7 → 7/7 |
| [系统服务](docs/parallel/services-hardening6.md) | 15 + 13 + 12 + 11 + 10 + 9 + 8 = **78** | 203 + 827 + 1 = **1,031** | 6/8 → 8/8 |
| [连通性](docs/parallel/reachability-hardening6.md) | 19 + 8 + 8 + 12 + 9 + 9 + 9 = **74** | 203 + 828 + 1 = **1,032** | 5/9 → 9/9 |
| [SFTP 传输](docs/parallel/transfer-hardening6.md) | 42 + 10 + 11 + 9 + 8 + 6 + 4 = **90** | 205 + 823 + 1 = **1,029** | 1/4 → 4/4 |

**计数核对**　以[第四十二轮的 1,022 次通过](#第四十二轮巡检与主线复验)为共同基线。四个分支相对 202 次单元测试分别增加 1、1、1、3 次，集成测试相对 819 次分别增加 7、8、9、4 次。传输单测修正前 39/42，修正后 42/42。合计新增 6 + 28 = **34** 次。据此推算合并后 208 次单元、847 次集成、1 次文档测试，共 **1,056** 次，与巡检总数一致。

**文档示例复验**　Node.js 按 Unicode 16.0 核对 66 个非字符和 3,769 个默认可忽略的保留码点，逐个检查非字符转义解码后位于 128 字节名称末尾的样例。内存假数据另核对了端口换行、服务诊断短语后缀、4,096 行且恰好 256 KiB 的空数组、单元名和描述长度、主机名与组播前缀边界、下载文件名、截断的 UTF-8 和语言标签。示例均通过，未调用 Rust 模块。

**文档一致性**　核对四个分支的共同基线、合并顺序和第二父提交，复算上表 8 个算式、合并增量及 6 个产物的字节总数。两份根文档的巡检和构建数字一致。新增行的 37 处本地链接均可定位，3 张改动表格各行列数一致，代码围栏无改动。`git diff --check` 通过。

session64 未运行 Tauri、全量 Node 或浏览器回归。默认构建落盘、原生桌面与 IPC、Windows 真机及打包安装、真实主机与跳板、实际 `ss`、`systemctl` 输出、实际 SFTP 和真实数据库均未验收。Windows 打包的 GitHub Actions workflow 待用户手动添加。

### 第四十二轮巡检与主线复验

**合并后巡检**　按本轮交接提供的主线实跑结果，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **1,022 通过**，`ops-mcp` **24 通过**。session63 未复跑 Rust 测试。

**session63 构建**　在 `bfa4e66` 使用 Node.js 22.14.0、npm 10.9.2 和已有依赖，按[本工作区复验 shell](#本工作区复验-shell)限定 CPU 0，设置 `CARGO_BUILD_JOBS=1`、`npm_config_jobs=1`。离线执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，用时 28.92 秒。设置 `envFile=false`、`build.write=false`，内存中生成 6 个产物，共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。未比对 `dist/` 清单。

**分支验证**　四份记录均报告 `ops-ssh` 离线开发构建通过。各分支整包均含 72 个集成测试目标，0 失败、0 忽略、0 过滤。专项已计入各自整包。新增测试只用内存假输出或模拟读取流，整包含既有本机回环测试。

| 分支记录 | 专项通过（按分支统计范围） | 整包通过（单元 + 集成 + 文档） | 第六轮集成修正前后 |
| --- | --- | --- | --- |
| [远端容器](docs/parallel/containers-hardening6.md) | 单元和第六轮集成 14 + 7 = **21** | 199 + 790 + 1 = **990** | 3/7 → 7/7 |
| [文件系统](docs/parallel/filesystems-hardening6.md) | 单元和六轮集成 13 + 14 + 10 + 10 + 10 + 9 + 9 = **75** | 199 + 792 + 1 = **992** | 5/8 → 9/9 |
| [网络接口](docs/parallel/interfaces-hardening6.md) | 单元和六轮集成 14 + 14 + 14 + 13 + 11 + 11 + 12 = **89** | 198 + 795 + 1 = **994** | 3/9 → 9/9 → 12/12 |
| [进程](docs/parallel/processes-hardening6.md) | 单元和六轮集成 15 + 11 + 10 + 10 + 9 + 9 + 8 = **72** | 200 + 791 + 1 = **992** | 5/8 → 8/8 |

文件系统补测总字节数与退出码优先级后增至 9 项。网络接口首跑 2/9 含假数据误造的重复键，修正样例后以 3/9 作为改动前结果，修复后再补截断、空输出和原始字节上限三项。

**计数核对**　以[第四十一轮的 982 次通过](#第四十一轮巡检与主线复验)为共同基线。四个分支相对 198 次单元测试分别增加 1、1、0、2 次，集成测试相对 783 次分别增加 7、9、12、8 次。合计新增 4 + 36 = **40** 次。据此推算合并后 202 次单元、819 次集成、1 次文档测试，共 **1,022** 次，与巡检总数一致。

**文档示例复验**　Node.js 按 Unicode 16.0 逐一核对 3,769 个保留码点、4 个速记格式控制符和 240 个补充变体选择符的属性及 JSON 转义。内存假数据覆盖容器代理项缺字与字段长度、磁盘路径和 512 KiB 处截断的 UTF-8、70% 和 90% 附近的取整、接口说明与原始 JSON 字节数、进程名称和 72 种重复表头、分块解码及诊断示例。复算 6 个构建产物的总字节数。上述检查均通过，未调用 Rust 解析器。

**文档一致性**　对照 Git 摘要核对共同基线、合并顺序和第二父提交，复算分支表与增量的 9 个算式。两份文档的巡检和构建数字一致。新增行的 38 处链接均可定位，3 张改动表格各行列数一致，代码围栏无改动。`git diff --check` 通过。

session63 未运行 Tauri、全量 Node 或浏览器回归。默认构建落盘、原生桌面与 IPC、Windows 真机及打包安装、真实主机、实际远端 Docker、`df`、`ip`、`ps` 输出和真实数据库均未验收。Windows 打包的 GitHub Actions workflow 待用户手动添加。

### 第四十一轮巡检与主线复验

**合并后巡检**　按本轮交接提供的主线实跑结果，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **982 通过**，`ops-mcp` **24 通过**。session62 未复跑 Rust 测试。

**session62 构建**　在 `89ed244` 使用 Node.js 22.14.0、npm 10.9.2 和已有依赖，按[本工作区复验 shell](#本工作区复验-shell)限定 CPU 0，设置 `CARGO_BUILD_JOBS=1`、`npm_config_jobs=1`。中断前的构建没有取得退出码，不计入结果。恢复后离线执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，用时 16.08 秒。设置 `envFile=false`、`build.write=false`，内存中生成 6 个产物，共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。未比对 `dist/` 清单。

**分支验证**　四份记录均报告 `ops-ssh` 离线开发构建通过。各分支整包均含 68 个集成测试目标，0 失败、0 忽略、0 过滤。专项已计入各自整包。新增测试只用内存假数据、模拟读写器或隔离临时目录，整包包含既有本机回环测试。

| 分支记录 | 专项通过（按分支统计范围） | 整包通过（单元 + 集成 + 文档） | 第五轮集成修正前后 |
| --- | --- | --- | --- |
| [本地审计](docs/parallel/audit-hardening5.md) | 原审计及五轮集成 17 + 22 + 7 + 10 + 10 + 10 = **76** | 198 + 751 + 1 = **950** | 5/10 → 10/10 |
| [服务日志](docs/parallel/journal-hardening5.md) | 单元及五轮集成 17 + 14 + 14 + 15 + 12 + 12 = **84** | 198 + 753 + 1 = **952** | 5/12 → 12/12 |
| [跳板机桥接](docs/parallel/bridge-hardening5.md) | 五轮集成 15 + 11 + 16 + 13 + 9 = **64** | 198 + 750 + 1 = **949** | 4/9 → 9/9 |
| [本地连接存储](docs/parallel/store-hardening5.md) | 五轮集成 14 + 11 + 12 + 11 + 11 = **59** | 198 + 752 + 1 = **951** | 6/11 → 11/11 |

**计数核对**　四个分支共用[第四十轮的 940 次通过](#第四十轮巡检与主线复验)。各分支集成数扣除第五轮的 10、12、9、11 次后均为 741。合并后增加 10 + 12 + 9 + 11 = **42** 次，据此推算 198 次单元、783 次集成、1 次文档测试，合计 **982**，与巡检一致。桥接每轮集成通过 `#[path]` 重跑 2 项既有库单测，本轮 9 次中有 7 项新增。巡检按通过次数统计，保留这 2 次重复执行。

**文档核对**　用 Node.js 对照 Git 摘要检查共同基线、合并顺序和第二父提交，复算四组专项、整包与 6 个产物的字节数。按 Unicode 16.0 逐一核对 3,769 个保留码点、4 个速记格式控制符和 240 个补充变体选择符的属性及 JSON 转义。内存假数据覆盖审计摘要截短和 5 MiB 窗口、日志编号、单行和整批字节数、桥接缓冲区余量和主机名长度、连接 ID 和 2 MiB 处截断的键名。仅检查文档示例，未调用 Rust 实现。新增行的 43 处链接均可定位，两张改动表格列数一致，原有 24 个代码块未改动。`git diff --check` 通过。

session62 未运行 Tauri、全量 Node 或浏览器回归。默认构建落盘、原生桌面与 IPC、Windows 真机和打包安装、真实主机与跳板、实际 `journalctl` 输出、真实数据库均未验收。Windows 打包的 GitHub Actions workflow 待用户手动添加。

### 第四十轮巡检与主线复验

**合并后巡检**　按本轮交接提供的主线实跑结果，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **940 通过**，`ops-mcp` **24 通过**。session61 未复跑 Rust 测试。

**session61 构建**　在 `f41b429` 使用 Node.js 22.14.0、npm 10.9.2 和已有依赖，按[本工作区复验 shell](#本工作区复验-shell)限定 CPU 0，设置 `CARGO_BUILD_JOBS=1`、`npm_config_jobs=1`。离线执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，用时 29.88 秒。设置 `envFile=false`、`build.write=false`，内存中生成 6 个产物，共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。未比对 `dist/` 清单。

**分支验证**　四份记录均报告 `ops-ssh` 离线开发构建通过。各分支整包均含 64 组集成测试，0 失败、0 忽略、0 过滤。专项已计入各自整包。新增测试使用假输出、内存通道、模拟地址与计时、注入读取器或隔离临时目录，整包包含既有本机回环测试。

| 分支记录 | 专项通过（单元 + 五轮集成） | 整包通过（单元 + 集成 + 文档） | 第五轮集成修正前后 |
| --- | --- | --- | --- |
| [监听端口](docs/parallel/ports-hardening5.md) | 15 + 15 + 8 + 10 + 10 + 9 = **67** | 191 + 717 + 1 = **909** | 6/9 → 9/9 |
| [系统服务](docs/parallel/services-hardening5.md) | 14 + 13 + 12 + 11 + 10 + 9 = **69** | 190 + 717 + 1 = **908** | 4/9 → 9/9 |
| [连通性检测](docs/parallel/reachability-hardening5.md) | 18 + 8 + 8 + 12 + 9 + 9 = **64** | 190 + 717 + 1 = **908** | 4/9 → 9/9 |
| [SFTP 传输](docs/parallel/transfer-hardening5.md) | 39 + 10 + 11 + 9 + 8 + 6 = **83** | 194 + 714 + 1 = **909** | 2/6 → 6/6 |

**计数核对**　四个分支共用[第三十九轮的 898 项基线](#第三十九轮巡检与主线复验)，整包结果不能直接相加。各分支集成数扣除第五轮的 9、9、9、6 项后均为 708 项。基线另含 1 项文档测试，单元数为 898 − 708 − 1 = 189。新增单元 2 + 1 + 1 + 5 = **9** 项，新增集成 9 + 9 + 9 + 6 = **33** 项。据此推算合并后有 198 项单元、741 项集成、1 项文档测试，合计 **940**，与巡检一致。

**文档核对**　用 Node.js 对照 Git 摘要检查共同基线、合并顺序与第二父提交，复算四组专项、整包和 6 个构建产物的字节数。按 Unicode 16.0 逐一核对 3,769 个保留码点、4 个速记控制符和 240 个补充变体选择符的属性与 JSON 转义。用内存假数据核对入口名和进程名的字节边界、混合换行的 4,096/4,097 行、映射地址写法、冲突选择字符串和第 1,000 个候选名长度。仅检查文档示例，未调用 Rust 实现。新增行的 39 处链接均可定位，两张改动表格列数一致，原有 24 个代码块未改动。`git diff --check` 通过。

session61 未运行 Tauri、全量 Node 或浏览器回归。默认构建落盘、原生桌面与 IPC、Windows 真机和打包安装、真实主机与跳板、实际 `ss`、`systemctl`、DNS 和 SFTP 交互、真实数据库均未验收。Windows 打包的 GitHub Actions workflow 待用户手动添加。

### 第三十九轮巡检与主线复验

**合并后巡检**　按本轮交接提供的主线实跑结果，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **898 通过**，`ops-mcp` **24 通过**。session60 未复跑 Rust 测试。

**session60 构建**　在 `475301a` 使用 Node.js 22.14.0、npm 10.9.2 和已有依赖，按[本工作区复验 shell](#本工作区复验-shell)限定 CPU 0，设置 `CARGO_BUILD_JOBS=1`、`npm_config_jobs=1`。离线执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，用时 35.51 秒。设置 `envFile=false`、`build.write=false`，内存中生成 6 个产物，共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。未比对 `dist/` 清单。

**分支验证**　四份记录均报告 `ops-ssh` 离线开发构建通过。各分支整包均含 60 个集成目标，0 失败、0 忽略、0 过滤。专项已计入各自整包，表中只取中断恢复后完整运行的结果。新增用例使用合成输出与内存字节流，整包包含既有本机回环测试。

| 分支记录 | 专项通过（单元 + 五轮集成） | 整包通过（单元 + 集成 + 文档） | 第五轮集成修正前后 |
| --- | --- | --- | --- |
| [远端容器](docs/parallel/containers-hardening5.md) | 13 + 11 + 8 + 10 + 10 + 8 = **60** | 186 + 679 + 1 = **866** | 6/8 → 8/8 |
| [文件系统](docs/parallel/filesystems-hardening5.md) | 12 + 14 + 10 + 10 + 10 + 9 = **65** | 185 + 680 + 1 = **866** | 7/9 → 9/9 |
| [网络接口](docs/parallel/interfaces-hardening5.md) | 14 + 14 + 14 + 13 + 11 + 11 = **77** | 186 + 682 + 1 = **869** | 首批 3/8，修正并补测后 11/11 |
| [进程](docs/parallel/processes-hardening5.md) | 13 + 11 + 10 + 10 + 9 + 9 = **62** | 187 + 680 + 1 = **868** | 7/9 → 9/9 |

**计数核对**　四个分支共用[第三十八轮的 857 次执行](#第三十八轮巡检与主线复验)，整包结果不能直接相加。各分支集成数扣除第五轮的 8、9、11、9 次，均为 671 次。基线含 1 次文档测试，单元数为 857 − 671 − 1 = 185。新增单元 1 + 0 + 1 + 2 = **4** 次，新增集成 8 + 9 + 11 + 9 = **37** 次，857 + 4 + 37 = **898**，与巡检一致。

**文档核对**　用 Node.js 对照 Git 摘要检查共同基线、合并顺序与第二父提交，复算四组专项、四组整包和 6 个产物的字节数。内存假数据覆盖 283 个码点的 JSON 转义、265 个字符在不同路径段中的位置、容器和接口字段字节数、2,048 条磁盘记录与接口数组各达 512 KiB、进程表头和 `ps` 诊断示例、跨读取上限的 UTF-8 截断。上述示例未调用 Rust 解析器。新增行中 38 处链接均可定位，两张改动表格的列数一致，原有 24 个代码块未改动。`git diff --check` 通过。

session60 未运行 Tauri、全量 Node 或浏览器回归。默认构建落盘、原生桌面与 IPC、Windows 真机和打包安装、真实主机、实际远端 Docker、`df`、`ip`、`ps` 输出及真实数据库均未验收。Windows 打包的 GitHub Actions workflow 待用户手动添加。

### 第三十八轮巡检与主线复验

**合并后巡检**　按本轮交接提供的主线实跑结果，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **857 通过**，`ops-mcp` **24 通过**。session59 未复跑 Rust 测试。

**session59 构建**　在 `5187c80` 使用 Node.js 22.14.0、npm 10.9.2 和已有依赖，按[本工作区复验 shell](#本工作区复验-shell)限定 CPU 0，设置 `CARGO_BUILD_JOBS=1`、`npm_config_jobs=1`。离线复跑 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，用时 52.00 秒。设置 `envFile=false`、`build.write=false`，内存中生成 6 个产物，共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。未比对 `dist/` 清单。

**分支验证**　四份记录都报告 `ops-ssh` 离线开发构建通过。各分支整包均含 56 个集成目标，0 失败、0 忽略、0 过滤。专项已含在整包内。新增用例使用合成文件、内存端点或模拟回调，整包包含既有本机回环测试。重启中断与无法打开构建锁的尝试不计入成功结果。分支工具链未安装 rustfmt。

| 分支记录 | 专项通过 | 整包通过（单元 + 集成 + 文档） | 第四轮集成修正前后 |
| --- | --- | --- | --- |
| [审计](docs/parallel/audit-hardening4.md) | 原审计与四轮集成 17 + 22 + 7 + 10 + 10 = **66** | 183 + 635 + 1 = **819** | 6/10 → 10/10 |
| [日志](docs/parallel/journal-hardening4.md) | 单元与四轮集成 17 + 14 + 14 + 15 + 12 = **72** | 185 + 637 + 1 = **823** | 7/12 → 12/12 |
| [桥接](docs/parallel/bridge-hardening4.md) | 四轮集成 15 + 11 + 16 + 13 = **55** | 183 + 638 + 1 = **822** | 10/13 → 13/13 |
| [存储](docs/parallel/store-hardening4.md) | 四轮集成 14 + 11 + 12 + 11 = **48**，另有 `usage` 8 项 | 183 + 636 + 1 = **820** | 6/11 → 11/11 |

**计数核对**　四个分支共用 `87d41cb`，整包不能相加。各自扣除第四轮集成 10、12、13、11 次，日志另扣 2 次新增单测，均得到 183 + 625 + 1 = **809**。本轮增加 10 + 14 + 13 + 11 = **48 次执行**，809 + 48 = **857**，与巡检一致。桥接新目标带入 2 项既有库单测，13 次执行中新增 11 项，故四项加固共新增 **46 项用例**。四轮桥接目标累计重复执行 8 次，分支记录中的 814 仅指桥接分支从 822 中扣除这 8 次后的结果。

**上轮遗留**　809 是根据分支整包反推的基线，也与第三十六轮 764 加上第三十七轮四个分支增量 11、11、11、12 相符。保留[第三十七轮巡检实报的 664 次通过](#第三十七轮巡检与主线复验)，仍需对照当时的提交、命令、过滤条件和各测试目标输出才能确定差异原因。

**文档核对**　用 Node.js 在内存中核对合并顺序、第二父提交、分支计数、11 个加法等式和 6 个构建产物的字节数。新增行的 36 处链接均可定位，涉及的 3 张表格列数一致。假数据核对覆盖 139 个禁用码点与 267 个修饰或填充字符的 JSON 转义、128/129 字节边界、审计摘要与大整数精度、`_PID` 位数和值域、64 条日志填满 1 MiB 及 16 KiB 边界上的跨块字符。以上仅核对文档示例，未调用 Rust 实现。`git diff --check` 通过。

session59 未运行 Tauri、全量 Node 或浏览器回归。默认构建落盘、原生桌面与 IPC、Windows 真机和打包安装、真实主机与跳板、实际 `journalctl` 输出和真实数据库均未验收。Windows 打包的 GitHub Actions workflow 待用户手动添加。

### 第三十七轮巡检与主线复验

**合并后巡检**　按本轮交接提供的实跑结果，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **664 通过**，`ops-mcp` **24 通过**。session58 未复跑 Rust 测试。

**session58 构建**　重启前的运行未收到退出码，不计入结果。重启后在 `87d41cb` 用 Node.js 22.14.0、npm 10.9.2 和已有依赖，按[本工作区复验 shell](#本工作区复验-shell)限定 CPU 0，设置 `CARGO_BUILD_JOBS=1`、`npm_config_jobs=1`，离线执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，用时 8.48 秒。设置 `envFile=false`、`build.write=false`，内存中 6 个产物逐项相加共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。未比对 `dist/` 清单。

**分支验证**　四份记录均报告 `ops-ssh` 离线开发构建通过。每个分支的整包测试均含 52 组集成测试，0 失败、0 忽略、0 过滤。专项已计入各自整包，新增测试使用假数据、内存流、模拟回调或隔离临时目录，整包包含既有本机回环测试。分支工具链未安装 rustfmt。

| 分支记录 | 专项通过（单元 + 四轮集成） | 整包通过（单元 + 集成 + 文档） | 修正前后 |
| --- | --- | --- | --- |
| [监听端口](docs/parallel/ports-hardening4.md) | 13 + 15 + 8 + 10 + 10 = **56** | 176 + 598 + 1 = **775** | 新增集成 7/10，修正进程名和诊断后 10/10 |
| [系统服务](docs/parallel/services-hardening4.md) | 13 + 13 + 12 + 11 + 10 = **59** | 176 + 598 + 1 = **775** | 新增集成 5/10，修正解码字段、单元名和诊断后 10/10 |
| [连通性检测](docs/parallel/reachability-hardening4.md) | 17 + 8 + 8 + 12 + 9 = **54** | 177 + 597 + 1 = **775** | 新增集成 5/9，修正入口显示名和零端口后 9/9 |
| [SFTP 传输](docs/parallel/transfer-hardening4.md) | 34 + 10 + 11 + 9 + 8 = **72** | 179 + 596 + 1 = **776** | 首批集成 2/6、单元 32/34，修正并补测后本轮集成 8/8、单元 34/34 |

**计数待核对**　四个分支共用[第三十六轮的 764 次执行](#第三十六轮巡检与主线复验)，整包不能相加。按表中顺序，分支整包各比基线多 11、11、11、12 次，其中第四轮集成分别为 10、10、9、8 次。交接提供的本轮巡检数 664 低于该基线。仅凭分支记录和 Git 摘要无法确认巡检覆盖了哪些目标，保留实报数，待对照巡检命令、提交号、过滤条件和各目标输出。

**文档核对**　用 Node.js 在内存中复算专项、整包和构建字节数，核对合并顺序与第二父提交。假数据示例首跑 5/6，通过 Unicode 属性核对发现样例漏列蒙古文变体选择符 U+180B–U+180D 和 U+180F。补齐后 6/6 通过，覆盖 18 个禁用码点、260 个变体选择符和五种填充字符，端口诊断与补零 PID，服务模板、描述和满额空数组，入口长度与到期时刻，下载记录及改名响应与分块长度。只检查文档示例，未调用 Rust 实现。新增行的 42 处链接均可定位，涉及的 3 张表格列数一致。`git diff --check` 通过。

session58 未运行 Tauri、全量 Node 或浏览器回归。默认构建落盘、原生桌面与 IPC、Windows 真机和打包安装、真实主机与跳板、实际 `ss`、`systemctl` 输出、SFTP 和真实数据库均未验收。Windows 打包的 GitHub Actions workflow 待用户手动添加。

### 第三十六轮巡检与主线复验

**合并后巡检**　按本轮交接提供的主线实跑结果，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **764 通过**，`ops-mcp` **24 通过**。session57 未复跑 Rust 测试。

**session57 构建**　在 `e08557d` 使用 Node.js 22.14.0、npm 10.9.2 和已有依赖，按[本工作区复验 shell](#本工作区复验-shell)限定 CPU 0，设置 `CARGO_BUILD_JOBS=1`、`npm_config_jobs=1`，离线执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，报告用时 38.20 秒。设置 `envFile=false`、`build.write=false`，内存中生成 6 个产物，逐项相加共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。未读取或比对 `dist/` 清单。

**分支验证**　四份记录均报告 `ops-ssh` 离线开发构建通过，各分支整包均含 48 组集成测试，0 失败、0 忽略、0 过滤。新增专项使用合成输出、内存字节流或模拟读取错误。整包含既有本机回环测试。下表专项已计入各自整包，部分专项合计由分项复算。分支工具链未安装 rustfmt。

| 分支记录 | 专项通过（单元 + 四轮集成） | 整包通过（单元 + 集成 + 文档） | 新增集成测试的复现与修正 |
| --- | --- | --- | --- |
| [远端容器](docs/parallel/containers-hardening4.md) | 12 + 11 + 8 + 10 + 10 = **51** | 169 + 558 + 1 = **728** | 首批 4 项均复现问题，另复现诊断与记录同一行时误报，最终 10/10 |
| [文件系统](docs/parallel/filesystems-hardening4.md) | 12 + 14 + 10 + 10 + 10 = **56** | 170 + 558 + 1 = **729** | 首批 1/3，修正来源与挂载点接受 U+17B4 的问题，最终 10/10 |
| [网络接口](docs/parallel/interfaces-hardening4.md) | 13 + 14 + 14 + 13 + 11 = **65** | 170 + 559 + 1 = **730** | 首批 3/9，修正别名、名称字符和链路索引后 9/9，补测后 11/11 |
| [进程](docs/parallel/processes-hardening4.md) | 11 + 11 + 10 + 10 + 9 = **51** | 170 + 557 + 1 = **728** | 首次 8/9，修正仅含 U+115F 的用户名可通过的问题后 9/9 |

**计数核对**　四个分支共用[第三十五轮的 717 次执行](#第三十五轮巡检与主线复验)，整包结果不能相加。按表中顺序，各分支整包减去基线和第四轮集成数，得到新增单元 1 + 2 + 2 + 2 = 7 次。新增集成 10 + 10 + 11 + 9 = 40 次。合计 717 + 7 + 40 = **764**，与合并后巡检一致。

**文档核对**　按 Git 摘要核对共同基线、合并顺序和第二父提交。用 Node.js 在内存中复算专项和整包计数，检查 18 个码点、260 个变体选择符、5 个填充字符的 JSON 转义，容器诊断前缀和字段长度，磁盘路径字节数与极值取整，接口名称、32 位数值和 512 KiB 空数组边界，以及进程名称长度和补零 PID。这些检查只验证文档示例，未调用 Rust 解析器。新增行中 39 处链接均可定位，涉及的 3 张表格列数一致，原有 24 个代码块未改动。`git diff --check` 通过。

session57 未执行 Tauri 构建、全量 Node 测试或浏览器回归。默认构建落盘、原生桌面与 WebView、Windows 真机和打包安装、真实主机、实际远端 Docker、`df`、`ip`、`ps` 输出及真实数据库均未验收。Windows 打包的 GitHub Actions workflow 待用户手动添加。

### 第三十五轮巡检与主线复验

**合并后巡检**　按本轮交接提供的主线实跑结果，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **717 通过**，`ops-mcp` **24 通过**。session56 未复跑 Rust 测试。

**session56 构建**　在 `e2789ec` 使用 Node.js 22.14.0、npm 10.9.2，设置 `CARGO_BUILD_JOBS=1` 和 `npm_config_jobs=1` 后执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，报告用时 16.30 秒，列出 6 个 `dist/` 产物。主 JS 为 611.30 kB，gzip 后 194.71 kB。压缩前超过 500 kB 的分块警告仍在。以上按构建输出记录，未另行核对文件字节数或哈希。

**分支验证**　四份并行记录均报告 `ops-ssh` 离线开发构建通过，各分支整包均含 44 组集成测试，0 失败、0 忽略、0 过滤。新增用例使用虚构数据、内存端点、模拟回调或临时目录。整包包含既有本机回环测试，专项已计入各自整包。

| 分支记录 | 专项最终结果 | 整包通过（单元 + 集成 + 文档） | 记录中的边界 |
| --- | ---: | ---: | --- |
| [审计](docs/parallel/audit-hardening3.md) | 56/56（17 + 22 + 7 + 10） | 168 + 505 + 1 = **674/674** | 两代快照、坏行、重复键、格式控制字符、敏感标记和长度边界 |
| [服务日志](docs/parallel/journal-hardening3.md) | 58/58（15 + 14 + 14 + 15） | 168 + 510 + 1 = **679/679** | 计数器、不可见字符、栈折叠、单行 16 KiB 和整批 1 MiB |
| [跳板机桥接](docs/parallel/bridge-hardening3.md) | 42/42（15 + 11 + 16，每轮各含 2 项既有单测） | 168 + 511 + 1 = **680/680** | 双向短写、零读后续写、取消和 1 秒超时、地址与数值校验 |
| [本地连接存储](docs/parallel/store-hardening3.md) | 45/45（三轮 14 + 11 + 12，另含 usage 8） | 168 + 507 + 1 = **676/676** | 字段字符与长度、最终 ID、跳板引用、重复键和原文件保护 |

**计数核对**　以[第三十四轮的 664 次](#第三十四轮巡检与主线复验)为共同基线，按表中顺序，四个新集成目标分别增加 10、15、16、12 次执行，664 + 53 = **717**。其中新增用例 51 项，桥接的 16 次含 14 项新增和 2 项既有库单测。前两轮桥接重复执行的 4 次已在基线内。桥接分支单独报告的 674 项为该分支的 680 次扣除三轮共 6 次重复执行所得。主线沿用巡检执行次数，四份整包合计不可相加。

**文档核对**　按 Git 摘要核对四个分支的基线、合并顺序和第二父提交，按四份记录复算专项、整包及主线增量。用 Node.js 在内存中复算审计字符范围、转义后的字节长度和 5 MiB 窗口，日志单行 16 KiB、500 条合计 1 MiB 与计数器位数，桥接短写余量、主机长度与端口上限，以及存储 2 MiB 末尾括号和 16/17 个原始标签的边界。这些检查只验证文档示例。新增行中 34 处链接均可定位，涉及的 3 张表格列数一致，原有 24 个代码块未改动。`git diff --check` 通过。

session56 未执行 Tauri 构建、全量 Node 测试或浏览器回归。原生桌面与 WebView、Windows 真机和打包安装、实际 WSL/Docker、实际 `journalctl` 输出、真实跳板机和其他真实主机、真实数据库均未验收。Windows 打包的 GitHub Actions workflow 待用户手动添加。

### 第三十四轮巡检与主线复验

**合并后巡检**　按本轮交接提供的主线实跑结果，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **664 通过**，`ops-mcp` **24 通过**。session55 未复跑 Rust 测试。

**session55 构建**　在 `148e77d` 使用 Node.js 22.14.0、npm 10.9.2 和已有依赖，按[本工作区复验 shell](#本工作区复验-shell)限定 CPU 0，离线执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，报告用时 36.32 秒。设置 `envFile=false`、`build.write=false`，内存中生成 6 个产物，共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。本次只运行环境设置与内存构建部分，未读取或比对 `dist/` 清单。

**分支验证**　四份记录均报告 `ops-ssh` 离线开发构建通过。各分支整包分别运行 40 组集成测试，均为 0 失败、0 忽略、0 过滤。下表专项含单元测试和三轮集成测试，已计入各自整包。新增用例采用假数据、模拟读取或回调，传输另用隔离临时目录。整包含既有本机回环测试。分支工具链缺少 rustfmt，未运行自动格式检查。

| 分支记录 | 专项通过（单元 + 三轮集成） | 整包通过（单元 + 集成 + 文档） | 本轮复现与修正 |
| --- | --- | --- | --- |
| [监听端口](docs/parallel/ports-hardening3.md) | 12 + 15 + 8 + 10 = 45 | 157 + 463 + 1 = 621 | 新增集成首跑 6/10，修正隐藏字符、空名称、进程名干扰和退出码优先级后 10/10 |
| [系统服务](docs/parallel/services-hardening3.md) | 12 + 13 + 12 + 11 = 48 | 157 + 464 + 1 = 622 | 新增集成首跑 8/11，修正负作业编号、实例名和省略后缀中的 U+034F 后 11/11 |
| [连通性](docs/parallel/reachability-hardening3.md) | 15 + 8 + 8 + 12 = 43 | 157 + 465 + 1 = 623 | 首批 4/10，修正入口校验、到期空结果和 IPv6 重复尝试后 10/10，补测编码和错误优先级后 12/12 |
| [SFTP 传输](docs/parallel/transfer-hardening3.md) | 30 + 10 + 11 + 9 = 60 | 162 + 462 + 1 = 625 | 复现协商和状态尾部误报成功、读取计数越界、对话框前漏检字符，修正后新增集成 9/9 |

**计数核对**　四个分支共用[上轮基线](#第三十三轮巡检与主线复验)的 609 项，整包结果不能相加。按表中顺序，新增集成 10 + 11 + 12 + 9 = 42 项，新增单元 2 + 2 + 2 + 7 = 13 项。端口新增单元数由 621 − 609 − 10 得出。合计 609 + 42 + 13 = 664，与巡检一致。

session55 未执行 Tauri 检查、全量 Node 或浏览器回归。默认构建落盘、原生桌面与 WebView、Windows 真机及打包安装、真实主机、真实数据库、实际 `ss` 和 `systemctl` 输出、系统 DNS、TCP、跳板及 SFTP 均未验收。Windows 打包 workflow 待用户手动添加。

### 第三十三轮巡检与主线复验

**合并后巡检**　按本轮交接的主线实跑结果，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **609 通过**，`ops-mcp` **24 通过**。session54 未复跑 Rust 测试。

**session54 构建**　在 `fe2d9aa` 按[本工作区复验 shell](#本工作区复验-shell)使用 Node.js 22.14.0、npm 10.9.2 和已有依赖，限定 CPU 0 离线执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，报告用时 32.88 秒。设置 `envFile=false`、`build.write=false`，内存中生成 6 个产物，共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。构建前后 `dist/` 原有 6 个文件的路径和 SHA-256 校验值一致。

**分支验证**　四份记录均报告 `ops-ssh` 离线开发构建通过，整包回归 0 失败、0 忽略、0 过滤。每个分支各运行 36 组集成测试，专项已计入整包。新增测试使用内存假输出或模拟读取，整包含既有本机回环测试。分支工具链缺少 rustfmt，未完成自动格式检查。

| 分支记录 | 本轮集成通过 | 整包通过（单元 + 集成 + 文档） | 专项与复测 |
| --- | ---: | --- | --- |
| [远端容器](docs/parallel/containers-hardening3.md) | 10/10 | 154 + 420 + 1 = 575 | 单元 11，三轮集成 11 + 8 + 10。前两轮 19 项先通过，首批两项新测试复现 U+034F 漏检和权限误报，另增 1 项读取单测 |
| [文件系统](docs/parallel/filesystems-hardening3.md) | 10/10 | 153 + 420 + 1 = 574 | 单元 10，三轮集成 14 + 10 + 10。修复前专项中断，不统计通过数。单跑模块时过滤 143 项，整包未过滤 |
| [网络接口](docs/parallel/interfaces-hardening3.md) | 13/13 | 153 + 423 + 1 = 577 | 单元 11，三轮集成 14 + 14 + 13。前两轮 28 项先通过，新增首跑 9/13，修复字符漏检及队列长度接受负数和空值后 13/13 |
| [进程](docs/parallel/processes-hardening3.md) | 10/10 | 154 + 420 + 1 = 575 | 单元 9，三轮集成 11 + 10 + 10。逐个检查 121 个码点在两列名称中的表现，读取单测覆盖两至四字节字符的内部截断 |

**计数核对**　[第三十二轮主线](#第三十二轮巡检与主线复验)通过 564 次。按上表顺序，新增集成测试 10 + 10 + 13 + 10 = 43 次，容器和进程各增加 1 次单元测试，共 564 + 43 + 2 = 609 次。四份整包结果共享同一基线，不能相加。

**文档核对**　单核在内存中对照 Git 摘要、四份记录和本次构建输出，核对合并顺序、分支测试合计、主线增量及产物字节数。用假数据复算两组字符范围与 JSON 转义、容器五个字段的字节上限和整行 16 KiB 限制、进程两列名称的 64/65 和 255/256 字节边界及补零 PID。另核对接口名 15/16 字节、附加字段 256/257 字节、无符号 32 位整数边界、磁盘路径 4,096/4,097 字节，以及总量为最大安全整数时多 1 KiB 和多 2 KiB 的区别。以上只验证文档和示例。改动行中 42 处链接可定位，涉及的 3 张表格列数一致，原有 24 个代码块未改动。`git diff --check` 通过。

session54 未执行 Tauri 检查、全量 Node 或浏览器回归。默认构建落盘、原生桌面与 WebView、Windows 真机及打包安装、真实主机、实际远端 Docker、`df`、`ip`、`ps` 输出和真实数据库均未验收。Windows 打包 workflow 待用户手动添加。

### 第三十二轮巡检与主线复验

**合并后巡检**　按本轮交接的主线实跑结果，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **564 通过**，`ops-mcp` **24 通过**。session53 未复跑 Rust 测试。

**session53 构建**　在 `b9ca303` 按[本工作区复验 shell](#本工作区复验-shell)使用 Node.js 22.14.0、npm 10.9.2 和已有依赖，限定 CPU 0 离线执行 `npm run build`。首次运行中断，以下只计重新完整运行的结果。退出码 0，Vite 6.4.6 转换 172 个模块，报告用时 57.69 秒。设置 `envFile=false`、`build.write=false`，内存中生成 6 个产物，共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。构建前后 `dist/` 原有 6 个文件的路径和 SHA-256 校验值一致。

**分支验证**　四份记录均报告 `ops-ssh` 离线开发构建通过，整包回归 0 失败、0 忽略、0 过滤。专项已计入整包。新增测试使用假输出、内存数据、模拟回调或临时文件，整包包含既有本机回环测试。分支工具链缺少 rustfmt，未完成自动格式检查。

| 分支记录 | 本轮集成目标通过 | 整包通过（单元 + 集成 + 文档） | 专项范围与复测 |
| --- | ---: | --- | --- |
| [审计](docs/parallel/audit-hardening2.md) | 7/7 | 153 + 374 + 1 = 528 | 集成含原审计 17、上轮加固 22、本轮 7、其他 328。覆盖两代混排、坏行、重复键、时间、长字段、敏感标记和只读行为 |
| [服务日志](docs/parallel/journal-hardening2.md) | 14/14 | 153 + 381 + 1 = 535 | 首批 2/3，复现 U+034F 被接受。扩展后 11/14，修正栈帧识别、Python 调用行和来源边界。最终专项 15 + 14 + 14 = 43 |
| [跳板机桥接](docs/parallel/bridge-hardening2.md) | 11/11 | 153 + 378 + 1 = 532 | 纯逻辑单跑 9/9，过滤 2 项既有单测。随后两轮集成目标分别通过 15 和 11 次，整包未过滤 |
| [本地连接存储](docs/parallel/store-hardening2.md) | 11/11 | 153 + 378 + 1 = 532 | 既有相关测试 45/45。首批 7/10，修复位置与名称上限提示后 10/10，补 CRLF 截断后 11/11 |

**计数核对**　[第三十一轮主线](#第三十一轮巡检与主线复验)通过 521 次。四个新集成目标增加 7 + 14 + 11 + 11 = 43 次，521 + 43 = 564。桥接新增目标的 11 次含 9 项新用例及重新编入的 2 项库单测。上轮桥接目标也编入同样 2 项，已计入基线。桥接分支报告的 528 项是该分支 532 次扣除重复执行的 4 次所得。主线沿用巡检的执行次数。

**文档核对**　单核运行内存检查，对照 Git 摘要、四份报告与构建输出，核对分支基线、合并顺序、测试合计和产物字节数。用假数据复算审计时间上界及 1,024 字节摘要、日志单行 16 KiB 和 64 行合计 1 MiB 的临界值、主机总长 253/254 字节与单段 63/64 字节、连接名称解码后 128/129 字节。核对日志新增的 106 个码点和 9 个影响分组的字段。以上只验证文档与示例。改动行中 38 处本地链接可定位，涉及的 3 张表格列数一致，原有 24 个代码块未改动。`git diff --check` 通过。

本次未运行 Tauri 检查、全量 Node 或浏览器回归。默认构建落盘、原生桌面与 WebView、Windows 真机及打包安装、实际 `journalctl` 输出、真实跳板机、其他真实主机和真实数据库均未验收。Windows 打包 workflow 待用户手动添加。

### 第三十一轮巡检与主线复验

**合并后巡检**　主线巡检实跑 `npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **521 通过**，`ops-mcp` **24 通过**。这组数字取自本轮交接的巡检结果。session52 未复跑 Rust 测试。

**session52 构建**　在 `fbd146b` 按[本工作区复验 shell](#本工作区复验-shell)用 Node.js 22.14.0、npm 10.9.2 和已有依赖，限定 CPU 0 离线执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，报告用时 41.43 秒。设置 `envFile=false`、`build.write=false`，内存中生成 6 个产物，共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。构建前后 `dist/` 原有 6 个文件的路径和 SHA-256 校验值一致。

**分支验证**　下表来自四份并行记录。专项已计入各自的 `ops-ssh` 回归，四路离线开发构建均通过。新增测试使用假输出、模拟回调、内存数据或临时目录。未过滤的整包回归包含既有本机回环测试。

| 分支记录 | 专项通过（单元 + 原集成 + 新集成） | 回归通过（单元 + 集成 + 文档） | 范围与边界 |
| --- | --- | --- | --- |
| [监听端口](docs/parallel/ports-hardening2.md) | 10 + 15 + 8 = 33 | 148 + 336 + 1 = 485 | 整包。补测端口分界、IPv6、进程名、未知协议、逐字节截断及两种重复项 |
| [系统服务](docs/parallel/services-hardening2.md) | 10 + 13 + 12 = 35 | 149 + 340 + 1 = 490 | 整包。首批新增 5/6，复现只含软连字符的实例被接受。另测一至四字节字符切点、响应恰好 256 KiB 和多一字节 |
| [连通性](docs/parallel/reachability-hardening2.md) | 10 + 8 + 8 = 26 | 123 + 335 + 1 = 459 | 另过滤 29 项。固定耗时覆盖截止点及分档前后 1 ns，模拟错误，未实际解析或建连 |
| [SFTP 传输](docs/parallel/transfer-hardening2.md) | 23 + 10 + 11 = 44 | 149 + 339 + 1 = 489 | 整包。检查改名长度、覆盖失败后的原件与临时文件、极大总量各整数百分比的前一字节与临界值 |

**连通性过滤范围**　分支回归过滤 28 项单元、1 项集成，涉及 3 项连通性回环、`forwards::tests` 和桥接本地套接字对测试。桥接用例在单元与集成目标各编入一次。分支实际通过 459 项，过滤项未计入通过数，也未计为忽略。

**计数核对**　以[第三十轮主线](#第三十轮巡检与主线复验)的 477 次为基线。按四路报告的测试规模，端口、服务、连通性、传输分别增加 8、13、11、12 项，其中连通性按 459 + 29 − 477 = 11 核算增量。新增单元 0 + 1 + 3 + 1 = 5 项，新增集成 8 + 12 + 8 + 11 = 39 项。477 + 5 + 39 = 521，与合并后巡检一致。

**文档核对**　对照 Git 摘要、四份并行记录和本次构建输出，核对提交顺序、测试计数和产物大小。检查端口协议、空列表标记及 15 个不可见字符的范围，用内存假数据复算服务描述的 UTF-8 切点、延迟分档边界、冲突改名长度、33% 总进度和两种速度下的剩余时间。改动行中的 43 处本地链接均可定位，涉及的 5 张表格列数一致，原有 24 个代码块未变。`git diff --check` 通过。

本次未运行 Tauri 检查、全量 Node 或浏览器回归。默认构建落盘、原生桌面与 WebView、Windows 真机及打包安装、真实主机和真实数据库均未验收。Windows 打包 workflow 待用户手动添加。

### 第三十轮巡检与主线复验

**合并后巡检**　按主线巡检实跑结果，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **477 通过**，`ops-mcp` **24 通过**。session51 未复跑 Rust 测试。

**session51 构建**　在 `586cc8b` 按[本工作区复验 shell](#本工作区复验-shell)用 Node.js 22.14.0、npm 10.9.2 和已有依赖，限定 CPU 0 离线执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，报告用时 21.31 秒。设置 `envFile=false`、`build.write=false`，内存中生成 6 个产物，共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。构建前后 `dist/` 原有 6 个文件的路径和 SHA-256 校验值一致。

**分支验证**　下表取自四份并行记录。各分支的 `ops-ssh` 离线开发构建均通过，专项已计入各自整包。新增专项用假输出，整包既有测试涉及本机回环。

| 分支记录 | 专项通过（单元、原集成、新集成） | 整包通过（单元 + 集成 + 文档） | 修正前与补测 |
| --- | --- | --- | --- |
| [远端容器](docs/parallel/containers-hardening2.md) | 10/10、11/11、8/8 | 147 + 294 + 1 = 442 | 首批新增 4 项中有 2 项复现不等长映射和含软连字符的镜像被接受。另补代理对与四字节 UTF-8 截断 |
| [进程](docs/parallel/processes-hardening2.md) | 8/8、11/11、10/10 | 146 + 296 + 1 = 443 | 新增集成首跑 8/10，修正父 PID 与自身数值相等、进程名仅含空白或零宽连接字符两项 |
| [网络接口](docs/parallel/interfaces-hardening2.md) | 11/11、14/14、14/14 | 146 + 300 + 1 = 447 | 首批新增 8/13，修正不可见字符、异常 MTU、计数溢出、错误计数类型和非对象统计字段。13/13 后补字段键混淆 |
| [文件系统](docs/parallel/filesystems-hardening2.md) | 10/10、14/14、10/10 | 147 + 296 + 1 = 444 | 新增集成首跑 9/10，修正路径混入软连字符。单元从 9 项增至 10 项，覆盖多字节字符截断 |

**计数核对**　[上一轮主线](#第二十九轮巡检与主线复验)为 433 次通过。按合并顺序，新增集成测试 8 + 10 + 14 + 10 = 42 项，容器和文件系统各新增 1 项单元测试。各分支相对共同基线分别增加 9、10、14、11 次执行，433 + 42 + 2 = 477，与巡检一致。沿用 Cargo 执行次数，包含上轮桥接集成中重复执行的两项既有单测。

**文档核对**　对照 Git 摘要和四份并行记录，核对分支基线、合并顺序、专项与整包计数、四项解析边界和桌面待验清单。两份根文档的构建数字与本次输出一致。改动行中的 38 处本地链接均可定位，涉及的 2 张表格列数一致，原有 24 个代码块未变。`git diff --check` 通过。

本次未执行全量 Node、浏览器回归或 Tauri 检查。默认构建落盘、原生桌面与 WebView、Windows 真机及打包安装、真实主机、实际远端命令输出和真实数据库均未验收。Windows 打包 workflow 待用户手动添加。

### 第二十九轮巡检与主线复验

**合并后巡检**　按主线巡检实跑结果，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **433 通过**，`ops-mcp` **24 通过**。session50 未复跑 Rust 测试。

**session50 构建**　在 `af994af` 按[本工作区复验 shell](#本工作区复验-shell)用 Node.js 22.14.0、npm 10.9.2 和已有依赖，限定 CPU 0 离线执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，报告用时 21.53 秒。设置 `envFile=false`、`build.write=false`，内存中生成 6 个产物，共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。构建前后 `dist/` 原有 6 个文件的路径和 SHA-256 校验值一致。

**分支验证**　下表来自四份并行记录。各分支的 `ops-ssh` 离线开发构建均通过。专项已包含在各自的整包结果内，不另累加。

| 分支记录 | 专项通过 | 整包通过（单元 + 集成 + 文档） | 首跑与修正 |
| --- | --- | --- | --- |
| [审计日志](docs/parallel/audit-hardening.md) | 原审计集成 17/17，加固集成 22/22 | 143 + 250 + 1 = 394 | 首批加固集成 15/20，修正空白摘要、不安全标签与文本、字段超长和 MCP 元数据。另补来源、敏感标记和写入时间边界 |
| [服务日志](docs/parallel/journal-hardening.md) | 单元 15/15，集成 14/14 | 143 + 247 + 1 = 391 | 集成首跑 12/14，修正 21 位补零时间戳和软连字符。旧畸形样本补上 LF，确保能触发字段校验 |
| [跳板机桥接](docs/parallel/bridge-hardening.md) | 集成 15/15，含既有 2 项 | 142 + 255 + 1 = 398 | 新增用例首跑 4 项失败，修正含 NUL 的目标、读写虚报计数和原始诊断残留。用假通道和内存读写器模拟 |
| [本地连接存储](docs/parallel/store-hardening.md) | 单元 8/8，集成 14/14，含 2 项 Unix 专项 | 144 + 254 + 1 = 399 | 集成首跑 8/14，修正空白 ID、位置数组、悬空软链、异常指纹重写和读写超限。另验替换失败清理、重试及 Unix 旧句柄 |

**计数核对**　[上一轮主线](#第二十八轮巡检与主线复验)为 383 项。审计集成共 17 + 22 + 211 = 250 项。四个分支相对共同基线分别增加 11、8、15、16 次执行，383 + 11 + 8 + 15 + 16 = 433，与巡检一致。桥接集成测试通过 `#[path]` 编译同一份 `bridge.rs`，13 项新增测试之外还运行了 2 项既有单测。桥接分支报告 398 次通过，去掉这两次重复执行为 396 项。主线保留 Cargo 报告的 433 次通过。

**文档核对**　对照 Git 摘要与四份并行记录核对合并顺序、分支基线、专项与整包计数。逐项检查 README 中的行为边界和待验清单，核对两份文档中的构建数字与实际输出。改动行涉及的 33 处链接可定位，4 张表格列数一致，原有 24 个代码块未变。`git diff --check` 通过。

本次未执行全量 Node、浏览器回归或 Tauri 检查。默认构建落盘、原生桌面、Windows 真机、真实主机和真实数据库均未验收。Windows 打包 workflow 待用户手动添加。

### 第二十八轮巡检与主线复验

**合并后巡检**　按主线巡检实跑结果，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **383 通过**，`ops-mcp` **24 通过**。忽略项为本机 Linux 采样。session49 未复跑 Rust 测试。

**session49 构建**　在 `a39a96d` 按[本工作区复验 shell](#本工作区复验-shell)使用 Node.js 22.14.0、npm 10.9.2 和已有依赖，限定 CPU 0 离线执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，报告用时 29.29 秒。设置 `envFile=false`、`build.write=false`，内存中生成 6 个产物，共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。构建前后 `dist/` 原有 6 个文件的路径和 SHA-256 校验值一致。

**分支验证**　下表来自四份并行记录。各分支的 `ops-ssh` 离线开发构建均通过，专项已包含在各自的回归结果中。连通性分支只跑了过滤后的回归。

| 分支记录 | 专项通过（单元 / 集成） | 回归通过（单元 + 集成 + 文档） | 重点边界与修正 |
| --- | --- | --- | --- |
| [监听端口](docs/parallel/ports-hardening.md) | 10/10、15/15 | 134 + 209 + 1 = 344 | 新增集成首跑 13/15，修正误收 `*%.` 和进程名零宽空格。覆盖结束标记、重复项、行长和总量到界与越界 |
| [系统服务](docs/parallel/services-hardening.md) | 9/9、13/13 | 136 + 207 + 1 = 344 | 首批集成 8/12，修正 Unicode 名称和字节边界、描述零宽空格及附加字段双向控制符。补测重复键与读取层编码 |
| [连通性](docs/parallel/reachability-hardening.md) | 7/7、8/8 | 111 + 202 + 1 = 314，另过滤 28 项 | 首跑 7/8 的空 ID 样本也清空了名称，修正样本后通过。使用假路由和模拟解析、TCP 回调，覆盖零预算、极大预算、过期与去重 |
| [传输队列](docs/parallel/transfer-hardening.md) | 22/22、10/10 | 135 + 204 + 1 = 340 | 用隔离临时目录和可控读取器检查冲突、取消与提交。超大队列直接设置计数，未创建大文件 |

**计数核对**　[上一轮主线](#第二十七轮巡检与主线复验)为 329 项。连通性分支过滤了 3 项既有回环测试、`forwards::tests` 组和 1 项本地套接字对测试。这 28 项只计入用例规模，未计入分支通过数。四个分支相对共同基线分别净增 15、15、13（314 + 28 − 329）、11 项，共 54 项，其中新增集成 15 + 13 + 8 + 10 = 46 项。329 + 54 = 383，与合并后巡检一致。

**文档核对**　按 Git 摘要检查四次合并的父提交，对照并行记录检查两条固定查询、四项功能边界和测试计数。检查六类快照的空结果、四项待验清单、改动行中的链接和涉及的表格列数。两份根文档的原有代码块未变。构建报告中的模块数、时间、产物数和字节数与记录一致。`git diff --check` 通过。

本次未执行全量 Node、浏览器回归或 Tauri 检查。默认构建落盘、原生桌面、Windows 真机、真实主机和真实数据库均未验收。Windows 打包 workflow 待用户手动添加。

### 第二十七轮巡检与主线复验

**合并后巡检**　主线巡检实跑 `npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **329 通过**，`ops-mcp` **24 通过**。忽略项为本机 Linux 采样。session48 未复跑 Rust 测试。

**session48 构建**　在 `b561e01` 按[本工作区复验 shell](#本工作区复验-shell)使用 Node.js 22.14.0、npm 10.9.2 和已有依赖，限定 CPU 0 离线执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，报告用时 29.31 秒。`envFile=false`、`build.write=false`，内存中生成 6 个产物，共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。构建前后 `dist/` 原有 6 个文件的路径和 SHA-256 校验值一致。

**文档核对**　按 Git 摘要核对四项提交及其父提交，逐份核对分支测试数。检查两份根文档新增链接的目标、表格列数、代码块闭合、四类空结果和解析边界说明，并对照构建输出核对产物数与字节数。`git diff --check` 通过。

**分支验证**　下表来自四份并行记录。各分支的 `ops-ssh` 离线开发构建均通过。整包结果包含共同基线，新增专项已计入各自的集成测试。四个分支共新增 11 + 14 + 14 + 11 = 50 项，与主线巡检从[上一轮的 279 项](#第二十六轮巡检与主线复验)增至 329 项的差值一致。

| 分支记录 | 新增专项 | 整包通过（单元 + 集成 + 文档） | 重点边界与修正 |
| --- | --- | --- | --- |
| [远端容器](docs/parallel/containers-hardening.md) | 11/11 | 134 + 155 + 1 = 290 | 逐字符截断、转义后重复 ID、合法映射混入坏项、16 KiB 行长、2,048 字节端口摘要、512 KiB 总量和 2,048 行 |
| [文件系统](docs/parallel/filesystems-hardening.md) | 14/14 | 134 + 158 + 1 = 293 | 首跑 13/14，修正来源和路径可含零宽空格的问题。覆盖同源异挂载、取整和四项限额 |
| [网络接口](docs/parallel/interfaces-hardening.md) | 14/14 | 134 + 158 + 1 = 293 | 首跑 11/13，修正零宽接口名与 InfiniBand 误收 IP，另增一项覆盖 32,768 个重复标志、空标志和链路状态 |
| [进程](docs/parallel/processes-hardening.md) | 11/11 | 134 + 155 + 1 = 290 | 首跑 9/11，修正超长填充和零宽空格。覆盖 1,024 与 1,025 字节、512 KiB 总量及独立行数上限 |

本次未执行全量 Node、浏览器回归或 Tauri 检查。默认构建落盘、原生桌面、Windows 真机、真实主机和真实数据库均未验收。Windows 打包 workflow 待用户手动添加。

### 第二十六轮巡检与主线复验

**合并后巡检**　根据主线巡检实跑记录，`npm run build` 通过，`ops-core` **102 通过、1 忽略**，`ops-ssh` **279 通过**，`ops-mcp` **24 通过**。忽略项为本机 Linux 采样。session47 没有复跑 Rust 测试。

**session47 构建**　前两次构建随会话中断，未取到退出码。恢复后在 `b795b79` 按[本工作区复验 shell](#本工作区复验-shell)使用 Node.js 22.14.0、npm 10.9.2 和已有依赖，限定 CPU 0 离线执行 `npm run build`，退出码 0。Vite 6.4.6 转换 172 个模块，报告用时 14.51 秒。设置 `envFile=false` 和 `build.write=false` 后在内存生成 6 个产物，共 1,122,710 字节。主 JS 为 611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。构建前后 `dist/` 原有 6 个文件的路径和 SHA-256 校验值一致。

**文档核对**　逐项核对四份并行记录的测试数字、主线合并顺序与分支提交，检查两份根文档新增链接、表格、代码块、四项边界说明及巡检数字的一致性。`git diff --check` 通过。未执行全量 Node、浏览器回归或 Tauri 检查。默认构建落盘、原生桌面、Windows 真机、真实主机与真实数据库均未验收。

**分支验证**　下表来自各自的并行记录。分支共享基线，专项已包含在对应模式的完整测试结果中。转发分支只跑了 Rust 专项和一份 Node 脚本。不能将分支总数相加，也不另计入巡检。

| 记录 | 分支实测 | 覆盖的边界 |
| --- | --- | --- |
| [终端核心](docs/parallel/terminal-core-hardening.md) | 默认与发布模式专项各 19/19，默认 `ops-core` 97 通过、1 忽略，开发与发布构建通过 | 7 种列值 × 6 种行值、两种回车模式下的 4,095–4,097 字节、跨块读写、异常计数、取消及未写完遇 EOF |
| [状态解析](docs/parallel/status-parse-hardening.md) | 专项 5/5，`ops-core` 83 通过、1 忽略 | 空格、缺行和重复行、溢出、本地化及未知标签、截断前缀与末尾 LF |
| [端口转发](docs/parallel/forwards-hardening.md) | Rust 专项 25/25（既有集成 11、新增集成 12、指定单测 2），Node `test-forward-health.mjs` 21/21，`ops-ssh` 开发构建通过 | 端口与地址界限、字段错放、旧数据修正、活动快照、2 MiB 文件上限。未创建监听 |
| [服务日志](docs/parallel/journal-parse-hardening.md) | 专项 7/7，`ops-ssh` 266/266（单测 133、集成 132、文档 1），开发构建通过 | 空输入、缺时间戳、可选优先级、控制字符、16 KiB 行界、缺末尾 LF、重复和空消息、行数与退出码 |

### 第二十五轮主线复验

在 `master` 的 `aa241cf` 使用 Node.js 22.14.0、npm 10.9.2、已有依赖和假数据离线执行。按[本工作区复验 shell](#本工作区复验-shell)限定 CPU 0，先用 `--test-concurrency=1` 运行六份脚本，再运行 `npm run build`。两条命令均退出 0。

| 既有脚本 | 主线通过 | 实测范围 |
| --- | ---: | --- |
| `scripts/test-profile-validation.mjs` | 25/25 | 分组和标签跨字段及跨逗号的孤立代理码元、逐项修正、控制符与正常多语文本、六项同达上限或同时报错、IPv6 与主机分段、端口非法值、标签计数与独立副本 |
| `scripts/test-audit-filter.mjs` | 13/13 | 条件交集、取消和恢复、跨夏令时及跨年、空快照、跨页 JSON 与 CSV 的字段、空值、转义和公式前缀 |
| `scripts/test-audit-source-filter.mjs` | 4/4 | 桌面与 MCP 来源、未知来源归类、组合条件、保序和零匹配 |
| `scripts/test-audit-sort.mjs` | 12/12 | 同毫秒、无效时间、未知类别、三键双向稳定排序、80 条分页及导出顺序 |
| `scripts/test-wsl-docker.mjs` | 11/11 | 默认项与选中项回退、完整状态匹配、容器检索、同名排序和日志文本清理 |
| `scripts/test-wsl-docker-summary.mjs` | 14/14 | 英中状态和未知项、筛选后目标不变、同名异 ID、刷新恢复、256 个发行版与 2,048 个容器的前端汇总 |

**计数依据**　合跑 **79/79 通过**，失败、取消、跳过、待办均为 0。逐一核对输出与脚本中的测试名，79 项全部对应。连接校验脚本在 `783fde6` 有 14 项，当前 25 项，净增 11 项，部分旧用例已改写。其余 54 项为已有的审计与 WSL 前端回归。Node 提示类型剥离仍为实验功能。

**内存示例复核**　另直接调用项目的前端纯函数做了四组检查，均通过，不计入 79 项。

- 1,024 组高低代理码元各覆盖每个高、低码元一次。跨字段拆开时同时报错，修复一侧只剩另一侧提示。字段内配对后，分组 64 和标签 32 个 UTF-8 字节均通过。
- 32 个 `🌐` 刚好占 128 字节。裸 IPv6 `2001:db8::1` 去掉首尾空白后保留，`Web, Web，web` 得到两个标签。另核对带方括号、接口后缀、空段、端口混入及六项同时出错。
- 在内存构造目标两列为 `null` 的广播、OpenSSH 导入和未知 MCP 工具三条事件。按摘要或工具标签各匹配一条，JSON 保留空值，15 列 CSV 的两格留空且摘要不变。未执行存储层写入或超限处理。
- 对已分列的假数据，默认项 `Beta` 的 `Not Running` 归未知，`rUnNiNg`、`正在執行`、`正在运行` 归运行中，`STOPPED` 归已停止。未运行 Windows 命令或解码原始字节。

**生产构建**　TypeScript 5.8.3 的 `tsc --noEmit` 通过。仅为 Vite 构建子进程设置 `envFile=false` 和 `build.write=false`。Vite 6.4.6 转换 172 个模块，内存生成 6 个产物，共 1,122,710 字节。主 JS 含 `profileValidation.ts` 和 `Dialogs.tsx`，611,301 字节，gzip 后 194,710 字节，压缩前仍超过 500 kB。构建前后 `dist/` 原有 6 个文件的路径与 SHA-256 校验值一致。

**并行工作树的记录**　下表来自各分支提交中的原始报告。本次主线只复跑了其中的连接校验脚本和前端构建，未复跑 Rust。两个 `ops-core` 分支各自包含同一组 43 项单测、忽略同一个本机 Linux 采样测试。各分支总数已含相应专项，不累加，不推算合并后的 Rust 总数。

| 记录 | 分支实测 | 已核对的专项边界 |
| --- | --- | --- |
| [连接校验](docs/parallel/profile-validation-hardening.md) | Node 25/25，前端内存构建通过 | 分支另做组件模拟 5/5、1,024 组代理码元及 2,187 个 IPv6 候选对照。模拟结果不计入 Node 脚本 |
| [MCP 核心](docs/parallel/mcp-core-hardening.md) | `ops-core` 单测 43 通过、1 忽略，`mcp_hardening` 20/20，合计 63 通过、0 失败、1 忽略。开发构建通过 | 已解码的重复成员、通知、ID 边界、工具与参数检查顺序、访问条件八种组合，含 LF 恰好 1 MiB 与超限后下一帧恢复。未启动 `ops-mcp` |
| [审计存储](docs/parallel/audit-store-hardening.md) | `ops-ssh` 单测 130（含新增 1）、原审计集成 17、`audit_hardening` 12、其他集成 96、文档测试 1，合计 256 通过、0 失败、0 忽略。开发构建通过 | 两代缺失或损坏、截断、时钟回拨、锁超时与恢复、名单 64 KiB 和整行 5 MiB 到界及多 1 字节。大批导入直接构造存储事件，未测试同等大小的 OpenSSH 文件导入 |
| [WSL 解析](docs/parallel/wsl-parse-hardening.md) | `ops-core` 单测 43 通过、1 忽略，`wsl_hardening` 15/15，合计 58 通过、0 失败、1 忽略。开发和发布构建通过 | 假字节与文本覆盖编码、空表、歧义与缺列、控制字符、名称字符数和状态字节数 128/129、单行 1,024/1,025 字节、发行版 256/257 个及 512 KiB 总限额 |

**文档复核**　README 的 251 处本地链接、43 张表格和 HANDOFF 的 189 处本地链接、42 张表格通过路径、锚点与列数检查。4 个 JSON 示例及 2 条 JSONL 可解析，17 段 shell 通过 `bash -n`。复验命令已与本次执行内容逐字对照，`git diff --check` 通过。

**验收边界**　未跑全量 Node、浏览器回归、Rust 或 Tauri 检查。默认构建写盘、原生桌面与 WebView、Windows 目标编译和真机、实际 WSL/Docker、外部 MCP 客户端、打包和安装均未验收。未连接或验收真实主机、跳板或真实数据库。

### 第二十四轮主线复验

在 `master` 的 `783fde6` 使用 Node.js 22.14.0、npm 10.9.2、已有依赖和假数据离线执行。按[本工作区复验 shell](#本工作区复验-shell)限定 CPU 0，先用 `--experimental-strip-types --test --test-concurrency=1` 串行执行四份脚本，再执行 `npm run build`。两条命令均退出 0。

| 脚本 | 本轮新增通过 | 整份脚本通过 | 覆盖的边界 |
| --- | ---: | ---: | --- |
| `scripts/test-metric-trend.mjs` | 18/18 | 18/18 | 空列、单点、同毫秒、日期上界、缺项、倒退、分位插值、非等间隔与分段拟合、±1 斜率和 ±20 突变边界、三档窗口及导出隔离。三条曲线各 800 点交错合成 2,400 行 |
| `scripts/test-port-summary.mjs` | 13/13 | 28/28 | 空快照、共享或不可见进程、重复端点、等价 IPv6、接口差异、跨协议同号、异常值、原五项与新七项筛选、刷新后分组消失与恢复。2,048 行分别构造 1,024 组双绑定和单组 2,048 个绑定，核对降序 CSV 及隐藏同组行 |
| `scripts/test-snapshot-summary.mjs` | 14/14 | 14/14 | 六区块未读、空、非空和陈旧共 4,096 种组合。核对首读与刷新失败、59,999/60,000/300,000/300,001 毫秒、跨年、回拨、无效时间、恢复、异常合并和复制文本逐行内容 |
| `scripts/test-wsl-docker-summary.mjs` | 14/14 | 14/14 | 空快照、半档舍入、英中状态、未知值、同名异 ID、消失与恢复。4 个分组 × 10 种汇总选择 × 4 个关键词 × 7 种顺序共 1,120 组。另测 256 个发行版和 2,048 个容器，核对 1,024 个异常项的原序与名称降序 |

**计数依据**　四份脚本合跑 **74/74 通过**，失败、取消、跳过和待办均为 0。将输出的 74 个通过项与脚本中的测试名逐一比对，再与 `73ca276` 的端口脚本核对。原有 15 项仍在，其中空快照和预览用例补了断言。扣除这 15 项，本轮新增测试 **59/59 通过**。Node 提示类型剥离仍为实验功能。各分支合跑的相关脚本与本次有重叠，不累加或推算全量结果。

**生产构建**　TypeScript 5.8.3 的 `tsc --noEmit` 通过。仅为 Vite 构建子进程设置 `envFile=false`、`build.write=false`。Vite 6.4.6 转换 172 个模块，内存生成 6 个产物，共 1,121,897 字节。主 JS 为 610,488 字节，gzip 后 194,364 字节，压缩前仍超过 500 kB。主包包含 `metricTrend.ts`、`portSummary.ts`、`snapshotSummary.ts` 和 `wslDockerSummary.ts`。构建前后 `dist/` 原有 6 个文件的路径与 SHA-256 校验值一致。

**README 示例复算**　另用 esbuild 在内存加载项目函数、`src/preview.ts` 中的虚构端口和 WSL 数据及合成时间序列。首次加载时 esbuild 优先查找 `.tsx`，混淆了 `WslDocker.tsx` 与 `wslDocker.ts`。仅在这次复算命令中让 `.ts` 优先，四组断言通过，未计入 74 项。项目构建脚本和源码未改。

- 指标末点在 27,001 毫秒时分两段，斜率 0、突变 0 次。改为 27,000 毫秒后只有一段，记录一次 +100 个百分点的突变。两次均值 25%、P50 为 0%、P95 显示 85%，CSV 保留十二列。
- Web Production 的 6 行端口有 5 个不同端口号和 1 组多绑定。高、中、低、未知依次为 3、1、2、0。七项交集只剩 `[::]:443`，仍有 2 个绑定，六列 CSV 保留两个进程。只把风险改成低则零匹配。
- 会话快照已获取 3/6，有数据 2、空列表 1。进程、磁盘和网络缺失，端口刷新失败且陈旧、网络首读失败。时钟回退 1 毫秒至恰好 5 分钟时，陈旧计数由 1 变为 0。摘要共 12 行，无尾换行。
- WSL 发行版和默认发行版容器的运行中占比分别为 50% 和 33%。容器异常只匹配 `local-cache`，叠加 `8080` 零匹配，单搜则为 `local-api`。另核对 `/build:4` 与分组交集、空列表及 1/8、1/256 的舍入。

**文档复核**　README 的 235 处本地链接、41 张表格和 HANDOFF 的 172 处本地链接、39 张表格均通过路径、锚点与列数检查。4 个 JSON 示例和 2 条 JSONL 可解析，17 段 shell 通过 `bash -n`。已对照实跑命令和输出核对本轮脚本、测试数及构建统计，`git diff --check` 通过。

**验收边界**　主线未跑全量 Node、浏览器回归、Rust 或 Tauri 检查。端口并行记录中的 750×520 Chromium 专项 10/10 使用模拟数据，另三路的组件模拟与静态尺寸估算也只作参考。默认构建写盘、原生桌面与 WebView、系统剪贴板、实际下载、Windows 真机、实际 WSL/Docker 和打包安装均未验收。未连接或验收真实主机、跳板或真实数据库。

### 第二十三轮主线复验

在 `master` 的 `73ca276` 用 Node.js 22.14.0、npm 10.9.2、已有依赖和假数据离线执行。按[本工作区复验 shell](#本工作区复验-shell)限制在 CPU 0，使用 `--experimental-strip-types --test --test-concurrency=1` 合跑以下四份新增脚本，再执行 `npm run build`。两条命令均退出 0。

| 新增脚本 | 本轮通过 | 已覆盖的边界 |
| --- | ---: | --- |
| `scripts/test-disk-summary.mjs` | 18/18 | 空快照、0% 到 100% 的所有整数值、异常值、同源挂载、保留空间、独立取整、大整数与相邻 KiB、并列截取、三项交集、清除刷新和四键双向排序。2,048 行含 4,096 字节挂载点，六列 CSV 导出 1,024 行 |
| `scripts/test-interface-summary.mjs` | 17/17 | 空快照、管理与链路状态、双栈去重、回环与仅回环、错族、非法前缀、空白 MAC、异常地址、同名刷新和七列 CSV。按 7 个接口对照 2,880 组条件，另在 1,024 个接口中命中末条地址并导出该接口全部 128 条 |
| `scripts/test-fingerprint-summary.mjs` | 15/15 | 空库、同名、三等分、0.5% 和 12.5% 舍入、异常核验值、未知筛选值、缺失跳板引用、多级路径、隐藏异常计数和刷新。2,048 条连接中逐行核对 384 条降序 JSON 和 CSV 记录 |
| `scripts/test-audit-category-summary.mjs` | 15/15 | 零分母、12.5% 和 87.5% 舍入、重复事件、取消优先、非布尔结果、未知类别和来源、失败并列、六项交集、组消失与恢复、字段隔离。167 条中选出 165 条，末页 5 条，明细跨页同序，汇总 CSV 和趋势不变 |

**新增 Node 专项合计 65/65 通过**，失败、取消、跳过、待办均为 0。Node 提示类型剥离仍为实验功能。磁盘、接口、指纹和审计并行记录的 78/78、66/66、40/40、75/75 均含既有用例，未计入本轮新增数，也未推算全量结果。

**生产构建**　TypeScript 5.8.3 的 `tsc --noEmit` 通过。沿用项目配置，仅对 Vite 构建子进程设置 `envFile=false`、`build.write=false`。Vite 6.4.6 转换 169 个模块，内存生成 6 个产物，共 1,107,765 字节。主 JS 为 596,356 字节，gzip 后 189,711 字节，压缩前仍超过 500 kB。主包包含 `diskSummary.ts`、`interfaceSummary.ts`、`fingerprintSummary.ts` 和 `auditCategorySummary.ts`。构建前后 `dist/` 原有 6 个文件的 SHA-256 校验值一致。

**README 示例复算**　用 esbuild 在内存加载项目函数和 `src/preview.ts` 假数据，四组断言通过，单列于 65 项之外。

- 磁盘演示总容量 652 GiB、已用 541.25 GiB、可用 110.75 GiB。使用率前三依次为 `/var/log`、`/data`、`/`，可用最少依次为 `/var/log`、`/run`、`/data`。搜索 `Vd` 并选数据与服务，高档只剩 `/data`，中档零匹配，分类合计仍为 2 项、550 GiB。
- 接口演示的公网合计为 4 条、2 个接口。选公网、叠加无 MAC、再选双栈、单独清除无 MAC，七列 CSV 数据行数依次为 4、1、0、3。零匹配时界面禁用下载。另核对 Database 01 的 `db1` 管理状态为 UP、链路为 DOWN 且无地址。
- 指纹演示初始 4 条全部已固定。另将 4 条演示连接的副本串成一条跳板链，2 条已固定、1 条未固定、1 条异常，其中 3 条经跳板。两个开关同时开启后按状态降序导出异常、未固定各 1 条，JSON 指纹均为 `null`，CSV 对应格留空。筛至只剩未固定项时全库异常数仍为 1。
- 审计演示固定在本机中午，8 条均在同一天。桌面端和 MCP 成功率分别为 83% 和 50%，终端与 MCP 工具各失败 1 条，按菜单顺序排名。汇总选 MCP 来源并只看失败，仅剩 `get_status`。再搜 `exec_command` 后零匹配，四列汇总 CSV 不变。

**文档复核**　README 的 219 处本地链接、40 张表格和 HANDOFF 的 161 处本地链接、37 张表格均通过路径、锚点与列数检查。4 个 JSON 示例和 2 条 JSONL 可解析，17 段 shell 通过 `bash -n`。逐项核对两份文档中的通过数、构建统计和本轮复验命令，`git diff --check` 通过。

**验收边界**　未跑全量 Node、浏览器回归、Rust 或 Tauri 检查。并行记录的组件模拟和 750×520 静态估算仅作参考。默认构建写盘、原生桌面与 WebView、系统剪贴板、下载落盘、Windows 真机及打包安装均未验收。未连接或验收真实主机、跳板或数据库。

### 第二十二轮主线复验

在 `master` 的 `e0be8ee` 使用 Node.js 22.14.0、npm 10.9.2、已有依赖和假数据离线执行。按[本工作区复验 shell](#本工作区复验-shell)限定 CPU 0 和单并发，先合跑四份新增脚本，再执行 `npm run build`，两条命令均退出 0。

| 新增脚本 | 本轮通过 | 已覆盖的边界 |
| --- | ---: | --- |
| `scripts/test-process-summary.mjs` | 17/17 | 用户大小写、数字 UID、特殊键、CPU 和内存分界值、异常首字符、RSS 大整数、无效值、同名并列、半档舍入与零分母、空快照、用户消失与恢复、五项交集、四键双向和九列 CSV，含 2,048 行上限 |
| `scripts/test-container-summary.mjs` | 18/18 | 15 格和 35 种原始组合、仓库标签与摘要、IPv6、空路径、端口范围、异常字段、零匹配与刷新恢复、CSV 转义和公式防护。对照 6,048 组筛选排序，另在 2,048 行中逐条核对 1,024 行导出 |
| `scripts/test-transfer-summary.mjs` | 16/16 | 两方向与五状态、同名冲突、空队列、零匹配、零字节与未知大小、部分失败和取消、超出估值、提交前进度、大整数、重试与清除、四键双向排序和 CSV，含 2,000 项冻结快照 |
| `scripts/test-reachability-summary.mjs` | 17/17 | 空库与未完成、未知状态、0 ms、重复和异常耗时、奇偶中位数、P95 取整、最慢并列、跨午夜、五分钟临界点、未来时间、复测与筛选。2,048 条连接中按序导出 1,024 条未检测项 |

**Node 专项合计 68/68 通过**，失败、取消、跳过、待办均为 0。Node 提示类型剥离仍为实验功能。进程、容器、传输和连通性并行记录中的 61/61、59/59、67/67、81/81 均含既有测试，未累加到主线结果，也未推算全量通过数。

**生产构建**　TypeScript 5.8.3 的 `tsc --noEmit` 通过，Vite 6.4.6 转换 165 个模块。复用项目配置，仅对 Vite 构建子进程设置 `envFile=false`、`build.write=false`。内存生成 6 个产物，共 1,097,377 字节。主 JS 为 585,968 字节，gzip 后 186,490 字节，压缩前仍超过 500 kB。主包已核对 `processSummary.ts`、`containerSummary.ts`、`transferSummary.ts` 和 `reachabilitySummary.ts`。构建前后 `dist/` 原有 6 个文件的 SHA-256 校验值一致。

**README 示例复算**　用 esbuild 在内存加载项目函数、`src/preview.ts` 的演示数据和合成传输任务，以下四组断言通过，单列于 68 项之外。

- Web Production 有 6 个进程、4 个用户、1 个僵尸。CPU 和内存前三名分别占 97.9%、98.5%。`tide` 的 3 个进程合计 CPU 147.1%、RSS 636 MiB。选该用户和 CPU「很高」仅 PID 4102，再选内存「高」零匹配。搜索 `TiDe` 后核对进程名双向及 PID 降序的九列 CSV。
- 5 个远端演示容器中有映射 1 个、无映射 4 个。搜索 `fleet:` 并选 fleet 仓库、无映射和无健康检查，镜像降序的七列 CSV 依次为 `tide-worker`、`beacon-export`。切到其他、运行中分别匹配 1、0 个。
- 单项提交前九列 CSV 进度为 99%，字节完成率 100%，任务完成率 0%。加入空文件、失败项和大小未知的取消项后，已传 127 B，按大小已知任务的 120 B 除以 180 B 算得字节完成率 66%，任务完成率、失败与取消占比各 25%。单独统计空文件或未知大小项时字节完成率均不可算。
- 4 条演示检测回复的可达率为 75%，中位数 22.5 ms，P95 为 33 ms，最慢的 Dev Sandbox 不可达。只筛可达项时九列 CSV 剩 3 行。模拟同一时刻完成，300,000 ms 和 300,001 ms 时分别过期 0、4 条。最慢项复测排队后中位数 19 ms，P95 为 26 ms，过期 3 条。

**文档复核**　用 Node 核对 README 的 201 处本地链接和 39 张表格、HANDOFF 的 150 处本地链接和 35 张表格，路径、锚点与列数均通过。4 个 JSON 示例和 2 条 JSONL 可解析，17 段 shell 通过 `bash -n`。两份文档的分项数字、复验脚本和构建参数已核对，`git diff --check` 通过。

**验收边界**　未跑全量 Node、浏览器回归、Rust 或 Tauri 检查。默认构建写盘、原生桌面与 WebView、实际下载落盘、Windows 真机及打包安装未验收。未连接真实主机或数据库，未实测远端 `ps`、Docker、SFTP、TCP 或跳板。各分支的模拟交互和静态尺寸估算仅作历史参考。

### 第二十一轮主线复验

在 `master` 的 `09edd0d` 使用 Node.js 22.14.0、npm 10.9.2、已有依赖和假数据离线执行。限定单核和单并发，先合跑下表四份新增脚本，再执行 `npm run build`，两条命令均退出 0。原复验命令保存在 `0c07c59` 的 `HANDOFF.md`。

| 新增脚本 | 本轮通过 | 覆盖的边界 |
| --- | ---: | --- |
| `scripts/test-audit-trend.mjs` | 16/16 | 跨年、闰日、尼泊尔时区、23 和 25 小时日、首尾毫秒、非法时间、空日、取消、失败率舍入、峰值与连续段并列、跨页重复、明细零匹配和字段隔离 |
| `scripts/test-interface-address.mjs` | 23/23 | 网段两端、合法前缀、错族与无效文本、重复条目、仅回环、空快照、刷新替换、四项交集与清除、三键双向排序、CSV 转义。1,024 个接口中命中一个接口的第 128 条地址，仍导出该接口全部 128 条 |
| `scripts/test-port-summary.mjs` | 15/15 | 空快照、通配符、接口后缀、映射地址、跨协议去重、端口段边界、异常值、交叉计数与五项交集。排除 `NaN` 后顺序正确，2,048 条中逐行核对 256 条降序 CSV |
| `scripts/test-service-summary.mjs` | 15/15 | 原值组合、异常重叠与近似值、百分比舍入、三项交集、空快照、组合消失与恢复、两键双向和 CSV。2,048 项中逐行核对 1,024 行导出，另测 2,048 种不同组合 |

**Node 专项合计 69/69 通过**，失败、取消、跳过、待办均为 0。Node 提示类型剥离仍为实验功能。四份分支记录中的 60/60、49/49、60/60、48/48 各含既有测试，未累加到本次结果，也未据此推算全量通过数。

**生产构建**　TypeScript 5.8.3 的 `tsc --noEmit` 通过，Vite 6.4.6 转换 161 个模块。仅对 Vite 构建子进程加载内存配置，复用项目配置并设 `envFile=false`、`build.write=false`。内存中生成 6 个产物，共 1,079,248 字节，主 JS 567,839 字节，gzip 后 180,172 字节，压缩前仍超过 500 kB。主包中已核对 `auditTrend.ts`、`interfaceAddress.ts`、`portSummary.ts` 和 `serviceSummary.ts`。构建前后 `dist/` 原有 6 个文件的 SHA-256 校验值一致。

**README 示例复算**　用 esbuild 在内存加载项目函数、`preview.ts` 的演示数据及合成假记录，四组检查通过，单列于 69 项之外。

- 纽约本地中午读取 8 条当日演示记录，其中 2 条失败，失败率 25%。来源 MCP、只看失败匹配 1 条，再搜 `exec_command` 零匹配。另造 6 条记录，当天成功、失败、取消各 1 条，失败率 33%，前一天也有失败，连续 2 天。另有无效时间和时段外各 1 条，汇总 CSV 总计仍为 6。
- Web Production 的 IPv4 公网有 2 条、1 个接口，IPv6 全局有 2 条、2 个接口。选 IPv6 全局和仅 UP，按地址数升序为 `tunnel0`、`ens3`。再搜 `2.11/24`，七列 CSV 保留 `ens3` 的 3 条地址。Database 01 选无地址、仅 UP 和 IPv4 公网时零匹配，清除分类后导出 `db1` 一行，地址族和地址留空。
- Web Production 的 6 条监听有 5 个不同端口号，IPv4、IPv6、未知分别为 3、2、1 条，系统、注册、动态分别为 5、1、0 条。选 TCP、IPv6、系统、全部地址并搜 `worker`，六列 CSV 仅一行，保留两个进程。清除后按端口降序核对了全部 6 行的范围标签。
- Web Production 的 6 项服务有 4 种组合，`loaded × active` 有 3 项，再选运行中剩 2 项。运行中和失败分别占 33%、17%。按状态升序导出全部异常，五列 CSV 先列 `tide-sync.service` 后列 `beacon-export.service`。另造 `error × failed`，两项分计各 1，异常合计 1。

**文档复核**　README 的 189 处本地链接和 37 张表格、HANDOFF 的 140 处本地链接和 33 张表格均通过路径、锚点与列数检查。4 个 JSON 示例和 2 条 JSONL 可解析，17 段 shell 通过 `bash -n` 语法检查。已核对第二十一轮复验命令与实际执行内容一致，`git diff --check` 通过。

**验收边界**　未跑全量 Node、浏览器回归、Rust 或 Tauri 检查。未验证默认构建写盘、原生桌面与 WebView、实际下载落盘、Windows 真机或打包安装。未连接真实主机或数据库，未实测本机审计文件读写及远端 `ip`、`ss`、`systemctl` 输出。各分支的模拟交互、枚举检查与静态布局估算只作历史参考。

### 第二十轮主线复验

在 `master` 的 `b9ce5b3` 用 Node.js 22.14.0、npm 10.9.2、已有依赖和假数据离线执行。限定单个 CPU 和单并发，先合跑四份新增测试，再执行 `npm run build`，两条命令均退出 0。原复验命令保存在 `bb6ac4b` 的 `HANDOFF.md`。

| 新增脚本 | 本轮通过 | 覆盖的边界 |
| --- | ---: | --- |
| `scripts/test-forward-health.mjs` | 21/21 | 四档优先级、跨连接与同 ID、无效主机和端口、空清单、状态不可用、2,800 组筛选排序组合，2,048 条判重后按原字段导出 1,024 条 |
| `scripts/test-reachability-bands.mjs` | 17/17 | 0、19/20、99/100、299/300 ms，失败耗时、无效值、两种分母、独立舍入、空库、复测、稳定排序、跳板入口，2,048 行中按名称降序导出 1,024 行 |
| `scripts/test-disk-group.mjs` | 17/17 | 五类首段边界、异常路径、同源挂载、大整数精度、保留空间、未知使用率、三项交集、四键双向与六列 CSV、空快照与刷新，2,048 行及 4,096 字节路径 |
| `scripts/test-metric-episodes.mjs` | 16/16 | 空历史、等于阈值、单点、回落、缺项、非法值、时间倒退、同毫秒与并列、2.5 倍临界值、8 种开关组合、独立缩减、导出隔离及 100,800 条假采样 |

**Node 专项合计 71/71 通过**，失败、取消、跳过和待办均为 0。Node 提示类型剥离仍是实验功能。四份并行记录中的 51/51、64/64、60/60 和 68/68 含各自的既有测试，只作分支历史参考，未计入主线复验，也未据此推算全量结果。

**生产构建**　TypeScript 5.8.3 的 `tsc --noEmit` 通过，Vite 6.4.6 转换 157 个模块。仅为 Vite 构建子进程加载内存配置，复用项目配置并设置 `envFile=false` 和 `build.write=false`。共生成 6 个内存产物、1,065,498 字节。主 JS 554,089 字节，gzip 后 175,737 字节，压缩前仍超过 500 kB。主包中已核对 `forwardHealth.ts`、`reachabilityBands.ts`、`diskGroup.ts` 和 `metricEpisodes.ts`。构建前后 `dist/` 原有 6 个文件的 SHA-256 校验值一致。

**README 示例复算**　另用 esbuild 在内存加载项目函数和 `preview.ts` 的假数据，以下四组均通过，不计入 71 项。

- 跨连接的本地和动态规则用 `localhost` 与 `127.0.0.1` 监听同一端口，当前连接仅显示和导出 1 条冲突规则。去掉本地规则目标后自身归异常，对端仍冲突。把对端改为 `::1` 后，原完整本地规则归仅回环。
- 4 条演示连接仅完成首条时，可达占 100%，极快占 25%，未检测占 75%。完成后极快 2 条、正常 1 条、不可达 1 条。九列 CSV 按延迟降序为 33、26、19、12 ms。
- Web Production 的系统根、数据与服务、临时与运行时分别为 100、550、2 GiB，另两类为零。总容量 652 GiB，可用 110.75 GiB。搜 `Vd`、选高使用率和数据与服务，六列 CSV 只含 `/data`。
- CPU 阈值 90%，第 0、6、12、27 秒依次为 91%、95%、95%、92%。最长段 27 秒，并列峰值取第 6 秒。末点推迟 1 毫秒后分为 12 秒和 0 秒两段，逐点 CSV 仍为十二列。

**文档复核**　用 Node 检查 README 的 175 处本地链接、34 张表格和 HANDOFF 的 129 处本地链接、31 张表格，路径、锚点与列数均通过。4 个 JSON 示例和 2 条 JSONL 可解析，17 段 shell 通过 `bash -n` 语法检查。第二十轮复验命令与实跑内容一致，`git diff --check` 通过。

**验收边界**　未跑全量 Node、浏览器回归、Rust 或 Tauri 检查。未验证默认加载器写盘、原生桌面与 WebView、实际下载落盘、Windows 真机或打包安装。未连接真实主机或数据库，未验收 SSH 转发、TCP 检测、跳板、远端 `df` 或实际采样与告警。分支组件模拟和静态布局估算均未计为桌面验收。

### 第十九轮主线复验

在 `master` 的 `e510720` 上使用 Node.js 22.14.0、npm 10.9.2、已有依赖和假数据离线执行。按当时的[复验 shell](#本工作区复验-shell)限制并发，先跑下表四份脚本，再跑生产构建，两条命令均退出 0。原命令保存在 `f39e3f1` 的 `HANDOFF.md`。

| 新增脚本 | 本轮通过 | 已覆盖的边界 |
| --- | ---: | --- |
| `scripts/test-broadcast-history.mjs` | 11/11 | 空白、部分与全部失败、原文去重、20 条淘汰、1,024 码点与 4,096 字节、同预览不同原文、回填、清空、取消和编辑后确认 |
| `scripts/test-container-health.mjs` | 14/14 | 五档解析、残缺与矛盾标记、三项交集、全量计数、排序、空态与清除、刷新、CSV 转义。2,048 行中匹配并逐行核对 1,024 行 ID |
| `scripts/test-metric-gaps.mjs` | 13/13 | 空、单点、非法值、乱序与去重、偶数个间隔、2.5 倍边界、连续缺口、首末点、最长段、覆盖率上限、同毫秒 CSV 与汇总 JSON 不变 |
| `scripts/test-transfer-eta.mjs` | 18/18 | 未知大小、空文件、99% 待提交、时长进位、超大字节数、并发溢出、停速恢复、重试、1,000 项队列、隐藏冲突与 CSV 原速度 |

**Node 专项合计 56/56 通过**，失败、取消、跳过、待办均为 0。有类型剥离实验性提示。仅统计这次主线执行的四份脚本，不累加分支复验或上轮全量结果。

**生产构建**　`npm run build` 通过 TypeScript 5.8.3 的 `tsc --noEmit`，Vite 6.4.6 转换 153 个模块。为保留工作区已有的 `dist/`，只在 Vite 子进程使用临时内存配置，复用项目配置并设 `build.write=false`。从内存产物统计到 6 个文件，共 1,053,775 字节。主 JS 含四个新增模块，542,366 字节，gzip 后 171,878 字节，压缩前仍超过 500 kB。未验证默认加载器写盘。

**README 示例复算**　另用项目函数与假数据核对四组示例，不计入 56 项。广播 3 个目标成功入队 2 个，成功率 67%，只记一条原文，TXT 和 CSV 均不含命令。Web Production 演示快照中健康 1 个、无健康检查 4 个，叠加 `fleet:` 后两行按镜像降序与 CSV 一致，再选运行中剩 0 行。第 0、6、12、27 秒的四点无缺口、覆盖率 66.7%，末点延后 1 毫秒即有一处缺口。传输速度从 100 变为 300 B/s 时平滑值为 150 B/s，单项 6 秒、含等待冲突的整队 12 秒，CSV 仍为 300 B/s。

**文档复核**　README 的 157 处本地链接、31 张表格和 HANDOFF 的 117 处本地链接、29 张表格均通过路径、锚点与列数检查。4 个 JSON 示例、2 条 JSONL 可解析，17 段 shell 通过 `bash -n`。四个合并提交的第二父提交与功能记录一致。构建前后 `dist/` 原有 6 个文件的 SHA-256 校验值一致，`git diff --check` 通过。

**验收边界**　未运行全量 Node、浏览器回归、Rust 或 Tauri 检查。未验收原生桌面与 WebView、实际文件下载落盘、Windows 真机及打包安装。未连接真实主机或数据库，未验证 SSH、PTY、Docker、实际采样或 SFTP 传输。

### 第十八轮主线复验

在 `54df241` 的主线工作区使用 Node.js 22.14.0、npm 10.9.2、已有依赖和假数据。恢复写权限后从磁盘运行修订后的脚本，限制在两个 CPU 上依次验证。下表为正式复验结果，均退出 0。

| 检查 | 本轮实测 |
| --- | --- |
| `node --experimental-strip-types --test --experimental-test-isolation=none scripts/test-reachability-filter.mjs scripts/test-search-history.mjs scripts/test-shortcuts.mjs` | 52/52 通过，失败、取消、跳过、待办均为 0 |
| `npm run build` | TypeScript 5.8.3 通过，Vite 6.4.6 默认加载器转换 149 个模块。`dist/` 共 6 个文件、1,046,878 字节。主 JS 535.47 kB，gzip 后 169.45 kB，仍有超过 500 kB 的体积提示 |
| `node --experimental-strip-types --test scripts/test-*.mjs` | 77 份脚本，**890/890 通过**，失败、取消、跳过和待办均为 0。Node 提示类型剥离仍为实验功能 |

第十七轮 856 项加本轮新增 34 项共 890 项。下列三组专项用例已计入全量结果。

- **连通性 18 项**　五项全库计数、已完成占比、空库与未检测、非法阶段与状态、逐字段搜索、IPv6、复测清除旧值、缺值稳定置尾、CSV 转义，以及 2,048 条交错数据中的 1,024 条未检测导出。
- **搜索历史 16 项**　空白、精确去重、20 条淘汰、256 个码点截取、浏览边界与草稿恢复、取消组字、修饰键组合、模拟 xterm 的匹配选项和回绕。
- **快捷键 18 项**　原失败用例先后命中旧焦点和 Enter 断言。修订后的同一用例在全量 TAP 第 657 项通过，仍检查无关输入框隔离、组字保护和首尾回绕。

**补充复核**　此前在只读环境用模拟元素和 React 钩子调用实际按键处理器，12 类目标共 396 组通过。离线演示初始可导出 4 行，完成后可达 75%、不可达 25%，延迟降序为 33、26、19、12 ms。排队和检测中复测行后五列为空，调用失败转未知。以上不计入 Node 测试数。

**验收边界**　本轮未跑浏览器回归、Rust 或 Tauri 检查。原生桌面与 WebView、真实主机和 SSH、实际 PTY、SFTP 与 CSV 下载落盘、Windows 真机和打包安装均未验收。

### 第十七轮主线复验

在 `master` 的 `7038035` 上，用 Node.js 22.14.0、npm 10.9.2 和项目内已装依赖按[复验 shell](#本工作区复验-shell)离线运行。两条命令均退出 0，未安装系统包，未连接真实主机或数据库。

| 检查 | 本轮实测 |
| --- | --- |
| `npm run build` | TypeScript 5.8.3 检查通过，Vite 6.4.6 默认加载器转换 147 个模块。`dist/` 共 6 个文件、1,043,160 字节。主 JS 531.75 kB，gzip 后 168.18 kB，仍有超过 500 kB 的体积提示 |
| `node --experimental-strip-types --test scripts/test-*.mjs` | 75 份脚本，**856/856 通过**，失败、取消、跳过、待办均为 0。Node 提示类型剥离仍为实验功能 |

按测试名与本次全量 TAP 输出逐项比对。第十七轮新增 **53/53 通过**，与原有 803 项合计 856 项。各路单跑和模拟交互不重复计数。

| 脚本 | TAP 序号 | 通过 | 边界覆盖 |
| --- | --- | --- | --- |
| `test-quick-connect-filter.mjs` | 446–456 | 11/11 | 范围重叠、重复和失效标签、有限时间戳、空组与同名自定义组、IPv6、多词交集、单独清除、换序和 2,048 条交错连接 |
| `test-connection-filter.mjs` | 76–91 | 16/16 | 跳板缺失或失效、MCP 开关、四项交集、登录地址、续组折叠、取消最后一条收藏、零匹配和原序清单 |
| `test-snippet-filter.mjs` | 663–674 | 12/12 | 空白说明、重名、字面匹配、仅示例匹配、未加载与空库、收藏和排序、隐藏查重、全库导出和 21,000 条合成记录 |
| `test-settings-changed.mjs` | 581–594 | 14/14 | 六项逐一修改与撤销、16 种配色组合、数字等价及上下限、非法值、零匹配、部分写入生效与结果独立性 |

**示例复核**　通过标准输入用 esbuild 在内存加载 `preview.ts` 和本轮纯函数。首次检查时，临时片段样例误用了整个数组，缺少命令字段。改为复制单条记录后重跑，四组均通过，未修改仓库脚本。以下检查独立于上述 Node 测试。

- 快速连接只把 Web Production 设为已打开。选「已打开」和「生产环境」并搜 `db01` 时零匹配，只清范围恢复 Database 01。另验只清分组、使用时间 0、负数、未来时间及非有限数。
- 侧栏「MCP 已授权」叠加「生产环境」、`Web` 和 `deploy` 只命中 Web Production，改选「测试环境」为零。授权计数仍为 1，十列 CSV 按原序保留 4 条。另验失效跳板仍计入范围。
- 个人库只有无说明的「检查负载」时，搜 `uptime` 并选「有说明」只命中内置「系统负载」。目录 CSV 和 JSON 各保留 1 条个人记录，隐藏的同名导入项仍跳过。
- 清空字号并开启「只看已修改」后搜 `光标`，修改 1 项、可见 0 项，整份校验仍报错。另验同属深色的两套配色、数字等价、分批生效后的计数和 `harbor-settings` v1 导出。

**文档复核**　README 的 136 处链接和 29 张表格、HANDOFF 的 102 处链接和 27 张表格通过本地目标、锚点和列数检查。4 个 JSON 示例及 2 条 JSONL 可解析，15 段 shell 通过 `bash -n`。两份文档的既有兼容标识均保留。第八轮源码核对、功能口径和「待核对与修正」均与 `7038035` 逐字一致。`git diff --check` 通过，跟踪差异仅涉及这两份文档。

**验收边界**　本轮未跑 Rust、Tauri 检查或浏览器回归。下节的 Chromium 30/30 属于第十六轮巡检。原生桌面与 WebView、真实主机和 SSH、实际 PTY 与 SFTP、系统文件选择和下载落盘、Windows 真机及打包安装均未验收。

### 第十六轮合并后巡检与主线复验

第十六轮合并后巡检数字由用户提供。当时在 `master` 的 `b7cc97a` 使用 Node.js 22.14.0、npm 10.9.2 和项目内已有依赖离线复验。只用假数据，未连接真实主机或安装系统包。

| 检查 | 合并后巡检 | 本轮主线实跑 |
| --- | --- | --- |
| `npm run build` | 通过 | 退出码 0。TypeScript 5.8.3 与 Vite 6.4.6 默认加载器通过，143 个模块，`dist/` 生成 6 个文件共 1,039,560 字节。主 JS 528.15 kB，gzip 后 166.90 kB，保留超过 500 kB 的体积提示 |
| `node --experimental-strip-types --test scripts/test-*.mjs` | 803/803 通过 | 退出码 0。71 份脚本，**803/803 通过**，失败、取消、跳过和待办均为 0。Node 提示类型剥离仍为实验功能 |
| Rust 测试 | `ops-core` 43 通过、1 忽略，`ops-ssh` 243 通过，`ops-mcp` 24 通过 | 未复跑 |
| Tauri `cargo check` | 通过 | 未复跑 |
| Chromium 模拟回归 | 30/30 个入口全部通过 | 未复跑 |

**专项用例**　逐一匹配本次全量 TAP 输出的测试名。第十六轮新增 32/32 通过，已计入 803 项。

| 脚本 | TAP 序号 | 通过 | 已覆盖边界 |
| --- | --- | --- | --- |
| `test-disk-filter.mjs` | 127–138 | 12/12 | 0–100 的全部整数、19 种非法或缺失输入、保留空间、零可用、交集与空数组、同源挂载、四键双向 CSV、2,048 行和 4,096 字节路径 |
| `test-interface-filter.mjs` | 269–272 | 4/4 | 五个选项、双栈重叠计数、仅 UP 与接口名或地址交集、空快照、零匹配、单项与全部清除 |
| `test-file-filter.mjs` | 158–169 | 12/12 | 未知类型、字面搜索、异常大小、时间戳 0、空目录、清单顺序、部分或全部隐藏、全选范围、1,000 项中末尾的长名称 |
| `test-audit-source-filter.mjs` | 26–29 | 4/4 | 桌面端、MCP 与未知来源、原序、来源与类别、动作、结果、关键词组合、空快照与零匹配 |

**示例复核**　另用标准输入和 esbuild 在内存中加载 `preview.ts` 演示数据及主线纯函数，四组断言均通过，独立于 803 项。未启动浏览器，也未写出示例文件。

- Web Production 搜 `Vd`，高档仅 `/data`，低档仅 `/`，中档为空。全部档位按挂载点降序导出与列表同序，总容量 652 GiB、可用 110.75 GiB。Database 01 中档为 `/srv/db`。另注入 101%，归未知，CSV 保留 `101%`。
- 有 IPv6、仅 UP 与 `2.11/24` 同时命中 `ens3`，CSV 展开为 2 行 IPv4、1 行 IPv6。Database 01 的 `db1` 链路 DOWN，管理状态已启用，无地址仍导出 1 行。
- SFTP 初始目录单选 `README.md` 占 45%。普通文件按大小降序导出 2 项，改选目录导出 4 项，再搜 `README` 匹配 0/6。后两种情况下均有 2 个隐藏勾选，批量目标仍依次为 `README.md`、`deploy.sh`。
- 演示审计 8 条，桌面端 6、MCP 2，MCP 失败 1 条，再搜 `exec_command` 为 0 条。另验旧调用缺省来源、未知来源标签与导出原值。合成 88 条事件，六项交集命中 81 条，跨两页明细 JSON 与 CSV 顺序一致，汇总仍计 88 条。

**文档与范围复核**　README 的 120 处链接和 28 张表格、HANDOFF 的 92 处链接和 24 张表格通过本地目标、锚点和列数检查。4 个 JSON 示例及 2 条 JSONL 均可解析，复验 shell 通过 `bash -n`。第八轮源码核对、功能口径和「待核对与修正」均与 `b7cc97a` 逐字一致。`git diff --check` 通过，改动仅涉及两份根文档。

**验收边界**　原生桌面与 WebView、真实主机与 SSH、实际 PTY 和 SFTP、原生文件选择与下载落盘、Windows 真机及打包安装均未验收。

### 第十五轮合并后主线复验

本轮在主线 `d4e5fbf` 以复验 shell、Node.js 22.14.0、npm 10.9.2、TypeScript 5.8.3、Vite 6.4.6 和项目内已有依赖执行。只使用假数据和本机临时目录，没有连接主机或读取凭据。构建和全量 Node 测试均按用户要求实跑。

| 检查 | 实测结果 |
| --- | --- |
| `npm run build` | 退出码 0。Vite 转换 **141 个模块**，生成 `dist/` 6 个文件。主 JS 522.85 kB，gzip 后 165.16 kB，保留 Vite 的超过 500 kB 体积提示 |
| `node --experimental-strip-types --test scripts/test-*.mjs` | 退出码 0，**771/771 通过**，失败、取消、跳过和待办均为 0。Node 仅提示类型剥离仍是实验功能 |
| 第十五轮四份专项脚本 | `test-sshconfig-sort.mjs` 13/13、`test-port-filter.mjs` 13/13、`test-process-filter.mjs` 13/13、`test-wsl-docker-sort.mjs` 16/16，共 55 项，已计入 771 项 |
| Rust、Tauri、Chromium | 本轮合并后巡检未复跑，不能据此宣称通过。第十四轮服务检查的单项历史结果仍见下方，原生桌面、真实主机和 Windows 真机未验收 |

全量测试从空快照、零匹配、未知状态或协议、空值稳定置尾、交集筛选、筛选后排名和导出、跨页 OpenSSH 预览、2,048 条输入以及 WSL 日志对象和完整 ID 保留等边界逐项通过。构建只写入忽略的 `dist/`，没有修改脚本、依赖、共享样式或四路源码。

### 第十四轮合并后巡检与主线复验

合并后巡检结果由用户提供。本轮使用[复验 shell](#本工作区复验-shell)、Node.js 22.14.0、npm 10.9.2 和项目内依赖，在 `master` 的 `8ad9570` 先构建复现，再对布局修复后的产物复验。各列单独记录。

| 检查 | 第十四轮合并后巡检 | 修复后主线复验 |
| --- | --- | --- |
| `npm run build` | 通过 | 退出码 0。TypeScript 5.8.3 与 Vite 6.4.6 默认加载器通过，137 个模块，6 个产物共 1,027,801 字节。主脚本 516.39 kB，gzip 后 162.89 kB，触发 500 kB 体积提示 |
| `node --experimental-strip-types --test scripts/test-*.mjs` | 716/716 通过 | 退出码 0。63 份脚本，716/716 通过，失败、取消、跳过和待办均为 0。Node 提示类型剥离仍为实验功能 |
| Rust 测试 | `ops-core` 43 通过、1 忽略，`ops-ssh` 243 通过，`ops-mcp` 24 通过 | 未复跑 |
| Tauri `cargo check` | 默认和 `--features custom-protocol` 均通过 | 未复跑 |
| Chromium 模拟回归 | 29/30 通过，唯一失败为 `scripts/check-services.mjs` 的 `deepStrictEqual` 断言 | `node scripts/check-services.mjs` 单跑通过，退出码 0。其余 29 项未复跑 |

**复现与定位**　未改动的脚本在 HeadlessChrome 143.0.7499.0、750×520 下退出 1。第 49 行比较 `geometry.overflow` 与空数组时得到 `[["SECTION","services",216,216,345,362]]`。命中的是服务日志区，宽度正常，控件均可点击，标题未换行。五个级别按钮在 192 像素可用宽度下折成两行，级别组高 50 像素。面板可用高度 345 像素，内容高 362 像素，列表可视高度 89 像素，低于原要求的 90 像素。另用模拟 IPC 加入刷新失败提示，内容高 387 像素。确认是布局回归，原定位和期望有效。

**原检查复验**　刷新、筛选、空列表、审计、会话隔离、乱序回复和断开重连通过。两套主题下服务文字最低对比分别为 7.84 和 6.15。日志四组场景各测 390×680、640×580、750×520、940×650、1360×860，20 次布局检查通过，最低列表高度 109 像素。覆盖 3 个日志会话、10 次读取、4 档行数、500 行与长消息、2 次复制回执，无意外 IPC 或加载后网络请求。

**日志专项补验**　复用本地预览与模拟 IPC，用标准输入运行一次性检查，不计入全量 Node 或巡检数。

- 750×520、255 字符单元名、500 行、五类各 100 行、250 种消息和 250 行重复。模拟时钟前移 6 分钟后刷新超时，陈旧提醒与错误同时出现。面板无溢出，五个按钮仍在一排，所有控件可命中且宽高至少 24 像素，列表可视高度 90 像素。
- 8 行假数据中 ` CACHE ` 命中 5 行，取消信息和未知后剩 3 行。逐行核对重复项和先后顺序，模拟剪贴板与 TXT 一致，CSV 含 BOM 和 CRLF，两个下载 Blob 均逐字节符合预期。另核对 UTC 搜索、全不选、只选未知、忙时禁用、刷新失败保留、切换行数、空快照仍可切换级别、返回重开恢复默认。无额外读取或意外 IPC。

**第十四轮 Node 覆盖**　按测试名逐项匹配本次全量 TAP 输出。新增 36/36 通过，连同第十三轮的 680 项共 716 项。

| 测试脚本 | 本次 TAP 序号 | 通过 | 覆盖的边界 |
| --- | --- | --- | --- |
| `test-quick-connect-sort.mjs` | 372–381 | 10/10 | 默认排名、两键双向、前导零、空组与自定义「未分组」、分组与多词搜索、清除分组、零匹配和 2,048 条 |
| `test-snippet-sort.mjs` | 578–590 | 13/13 | 自然顺序、等长与同名、码点和 UTF-8 字节、收藏分组、隐藏项、目录原序、编辑更新及 21,000 条 |
| `test-journal-filter.mjs` | 272–275 | 4/4 | 大小写、方括号、相似前缀与未知、全量计数、关键词和级别交集、空快照与空集合 |
| `test-settings-search.mjs` | 511–519 | 9/9 | 六项元数据、顺序、空白、连续子串、内置选项、跨字段不匹配、特殊字符、长输入及结果独立性 |

**文档与范围复核**　用前端纯函数和假数据核对 README 中的自然排序与空组、命令码点与收藏分组、设置搜索和日志标记示例，均通过。README 的 111 处链接和 25 张表格、HANDOFF 的 75 处链接和 18 张表格通过本地目标、锚点与列数检查。4 个 JSON 示例和 2 条 JSONL 可解析，复验 shell 通过 `bash -n`。第八轮记录与源码核对、功能口径及「待核对与修正」段落与 `8ad9570` 逐字一致。`git diff --check` 通过，差异仅涉及两份根文档与 `src/Services.tsx`。

**验收边界**　只用假数据，Chromium 只检查服务及其日志。未复跑 Rust、Tauri 或整套浏览器回归。原生桌面、真实主机和 `journalctl`、实际 SSH、PTY、SFTP、系统剪贴板、文件落盘、重启持久化、Windows 真机与打包安装均未验收。

### 第十三轮合并后巡检与主线复验

合并后巡检结果由用户提供。本轮在 `master` 的 `27bfbb7` 使用[复验 shell](#本工作区复验-shell)、Node.js 22.14.0 和 npm 10.9.2 离线执行构建与 Node 测试。两列独立记录，不重复累计。

| 检查 | 第十三轮合并后巡检 | 本轮主线复验 |
| --- | --- | --- |
| `npm run build` | 通过 | 退出码 0。TypeScript 5.8.3 与 Vite 6.4.6 默认加载器通过，133 个模块，6 个产物共 1,021,323 字节。主脚本 509.91 kB，超过 500 kB 提醒阈值，gzip 后 160.89 kB |
| `node --experimental-strip-types --test scripts/test-*.mjs` | 680/680 通过 | 退出码 0。59 份脚本，680/680 通过，无失败、取消、跳过或待办。Node 提示类型剥离仍为实验功能 |
| Rust 测试 | `ops-core` 43 通过、1 忽略，`ops-ssh` 243 通过，`ops-mcp` 24 通过 | 未复跑 |
| Tauri `cargo check` | 默认和 `--features custom-protocol` 均通过 | 未复跑 |
| Chromium 模拟回归 | 30/30 通过 | 未复跑 |

**第十三轮 Node 覆盖**　逐条用四份脚本的测试名匹配全量 TAP 输出，新增 54/54 通过，与上轮的 626 项合计 680 项。

| 测试脚本 | 本次 TAP 序号 | 通过 | 覆盖的边界 |
| --- | --- | --- | --- |
| `test-reachability-sort.mjs` | 398–412 | 15/15 | 三键双向、原序与并列、0 ms、不可达耗时、非法值、未知状态、复测、入口搜索、2,048 行与 CSV |
| `test-wsl-docker-filter.mjs` | 661–669 | 9/9 | 发行版仅匹配名称，状态与关键词交集、健康说明、未知状态、完整 ID 片段、计数、空列表与零匹配 |
| `test-search-options.mjs` | 413–429 | 17/17 | 两开关组合、ASCII 和中文边界、重叠候选、组合字符与双宽占位格、软硬换行、两种缓冲区、序号限制及回绕 |
| `test-broadcast-target-filter.mjs` | 53–65 | 13/13 | 多词跨字段、IPv6、同名会话、禁用行、三种批量操作、隐藏勾选、零匹配仍可核对、断开与重连 |

**README 示例复核**　用主线演示数据、xterm 和纯函数在内存核对以下四组示例，未计入 680 项。一次性 esbuild 脚本首次把 `./wslDocker` 解析为不存在的 `wslDocker.tsx`。仅在该脚本中让 `.ts` 优先于 `.tsx` 后通过。项目的 `npm run build` 直接使用默认加载器成功，无需修改构建配置。

- 连通性可达 75%、不可达 25%。延迟降序为 33、26、19、12 ms，CSV 与列表同序，「不可达」叠加 `dev` 只剩 Dev Sandbox。
- Ubuntu-24.04 三组各 1 个，`8080` 命中 `local-api`。`/build:4` 配运行中零匹配，配已停止命中双路日志的 `local-build`。其他组的 `local-cache` 日志为空，「开发环境」容器列表为空。
- 全词搜 `hit` 与 `中` 的边界示例通过。序号按 `6/6 → 3/3 → 3/5` 变化，清零后再有匹配从第 1 项开始。
- 依次筛选 Web 和 Database 并全选可见，得到可见 1/3、已选 2、隐藏已选 1。清空可见勾选后，核对名单只剩 Web Production。未发送任何输入。

**文档与范围复核**　README 的 102 处链接和 23 张表格、HANDOFF 的 66 处链接和 15 张表格通过本地目标、锚点与列数检查。4 个 JSON 示例和 2 条 JSONL 可解析，复验 shell 通过 `bash -n`。第八轮记录与源码核对、功能口径及「待核对与修正」段落均与 `27bfbb7` 逐字一致。`git diff --check` 通过，变更仅限两份根文档。

**验收边界**　仅用假数据。未复跑 Rust、Tauri 或 Chromium。原生桌面、真实主机与跳板、实际 SSH、PTY、SFTP、原生审计与存储、下载落盘、Windows 目标编译与真机、WSL、Docker、独立控制台和打包安装均未验收。

### 第十二轮合并后巡检与主线复验

以下为第十二轮历史记录。合并后巡检结果由用户提供。当时在 `master` 的 `00ae37c` 上使用 Node.js 22.14.0 和 npm 10.9.2 离线复验。浏览器只访问回环生产预览，使用演示数据和模拟 IPC。两次结果分列，不将四项复跑记为一次全量 30/30。

| 检查 | 第十二轮合并后巡检 | 本轮主线复验 |
| --- | --- | --- |
| `npm run build` | 通过 | 退出码 0。TypeScript 5.8.3 与 Vite 6.4.6 默认加载器通过，130 个模块，6 个产物共 1,015,087 字节。主脚本 503.68 kB，超过 500 kB 提醒阈值，gzip 后 158.99 kB |
| `node --experimental-strip-types --test scripts/test-*.mjs` | 626/626 通过 | 退出码 0。55 份脚本，626/626 通过，失败、取消、跳过、待办均为 0。Node 提示类型剥离仍为实验功能 |
| Rust 测试 | `ops-core` 43 通过、1 忽略，`ops-ssh` 243 通过，`ops-mcp` 24 通过 | 未复跑 |
| Tauri `cargo check` | 默认和 `--features custom-protocol` 均通过 | 未复跑 |
| Chromium 模拟回归 | 26/30 通过，下列 4 项失败 | Chromium 143.0.7499.0 逐项复现，更新本地检查后 4/4 通过，四个进程各退出 0。其余 26 项未复跑 |

**第十二轮 Node 覆盖**　全量 TAP 记录中的审计排序第 14–25 项、磁盘排序第 110–122 项、进程排序第 321–334 项、WSL 与 Docker 第 616–626 项全部通过，分别为 12、13、14、11 项。合计新增 50 项，与前轮 576 项合计 626 项。包括空列表、零匹配、同值和非法数值、2,048 行进程和磁盘、跨页审计、未知发行版状态、完整 ID 搜索及日志控制符。

**四项 Chromium 失败定位**　对照界面改版 `8165e83`、主线组件和实际 DOM，均为旧检查与界面不一致。只修改本工作区 `.local/browser/` 下四个脚本，Git 忽略这些文件。其他环境如仍有旧副本，按下表同步。没有延长超时、跳过演示或关闭原有业务断言。

| 本地脚本 | 复现与改动 | 通过的关键检查 |
| --- | --- | --- |
| `check.mjs` | 原第 72 行点击已移除的 `.add` 失败。改点顶栏 `.top button[aria-label="新建连接"]` 并核对对话框标题。截图留在内存中做原有像素和边界检查，不改写 PNG | 1360×860、940×650 两种布局，演示终端、目录导航、第二标签、专注与恢复、新建私钥连接默认不授权 MCP，改用户名撤权及重新授权 |
| `health-check.mjs` | 原第 67 行预期四个「未检测」，实际按钮均显示「检测」。四行逐个核对可见文字、含「未检测」和入口名的完整 `title` 与 `aria-label`，确认无旧时间和结果状态。改跳板后也核对重置 | 两种尺寸下的单条检测、检测全部、19 ms 耗时、连接被拒绝、时间和最外层跳板。模拟 7 条连接仅传保存的 ID，筛选隐藏项仍检测，峰值并发 4，逐项返回和错误独立 |
| `jump-check.mjs` | 原第 60 行等待 `.add` 超时。改点同一顶栏新建按钮，核对标题和可见的跳板选择框 | 两种尺寸的新建、排除自身、保存回显、循环和删除保护、多跳占用与解除。模拟指纹预检、逐跳登录、MCP 计数和首次直连确认 |
| `metrics-check.mjs` | 原第 95 行采样数递增断言失败。`.history-tools span` 现为「本地历史」。改从 `.metrics .history-details > summary > span:not(.grow)` 读取格式完整的采样数，实际展开在线和离线历史后检查工具和清空动作 | 1360×860、940×650、750×520 三档各查 1 小时、24 小时、全部。首档实测 120、396、540 条。通过图形、坐标、悬停、阈值校验、超限与恢复、4 条审计、离线清空和重建、后台采样、损坏与失败重试、迟到回复隔离 |

**折叠区检查**　Chromium 收起 `details` 后，实测 `open=false`、工具区 `checkVisibility()=false`，仍能读到展开前约 255×35 像素的矩形。仅靠 Puppeteer 的矩形判断会误报可见。现展开时检查工具实际可见和布局，收起时同时核对关闭状态与不可见。每种尺寸的采样数仍须满足 1 小时大于 100、随时段扩大严格递增，重建和迟到回复分别核对 1、2、3、170 条。

**额外假数据复核**　用 esbuild 在内存加载主线 `preview.ts` 和相关纯函数，不计入上述 Node 或 Chromium 项数。核对四个演示发行版、容器搜索、空日志、双路日志、空列表与两类 Docker 错误。Web Production 搜 `TiDe` 后进程名和 PID 双向行序与 CSV 一致，两组首名均为 `tide worker`。磁盘默认、总容量升序和搜 `Vd` 后挂载点双向均与 CSV 一致，汇总保持 4 行、2 行高使用率、652 GiB 和 110.75 GiB。166 条虚构事件筛出 165 条，三键双向均核对 80、80、5 条分页、JSON、CSV 和全量汇总。

**文档与范围复核**　README 的 93 处链接、21 张表格和 HANDOFF 的 55 处链接、12 张表格均通过本地目标、锚点与列数检查。4 个 JSON 示例、2 条 JSONL 和复验 shell 语法检查通过。第八轮核对章节和「待核对与修正」段落与 `00ae37c` 逐字一致。`git diff --check` 通过，仅两份根文档有跟踪差异，四个本地检查均由 Git 忽略。

**验收边界**　本次未复跑 Rust、Tauri 或其他 Chromium 项。原生桌面、真实主机与跳板、实际 SSH、PTY、SFTP、远端命令、真实审计与存储、系统剪贴板、下载落盘、表格软件导入、Windows 目标编译与真机、实际 WSL、Docker、独立控制台、打包安装均未验收。

### 第十一轮合并后巡检、UI 自测与主线复验（历史记录）

第十一轮合并后巡检结果由用户提供。UI 自测引用 `8165e83` 的 [README 记录](README.md#界面改版与四套主题)。本次在 `master` 的 `c25eef1` 上使用下方 shell、Node.js 22.14.0 和 npm 10.9.2 离线执行。三次结果分别统计，两组 Chromium 检查不累加。

| 检查 | 第十一轮合并后巡检 | UI 会话自测 | 本次主线复验 |
| --- | --- | --- | --- |
| `npm run build` | 通过 | 通过，125 个模块，6 个产物 | 退出码 0。TypeScript 5.8.3 检查与 Vite 6.4.6 默认加载器生产构建通过，125 个模块，6 个产物共 1,001,567 字节 |
| `node --experimental-strip-types --test scripts/test-*.mjs` | 576/576 通过 | 51 份脚本，576/576 通过 | 退出码 0。51 份脚本，576/576 通过，失败、取消、跳过和待办均为 0 |
| Rust 测试 | 300 通过，1 忽略 | 无此项记录 | 未复跑 |
| Tauri `cargo check` | 默认和 `--features custom-protocol` 均通过 | 无此项记录 | 未复跑 |
| Chromium 模拟回归 | 30/30 通过 | 14/14 通过，另保存四张主题截图 | 未复跑 |

**UI 会话记录**　Chromium 143 的生产预览和模拟 IPC 检查覆盖设置、分屏、搜索、传输和状态面板等。另检查四套主题刷新恢复、两个分屏实例保留、部分设置导入、异常标识和存储禁用、窄窗列表末项菜单，运行了 `scripts/check-preview.tsx` 临时副本。四张 1440×900 演示截图当时保存在该会话的 `.local/theme-shots/`，未纳入版本控制。

**本次 Node 结果**　按测试名称逐项匹配通过记录。监听端口排序 13/13、systemd 服务排序 13/13、转发规则排序 15/15、主机指纹排序 14/14，共新增 55 项，与第十轮的 521 项合计 576 项。Node 提示类型剥离仍为实验功能。

**额外假数据复核**　以下使用 esbuild 在内存中加载主线函数和组件，独立于上述 576 项。没有启动浏览器或生成测试文件。

- **端口与服务**　取 `preview.ts` 的 Web Production 示例。端口默认、端口降序、范围双向的列表与 CSV 行序一致，端口降序为 `8080, 546, 443, 443, 53, 22`，搜 `worker` 的单行 CSV 保留两个进程。服务状态双向与 CSV 一致，升序先列 `tide-sync.service` 和 `beacon-export.service`。搜「资源同步」匹配 1 项，完整失败占比仍为 17%。
- **转发与指纹**　虚构同名规则覆盖接入警告、状态缺项、状态读取失败和名称、ID 回退。核对 JSON 行序。用带方括号的 IPv6 和同名连接核对端口 22 在 100 前、完全并列保序、隐藏异常仍计数、两种导出均排除用户名和异常原文。
- **主题**　模拟 React 钩子、存储与设置 IPC，桌面和演示两种环境、两种基础模式与四个配色组合 16/16 通过。另查缺失、无效、原型属性名与读取异常回退 16/16 通过。核对四套终端颜色选项、六字段 v1 导出、切换与保存失败、部分和跨模式导入、拒绝将 `ink` 或 `jade` 直接填入 v1、重置及本地存储写入失败提示。
- **第八轮遗留**　用假数据重现上文跨字段代理码元漏报。`Metrics.tsx` 现将历史区收在「历史汇总与导出」内，展开后仍先渲染汇总，读取状态仍由 `!history && !issue` 决定。下方「待核对与修正」仍需处理。

**文档与范围复核**　README 的 82 处链接、18 张表格和 HANDOFF 的 48 处链接、9 张表格均通过本地目标、锚点和列数检查。README 的 4 个 JSON 示例和 2 条 JSONL 均可解析。第八轮的「表单边界」「历史汇总」「待核对与修正」三段与 `c25eef1` 逐字一致。`git diff --check` 通过，改动仅涉及两份根文档。

**本次验收边界**　未复跑 Rust、Tauri 或 Chromium。原生桌面、真实主机与跳板、SSH、实际 PTY 和 SFTP、远程查询与转发、原生存储和审计、系统剪贴板、浏览器或 WebView 下载落盘、电子表格导入、Windows 打包和安装均未验收。

### 第十轮合并后巡检与修复后复验（历史记录）

合并后巡检为用户提供的 `7830e6b` 主线实测。修复后在同一主线工作区使用下方 shell、Node.js 22.14.0、npm 10.9.2 和 HeadlessChrome 143.0.7499.0 复验。

| 检查 | 合并后巡检 | 修复后复验 |
| --- | --- | --- |
| `npm run build` | 通过 | 退出码 0。TypeScript 5.8.3 检查和 Vite 6.4.6 默认加载器生产构建通过，转换 121 个模块，6 个产物共 981,057 字节 |
| `node --experimental-strip-types --test scripts/test-*.mjs` | 521/521 通过 | 退出码 0。47 份脚本，521/521 通过，失败、取消、跳过和待办均为 0 |
| Rust 测试 | 300 通过，1 忽略 | 本次未复跑 |
| Tauri `cargo check` | 默认和 `--features custom-protocol` 两种均通过 | 本次未复跑 |
| Chromium 模拟回归 | 27/30 通过，容器、网络接口、片段库各失败 1 项 | 原失败的 3 项复验 3/3 通过，三个进程均退出 0。其余 27 项未复跑 |

按测试名称核对第十轮新增的 50 项。容器排序 11/11、接口排序与仅 UP 13/13、片段收藏 14/14、队列排序 12/12。第九轮 471 项加 50 项合计 521 项。

**Chromium 复现与修复**　修复前在现有生产预览中重现三项失败。两个列表在 750×520、刷新失败仍保留旧快照并出现两行错误提示时，面板可用高度都是 340 像素，内容分别为 376 和 349 像素。片段脚本在第一次编辑时超时。修复后两项布局检查都通过深浅主题各 5 种尺寸、模拟刷新失败、重连和迟到回复等检查。片段检查通过演示和模拟 IPC 的新建、编辑、删除、失败重试、两个标签的填入目标与单独回车等断言。

**额外假数据复核**　以下一次性 Chromium 检查独立于上表脚本，使用项目内预览和模拟 IPC，没有新增测试文件。

- **布局**　让模拟时钟快进 6 分钟，同时保留刷新失败提示、陈旧提醒、按状态排序和 2,048 个容器或 1,024 个接口。高度 520，宽度 750、320、640、940、1360。初次压缩后窄栏仍有溢出，继续调整标题和计数区后 10/10 组通过。两个面板在 750×520 下的可用与内容高度均为 340 像素，列表可用高度均为 95 像素。各组按钮中心可点击，宽高均至少 24 像素，列表可用高度均至少 95 像素。
- **容器和接口**　搜 `fleet:`，点击镜像再按 Enter，列表和 CSV 依次为 `tide-worker`、`beacon-export`。运行中零匹配时排序和下载禁用，计数不变。仅 UP 按地址数升序为 `tunnel0`、`ens3`，CSV 共 4 行数据。搜 `2.11/24` 仍导出 `ens3` 的 3 条地址。零匹配清除后聚焦搜索框，保留排序。链路降序仍把 `UNKNOWN` 放在最后。
- **片段与传输**　收藏较早的片段，开启优先后验证顺序，搜索零匹配仍按全库原序导出 CSV 和 JSON。重开保留星标，优先开关关闭。改名保留 ID，删除后清理。模拟上传按文件名升序，列表与 CSV 首项均为等待选择的 `README.md`，`sample.csv` 已完成。筛选隐藏冲突仍有提示，清除筛选保留排序，重开恢复队列顺序。

**文档与范围复核**　README 的 61 处链接、HANDOFF 的 40 处链接目标有效，4 个 JSON 示例和 2 条 JSONL 均可解析。已与 `7830e6b` 逐字比对第八轮的「表单边界」「历史汇总」「待核对与修正」三段。`git diff --check` 通过，5 个已跟踪文件均在允许范围内。

**验收边界**　额外导出检查只截取内存中的 Blob。未验收原生桌面、真实主机和跳板、SSH、实际 PTY 和 SFTP、远端采样与命令、原生存储与审计、系统剪贴板、浏览器或 WebView 下载落盘、电子表格导入、打包安装。

### 第九轮合并后巡检与文档复验（历史记录）

「合并后巡检」为用户提供的主线实测。「第九轮复验」在 `master` 的 `9ff4edc` 上使用项目内缓存、Node.js 22.14.0 和 npm 10.9.2 离线执行。

| 检查 | 合并后巡检 | 第九轮复验 |
| --- | --- | --- |
| `npm run build` | 通过 | 退出码 0。TypeScript 5.8.3 检查和 Vite 6.4.6 生产构建通过，转换 117 个模块。6 个产物共 973,745 字节，文件名与 SHA-256 摘要同构建前逐项一致 |
| `node --experimental-strip-types --test scripts/test-*.mjs` | 471/471 通过 | 退出码 0。43 份脚本，471/471 通过，失败、取消、跳过和待办均为 0。Node 提示类型剥离为实验性功能 |

按测试名逐一匹配全量 Node 输出，快捷键帮助 18/18、SFTP 排序与已选汇总 16/16、分屏比例预设 14/14、快照新鲜度 12/12，新增 60/60。此前 411 项加 60 项合计 471 项。主线直接使用默认 Vite 加载器成功，未用单路记录中的 `--configLoader runner`。各路单独构建的 114 个模块不计入主线结果。

**沿用第八轮巡检数字**　下列三项在第九轮合并后巡检和第九轮文档复验中均未复跑。

| 检查 | 第八轮合并后巡检（`c8bcfa6`） |
| --- | --- |
| Rust 测试 | 300 通过，1 忽略。根工作区有一项默认忽略的本机 Linux 采样测试 |
| Tauri `cargo check` | 默认和 `--features custom-protocol` 两种均通过 |
| Chromium 模拟回归 | 30/30 通过，未覆盖第九轮新增交互 |

**第九轮假数据复核**　另用 esbuild 在内存中加载主线函数、组件和演示数据。以下检查不计入 471 项 Node 测试。

- 快捷键分组为 3、3、5、3、4 项。`⌘K` 找到快速连接，`分屏 方向键` 有 2 项，`广播 Esc` 有 1 项，`Cmd+Shift+C` 无匹配，清空后恢复 18 项。
- Web Production 演示目录 4 个目录、2 个普通文件。只选 `README.md` 为 3,200 / 7,040 字节，显示 45%。三列双向共 6 种排序，清单与表格行序一致。另模拟 `Files` 的 Hook、按钮和临时下载链接，确认大小降序的 CSV 带 BOM，四个目录之后为 `deploy.sh`、`README.md`。两项都勾选后，演示队列仍先收到 `README.md`。
- 核对 6 组分屏计算。终端区宽 810 像素时 `3:7` 与 `1:2` 均为 37.5% / 62.5%，无选中档。宽 910 像素时点 `3:7` 只选中 `1:2`。宽 610 像素只能平分。宽 609、高 410 像素时点 `7:3` 得到 69% / 31%，同高且宽 910 像素的紧凑模式结果相同。
- 在纽约时区用假时钟核对时间分级与本机午夜，另对 `SnapshotTime` 做 7/7 组 React 静态渲染检查。300,000 和 300,001 毫秒均显示「5 分钟前」，仅后者提示陈旧。刷新中只显示「正在刷新…」，结束后重算。跨日、回拨和非法日期分别显示快照日期、「刚刚」和「最后刷新时间未知」。

**文档与范围复核**　README 的 60 处链接和 HANDOFF 的 36 处链接目标有效，README 的 4 个 JSON 示例和 2 条 JSONL 均可解析。已与 `9ff4edc` 逐字比对第八轮的两条差异记录和「待核对与修正」段落。`git diff --check` 通过，改动仅涉及两份根文档。

**验收边界**　第九轮只用假数据，未安装系统包。未验收浏览器实际交互与布局、原生桌面、真实主机与跳板、SSH、PTY、SFTP、远端采样和查询、原生存储与审计、系统剪贴板、浏览器或 WebView 下载落盘、电子表格导入、打包安装。

### 本工作区复验 shell

在主线根目录的新 Bash 中执行，使用已有依赖。第二十六至三十四轮、第三十六至四十五轮只用下列环境和内存构建命令，跳过第二十五轮的六份 Node 脚本。本机允许使用 CPU 0。

```bash
set -eo pipefail
export PATH="$HOME/workspace/tools/node/bin:$PATH"
export HOME="$PWD/.local/home" npm_config_cache="$PWD"
export npm_config_userconfig=/dev/null npm_config_globalconfig="$PWD/.local/no-global-npmrc"
export npm_config_offline=true npm_config_logs_max=0 npm_config_update_notifier=false
export GOMAXPROCS=1 RAYON_NUM_THREADS=1 UV_THREADPOOL_SIZE=1 CARGO_BUILD_JOBS=1
export NODE_OPTIONS="--v8-pool-size=1"
```

<details>
<summary>第二十五轮的六份 Node 脚本（第二十六至三十四轮、第三十六至四十五轮未执行）</summary>

```bash
taskset -c 0 node --experimental-strip-types --test --test-concurrency=1 --test-reporter=spec \
  scripts/test-profile-validation.mjs scripts/test-audit-filter.mjs \
  scripts/test-audit-source-filter.mjs scripts/test-audit-sort.mjs \
  scripts/test-wsl-docker.mjs scripts/test-wsl-docker-summary.mjs
```

</details>

<details>
<summary>第二十六至三十四轮、第三十六至四十五轮的 npm run build 复验命令（在同一 shell 执行，保留已有 dist/）</summary>

第三十四轮、第三十六至四十五轮只执行下面从 `loader=` 到 `npm run build` 的部分，不执行前后的 `dist_manifest` 相关命令。第三十六至四十五轮另设 `export npm_config_jobs=1`。

沿用第十九轮的内存构建方式。通过 `NODE_OPTIONS` 仅为 Vite 构建子进程提供内存配置。外层 `native` 加载虚拟模块，内层 `runner` 读取原项目配置。设置 `envFile=false` 和 `build.write=false`，在 `generateBundle` 中统计大小。第二十五轮另核对了两个前端模块。未创建配置文件，未改构建脚本。常规 `npm run build` 默认会写入 `dist/`。

```bash
dist_manifest() { find dist -type f -print0 | sort -z | xargs -0 -r sha256sum; }
before=$(dist_manifest)
printf 'dist before, files %s\n' "$(printf '%s\n' "$before" | wc -l)"
loader=$(base64 -w0 <<'JS'
import {register} from 'node:module'
import {isMainThread} from 'node:worker_threads'
import {pathToFileURL} from 'node:url'
if (isMainThread && process.argv[1]?.endsWith('/vite/bin/vite.js') && process.argv[2]==='build') {
  const file = 'session47-memory.vite.mjs'
  const vite = pathToFileURL('node_modules/vite/dist/node/index.js').href
  const source = `
    import { loadConfigFromFile } from '${vite}'
    import { gzipSync } from 'node:zlib'
    export default async env => {
      const { config } = await loadConfigFromFile(env, 'vite.config.ts', process.cwd(), 'info', undefined, 'runner')
      const report = {
        name: 'memory-report', enforce: 'post',
        generateBundle: { order: 'post', handler(_, bundle) {
          let total = 0
          for (const item of Object.values(bundle)) {
            const data = Buffer.from(item.type === 'chunk' ? item.code : item.source)
            total += data.length
            console.log(item.fileName, data.length, 'bytes, gzip', gzipSync(data).length)
          }
          console.log('In-memory bundle:', Object.keys(bundle).length, 'files,', total, 'bytes')
        } }
      }
      return { ...config, envFile: false, build: { ...config.build, write: false }, plugins: [...(config.plugins || []), report] }
    }
  `
  const url = s => 'data:text/javascript;base64,' + Buffer.from(s).toString('base64')
  register(url(`export function resolve(id,ctx,next) {
    return id.startsWith('${pathToFileURL(file).href}?') ? {url:'${url(source)}',shortCircuit:true} : next(id,ctx)
  }`))
  process.argv.push('--configLoader','native','--config',file)
}
JS
)
NODE_OPTIONS="$NODE_OPTIONS --import=data:text/javascript;base64,$loader" taskset -c 0 npm run build
test "$before" = "$(dist_manifest)" && echo 'dist paths and SHA-256 checksums unchanged' || exit 1
```

</details>

<details>
<summary>第十八轮及更早的历史复验环境与全量命令（本轮未执行）</summary>

```bash
export PATH="$HOME/workspace/tools/node/bin:$HOME/.cargo/bin:$PATH"
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$PWD/.local/cargo" npm_config_cache="$PWD/.local/npm"
export npm_config_userconfig=/dev/null npm_config_globalconfig="$PWD/.local/no-global-npmrc"
export HARBOR_SSH_DATA="$PWD/.local/data"
export HOME="$PWD/.local/home" XDG_CONFIG_HOME="$PWD/.local/config" XDG_CACHE_HOME="$PWD/.local/cache"
export TMPDIR="$PWD/.local/tmp" CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export CARGO_BUILD_JOBS=2
mkdir -p "$HOME" "$CARGO_HOME" "$TMPDIR"
(
set -eo pipefail
unset ONLY_MOCK
export npm_config_offline=true npm_config_logs_max=0 npm_config_update_notifier=false
export GOMAXPROCS=2 RAYON_NUM_THREADS=2 UV_THREADPOOL_SIZE=2
npm run build
node --experimental-strip-types --test scripts/test-*.mjs
)
```

</details>

**历史浏览器命令**　第十四轮在构建后单跑 `node scripts/check-services.mjs`。第十二轮在构建后、Node 测试前依次执行 `node .local/browser/check.mjs`、`node .local/browser/health-check.mjs`、`node .local/browser/jump-check.mjs`、`node .local/browser/metrics-check.mjs`。第十轮的三项 Chromium 复验使用 `node scripts/check-containers.mjs`、`node scripts/check-interfaces.mjs`、`node .local/browser/snippets-check.mjs`。这些检查依赖本地浏览器环境和 `dist/`，本轮均未执行。`.local/browser/` 脚本和 Puppeteer、Chromium 依赖未入库。

## 未完成与下一步第一条指令

**提交状态**　session65 的两份根文档已在 `6f09d2d` 提交，第四十五轮四项加固已纳入 `983a74b`。session66 首次恢复时沙箱只读，补丁通过 `git apply --check --whitespace=error`，提交因无法创建 `.git/index.lock` 退出 128。恢复工作区写权限后已将补丁写入 `README.md` 和 `HANDOFF.md`。按用户要求以指定身份仅对这两份文档执行一次 `git commit --only`，Git 元数据仍只读，创建同一锁文件失败，退出码 128。改动留在工作区，未暂存、未推送，未纳入 `node_modules` 软链或构建产物。

**下一步第一条指令**　在主线根目录执行 `git status -sb`，再用 `git log -1 --oneline` 核对最新提交。若两份根文档仍在工作区，用 `git diff HEAD -- README.md HANDOFF.md` 核对 session66 待提交内容。取得第三十七轮巡检明细后，核实 `ops-ssh` 的 664 次通过覆盖了哪些目标。

**第四十五轮待验**　按 [README 验收清单](README.md#尚待桌面验收)用隔离假输出和模拟通道检查非字符与字面转义、容器和进程的 CR 诊断、挂载点判重、链路引用和模式计数。逐项核对首读失败、旧快照、筛选与导出及恢复刷新。实际远端 Docker、`df`、`ip`、`ps` 输出仍未验收。

**第四十四轮待验**　按 [README 验收清单](README.md#尚待桌面验收)用隔离假数据和模拟通道核对审计跳行与标签省略、服务日志来源编号越界后的旧快照与恢复、双向缓冲区复用、连接列表修复后的授权和逐跳错误提示。原生桌面、Windows 真机、真实主机与跳板、实际 `journalctl` 输出及真实数据库均未验收。

**第四十三轮待验**　按 [README 验收清单](README.md#尚待桌面验收)用隔离假数据核对端口换行、服务诊断、快照失败与恢复、第一跳名称和地址过滤、下载记录的 IPC 解码、重试时的大小和改名响应。原生桌面、Windows 真机、真实主机和真实数据库仍未验收。

**第四十二轮待验**　按 [README 验收清单](README.md#尚待桌面验收)用隔离假输出和模拟通道核对容器转义与结束标记、磁盘长路径判重、接口说明与 MTU 上下限、进程诊断和 PID 判重。逐项检查首读失败、旧快照、筛选与导出及恢复刷新。实际远端 Docker、`df`、`ip` 和 `ps` 输出仍未验收。

**第四十一轮待验**　按 [README 验收清单](README.md#尚待桌面验收)在原生桌面用隔离假数据和模拟通道检查审计跳行与标签省略、日志编号越界后的旧快照和恢复、桥接短写与缓冲区复用、本地和备份中缺失跳板机的序号及修复后授权。实际 `journalctl`、真实多跳连接和 Windows 文件操作仍未验收。

**第四十轮待验**　按 [README 验收清单](README.md#尚待桌面验收)在原生桌面用隔离假输出和模拟通道检查端口及服务诊断、旧快照与恢复、跳过地址与去重后的结果、冲突选择的 IPC 解码、重开后的大小、异常断流和改名请求次数。真实 `ss`、`systemctl`、DNS、跳板和 SFTP 交互均未验收。

**第三十九轮待验**　按 [README 验收清单](README.md#尚待桌面验收)在原生 WebView 用隔离假输出与模拟通道检查容器展示字段、磁盘路径段、接口名称与标签、队列数及进程诊断。对照合法空列表、首读失败、末项损坏、读取异常与恢复，核对快照、时间、汇总和 CSV。实际远端 Docker、`df`、`ip` 和 `ps` 输出均未验收。

**第三十八轮待验**　按 [README 验收清单](README.md#尚待桌面验收)在原生桌面用隔离假数据和模拟通道检查审计跳行、标签省略与大整数精度，服务日志整批拒绝后的快照与恢复，桥接取消后是否仍写入，以及旧配置修复后授权和引用是否保留。实际 `journalctl`、真实多跳连接和 Windows 文件操作仍未验收。

**第三十七轮待验**　按 [README 验收清单](README.md#尚待桌面验收)在原生 WebView 用隔离假数据和模拟通道核对端口与服务诊断、旧快照保留和恢复、解析结果中零端口与到期时机、下载记录的 IPC 处理、覆盖时源长度变化和改名请求次数。真实远端交互和 Windows 文件操作仍未验收。

**第三十六轮待验**　按 [README 验收清单](README.md#尚待桌面验收)在原生 WebView 用隔离假输出和模拟通道检查同一行的容器诊断、磁盘路径中的实际码点与字面文本、接口别名冲突与链路引用、进程名中的填充符。核对首读失败、末项异常和读取超时后的快照保留及恢复。实际 Docker、`df`、`ip` 和 `ps` 输出仍未验收。

**第三十五轮待验**　按 [README 验收清单](README.md#尚待桌面验收)在原生桌面用隔离假数据和模拟通道复核审计跳行与标签省略、日志整批拒绝后的快照恢复、桥接零读后的续写与超时、旧配置修复和跳板引用重映射。实际 `journalctl` 输出、真实多跳连接及 Windows 文件操作仍未验收。

**第三十四轮待验**　按 [README 验收清单](README.md#尚待桌面验收)用隔离假数据和模拟通道核对端口诊断、服务作业字段、入口显示名、到期与 IPv6 作用域、下载路径和上传改名响应。重点检查失败后的旧快照、并发名额释放以及提交结果不明时没有重发。桌面 IPC 对下载元数据的预处理、Windows 实际路径行为与真实远端交互仍未验收。

**第三十三轮待验**　按 [README 验收清单](README.md#尚待桌面验收)在原生 WebView 用隔离假输出检查空结果、首读失败、末项异常和恢复刷新。重点区分容器和进程的数据行与诊断，核对接口可选数值的层级和类型、磁盘路径与结束标记，以及四类快照的不可见字符。实际 Docker、`df`、`ip` 和 `ps` 输出仍未验收。默认构建落盘、Tauri 检查与全量回归另行安排。

**第三十二轮待验**　按 [README 验收清单](README.md#尚待桌面验收)在原生 WebView 用隔离假数据复核审计坏行与可选字段、日志整批失败后的快照、桥接失败提示和配置修复后重试。实际 `journalctl` 输出、多跳连接及 Windows 文件替换仍未验收。默认构建落盘、Tauri 检查与全量回归另行安排。

**日志摘要未接入**　如后续在桌面提供折叠视图，需明确原始行数与摘要次数的区别，再核对筛选、重复统计、复制和导出范围。原查询只显式请求 `MESSAGE`，无法按缺失的来源字段区分事件。

**第三十一轮待验**　按 [README 验收清单](README.md#尚待桌面验收)在原生 WebView 用隔离假数据复核端口计数与截断、服务描述的省略和搜索导出、连通性超时与分档、传输路径、覆盖失败、总进度和估时。实际 `ss`、`systemctl` 输出、系统 DNS、TCP、跳板与 SFTP 均未验收。默认构建落盘、Tauri 检查及全量回归另行安排。

**第三十轮待验**　按 [README 验收清单](README.md#尚待桌面验收)在原生 WebView 用隔离假输出检查空结果、首读失败、末项异常和恢复刷新，核对成功时间、汇总、筛选与 CSV。重点对照容器映射两端的端口数、进程父 PID 与名称、接口 MTU 和计数边界、磁盘路径和取整。实际 Docker、`ps`、`ip` 和 `df` 输出未验收。默认构建落盘、Tauri 检查和全量回归另行安排。

**第二十九轮待验**　按 [README 验收清单](README.md#尚待桌面验收)用隔离假数据逐项核对两代审计混入坏行、服务日志整批拒绝与快照恢复、跳板开通道失败和双向短写、连接配置损坏及格式化后超限。真实 `journalctl` 输出、多级跳板、原生文件替换与 Windows 行为未验收。默认构建落盘、Tauri 检查和全量回归另行安排。

**第二十八轮待验**　按 [README 验收清单](README.md#尚待桌面验收)用隔离假数据核对两类空列表、坏项与旧快照恢复，区分服务列表和日志入口的名称限制。模拟连通性超时与并发占满，检查跳板入口、汇总和复测。传输检查整批拒绝、冲突选择、取消与提交顺序、重试和断开。默认构建落盘、Tauri 检查和全量回归另行安排。原生桌面、Windows 真机、真实主机、真实数据库、实际 `ss` 与 `systemctl` 输出、系统 DNS、TCP 和 SFTP 均未验收。

**第二十七轮待验**　按 [README 验收清单](README.md#尚待桌面验收)用隔离假数据逐项核对空列表与失败、旧快照和成功时间、筛选与 CSV、合法响应恢复。重点检查端口摘要混入坏项、重复挂载点、无地址接口和进程行长边界。另行安排默认构建落盘、Tauri 检查与全量回归。原生桌面、Windows 真机、真实主机和真实数据库均未验收，实际 Docker、`df`、`ip` 和 `ps` 输出未验证。

**第二十六轮待验**　按 [README 验收清单](README.md#尚待桌面验收)用隔离假数据检查调窗与输入顺序、广播长度和断开提示、采样失败后的历史与告警、旧转发规则修正与活动监听冲突、日志刷新失败后的快照和导出。另行安排默认前端构建落盘、Tauri 检查和全量回归。真实 PTY、实际转发及绑定策略、Linux 采样和 `journalctl` 输出未验收。

**第二十五轮待验**　三包合并后的 Rust 结果见[第二十六轮巡检](#第二十六轮巡检与主线复验)。按 [README 验收清单](README.md#尚待桌面验收)用隔离假数据检查原生编辑器的输入法、读屏、重复提交和保存回显，桌面与 MCP 共享日志的竞争、轮转及清空异常，以及 Windows 实机本地化列表和手动查询目标。

**尚未接入**　若后续将 `classify` 接到 stdio，须在生成对象映射前保留或拒绝重复键，保留数字类型，复核通知、错误 ID 与审计一致性。若改用 `parse_distros_bytes`，需同时核对现有英中未安装提示、退出状态及输出限额。两项都需要入口级测试，现有核心单独验证未覆盖这些调用链。

**第二十四轮待验**　按 [README 桌面验收清单](README.md#尚待桌面验收)在原生 WebView 用假数据检查 750×520、紧凑与宽窗口下的换行、滚动、键盘和读屏。重点复核趋势的分段与刷新、端口多绑定隐藏同组行后的提示和导出、跨会话快照隔离与剪贴板权限。Windows 真机复核两栏异常筛选、失败重试和日志及终端目标。另行安排全量回归与默认构建落盘验证。

**第二十三轮待验**　按 [README 桌面验收清单](README.md#尚待桌面验收)在原生 WebView 用假数据复核 750×520、紧凑与宽窗口的换行、滚动、焦点、读屏和下载落盘。重点对照磁盘两组排名和分级联动、接口两族合计及五项交集、指纹确认期间的异常拦截、审计组消失与跨页导出。复查各面板读取失败与恢复，另行安排全量回归。

**第二十二轮待验**　按 [README 桌面验收清单](README.md#尚待桌面验收)在原生 WebView 使用假数据复核 750×520、紧凑与宽窗口的滚动、焦点、读屏和实际下载。重点检查进程两处排名与用户消失、容器交叉表和原始组合切换、传输筛选与隐藏冲突、连通性复测和过期提示。比对刷新失败时的汇总和 CSV，另行安排全量回归。

**第二十一轮待验**　按 [README 桌面验收清单](README.md#尚待桌面验收)在原生 WebView 用假数据核对 750×520、紧凑与宽窗口的换行、滚动、键盘、读屏和实际下载。重点看审计跨午夜与刷新失败、分类和无地址交集、端口绑定行与下拉框同步、服务组合消失与日志返回。检查网卡、端口和服务列表在刷新失败后是否保留旧快照及导出行序。全量回归另行安排。

**第二十轮待验**　按 [README 桌面验收清单](README.md#尚待桌面验收)在原生 WebView 用假数据核对 750×520 和更窄窗口的换行、滚动、焦点、读屏与实际下载。重点检查隐藏对端冲突与状态不可用、复测时两组占比、分类汇总折叠与刷新失败、超限时段的阈值共享和重置后读回失败。全量回归另行安排。

**第十九轮待验**　按 [README 桌面验收清单](README.md#尚待桌面验收)在原生 WebView 用假数据检查窄窗、滚动、读屏、键盘和输入法。重点检查广播收起后回填与清空、健康下拉与刷新失败时的 CSV、缩减和重复时间点的质量提示、传输零匹配与读取失败时的 ETA。后续全量回归需单独安排，不能用本轮专项结果推算全量通过数。

**Windows 打包**　GitHub Actions 打包 workflow 待用户手动添加。图标源文件 [src-tauri/icons/icon.png.b64](src-tauri/icons/icon.png.b64) 已纳入 Git。第十二轮曾在内存解码后与 PNG 逐字节比对一致。Windows 构建、安装和启动尚未验收。

**后续集成**　最终集成到 qigo 栖构工作台，保持 [`ops-core`、`ops-ssh` 和 `ops-mcp` 模块化](README.md#架构)，保留单独验证核心与运行 stdio 服务的能力。按用户指示继续使用 Codex，Gemini 暂停。

**待核对与修正**　第八轮发现的分组和标签跨字段代理码元漏报已在 `9f4a507` 修复并补回归，主线连接校验 25/25 通过。仍需核对历史汇总的面板顺序、同一时段刷新时的导出状态及缩减提示，避免把两种均值混用。

**待桌面验收**　在具备运行库和图形会话的桌面机使用独立假数据，以 `HARBOR_SSH_DATA="$PWD/.local/merge-acceptance" npm run tauri dev` 启动。按 [README 桌面验收清单](README.md#尚待桌面验收)复核第十八轮复测、CSV、历史下拉和输入法，继续核对第十七轮窄窗、滚动、键盘和读屏操作。重点检查快速连接的断开与回车目标、侧栏最后一条收藏和清单、片段部分导入与导出、隐藏无效草稿和连续保存后的计数。

**第十六轮待验**　核对四项的窄窗布局、焦点、清除与刷新。重点比对磁盘分界值、接口计数与地址展开、SFTP 隐藏勾选和实际下载目标、审计跨页明细与全量汇总。

**第十五轮和第十四轮待验**　检查 OpenSSH 预览跨页与确认范围、端口协议和绑定范围、进程状态与排名、WSL/Docker 排序后的日志目标。复核快速连接换序后的操作目标、片段收藏与全库导出、日志分级和陈旧或失败提示、设置隐藏草稿和重启恢复。

**第十三轮待验**　核对连通性复测与 CSV 行序、隐藏发行版后的操作目标、终端组字与折行边界、广播隐藏勾选和断开重连。

**第十二轮待验**　Windows 真机核对 WSL 系统目录、发行版本地化与启动、默认套接字权限、日志驱动、双路输出及独立控制台。核对非 Windows 提示。进程和磁盘测窄窗、四位数计数、陈旧与刷新失败叠加、排序和下载。审计测宽窄表头、同毫秒、取消、未知类别、跨页排序、文件行序与汇总。

**界面改版待验**　检查 750×520、320×520 和宽窗口的顶栏、菜单、折叠区、排序按钮、键盘焦点、滚动和辅助技术朗读。逐项核对四套主题的重启恢复、存储异常、设置导入、分屏与后台终端同步，以及第十一轮四个列表的刷新、空态、日志返回、隐藏异常、状态不可用和文件实际行序。

**前轮待验**　继续检查容器与接口的排序及失败提示、仅 UP 与多地址导出、片段收藏跨重启和存储异常、队列冲突、快捷键帮助、SFTP 排序与清单、分屏标题与键盘调节、七处快照提示在隐藏和休眠后的恢复。侧栏、表单、历史导出和终端统计等见 [README 尚待桌面验收](README.md#尚待桌面验收)。早期连通性记录提到显示「清除筛选」时侧栏在 750×520、320×520 下分别有 14、56 像素的垂直溢出，重排后的原生布局仍待复核。

**待授权验收**　仅另获明确授权后，在隔离主机核实直连和多级跳板、真实 PTY 的回溯与输入隔离、窗口调整时的行列、多标签采样、趋势缩减和告警恢复、SFTP 目录与传输，以及其他远端巡检和转发功能。真实数据库、外部 AI 客户端、打包和安装也未验收。

## 关键约束与已排雷结论

- **工作范围**　只在本项目主线操作，不触碰其他 worktree。遵守根目录 `AGENTS.md`，不读凭据或配置目录，不把真实密钥写入代码、日志、文档或测试。只用假数据和项目内临时目录，不连真实主机或数据库，不安装系统包。本轮仅改 `README.md`、`HANDOFF.md`，未改源码、测试、脚本、`style.css` 或 `themes.css`。共享机器只跑授权范围内的验证。

### 第四十五轮功能口径

- **[Unicode 非字符](README.md#快照中的不可见字符)**　U+FDD0–U+FDEF 和 17 个平面末尾各两个码点共 66 个。四项在各自检查范围内遇到任一个都整批失败。U+FDCF、U+FDF0、U+FFFD 和 U+10FFFD 不在此列。容器和接口的 JSON 转义只解码一次，磁盘和进程按原文读取。
- **[容器](README.md#远端-docker-查询要求)**　镜像、状态说明和时区名逐个码点测试单独出现和夹在汉字之间两种情形，原文报格式异常、JSON 转义报字段异常，共 792 种组合。镜像、状态说明、整个创建时间分别限 512、256、64 字节。七个字段均须为字符串。16 KiB 行内的裸数字报格式异常，多一字节先报行超限。
- **容器诊断**　非零退出按 CR 或 LF 分段，仅看每段首个 `{` 前的文字，字面 `\r` 不分段。24 个短语忽略 ASCII 大小写，末尾检查 Unicode 字母、数字和下划线。两种 `docker:` 提示须在段首或紧跟 ASCII 空格、制表符、冒号或斜杠，另 22 个短语的开头也检查字母、数字和下划线。跳过 `docker: not foundry`、`broken pipeline` 后继续找完整提示。
- **容器限额**　`00000001e309` 和 `00000002e309` 按十六进制文本区分。第 2,048 行转义后 ID 相同报重复，第 2,049 行先报条数超限。2,048 字节端口摘要中间一项两端均为 1–65,535 可保留，末端换成 65,536、负数或六位补零均失败。
- **[文件系统](README.md#磁盘查询要求与校验)**　来源和挂载点各 4,096 字节、整行 16 KiB 时，末尾 U+FFFD 通过，等宽 U+FFFE 失败。第 2,048 条重复路径先检查字段，第 2,049 条先报条数超限。总量 100 KiB、已用和可用合计 101 KiB 时，已用 1 至 100 KiB 分别只接受对应整数百分比。完整快照后接第二份的 92 个非空截断前缀均失败。恰满 512 KiB 后遇 `Interrupted` 继续读。
- **[网络接口](README.md#网络接口查询要求与校验)**　主名原文和别名转义各遍历 66 个码点，另抽查说明、标签、嵌套键值和收发计数键。接口层 `link`、`master` 按主名规则限 1–15 个 UTF-8 字节，引用可复用或指向本批外，不参与判重。`promiscuity`、`allmulti` 限 0 至 4,294,967,295 的 JSON 整数，拒绝负零、小数、指数和错误类型。管理状态只看 `flags` 的 `UP`。
- **接口层级与截断**　四项可各自省略，解码后重复键整批失败，嵌套同名项按普通附加字段处理。返回仍为 `name`、`up`、`operState`、`mac`、`ipv4`、`ipv6`。第二个接口的 52 个截断前缀均失败。空数组用空格补至 512 KiB 可返回零行，最后四字节换成 U+10FFFF 报格式异常。
- **[进程](README.md#进程查询要求与校验)**　整行拒绝非字符，包括 64 字节用户名或 255 字节进程名末尾。第 2,048 行补零重复 PID 且整行恰好 1,024 字节时先报重复。U+FFFD 换成 U+FFFF 或行长增至 1,025 字节先报字段异常，移到第 2,049 行先报行数超限。
- **进程诊断**　非零退出时按 CR 或 LF 分段，八个短语不跨段。空段和前两列符合 PID、父 PID 格式的段跳过。编号为负数、补零到 11 位或达到 2,147,483,648 时仍检查诊断。容器和进程成功快照只接受 LF，退出码 124、126、127、255 仍优先。两者模拟流均只读至第 524,289 字节即报超限。

### 第四十四轮功能口径

- **[Unicode 非字符](README.md#快照中的不可见字符)**　审计和本地连接存储新增 U+FDD0–U+FDEF 及 17 个平面各自最后两个码点，共 66 个。原文和 JSON 转义按解码结果检查。U+FDCF、U+FDF0、U+FFFD、U+10FFFD 及字面反斜杠序列不在此列。服务日志分支遍历的是 3,769 个默认可忽略的保留码点。
- **[本地审计](README.md#审计文件的大小与读取)**　全文检查先于截短。来源、类别、动作、摘要命中时跳行，连接 ID、连接名、片段名、文件名分别省略。审计分支的 660 行非字符样例保留 132 条已省略标签的事件。旧导入摘要和广播名单即使在 64 KiB 后也要检查。每代独立取末尾 5 MiB，窗口切掉行首空格或落在 UTF-8 续字节时跳过残行，保留后续完整重复事件。读取不改写两代明文。
- **敏感标记**　仅匹配副本转换全角英文字母、数字、连字符、下划线、单双引号、冒号、等号和弯引号。补查带分隔符的 `api key`、`privateKey`、`private-key`。按原文计算字节数，URI 路径和查询边界、MCP 来源、工具与命令的精确匹配均不变。可能误拦普通名称，无法识别任意自由文本中的秘密。
- **[服务日志](README.md#查看服务日志)**　可选的 `_SYSTEMD_OWNER_UID`、`_AUDIT_LOGINUID`、`_AUDIT_SESSION` 解码后各限 1–10 位 ASCII 十进制数字字符串，前导零计位，允许 0 至 4,294,967,295。只查表示范围，去掉开头下划线的应用字段仍按文本处理。任一行无效则整批失败。两种解析均不返回来源元数据，直接用 Serde 解码 `JournalEntry` 也使用固定格式错误。
- **[折叠摘要](README.md#服务日志折叠摘要)**　仅供 Rust 调用。上述三个编号及 `_SYSTEMD_USER_UNIT` 按解码原文比较，变更、出现或缺失均切断堆栈和重复分组，前导零保留。查询只显式请求 `MESSAGE`，无法区分未提供的来源。分支在 1 MiB（含 LF）上限逐行读到 500 条空消息，仅末条用户单元不同，折叠为 499 次和 1 次。单行仍限 16 KiB，不含 LF。
- **异常续行**　Python 简单调用检查 `()`、`[]`、`{}` 的嵌套，保留引号内的括号、转义及路径内的方括号和花括号。Java 的 `... N more` 结束当前帧列表，可由 `Caused by:` 开启下一段。多余帧、重复省略标记或括号错配的调用作为独立记录时单列，作为消息内续行时整批失败。
- **[跳板机桥接](README.md#跳板机桥接)**　双向各用 16 KiB。短读只保留报告的前缀，零读、报错或越界则检查整块，有非零字节才清零。读端填满后报 `WouldBlock`，再只填首字节却报 16,384 字节时，旧数据已清除，余下 16,383 字节为零。后一次违反 `Read` 约定，桥接无法据此推断实际填入长度。报告 16,385 字节则返回 `InvalidData`。清理只覆盖桥接缓冲区，短写保留未发部分，零读排空与端口转发半关闭规则不变。
- **[本地连接存储](README.md#本地连接配置)**　读、存、导入均检查名称、用户名、分组、标签、私钥路径、最终 ID 和跳板引用。即使 ID 与引用同时含同一非字符也整份拒绝。`list`、`get`、`route`、`desktop_profiles`、`shared_profiles` 返回一致错误，不返回合法前缀，不改原件。2 MiB 处仍检查解码和字段，多 1 字节优先报超限。旧列表先备份再修复，复核引用和授权。
- **[逐跳提示](README.md#ssh-跳板机proxyjump)**　未授权导入草稿仍可暂留空用户名，逐跳检查时只报目标主机或第几跳。指纹检查与连接阶段仅在名称全部由 Unicode 字母数字、点、下划线或连字符组成时附名。空格、表情、连接串或赋值语法仅显示位置。原名、引用和授权不变，纯字母数字的敏感名称仍可能显示。

### 第四十三轮功能口径

- **非字符**　[端口进程名](README.md#端口查询要求与校验)和[第一跳显示名](README.md#检测入口与超时)拒绝 U+FDD0–U+FDEF 及 17 个平面末尾各两个码点，共 66 个。前者即使仅在同一 PID 的一个名称中出现也整批失败。后者在 JSON 解码后检查，恰好 128 字节或零预算仍报「检测入口名称无效」，不改存储规则。端口输出中的字面 `\uFFFF` 不作转义，U+FFFD 也保留。
- **监听端口**　非零退出诊断按 CR 或 LF 重新检查每行首个 `users:(("` 前的文字。七个短语不能跨行，截断的进程名也不会遮住下一行。成功输出仍须用 LF。512 KiB 内，单独 CR 后的权限诊断优先于先前的断连文字，退出码 124 优先报超时。多一字节先报超限，读取止于第 524,289 字节。
- **端口重复与截断**　256 个进程描述和固定列恰占 32 KiB，重复两行各显示三个进程。删末尾右括号或多一字节均整批失败。按名称和 PID 数值合并前先检查每个描述，中间项的 PID 过大或文件描述符为负零也会失败。
- **[系统服务](README.md#服务查询要求与校验)**　非零退出时，21 个诊断短语的末尾都不能紧接 Unicode 字母、数字或下划线。两种 `systemctl:` 提示须在行首或 ASCII 空格、制表符、冒号、斜杠后，另 19 个短语也检查前一个字符。跳过引号内文字和 `Failed to connect to business` 等片段，继续查找完整提示。退出码 124、126、127、255 的优先级不变。
- **服务读取与字段**　`Interrupted` 后续读。空数组和混合换行恰占 4,096 行、256 KiB 时返回零项，多一行或一字节先报超限。遍历 3,769 个保留码点，转义键和实例名均拒绝。两个 255 字节名称仅实例末尾变体选择符不同可并存。描述达 2,049 字节时严格入口拒绝，桌面入口保留至多 2,045 字节的完整字符并加省略号。
- **服务元数据**　`job_id` 允许 4,294,967,295，拒绝数字字符串，`job` 可用看似数字的文本。锁定的 JSON 解析器接受样例的 127 层嵌套，128 层失败。第 2,048 项的三个状态各可为 64 字节，含控制字符或多一字节均失败。第 2,049 项先报项数超限。
- **连通性**　解析后、去重和连接前跳过 IPv4 组播 `224.0.0.0/4`、IPv6 组播 `ff00::/8` 和 IPv4 有限广播 `255.255.255.255`。IPv4 映射地址即使带作用域也检查内嵌 IPv4，普通 IPv6 和 NAT64 不按低 32 位判断。不推断子网广播。主机名仍按解码后单段 63、全名 253 字节检查。
- **共用期限**　无效或重复地址不会覆盖最后一个不同有效端点的错误。模拟取出 IPv6 组播和映射广播各用 1 ns，预算 2 ns 时取到第二项即超时（`timeout`），3 ns 时读到末尾归解析失败（`dns`），均未调用连接回调。
- **[下载记录](README.md#传输入队与取消)**　切片、读取器和已解析 JSON 值三种入口的异常字符串样例均未回显原文，错误小于 256 字节。此处只限制诊断内容。63 个四字节表情加一个汉字共 255 字节，随后读大小时断流报 I/O 错误。多一字节则先报文件名无效。解码后同名项分别保留 0 和 `u64::MAX`，同一记录内重复键即使首次为 `null` 也拒绝。上游已合并的键无法复原。
- **失败重试**　同名下载首项少读一字节，第二项保存空文件，第三项等待冲突选择。首项重试排到队尾，丢弃旧估值，等待时单项和总大小未知。重开失败后再次重试须重新处理冲突，改名保存后两份空文件均保留。上传检查到 0 字节后关闭失败，原审计保留 0，重试无法重开时快照和审计均记未知。
- **[上传改名](README.md#传输排序与文件安全)**　接受仅含状态码或带两个空文本字段的响应。即使成功码和长度都正确，消息末尾四字节表情缺 1–3 字节仍失败。非空语言标签每段 1–8 个 ASCII 字母或数字，首段限字母，不查注册表。坏响应不回显、不自动重发，远端可能已改名，重试前须核实目标和临时文件。

### 第四十二轮功能口径

- **[字符范围](README.md#快照中的不可见字符)**　四项都新增拒绝 3,769 个默认可忽略的保留码点和 U+1BCA0–U+1BCA3 四个速记格式控制符。夹在正文中也整批失败，正常速记排版会受影响。U+E0100–U+E01EF 仍可随正文保留。容器和接口的 JSON 转义只解码一次，磁盘和进程不解码字面反斜杠序列。
- **[容器文本](README.md#远端-docker-查询要求)**　三行中间一行的镜像、状态说明、时区名分别遍历 3,773 个码点。原文报行格式错误，JSON 转义报字段错误。`\uDB40\uDDEF0` 表示 U+E01EF 后接数字 0，删除低代理项中的 E 后得到 `\uDB40\uDDF0`，解码为禁用的 U+E01F0。镜像、状态说明及整个创建时间允许 512、256、64 字节，末尾三字节汉字换成四字节选择符导致超限时均失败。
- **容器读取与限额**　`Interrupted` 后续读，空列表须补齐标记行并正常结束。第二份快照即使只收到开头也失败。第 2,048 行恰好 16 KiB 且重复首个 ID，合法字段报重复，禁用转义先报字段错误，再加一个空格先报行超限。第 2,049 行先报条数超限。2,048 字节端口摘要末项的旧式 IPv6 映射两端均接受 65,535，拒绝 65,536、负数和 `1e309`。
- **[磁盘](README.md#磁盘查询要求与校验)**　来源和挂载点各遍历 3,773 个码点，仍按 `/` 分段检查。两个 4,096 字节挂载点仅末尾选择符不同可并存，超长优先于重复。重复挂载点在第 2,048 条报重复，在第 2,049 条先报条数超限。无数据时，16 KiB 表头报缺少记录，多一字节报格式异常。残缺的标记另起一行补齐仍失败。
- **磁盘容量与总量**　4,294,967,295 和 4,294,967,296 KiB 均精确返回，负容量、−255% 和 257% 均拒绝。在最大安全整数总量下，已用和可用间移动 1 KiB 可使合法使用率从 70% 变为 71%、90% 变为 91%。512 KiB 末尾缺一个 UTF-8 字节报编码异常，截断诊断且退出码 124 报超时。多一字节时先报超限，包括补全字符或退出码为 124 的样例。
- **[网络接口](README.md#网络接口查询要求与校验)**　主名原文和别名转义各遍历 3,773 个码点，另抽查附加键值、收发计数键、地址标签和接口说明。接口层 `ifalias` 可省，提供时须为字符串，按 `IFALIASZ` 预留末尾 NUL，解码后最多 255 个 UTF-8 字节。允许空串、空格、斜杠和冒号。说明可重用或与主名相同，不参与主名和别名判重。
- **接口层级与限额**　`min_mtu`、`max_mtu` 可分别省略，只接受 0 至 4,294,967,295 的无符号 JSON 整数，拒绝负零、小数、指数和错误类型。`mtu` 仍须非零，不比较三者大小。三个新增字段解码后重复键均失败，其他层级按普通附加字段处理。IPC 仍只返回 `name`、`up`、`operState`、`mac`、`ipv4`、`ipv6`。第二个接口的 47 个残缺前缀均失败。含 255 字节说明的数组恰好 512 KiB 时通过，把 `/` 写成 `\/` 后多一字节失败，去掉一个前导空格恢复。
- **[进程](README.md#进程查询要求与校验)**　整行检查。用户名 64 字节、进程名 255 字节时分别以 240 个补充变体选择符结尾均保留，换成速记控制符或多一字节失败。六字节 CESU-8 代理对在五个间隙分别分块均失败，标准四字节 UTF-8 可跨块。九列表头填至 1,024 字节，72 种重复列名均失败。容器与进程恰好读满 512 KiB 后遇到 `Interrupted` 仍继续读，多一字节报超限。
- **进程判重与截断**　补零后 PID 按数值判重，负数、溢出和内存 100.1% 等字段错误优先。512 KiB 末行重复 PID 且缺进程名，保留 LF 时第 2,048 条报字段错误，第 2,049 条先报行数超限。用正文替换末尾 LF 报格式异常，再补 LF 先报总量超限。九列合法且有 LF 时仍无法判断远端是否已缩短名称。
- **进程诊断**　退出码 124、126、127、255 仍优先，其他非零退出时跳过以 PID 和父 PID 两列开头的行。八个短语忽略大小写、不跨 LF，末尾都不能紧跟 Unicode 字母、数字或下划线。两种 `ps:` 提示须在行首或 ASCII 空格、制表符、冒号、斜杠之后，另六种短语也检查前一个字符是否为字母、数字或下划线。跳过 `ps: not foundry` 后仍能识别同一行或后续行的权限诊断。

### 第四十一轮功能口径

- **[字符范围](README.md#快照中的不可见字符)**　审计、服务日志和本地连接存储均增查 3,769 个默认可忽略的保留码点及 U+1BCA0–U+1BCA3 四个速记格式控制符。夹在正文中也拒绝，正常速记排版会受影响。原文和 JSON 转义按解码结果检查，保留字面反斜杠序列和随正文出现的 U+E0100–U+E01EF。审计分支逐个覆盖 3,773 个码点，存储分支遍历保留码点，日志分支覆盖四个控制符和保留区间端点。
- **[审计文本](README.md#审计文件的大小与读取)**　只在匹配副本中合并连续空白、转换全角冒号和等号，识别 `apiKey`、键尾引号和分隔符前的空白。URI 用户信息含密码分隔符时即使用户名为空也命中。单有端口或路径中的 `@` 不触发。全文检查先于截短，来源、类别、动作或摘要命中时跳行，可选标签只省略该项。旧导入摘要和广播名单在 64 KiB 后仍检查。读取不改写两代明文。
- **审计读取**　每代独立取末尾 5 MiB，起点在行内时即使余段像完整对象也跳过，后续重复事件逐条保留。可选标签缺失、`null` 和空串等效，布尔值和数字使该行无效。来源、类别和动作在 128 字节到界保留，129 字节跳行。普通摘要限 1,024 字节，分支的 1,025 字节样例截为 1,020 字节正文和 3 字节省略号。
- **[服务日志](README.md#查看服务日志)**　可选 `_UID`、`_GID` 各限 1–10 位 ASCII 十进制数字字符串，前导零计位，允许 0 至 4,294,967,295，不查账号。`UID`、`GID` 仍是文本。两种解析均校验并丢弃来源字段。任一行无效则整批失败。单行 16 KiB 不含 LF，整批 1 MiB 含 LF，非零退出码优先于超限。
- **[折叠摘要](README.md#服务日志折叠摘要)**　仅供 Rust 调用。`_PID`、`_UID`、`_GID` 按解码后的字符串比较，改变、出现或消失均中断合并。来源未提供时无法区分。检查 `at` 位置内的圆括号和 Python 简单调用中的括号、引号及引号内转义。残缺或串联的调用在独立记录中单列，作为消息内续行时整批失败。分支在 1 MiB 上限逐行得到 500 条，折叠为一组双行堆栈、出现 250 次。
- **[跳板机桥接](README.md#跳板机桥接)**　每个方向的 `Pending` 在写入计数校验后清零已写前缀，短写保留余量，零写和暂时阻塞保留待发数据。读端只填 1 字节却报告 16,384 时仍按报告长度转发，余下 16,383 字节为零。报告 16,385 时整块清零，返回 `InvalidData` 并结束桥接。仅测试复用对象检查下一次读前的内容。`Zeroizing` 在销毁时清零整块，未检查释放后内存、系统套接字或第三方库副本。纯数字主机段按名称原样传递，单段 63、全名 253 字节到界可用。
- **[本地连接配置](README.md#本地连接配置)**　名称、用户名、分组、标签、私钥路径、最终 ID 和跳板引用均检查新增字符。即使目标和引用含相同禁用字符也整份拒绝。两个 128 字节 ID 仅末尾选择符不同仍各自解析，转义后重复 ID 或 129 字节引用失败。`list`、`get`、`route`、`desktop_profiles`、`shared_profiles` 对坏文件返回相同错误，不返回合法前缀，也不改写原件。2 MiB 处截断键名转义提示意外结束，多一字节优先报超限。
- **[跳板引用](README.md#连接配置备份与迁移)**　本地列表和 v1 备份分别按原输入顺序从 1 编号。合法引用找不到目标时只按记录序号定位，不回显连接名，逐跳指纹诊断不变。空串无效，`null` 表示直连。旧文件先备份，核对 ID、引用和授权，修复后同一实例可重读。

### 第四十轮功能口径

- **[字符范围](README.md#快照中的不可见字符)**　四项都增查 Unicode 默认可忽略的 3,769 个保留码点。端口进程名、服务文本和入口 `checkedName` 另增查 U+1BCA0–U+1BCA3 四个速记格式控制符，夹在正文中也拒绝。SFTP 记录只列出新增的保留码点。U+E0100–U+E01EF 仍可随正文保留。端口和入口分支逐一覆盖保留码点，服务分支覆盖各区间端点和 JSON 转义。
- **[端口](README.md#端口查询要求与校验)**　`Interrupted` 后继续读取，完整的 `HARBOR_PORTS_END` 标记行和正常流结束才足以确认空列表。同名进程按 PID 数值和名称原文去重，两个 255 字节名称仅末尾选择符不同仍保留，256 字节失败。第 2,048 个重复端点占满 32 KiB、双队列均为 4,294,967,295 时通过。任一队列溢出、负零、11 位零或指数形式均失败。UTF-8 在 512 KiB 处截断报格式异常，多一字节先报超限。
- **端口诊断**　普通非零退出时忽略每行首个 `users:(("` 及之后的文字。七个短语不跨行，末尾不能紧跟 Unicode 字母、数字或下划线。两种 `ss:` 提示要求命令位于行首或紧跟 ASCII 空格、制表符、冒号或斜杠。其余五种的开头也检查字母、数字和下划线。`ss: not foundry`、`timed outside` 和 `broken pipeline` 不影响后续完整提示。
- **[系统服务](README.md#服务查询要求与校验)**　单独 CR、LF 和成对 CRLF 各算一次换行，末尾换行不增行，字面 `\r` 不分行。混排空数组在 4,096 行通过，4,097 行失败。诊断逐行检查双引号外的文字，引号或反斜杠截断不影响下一行。`systemctl` 缺失提示的命令名前缀规则与 `ss` 相同。两类查询均优先按 124、126、127、255 识别超时、权限不足、命令缺失、断连。
- **服务字段**　完整描述在省略前检查，2,048 字节后出现控制字符仍整批失败。作业文本和嵌套键按解码后 2,048 字节封顶，残缺代理对、同一对象解码后重复键均失败。按顶层 `unit` 判重，`name` 和嵌套 `unit` 不替代它。服务对象的 `job_id` 和数字型 `job` 限无符号 32 位整数。嵌套同名字段可取 ±4,294,967,296，普通元数据可取 ±1e308，±1e309 失败。
- **[连通性](README.md#检测入口与超时)**　旧配置不改写，入口名上限 128 字节。零预算仍先校验入口。跳过零端口、`0.0.0.0`、`::` 和 `::ffff:0.0.0.0`，含带作用域的未指定地址。期限内全跳过返回 `dns`，有尝试时保留最后一个有效端点的结果。IPv4 与其无作用域映射地址同端口只试首次返回的原地址，保留流信息，失败也不换写法重试。不同作用域、不同端口、IPv4 兼容 IPv6 与 NAT64 地址分别尝试。分支模拟每取一项扣 1 ns，跳过和去重也耗时。4 ns 在末项到期，5 ns 时末项余 1 ns 并成功。
- **[传输入队与冲突](README.md#传输入队与取消)**　下载记录先解码，保存对话框前校验远端，入队再检查两端。末项非法也不启动队列、不记审计。仅接受解码后严格匹配 `skip`、`overwrite`、`rename` 的字符串，对象和数字无效，错误不回显输入。第 1,000 个候选名中 61 个四字节字符加 ` (1000).txt` 恰为 255 字节，多一字节时不查询该候选。
- **[重开与复制](README.md#传输排序与文件安全)**　分支重复下载先保存 3 字节，第二项估值 42、检查值 `u64::MAX`。覆盖或改名后重开失败，原件保留，快照和审计均为未知大小。上传检查值为 0 时直接跳过保留 0，重开失败记为未知。下载在 0、65,536 或已读足声明的 65,537 字节处收到 `UnexpectedEof` 均失败，保留进度，不留下新目标或临时文件。下一项未知长度正常读完可保存空文件。
- **改名通道**　`VERSION` 和 `STATUS` 的长度头或包体只余 1 字节时报告 2 字节即失败。部分发送 `INIT` 或改名请求后返回 0 或超过余量也失败，不重发。分支模拟双向各中断一次再逐字节收发，保留中文和表情路径原文，只发一次改名请求。请求发出后若通信异常，重试前须核实远端结果。

### 第三十九轮功能口径

- **[空结果与限额](README.md#六类快照的空结果)**　四类响应均限 512 KiB。正常读完且零退出时，容器仅有完整结束标记行、接口返回空数组、进程仅有九列表头和 LF 均可返回零项。磁盘至少需要一条数据。零字节、残缺 UTF-8、坏项或读取异常整批失败。容器、接口与进程的读取测试均覆盖刚好到限时编码无效、多一字节时优先报超限。
- **[字符范围](README.md#快照中的不可见字符)**　四个韩文填充符 U+115F、U+1160、U+3164、U+FFA0 和空白盲文 U+2800 与 260 个变体选择符单独或混用，不能构成下述容器文本、磁盘非空路径段、接口主名或别名。与正文同用则原样保留，计入 UTF-8 字节数。JSON 字段按解码结果检查，磁盘与进程的字面反斜杠序列不解码。
- **[远端容器](README.md#远端-docker-查询要求)**　镜像、状态说明和已提供的时区名分别检查，仅再加空白也无效。镜像仍禁任何空白，时区名仍可省略。镜像、状态说明和整个创建时间各限 512、256、64 字节。七个键名的转义遭截断均失败。两个键解码为 `ports` 时，16 KiB 行报格式异常，多一字节先报单行超限。完整标记后连接重置也会失败。
- **[磁盘](README.md#磁盘查询要求与校验)**　来源和挂载点均按 `/` 逐段检查，包括中间段，根目录、连续与尾部斜杠原样保留。挂载点按原文判重，换来源或容量仍算重复。分支在 512 KiB、2,048 条、表头及末行各 16 KiB、末行两名称各 4,096 字节同时到限时逐项超限，均失败。最大安全整数容量下，两组取整边界分别允许 11% 与 12%、89% 与 90%。在已用和可用间移动 1 KiB 后，原先的 11% 或 90% 不再合法。
- **[网络接口](README.md#网络接口查询要求与校验)**　主名与别名各限 15、127 字节，整批判重。可选 `addr_info[].label` 须为字符串，解码后最多 15 字节，冒号与后缀计入。允许空串、与接口同名及跨地址复用。接口层 `num_rx_queues`、`num_tx_queues` 分别可省，只接受 0 至 4,294,967,295 的无符号 JSON 整数。负零、小数、指数、类型错误和解码后重复键均失败。其他层级同名字段按普通附加字段处理。IPC 仍只返回 `name`、`up`、`operState`、`mac`、`ipv4`、`ipv6`，保留重复地址和原序。
- **[进程](README.md#进程查询要求与校验)**　整行拒绝 U+17B4–U+17B5 和 U+13430–U+1343F 共 18 个码点，包括用户名或 `comm` 中间。仅表头时允许填充到 1,024 字节再接 LF。补零后重复的 PID 在第 2,048 行报重复，第 2,049 行先报行数超限。名称若已被远端缩短但仍合法且有 LF，九列文本无法说明原长度。
- **进程诊断**　124、126、127、255 仍优先对应超时、权限不足、命令缺失、断连。其他非零退出时跳过以 PID 和父 PID 两列开头的行。缺少命令的提示只匹配行首或 ASCII 空格、制表符、冒号、斜杠后的 `ps`，忽略大小写。`apps: not found` 不会挡住下一行的权限诊断。

### 第三十八轮功能口径

- **[审计文本](README.md#审计文件的大小与读取)**　来源、类别、动作和摘要增查 U+17B4–U+17B5、U+13430–U+1343F 共 18 个码点。解码后检查全文，即使只出现在截短处之后也跳行。连接 ID、连接名、片段名、文件名单独省略，写入复用标签校验。类别、动作、摘要和可选标签不能只含空白、连接字符、变体选择符及[五个填充字符](README.md#快照中的不可见字符)。仍兼容空来源。只在匹配显式敏感标记的副本中忽略这些填充字符，覆盖超过 64 KiB 的旧广播名单。来源仍须精确匹配 `mcp`。
- **审计读取**　两代文件各取末尾 5 MiB。窗口前一字节是 LF 时保留首行，落在行内则跳过残段。15 个字段逐项加入转义后重名的键，即使同值也只跳过该行。相同事件全部保留。分支样例中 129 字节的动作使整行无效，超限标签整项省略，1,025 字节的普通摘要保留 1,021 字节再加 `…`。桌面耗时先校验再省略。Rust 快照和 JSON 能区分 2⁵³ 与 2⁵³ + 1、`u64::MAX - 1` 与 `u64::MAX`，前端精度未验。
- **[服务日志](README.md#查看服务日志)**　逐行与折叠都要求可选的 `_PID` 解码后为 1–10 位 ASCII 十进制数字字符串，允许 0 至 2,147,483,647。正负号、非 ASCII 数字、非字符串、超长补零和越界值使整批失败。`SYSLOG_PID` 仍按文本处理。字段名不能为空或只含空白、变体选择符和上述五个填充字符。空消息或只含这类字符的正文仍按原序保留。
- **[折叠与读取](README.md#服务日志折叠摘要)**　桌面未接折叠。Rust 按解码后的来源分组，`"0"` 与 `"0000000000"` 分开。栈帧名称、路径、Java 线程异常原因和 Python 上下文、调用名各段须有实际内容。多出空位置或带可选符号的十进制位置时，独立记录单列，消息内部续行使整批失败。分支用 64 条同源空消息填满 1 MiB，末行 16 KiB 不含 LF，摘要计数 64。缺末尾 LF、超出请求数或多一字节均失败。四字节字符中间到限时，流结束报编码错误，再有一字节报超限。非零退出码优先。
- **[桥接取消](README.md#跳板机桥接)**　双向读到正数字节后先校验计数，再复查停止标志。分支覆盖本地读满 16 KiB、通道返回残缺多字节字符和前块写完又读 1 字节时取消。本次读取被丢弃，保留已写前缀，无法撤回已发起的写入。正常转发和排空检测到取消后都跳过空闲等待。零读同时取消不续写，否则正常零读仍最多用 1 秒排空反向余量。显式 `UnexpectedEof` 立即结束。端口转发的半关闭逻辑未变。
- **桥接字节与地址**　整块余量为 16,384 字节时可报告全部写完，报告 16,385 字节则拒绝。跨块字符、NUL、非法字节和截断尾部经交错短写后保持原样。模拟开通道回调覆盖 IPv6 的 8/9 组、`FFFF`/`10000`、内嵌 IPv4 的 255/256、重复压缩符和隐藏控制符。合法拼写原样传入，无效地址不调用回调。
- **[连接存储](README.md#本地连接配置)**　名称、用户名、分组、标签、私钥路径、最终 ID 和跳板引用在读取、保存和导入时增查[三组共 139 个码点](README.md#快照中的不可见字符)。分支逐个核对原文和 JSON 转义。两个连接字符、260 个变体选择符和五个填充字符共 267 个，可随正文保留并计入字节数，但去空白后只剩它们则无效。仍兼容原先允许的空用户名、空白分组和空标签。路径按整段文本检查。仅差选择符的 ID 分别保留授权和引用，解码后相同的 ID 整批拒绝。
- **旧文件恢复**　2 MiB 纯 JSON 空白报意外结束，末两字节改为 `[]` 可读，多一字节超限。名称 128/129 字节、主机总长 253/254 和单段 63/64 字节均按解码后检查。末项损坏、重复键、端口或时间数值非法时，`list`、`get`、`route`、`desktop_profiles` 和 `shared_profiles` 均拒绝整份，不返回有效前缀，原件与目录项不变。旧文件可能因正常排版触发新规则，先备份再修复，核对授权和跳板引用后可在同一实例重读。

### 第三十七轮功能口径

- **[字符检查](README.md#快照中的不可见字符)**　端口进程名、服务单元名、完整描述、作业文本、各层附加字段的键和字符串值、第一跳显示名及 SFTP 路径增查 U+17B4–U+17B5 和 U+13430–U+1343F 共 18 个码点。JSON 按解码后内容检查，桌面省略的描述后缀也在内。实际码点与字面反斜杠序列有区别。韩文填充符 U+115F、U+1160、U+3164、U+FFA0 和空白盲文 U+2800 可以与正文共用，按原文计长。仅混用这五种字符、变体选择符及字段允许的空白或连接字符，不能充当名称或路径段。
- **[监听端口](README.md#端口查询要求与校验)**　零退出且只返回 `HARBOR_PORTS_END\n` 表示零项。破损标记后再接完整标记、完整快照后读取报错、跨块非法 UTF-8、六处分列中混入控制符或非 ASCII 空格都使整批失败。512 KiB 纯空白无效，多一字节优先报超限。IPv4 和 IPv6 各段上限分别为 `255` 和 `ffff`，映射地址的 IPv4 尾段也要检查。
- **端口判重与诊断**　名称限 255 个 UTF-8 字节。32 KiB 行内第 256 个描述可同时取最大 PID 和 fd，改成补零 PID 并重复首项原名时只保留 255 项。第 257 项即使重复也拒绝，相同端点的多行仍按原序保留。端口和服务均优先按 124、126、127、255 提示超时、权限不足、缺命令、断开。其他非零退出中，端口只查每行首个 `users:(("` 之前的文字。`ss` 须在行首或紧跟空格、制表符、冒号、斜杠，`process: not found` 不再误报缺少命令。
- **[系统服务](README.md#服务查询要求与校验)**　去掉 `.service` 后按首个 `@` 分开检查前缀和非空实例。分支逐个覆盖 260 个变体选择符和上述五种字符。空模板 `fixture@.service` 与空描述仍合法。解码后全名限 255 字节，嵌套键限 2,048 字节，字面 `\x2d` 与连字符不同。其他非零退出只匹配双引号外的诊断，识别反斜杠转义，不跨引号或行拼词。引号未闭合仅遮住本行剩余文字。普通诊断中被引号包围的词也忽略。
- **服务限额**　零退出的完整空数组可同时达到 256 KiB 和 4,096 行，多一字节或一行均失败。恰在四字节字符中间到限且流结束时报编码异常，仍有数据时再读一字节报超限。2,048 个不同单元可共用作业编号，第 2,049 项超限。桌面遇 2,049 字节描述仍检查后续 `job` 和 `job_id`，两者可分别取 0 和 4,294,967,295，数字越界、指数或截断使整批失败。严格入口仍拒绝超长描述，作业字段不下发。
- **[检测入口](README.md#检测入口与超时)**　`checkedName` 限 128 个 UTF-8 字节，非法时提示「检测入口名称无效」，不改写旧配置。解码后重复的 `host` 或 `port` 即使同值也拒绝。主机名 253 字节、最长段 63 字节时仍检查纯数字形式的混合进制地址，再多一字节先报格式错误。保存端口须为 1–65535，解析结果中的端口 0 在去重和连接前跳过。期限内无可用项返回 `dns`，连接报 `UnexpectedEof` 后地址耗尽返回 `other`。无效项和重复项不会覆盖最后一个不同有效端点的错误。
- **地址与到期**　每次取地址前及去重后连接前均复查期限。取到重复项、新地址、流末尾或连接成功、被拒绝时恰好到期都返回 `timeout`，不再读取后续地址。IPv6 仍区分作用域和端口，忽略流信息。默认 3 秒、最长 10 秒、后台最多 4 项，已开始的系统解析不能取消，线程退出才释放名额。
- **[下载记录与路径](README.md#传输入队与取消)**　Rust 直接解码时每项须为对象，位置数组、未知字段、解码后重名键、文件名夹路径分隔符或末项截断使整批失败。大小缺省或 `null` 表示未知，整数可达 `u64::MAX`，合法同名对象分别保留。上游已合并的键无法恢复。文件名按解码后 UTF-8 计 255 字节，远程目录与源名、本地父目录与文件名均检查路径段。对话框前仍检查远程拼接路径，入队复查失败时整批不建任务、不记传输审计。
- **复制与覆盖**　分支用 2 字节和 4 字节两块假数据，跨块拆开汉字，尾块含 NUL 和非 UTF-8 字节。声明 5 字节时尾块超出 1 字节，整块不写，只计已传的 2 字节。声明 7 字节时保留已传的 6 字节。两者均失败且无残留。声明 6 字节按原字节保存。确认覆盖后重开的源长度与实读不符时保留原件，后续真正的空文件仍可提交，审计不采用目录估值。
- **[上传改名](README.md#传输排序与文件安全)**　`VERSION` 扩展名须为 1–64 字节可见 ASCII，排除空格和逗号。无关扩展可重复，值按二进制跳过。`posix-rename@openssh.com` 不得重复，版本须为非空 ASCII 数字串。只有原文 `1` 选用扩展，其他数字版本走标准改名，非法版本在发请求前失败。`STATUS` 包体 65,536 字节可通过，65,537 字节读完长度头即拒绝。高位状态码、消息或语言标签长度超出余量都失败。坏响应不回显、不重发，须另行核实远端结果。

### 第三十六轮功能口径

- **[空结果与读取失败](README.md#六类快照的空结果)**　零退出且正常读完时，容器只返回完整结束标记行、接口返回空数组、进程只返回九列表头和 LF 均为零项。磁盘在表头和标记间至少要有一条记录。四类都限 512 KiB，零字节、残缺 UTF-8、坏项或异常退出均整批失败。即使末行、数组或标记完整，随后发生的读取错误也不能当作成功。
- **[字符检查](README.md#快照中的不可见字符)**　容器原始 JSON 行和解码后的展示文本、磁盘来源和挂载点、接口主名和别名、附加字段的键和字符串值及收发计数键增查 U+17B4–U+17B5 和 U+13430–U+1343F，共 18 个码点。JSON 原文与转义后命中均拒绝。容器和接口另逐一覆盖 260 个变体选择符。进程本轮单独检查下述五个字符。
- **[远端容器](README.md#远端-docker-查询要求)**　镜像、状态说明和提供的时区名都须含空白和变体选择符以外的内容，时区名可省略。选择符随文字原样保留，镜像、状态说明和整个创建时间解码后分别限 512、256、64 字节。七字段、短 ID 判重和端口映射规则不变。分支用同一份假输出同时达到 512 KiB、2,048 条、首行 16 KiB 和端口摘要 2,048 字节，逐项超限均失败。首尾 ID 相同即使改名、改状态也失败，同名异 ID 和重复端口摘要可保留。
- **容器诊断**　124、126、127、255 分别优先提示超时、权限不足、命令缺失、断连。其他非零退出逐行检查首个 `{` 之前的文字，无左花括号时检查整行。同一行内记录前的诊断仍可识别。BOM、控制字符或变体选择符开头的残缺记录也不会让对象内文字参与判断。普通诊断中的首个 `{` 同样会截断匹配范围。只返回本地提示。
- **[文件系统](README.md#磁盘查询要求与校验)**　来源和挂载点各限 4,096 个 UTF-8 字节，字面反斜杠序列不解码，挂载点按原文判重。来源与路径可同时到界且数据行恰好 16 KiB。另一组 2,048 条含表头、换行和标记刚好 512 KiB，分别保持总量或条数不变再超一项均失败。四字节字符可跨读取还原，过长编码、代理码点及超出 U+10FFFF 的序列即使后缀完整也失败。
- **容量与取整**　三列容量和使用率数字部分最多分别为 16 和 3 位，前导零计入。总量取最大安全整数 9,007,199,254,740,991 KiB，已用 1 KiB、可用等于总量时仅接受 1%，交换后仅接受 100%，相邻的 2% 和 99% 均失败。总量与较大一列再同时增加 1 KiB 即越界。
- **[网络接口](README.md#网络接口查询要求与校验)**　接口层 `altnames` 可省略或为空数组，提供时须为字符串数组。主名和别名解码后各限 15、127 个 UTF-8 字节，不能只含变体选择符。全批区分大小写，主名与自身别名、同一数组内、前后接口间均不得重名。别名不增加行数，仍保留原地址顺序和重复项。512 KiB 最后一字节闭合空数组可返回零行，全换行、缺右括号或超一字节均失败。
- **接口数值**　接口层的 `link_index` 和每条 `addr_info` 的 `metric` 可省略，提供时须为 0 至 4,294,967,295 的 JSON 整数。负零、小数、指数、错误类型、越界或转义后重复键使整批失败。其他层级同名字段按普通附加字段处理。链路索引可重复引用或指向本批之外。IPC 仍只返回 `name`、`up`、`operState`、`mac`、`ipv4`、`ipv6`。
- **[进程](README.md#进程查询要求与校验)**　用户名和 `comm` 不能只含韩文填充符 U+115F、U+1160、U+3164、U+FFA0、空白盲文 U+2800、空白、连接字符或变体选择符。五个新增字符与文字共用时原样保留，分别计入用户名 64 字节、进程名 255 字节的上限。用户名仍禁空白，八处列分隔只用 ASCII 空格。若远端先缩短名称再补足 LF，无法从合法的九列文本得知原长度。
- **进程数值与限额**　百分比通过十进制语法检查后再检查有限值，RSS 上限仍为 9,007,199,254,740,991 KiB。六种状态标记可同时出现，任一重复均失败。分支在 2,048 条、表头与末行各 1,024 字节、总计 512 KiB 的同一份快照上分别多加一行、一字节行长或一字节总量，均被拒绝。末行 PID 换成首行 PID 的十位补零形式仍算重复。

### 第三十五轮功能口径

- **[审计读取](README.md#审计文件的大小与读取)**　两代 JSONL 各取末尾 5 MiB。无末尾换行的完整对象恰好占满窗口可读，窗口起点落在行内则跳过残片，不跨行或跨代拼接。解码后同名的顶层键即使值为 `null` 也只淘汰该行。等值事件逐条保留，同毫秒先当前代，代内后追加者在前。进程 ID 可取 0 至 `u32::MAX`，文件大小和 MCP 耗时可取 0 至 `u64::MAX`。负零、小数、指数、字符串和越界值均使所在行无效。
- **审计文本**　来源、类别、动作和摘要增查[两组共 121 个码点](README.md#快照中的不可见字符)，命中则跳行。可选标签单独省略，写入沿用同一标签校验。兼容空来源。类别、动作、摘要和可选标签须含空白、两个连接字符及 260 个变体选择符以外的内容。匹配显式敏感标记时才在副本中忽略连接字符和变体选择符，先检查全文再截短普通摘要。短字段 128 字节、文件名和普通摘要 1,024 字节的限额按原文计算。来源、工具、命令及旧批量字段例外仍精确匹配，不能靠插入这些字符取得例外。
- **[服务日志](README.md#查看服务日志)**　逐行和折叠入口都检查可选的 `__MONOTONIC_TIMESTAMP`、`__SEQNUM`。解码后限 1–20 位 ASCII 十进制数字字符串，前导零计位，允许 0 至 `u64::MAX`。两项均不返回、不切断分组。只有 `__REALTIME_TIMESTAMP` 从微秒截到毫秒并检查日期上限。消息、键、来源值和后续栈帧新增拒绝 U+17B4–U+17B5、U+13430–U+1343F。残缺代理对、截断元数据、解码后重复键等均使整批失败。
- **[折叠与限额](README.md#服务日志折叠摘要)**　零退出时，零行预算允许零字节，空消息仍占一行。单行 16 KiB 不含 LF，整批 1 MiB 含 LF。分支样例中 500 条空消息恰好占 1 MiB，原始快照有 500 条，折叠后出现次数为 500。多一字节或超出请求条数均失败。行号、列号、略去的帧数须为无符号整数。带秒的时刻、残缺的 Java 线程异常头和缺少上下文的 Python 文件行不能把独立记录并入堆栈。消息内部有非法续行则整批失败。桌面仍逐条读取。
- **[跳板机桥接](README.md#跳板机桥接)**　正常零读后停止两侧读取，只按原偏移写反方向已读余量，最多 16 KiB。零写、`WouldBlock` 和 `Interrupted` 每次等待 4 毫秒，排空总时限 1 秒。写完沿用 `UnexpectedEof` 结束信号。读写器显式返回 `UnexpectedEof` 或其他不可重试错误则立即结束，只保留错误种类。超时返回 `TimedOut`，取消后停止重试，两者和写入失败都可能留下未送达的余量。端口转发仍由 `forwards::relay` 管理半关闭。
- **桥接回归**　分支用内存端点复现 16,384 字节只写 16,381 字节后另一侧零读导致末尾 3 字节丢失。续写计数不得超过余量，虚报返回 `InvalidData`。另用原始 JSON 与假回调核对转义后重复的主机或端口键、地址单段 63/64 字节、整名 253/254 字节及端口 65,535/65,536。透传数据中的非法 UTF-8、NUL 和重复字节原样保留。
- **[连接存储](README.md#本地连接配置)**　读取、保存及导入共用 `Profile::validate`。名称、用户名、分组、标签、私钥路径、落盘 ID 和跳板引用拒绝控制字符、行段分隔符、双向控制符、U+200B、U+2060、U+FEFF。分组、单标签先查字符，去首尾空白后分别限 64、32 字节。标签先计最多 16 项再去空、去重。用户名、私钥路径分别限 128、4,096 字节，未授权导入仍可暂缺用户名。草稿分配和备份重映射后复查最终 ID 及引用，各限 128 字节，引用无效时查找前拒绝，不回显连接名。
- **旧文件恢复**　合法空数组可读，单独 BOM 或非 JSON 空白无效。右方括号在第 2,097,152 字节时可读，缺括号报意外结束，再补一字节则超限。转义等价 ID 可互相引用，重复 ID 导致整份失败，不合并预组合与分解形式的文字。分支在 `list`、`get`、`route`、`desktop_profiles`、`shared_profiles` 五个入口核对拒绝结果、原始字节和目录内容。旧配置须先备份再修复，同一实例可重读。

### 第三十四轮功能口径

- **[快照与字符](README.md#快照中的不可见字符)**　端口进程名、服务单元名、完整描述、作业文本及各层附加字段的键和字符串值增查 U+034F、U+1D173–U+1D17A、U+E0001、U+E0020–U+E007F，共 106 个码点。服务按 JSON 解码结果检查，桌面省略的后缀也在内。仍须零退出，端口只有结束标记行、服务只有空数组时才返回零项。两者即使已读到完整响应，后续超时或异常断流仍整批失败。
- **[监听端口](README.md#端口查询要求与校验)**　仅由空白、U+200C、U+200D 和变体选择符组成的进程名无效。分支逐个测试了 260 个变体选择符。与文字或表情同用时保留原文，名称最多 255 字节。每行先校验最多 256 项，再按 PID 数值和原名去重，补零 PID 可合并。第 257 项即使重复也拒绝。相同套接字的多行分别保留。
- **端口限额与诊断**　队列和 fd 最大为 `u32::MAX`，PID 为 1 至 `i32::MAX`。混合 IPv6 最长 45 字节，加方括号、百分号和 15 字节接口名共 63 字节，64 字节样例已违反接口限长。整批最多 2,048 行数据，每行 32 KiB，整份 512 KiB。退出码 124、126、127、255 分别优先报超时、权限不足、缺命令、断开。其他非零退出码只匹配各行首个 `users:(("` 之前的诊断，同一行后面的真实诊断也会被忽略。
- **[系统服务](README.md#服务查询要求与校验)**　服务对象的 `job_id` 和数字型 `job` 限 0–4,294,967,295 的 JSON 整数，拒绝负零、小数和指数。两键均可省略，仅 `job` 还允许 `null` 或作业类型文本。嵌套同名字段按普通元数据处理。解码后同一对象内键不得重复，单元名按原文整批判重。作业信息不下发，仍返回五列。
- **服务长度**　单元名、三种状态各自、作业文本和附加字段的键与字符串值分别限 255、64、2,048、2,048 个 UTF-8 字节。描述超过 2,048 字节时严格入口拒绝，桌面校验全文后取最多 2,045 字节的完整字符前缀再加 `…`。分支同时测到 256 KiB、4,096 行、2,048 项，任一多一即整批失败。
- **[连通性入口](README.md#检测入口与超时)**　`Profile::reachability_budget` 依次校验第一跳主机与端口、数字地址、`checkedName`，零预算也执行。其余段均为数字形式时，单独的 `0x`、`0X` 也按残缺数字处理，`0x.invalid` 仍可作主机名。名称原文限 128 个 UTF-8 字节，保留首尾空格和连写表情。拒绝控制字符、行段分隔符、双向控制符、进程面板禁用的格式字符，以及仅含空白、连接字符或变体选择符的名称。固定提示「检测入口名称无效」，不改写旧配置。
- **地址与并发**　Rust 的 `Reachability::probe_resolved` 接受解析结果、截止时间和连接回调。到期后不再取地址或连接，空结果和解析错误也优先报超时，收到结果时仍复查期限。IPv6 按地址、端口和作用域去重，忽略流信息，回调收到第一次出现的原地址。分支用 4,096 条重复答案后接不同作用域的成功项，成功即停。桌面仍走原路由检测，返回六个字段，默认 3 秒、最长 10 秒。仅当计数小于 4 时原子加一，第 5 项调用失败。调用方超时不会提前释放后台名额。
- **[SFTP 路径](README.md#传输入队与取消)**　`Request::check_download` 在对话框前检查远程目录和文件名，入队时再整批复核本地及远程路径段。增查[两组共 121 个码点](README.md#快照中的不可见字符)，拒绝仅有空白、连接字符或变体选择符的路径段。保留重复分隔符、组合音标和带连接符的表情。下载冲突加后缀后复查文件名 255 字节及原父路径拼写下的全长。Unix 临时目录实测 4,096 字节通过、4,097 字节复制前失败。模拟第 1,000 个候选可用或已占用，均不试第 1,001 个。
- **下载元数据与复制**　直接解码 `Vec<Download>` 时，大小缺省或 `null` 表示未知，整数允许 0 至 `u64::MAX`，拒绝负数、小数、指数和越界值。同名记录分配独立 ID。上述测试未经过桌面 IPC。读写计数不能大于所给缓冲区，写入前检查累计量，即使长度未知也不能超过 `u64::MAX`。`Interrupted` 重读，已知长度须读足且正常结束。未知长度的空文件提交后为 0 字节、100%。模拟读取计数越界时保留进度、清理临时文件，后续任务继续。进度、估时与取消规则不变。
- **[上传改名](README.md#传输排序与文件安全)**　`VERSION` 协商包体最多 65,536 字节，再多一字节读完长度头即拒绝。缺值、长度超出剩余内容或同值重复声明 `posix-rename@openssh.com` 都在发请求前失败。其他扩展按二进制跳过。`STATUS` 兼容仅含状态码的旧响应，若有尾部，消息和语言标签须完整且无多余字节。发出请求后遇坏包或断流只记失败，不回显原诊断、不再发第二条改名请求。远端是否已执行须另行核实。

### 第三十三轮功能口径

- **[共用规则](README.md#六类快照的空结果)**　四条固定只读查询、返回字段和空结果约定不变。零退出时，容器可只返回结束标记行，进程可只返回九列表头和 LF，接口可返回空数组，文件系统仍须至少一条记录。零字节、截断、坏项或异常退出均不返回部分结果。
- **[不可见字符](README.md#快照中的不可见字符)**　容器原始行及解码后的展示文本、文件系统来源与挂载点、接口名和附加字段的键与字符串值及收发计数键、进程整行增查 U+034F、U+1D173–U+1D17A、U+E0001 和 U+E0020–U+E007F，共 106 个码点。进程另增查 U+00AD、U+180E、U+2061–U+2064、U+206A–U+206F、U+FFF9–U+FFFB，共计 121 个。JSON 原文和转义后命中均整批拒绝，含标签字符的表情也受影响。
- **[远端容器](README.md#远端-docker-查询要求)**　非零退出判断原因时跳过首个非空白字符为 `{` 的行，包括残缺 JSON 和挤在同一行的诊断。按退出码和独立诊断行选取固定提示，依据不足时报通用失败。字段可含结束标记文本，收到完整标记后读取超时或意外断流仍失败。名称、镜像、状态说明、创建时间、端口摘要解码后分别限 255、512、256、64、2,048 字节，转义前后的检查独立，原始行仍限 16 KiB。七键解码后不可重复，末行改名也不能复用首行短 ID。
- **[文件系统](README.md#磁盘查询要求与校验)**　来源和挂载点各限 4,096 个 UTF-8 字节。保留合法组合重音、U+FE0F 和 U+E0100，按挂载点原文判重，不剥离字符或归一化。路径可含标记文字，独立标记后再接数据则失败。总量为最大安全整数时，已用与可用相加可多 1 KiB，多 2 KiB 失败。已缩短但仍满足完整协议的路径无法识别。
- **[网络接口](README.md#网络接口查询要求与校验)**　接口名先查 15 字节上限，再复制判重。附加字段的键和字符串值解码后各限 256 字节。转义后同名键在同一对象内无效，跨对象可复用，重复地址按族保留。分支测试在 UTF-8 字符边界截断双接口样本，397 个不完整前缀全部被拒绝，完整数组后追加其他值也失败。
- **接口数值**　接口层的 `txqlen` 和单条 `addr_info` 的 `valid_life_time`、`preferred_life_time` 可独立省略，提供时须为 0 至 4,294,967,295 的无符号 JSON 整数。有效期允许用最大值表示永久。其他层级的同名字段按普通元数据处理。不比较两种有效期、不推算到期时间，IPC 仍只返回 `name`、`up`、`operState`、`mac`、`ipv4`、`ipv6`。
- **[进程](README.md#进程查询要求与校验)**　用户名和 `comm` 各自须有空白、U+200C、U+200D、蒙古文及基本和补充变体选择符以外的内容。可在文字或表情中使用这些连接字符和变体选择符，计入 64、255 字节上限。用户名禁空白，仍不采集 `args`。PID 按数值判重，其余八列完全相同也可保留不同 PID。读取层拒绝残缺 UTF-8，无法发现远端已缩短但仍符合格式的名称。
- **进程失败提示**　124、126、127、255 依次优先提示超时、权限不足、命令缺失、连接断开。其他非零退出码按行匹配诊断，跳过前两列符合 PID、父 PID 格式的行，包括末尾名称截断的行。单个编号开头的诊断仍参与匹配。只返回本地固定提示。

### 第三十二轮功能口径

- **[审计快照](README.md#审计文件的大小与读取)**　先拒绝顶层重复键，再按既有字段解码。未知字段、异常时间、残缺 JSON、非法 UTF-8 只影响所在行。两代各取末尾 5 MiB 中的完整记录，兼容缺少可选字段的旧行。完整对象缺末尾换行仍可读。当前代为空仍读上一代。保留重复事件和同毫秒顺序。读取沿用锁，不改写、不追加、不轮转、不创建旧代。
- **审计文本**　扩展忽略大小写的密码、令牌、密钥、授权和秘密标记。可选字段命中时单独省略，必需文本命中则弃行。普通摘要在完整字符处截短，含 `…` 最多 1,024 字节。来源、类别或动作超过 128 字节丢弃整行，超长可选标签整项省略。时间仍限 0 至 8,640,000,000,000,000 的无符号整数毫秒。MCP 命令仍受静态白名单限制。
- **[服务日志](README.md#查看服务日志)**　`Remote::read_journal` 和 `JournalEntry::parse_output` 仍逐条返回 `timestamp`、`message`，拒绝解码后含换行的消息。两个解析入口都增查 U+034F、U+1D173–U+1D17A、U+E0001、U+E0020–U+E007F，包括转义代理对、元数据键值和栈帧。可选 `PRIORITY` 解码后仅限字符串 `"0"` 至 `"7"`，重名即使同值也整批拒绝。
- **[可选摘要](README.md#服务日志折叠摘要)**　仅 `JournalEntry::parse_folded_output` 可在内存归并相邻记录或单条消息中经 JSON 转义的 LF、CRLF 所分隔的常见堆栈。支持缩进 `at`、`Caused by:`、`... N more` 及 Python `Traceback` 的文件行、紧跟的一行简单调用或 `raise` 调用和异常末行。递归帧保留。单条消息中有未知续行、空续行、尾换行、单独 CR 或制表符时整批失败。原始 LF 始终分隔记录。
- **分组与限额**　归并后只对相邻且逐字相同的 `lines` 累计 `occurrences`，`firstTimestamp`、`lastTimestamp` 按原序取首尾毫秒值。`_MACHINE_ID`、`_BOOT_ID`、`_SYSTEMD_UNIT`、`_SYSTEMD_INVOCATION_ID`、`_STREAM_ID`、`_PID`、`SYSLOG_IDENTIFIER`、`SYSLOG_PID`、`PRIORITY` 任一值变化、出现或消失均切断两步归并。游标、单调时间不影响分组。仍按原始记录数、单行 16 KiB（不含 LF）、整批 1 MiB（含 LF）检查。仅零退出且零字节返回空数组，缺末尾 LF 整批失败。
- **[跳板机桥接](README.md#跳板机桥接)**　`open_channel` 在 `ops_core::validate_host_port` 前拒绝超过 253 个 UTF-8 字节的主机。单段最多 63 字节，保留合法大小写、IPv6 拼写和端口。坏地址不开通道，模拟开通道遇到 EAGAIN 或超时也不进入转发循环。两类错误各用固定提示。`Bridges::attach` 固定使用 `direct-tcpip`。命令测试直接调用 `allowed_command`，逐个切换九条命令及选项的小写字母，未执行远程命令。
- **[连接存储](README.md#本地连接配置)**　限长读取和解码分开。先查对象数组、六个必需字段和 `auth` 类型，再从原字节解码，拒绝重复键及未知字段。语法错误提示行列，异常结束提示行号，缺字段提示记录序号与预设字段名，不转发原诊断。损坏时原字节不变，收藏、导入和导出均失败，修复后同一实例可重试。名称按解码后 UTF-8 计，128 字节可用，129 字节拒绝，不截短。
- **[备份兼容](README.md#连接配置备份与迁移)**　沿用本地数组、v1 备份格式和各自的 2 MiB 限额。仅外层允许整数版本 1，单个转义版本键有效，解码后重名无效。重复项先校验再按登录目标归并，保留本地收藏与最近使用时间、批内首条标签，前向引用指向保留项。分支样例首导新增 2、跳过 2，重开再导跳过 4，原文件字节不变。

### 第三十一轮功能口径

- **[监听端口](README.md#端口查询要求与校验)**　`ListeningPort::parse_output` 只收 `tcp LISTEN` 和 `udp UNCONN`。端口限 1–5 位 ASCII 十进制，值为 1–65535。保留 IPv6 压缩、大小写、映射及接口范围原文，拒绝异常压缩、尾段和接口组合。一个套接字内按 PID 和名称排序去重，同端点多行按原序保留。零退出且仅有 `HARBOR_PORTS_END\n` 才是空列表。截断、重复标记或标记后还有内容均整批失败。
- **[不可见字符](README.md#快照中的不可见字符)**　端口进程名和服务单元名、描述、附加字段键与字符串值增查 U+00AD、U+180E、U+2061–U+2064、U+206A–U+206F、U+FFF9–U+FFFB。端口进程名可在有效文字或表情中保留 U+200C、U+200D，仅由连接字符与空白组成则拒绝。服务字段拒绝这两个字符，JSON 转义后按解码结果检查。
- **[系统服务](README.md#服务查询要求与校验)**　`Remote::list_services` 改用 `Service::parse_output_for_panel`。描述按解码后的 UTF-8 计，2,048 字节原样保留，超出时取最多 2,045 字节的完整字符前缀再加 `…`，不保证组合字形完整。搜索和 CSV 只拿到缩短后的文本。`Service::parse_output` 仍严格拒绝超长描述。两者都检查整份 256 KiB 限额，省略部分中的控制符、残缺 UTF-8、错误代理对、后续坏项或超长附加字段均使整批失败。
- **服务名称和状态**　允许模板和实例，保留 systemd 字面量 `\x2d`、`\x2f`。只在零退出且收到完整空数组时返回零项。`Service::is_failed()` 仅匹配 `active=failed`，不看子状态，合法未知值原样保留，仍返回五列。
- **[连通性检测](README.md#检测入口与超时)**　`Profile::reachability_budget` 先校验第一跳地址和端口，再检查数字 IPv4 歧义，最后算时限。名称 253 字节、单段 63 字节到界可用。裸 IPv6 可内嵌 IPv4，拒绝作用域后缀。零时长仍校验入口，端口零报错。默认 3 秒、上限 10 秒、并发 4。结果到达时用同一次计时按完整精度判断到期，再向下取整到毫秒，超出 `u64` 饱和。`checkedName` 保留入口显示名，错误不附带原始输入或底层诊断。
- **[延迟分级](README.md#连通性延迟分级)**　`Reachability::latency_band` 只处理已完成结果。超过 JS 安全整数上限先归 `unknown`，否则失败归 `unreachable`，可达按 20、100、300 ms 三个下界依次从 `fast` 进入 `normal`、`slow`、`verySlow`。六个 JSON 字段不变，前端仍自行分档并管理未检测阶段。
- **[SFTP 入队](README.md#传输入队与取消)**　新增检查在入队时执行，原生对话框前的检查未变。本地路径须以原文件名结束，拒绝尾随分隔符、`/.` 和独立的 `..` 段。检查本地路径、远程目录与源名中的控制字符、行段分隔符、双向控制符、U+200B、U+2060、U+FEFF。允许组合音标、带连接符的表情和名称内连续点，`%2e%2e` 按字面处理。坏项整批不读取、不建任务、不记传输审计。Windows 设备别名、扩展名、上标数字和流分隔符只做了纯函数测试。
- **[下载与总进度](README.md#传输队列当前结果汇总)**　冲突改名加 ` (1)` 后 255 字节成功、256 字节失败。假读取器返回 3 字节，声明长度为 0 或 `u64::MAX` 时，覆盖均失败并保留旧目标、清理临时文件。`Snapshot::from_rows` 复用队列汇总，每项按自身已知总量封顶后计算比例，保留实传量。比例用 `u128` 计算，字节字段封顶 `u64::MAX`，提交前进度至多 99%。
- **[剩余时间](README.md#传输剩余时间与速度)**　Rust 的 `Progress::eta_seconds` 和 `Snapshot::eta_seconds` 使用原始速度，未增加序列化字段。单项已知且传完返回 0，未知长度或仍有剩余但零速返回 `None`。整队只计等待和传输中项，含同名冲突，逐项剩余量最低为零，用 `u128` 累加后只向上取整一次。无待传项、待传项有未知长度或总速为零时返回 `None`。面板仍用平滑速度，九列 CSV 保留原始速度。

### 第三十轮功能口径

- **[空结果](README.md#六类快照的空结果)**　均须零退出。远端容器仅有 `HARBOR_DOCKER_END\n`、进程仅有完整九列表头和 LF、网络接口收到完整空数组时分别返回零项。文件系统要求表头与结束标记之间至少有一行数据。四项均拒绝零字节响应。
- **[不可见字符](README.md#快照中的不可见字符)**　容器原始行与解码后的展示文本、接口名和附加字段的键与字符串值、文件系统来源与挂载点，均增查 U+00AD、U+180E、U+2061–U+2064、U+206A–U+206F 和 U+FFF9–U+FFFB。进程名另按下述规则处理。
- **[远端容器](README.md#远端-docker-查询要求)**　`Container::parse_output` 用受检整数运算比较映射两端的端口数，单端口和等值范围都算一个，`1-65535` 无需展开。保留暴露端口、IPv4 与 IPv6 映射和可选协议。七个字段均为字符串，额外资源字段即使为零也拒绝。`state` 只认七个小写值，`status` 可保留未知健康说明。解码后检查重复键和同批短 ID，拒绝拼接快照、孤立或错序的代理项及截断的 UTF-8。下一批可复用原 ID。
- **[进程](README.md#进程查询要求与校验)**　`Process::parse_output` 按数值拒绝 PID 与父 PID 相等，父 PID 可为零、共享、后出现或不在快照中。只采集 `comm`，拒绝仅含空白、U+200C、U+200D 的组合，保留正常名称中的连接字符、引号、反斜杠和尾空格。255 字节到界可用，超限整批失败。CPU 可超过 100%，内存最多 100%，前导零计入八位整数部分上限。`Zs+` 和零 RSS 合法，名称中的 `<defunct>` 不改变状态。远端已缩短但格式完整的名称无法识别。
- **[网络接口](README.md#网络接口查询要求与校验)**　`NetworkInterface::parse_output` 解码后按 UTF-8 检查接口名的 15 字节上限。可选 `mtu` 要求非零 `u32` 整数，允许 65,536。可选 `stats`、`stats64` 及其中的 `rx`、`tx` 须为对象，计数分别按 `u32`、`u64` 检查。校验后舍弃，不新增统计采集、历史或速率，不区分回绕与重置。仅 `flags` 中的 `UP` 决定管理状态。`DOWN`、`UNKNOWN` 均保留双栈地址，IPv6 不接受方括号、端口、内嵌前缀或多处压缩。
- **[文件系统](README.md#磁盘查询要求与校验)**　来源和挂载点按原文保留。反斜杠后接真实空格无效，字面量 `\040`、`%20`、`␠` 可用。合法伪文件系统记录按原序保留。路径中的 `(ro)` 可用，第七列无效，六列无法判断读写权限。MiB 至 EiB 各分界前后保留原始 KiB。三列均为 1 KiB 时，1%、50%、100% 均可能合法。拒绝零总量、负可用量和超过 100% 的值。缺少末尾 LF、缺少结束标记或 UTF-8 不完整均会失败。绝对路径若已缩短但仍符合格式，无法识别原长度。

### 第二十九轮功能口径

以下保留当轮行为，重复审计字段、可选日志摘要、桥接地址预检和存储错误提示见[第三十二轮](#第三十二轮功能口径)。

- **[审计快照](README.md#审计文件的大小与读取)**　`audit.jsonl` 和 `audit.jsonl.1` 各取末尾 5 MiB 的完整行，跳过坏行，不改文件。`path`、`sizeBytes` 只指当前文件。写入时间限制在 0 至 8,640,000,000,000,000 毫秒，读取只接受该区间的无符号整数。回拨后仍按时间倒序，同毫秒先当前代，各代内后追加的在前，重复事件不合并。MCP 耗时超限取 `u64::MAX`。
- **审计字段**　来源、类别和动作各限 128 个 UTF-8 字节。类别、动作和摘要各须含非空白字符。违反任一规则或出现未知字段都跳过整行。先检查文本再截短，拒绝控制字符、行段分隔符、双向控制符、U+200B、U+2060 和 U+FEFF 等，保留含 U+200D 的组合表情。普通摘要含 `…` 最多 1,024 字节，按 UTF-8 字符边界截短。非法可选标签单独省略。新写入的广播名单和 OpenSSH 导入摘要仍限 64 KiB，兼容读取窗口内的旧长记录。已知敏感标记检查不能保证识别任意秘密。
- **审计来源**　`Event::source_key()` 和前端仅把精确小写 `mcp` 归 MCP，其余有效来源归桌面端，保留原值，不新增序列化字段。仅 MCP 来源保留工具信息，未知工具归 `unknown`，仅 `exec_command` 可保留精确匹配白名单的命令。清空时创建或替换临时文件失败只传递 I/O 错误类别。
- **[服务日志](README.md#查看服务日志)**　`Remote::read_journal` 与 `JournalEntry::parse_output` 共用解析流程。沿用本会话名单、50/100/200/500 行和 `journalctl --output=json --output-fields=MESSAGE` 查询。零退出且零字节才是空快照。非空响应每行都要有 LF，解码前每行限 16 KiB（不含 LF），合计限 1 MiB（含 LF）。保留空消息、首尾空格、重复行和顺序。坏行整批拒绝，不回显远端原文。
- **日志字段**　`__REALTIME_TIMESTAMP` 为 1–20 位 ASCII 十进制数字字符串，含前导零。微秒须能存入 `u64`，整除 1,000 后再检查 JavaScript Date 上界。可选 `PRIORITY` 仅接受字符串 `"0"` 至 `"7"`，解码后重名也拒绝。只返回 `timestamp` 和 `message`，前端按消息开头的标记分级。原行、解码后的键和所有值均检查，含舍弃的元数据。新增拦截 U+00AD、U+180E、U+2061–U+2064、U+206A–U+206F、U+FFF9–U+FFFB。拒绝多行消息和孤立代理项，保留可见的反斜杠与字母 `n`。
- **[跳板机桥接](README.md#跳板机桥接)**　已有父会话时，`Remote::handshake` 经 `Bridges::attach` 先用 `ops_core::validate_host_port` 检查下一跳，再向父会话的 `channel_direct_tcpip` 传入原主机、端口和来源参数 `None`。主机名每段最多 63 字节、总长最多 253 字节。端口按 `u16` 解码后再拒绝 0。通道失败不回退直连，逐跳指纹和认证流程不变。
- **桥接读写**　两个方向各用 16 KiB 缓冲区，原样传递字节。零读为 `UnexpectedEof`，零写、`WouldBlock`、`Interrupted` 表示本次无进展。短写后先排空余量。切片或更新偏移前检查计数，超出缓冲区或待写长度返回 `InvalidData`。读写及控制错误只保留 `ErrorKind`。建通道、建套接字、设置非阻塞、启动线程各有固定提示。`Pending` 和 `progress` 仍与端口转发共用，`forwards::relay` 负责双向半关闭。
- **[本地连接存储](README.md#本地连接配置)**　`Store` 读取 `servers.json` 最多取 2 MiB 加 1 字节来判断超限。缺目录或文件返回空列表，不创建文件。空文件、目录、文件软链及悬空软链均拒绝。先检查对象数组和字符串 `auth`，再从原字节反序列化，拒绝重复键、未知字段和类型错误。落盘 ID 沿用 128 字节规则，拒绝空白、控制字符和重复 ID。新建可传空 ID 分配 UUID。名称不能全为空白。
- **兼容与替换**　读取时兼容旧字段缺省和未授权 OpenSSH 导入项暂缺用户名，整理分组和标签但不回写，保留异常指纹的逐跳诊断。普通保存不能指定指纹。创建临时文件前复核全部字段、指纹、ID 和跳板关系，格式化后含空白最多 2,097,152 字节，与 v1 备份限额独立。沿用同目录 `NamedTempFile`、`write_all`、`sync_all` 和 `persist`。文件损坏时保留原字节，下次操作重新读取。写入失败仍可能另记审计。未模拟断电或多进程并发写入。

### 第二十八轮功能口径

以下记录保留当轮行为。服务列表的桌面解析入口和超长描述处理、端口名称、连通性计时与传输校验已在[第三十一轮](#第三十一轮功能口径)更新。

- **[监听端口](README.md#端口查询要求与校验)**　`Remote::list_ports` 与假输出测试共用 `ListeningPort::parse_output(&str, i32)`。读取层拒绝非法 UTF-8。零退出且仅有 `HARBOR_PORTS_END\n` 表示零监听。限 512 KiB、2,048 个套接字、每行 32 KiB（含填充、不含 LF）。重复行按原序保留，行内进程描述先限 256 个，再按 PID 和名称排序去重。接口后缀拒绝 `.` 和 `..`。进程名限 255 个 UTF-8 字节，拒绝 U+200B、U+2060 和 U+FEFF，可含 U+200C、U+200D，但不能仅含这两种字符和空白。
- **[系统服务](README.md#服务查询要求与校验)**　桌面和假输出测试共用 `Service::parse_output`。零退出且返回 `[]` 表示零服务，完整 JSON 可无末尾 LF。限 256 KiB、4,096 行、2,048 个单元。按解码后的完整单元名区分大小写判重，不做 Unicode 归一化。名称含后缀限 255 字节，可含中文，日志仍要求 ASCII 和会话内名单。三个状态各限 1–64 字节，合法未知值保留。描述、附加字段键和字符串值各限 2,048 字节，拒绝嵌套重复键、双向控制符、U+200B 至 U+200D、U+2060 和 U+FEFF。只返回五列。两类查询沿用固定命令，坏项整批失败，错误不回显远端原文。
- **[连通性](README.md#检测入口与超时)**　桌面按保存的 ID 获取 `Store::route`，释放存储锁后调用 `Route::check_reachability(None)`。只测第一跳，`checkedName` 为入口名，经跳板时 `isJump` 为真。沿用 `ops_core::validate_host_port`，端口先解码为 `u16` 再拒绝零。纯数字或十六进制分段的入口须额外通过 `Ipv4Addr` 校验。单次按首次出现顺序去重 `SocketAddr`，不同端口分开，不跨次缓存。成功后立即关闭 TCP，不做 SSH 握手。
- **期限与返回值**　默认 3 秒，先把预算限制到 10 秒再算截止时间。有效入口的零预算直接返回 `timeout` 和 0 ms，不占名额、不启动线程、不解析。正预算包含启动、解析与各次 TCP 尝试，启动时已过期就跳过解析，接收时已过期也按超时处理。未结束的系统解析继续占用四个名额之一。无地址或解析失败返回 `dns`，期限内全失败取最后一个不同地址的 `refused`、`timeout` 或 `other`。输入无效、并发已满、启动失败和中断走调用错误，均不回显底层原文。
- **[传输队列](README.md#传输入队与取消)**　桌面仍用 `Queue::new`，测试用 `Queue::with_download_source` 注入读取器。每批 1–1,000 项，本地路径按 `OsStr` 编码限 4,096 字节并拒绝 NUL，远程路径含分隔符限 4,096 个 UTF-8 字节，文件名限 255 字节。上传还要检查同目录临时路径。超限整批不入队、不记传输审计。相同文件每次选择单独分配 ID，`snapshot` 对同一队列的克隆只统计一次，同名不同队列分别计数。
- **冲突和取消**　冲突为 `waiting` 且 `conflict = true`，只暂停该会话。等待时可立即取消，复制中取消后先保持 `running`，速度归零，不能再次取消。阻塞返回后转为 `cancelled`，读取报错也保留首次取消原因。提交阶段拒绝取消。仅在线失败项可重试，换 ID 和批次，清零排到队尾，重新确认覆盖。
- **[进度与速度](README.md#传输剩余时间与速度)**　失败、取消保留单项已传量，总进度排除两者。提交前已知空文件为 0%，未知长度的总量和百分比为空，已知非空最多 99%。成功按实传量结算。后端按 `u128` 累加并计算比例，返回字节封顶 `u64::MAX`。两项各为 `u64::MAX` 时，一项提交、一项等待，总进度为 50%。速度按字节和纳秒做整数运算，最小计时 100 毫秒，未写入、中止中、提交中及结束后均为 0 B/s。

### 第二十七轮功能口径

四类响应的合并输出都限 512 KiB。非零退出、非法 UTF-8、截断、混入诊断、超限或单个坏项都会整批失败，错误不回显远端原文。[空列表的判定](README.md#六类快照的空结果)各不相同。容器字段、磁盘来源与路径、接口名与额外字段的键和字符串值均拒绝 U+200B 至 U+200D、U+2060 和 U+FEFF。进程的规则单列如下。

- **[远端容器](README.md#远端-docker-查询要求)**　`Container::parse_output` 沿用 Docker 固定套接字，无 Podman 分支。仅有 `HARBOR_DOCKER_END\n` 可返回空列表。最多 2,048 行 JSON，每行最多 16 KiB，计入转义和填充，不含 LF。短 ID 解码后判重，同名异 ID 可保留。七种小写状态按原值分组，健康说明不参与。端口摘要可为空，非空时逐项检查暴露端口、范围和映射，合法项不能抵消坏项。保留原文，不判断可达性。
- **[文件系统](README.md#磁盘查询要求与校验)**　`Filesystem::parse_output` 要求固定英文表头、1–2,048 条六列数据和独立的 `HARBOR_DISKS_END\n`。表头与数据行各限 16 KiB，来源和绝对挂载点各限 4,096 字节。按路径原文判重，不做 Unicode 归一化。三列容量均为安全整数，总量为正，已用加可用允许因取整多出 1 KiB。校验百分比时以已用和可用为依据。
- **[网络接口](README.md#网络接口查询要求与校验)**　`NetworkInterface::parse_output` 接受单行或多行 JSON 数组，最多 1,024 个接口。空数组为零接口，`addr_info: []` 保留无地址接口，缺失或为 `null` 则失败。每接口最多 128 条地址，按族保留原拼写、顺序和重复项。索引与解码后的名称各自唯一。最多 32 个已知且不重复的标志，只有 `flags` 中的 `UP` 决定管理状态。InfiniBand 若有地址须为 20 组两位十六进制数，拒绝 IP，不显示为 MAC。
- **[进程](README.md#进程查询要求与校验)**　`Process::parse_output` 接受只有九列表头和 LF 的空列表，最多 2,048 条数据。表头和数据行各限 1,024 字节，含填充、不含 LF。PID 按数值判重，仅父 PID 可为零。CPU 可超过 100%，内存最多 100%。只取 `comm`，保留内部和尾部空格。拒绝 U+200B、U+2060 和 U+FEFF，保留 U+200D。

### 第二十六轮功能口径

- **[终端读写](README.md#终端输入与窗口尺寸)**　桌面普通输入单次限 64 KiB。`pump` 每轮最多处理一项输入并尝试读取至多 16 KiB，输出按字节交给 xterm.js。调窗按 2–1,000 列、1–500 行分别限制。短写只推进已写字节，`WouldBlock` 或 `Interrupted` 后保留原偏移重试，调窗重试也不让后项越过。先校验读写计数再切片或推进偏移。非空写返回零、当前输入未写完就遇 EOF 均报错。写完后的 EOF 和主动取消正常结束，回调失败直接返回错误。
- **[命令广播](README.md#多终端命令广播)**　`broadcast_input` 在要求回车时先核对末尾一个 CR，扣除该字节后按 UTF-8 检查 4,096 字节上限。超长纯空白也先报长度错误。拒绝空串、仅含空白和 BOM 的命令、额外 CR、C0、DEL、C1、行段分隔符及双向控制符。保留合法空格、组合字符和零宽连接符，命令与附加 CR 一次入队。入队成功只表示本机已接收。回溯、搜索和导出仍由前端处理。
- **[主机状态](README.md#指标历史趋势与阈值告警)**　`status::parse` 接受两行 `cpu` 及各一行 `total`、`available`、`disk`、`load`、`up`。每行最多 256 字节可打印 ASCII，含末行在内都要有 LF。两次 CPU 读数列数相同且为 4–10 列，按到达顺序计算前八列的总增量和 `idle`、`iowait` 的空闲增量。总增量须为正，空闲增量不得为负或超过总增量。容量换算检查溢出，总量须为正，零可用和满盘合法。负载、运行时间最多两位小数，负载上限 1,000,000，运行时间直接取整数部分。缺漏、重复、本地化标签、非十进制数或截断均整批失败，不回显输入。
- **[转发规则](README.md#ssh-端口转发)**　`Forwards::save` 与 `Forwards::start` 都检查端点。已保存的停止规则仍占位，额外检查启动中、运行中的快照，停止和出错的快照不额外占位。`-L` 和 `-D` 跨连接比较本机监听，`localhost` 按 IPv4 回环处理，`::1` 单列。`-R` 只按同一连接的服务器监听端口判重，本机目标可共用。仅 `-L` 的纯数字点分固定目标须通过 `Ipv4Addr` 解析。前端预检、底层 `Store` 和 SOCKS5 解析未改，旧异常目标仍能列出、修正或删除，未修正不能保存或启动。
- **[服务日志](README.md#查看服务日志)**　`JournalEntry::parse_output` 是纯内存解析入口，桌面仍经 `Remote::read_journal`。退出码为零且输出为空时返回空快照。非空 JSONL 每行最多 16 KiB（不含 LF），末行也须有 LF。时间戳从微秒转毫秒，保留消息空格、空字符串、重复次数和原顺序。可选 `PRIORITY` 只接受字符串 `"0"` 至 `"7"`，校验后丢弃，前端仍按正文开头分级。时间戳缺失或越界、非法优先级、消息含原文或转义的控制字符、双向控制符、零宽格式字符或 BOM 等均整批拒绝，固定错误不含远端内容。

### 第二十五轮功能口径

- **连接编辑**　名称、主机和用户名先 `trim()`，分组与标签对各自原文做字符检查。五项文本均拒绝孤立代理码元、双向控制符、控制字符与 U+2028、U+2029。分组末尾 `\uD800` 和标签开头 `\uDC00` 同时报两项错误，返回 `profile: null`。字段内完整代理对有效。标签先按中英文逗号计项，含空项和重复项在内超过 16 项优先报数量错误，再去空、区分大小写去重。整理后名称、主机、用户名、分组、单个标签的 UTF-8 字节上限依次为 128、253、128、64、32。名称不再用 UTF-16 的 `maxLength` 截断。
- **地址与端口**　非 IPv6 按点分段，每段 1–63 个 ASCII 字母、数字、下划线或连字符，首尾禁连字符，数字段不额外校验 IPv4 取值。含冒号时用本地 URL 解析器校验裸 IPv6，不改写拼法。用户名禁止内部空白。端口使用 `valueAsNumber` 区分空白和 0，仅接受 1–65535 的整数。私钥路径、跳板、指纹和授权处理不变。
- **MCP 核心判定**　`classify` 只处理已解码的值。外层无效或 `jsonrpc`、`method`、`id`、`params` 重复时返回 `-32600`，响应 ID 为 `null`。外层合法且缺 ID 时直接归通知。字符串（含空串）或 `i64::MIN` 至 `u64::MAX` 的整数 ID 按原类型保留，显式 `null`、浮点和越界值无效。未知方法为 `-32601`，参数结构错误或未知工具为 `-32602`。已知工具的参数值无效、重复或多余时返回带错误的 `Decision::Call`，不产生可执行操作。重复成员检查依赖解码器保留各次出现。
- **MCP 服务**　`serde_json::Value` 对象映射已合并同名键。合法通知静默跳过，协议参数错误不记工具审计，未知工具按 `unknown` 记失败，已知工具参数校验失败返回 `result.isError = true`。省略 `arguments` 视为空对象。远程目标只取 `arguments.serverId`（上限 128 字节），目录 `path` 默认 `.`（上限 4,096 字节）。列表走 `shared_profiles`，远程调用仍校验路由授权与指纹。工具和白名单命令仍为四个和九条。
- **审计写入**　单项 ID 与名称各 128 字节，SFTP 末段文件名 1,024 字节。新增 64 KiB 上限按 JSON 转义前的 UTF-8 计，含分隔符。广播任一名单超限就同时省略 ID 和名称，仍统计全部目标。OpenSSH 导入摘要连同计数和引号超限时只留计数。整行转义后含 LF 超过 5 MiB 在加锁前拒绝。追加用饱和加法计入所需的补换行，恰好 5 MiB 不轮转，超限只保留一代旧文件。
- **审计读取与锁**　两代各取末尾 5 MiB，超限多读前一字节确定首行边界。逐行只接受事件对象，跳过损坏行、位置数组、空摘要和超出 0 至 8,640,000,000,000,000 的毫秒值，兼容窗口内的旧长名单。按时间稳定降序，同毫秒先当前代、各代内按追加逆序。独立锁 `audit.lock` 每次等待取 2 毫秒与剩余时间的较小者，500 毫秒后停止重试。被动写入尽力而为，主动读取和清空返回错误。清空准备并同步临时文件后删除旧代、替换当前代，两步间仍可能失败。
- **WSL 文本**　解码后列表限 512 KiB，每行含填充最多 1,024 个 UTF-8 字节，空行和表头也检查。名称最多 128 个字符，状态最多 128 个 UTF-8 字节。名称和状态间的制表符或至少两个空格可区分多词字段。`Beta Not Running 2`、缺状态的 `Dev Box\t\t2` 整批拒绝。完整的 `Not Running` 状态不会触发自动读取。Docker 列表和容器 ID 校验未变。
- **WSL 字节**　桌面 `capture` 仍限制标准输出和错误合计 512 KiB。未接入桌面的 `parse_distros_bytes` 单独检查原始输入 512 KiB 上限，优先按 BOM 识别 UTF-8 或 UTF-16LE。无 BOM 时，含 NUL 按 UTF-16LE 处理，其余按 UTF-8。拒绝 UTF-16BE BOM、UTF-16LE 奇数长度或孤立代理、坏 UTF-8，仅去掉 UTF-16LE 末尾的 NUL 终止符。

### 第二十四轮功能口径

以下四项以本节及 README 对应章节为准，前轮记录保留当时的功能与验证范围。

- **趋势点与分位数**　在线和离线都用当前时段含两端的合并行。时间须为 0 至 8,640,000,000,000,000 的安全整数毫秒，使用率须为 0–100 的有限数。同毫秒按原序保留，P50 和 P95 按有效值升序在下标 `(n − 1) × p` 处线性插值。均值、峰值和最早峰值时间见「指标历史汇总」。缩减可能引入缺项和缺口，全时段使用率均值仍看「区间统计」。同一时段刷新沿用快照，时段不符、查询失败和清空成功后重读期间隐藏旧分析。导出字段不变。
- **方向与突变**　按去重时间戳计算中位间隔，严格超过 2.5 倍、时间倒退或无效时断段，缺项或无效使用率只断本项。每段独立居中，段内时间与使用率离差乘积之和除以时间离差平方之和，再乘 3,600,000 得共同斜率。达到每小时 ±1 个百分点判上升或下降，其余平稳。同段时间递增的相邻点相差至少 20 个百分点计一次突变，取后一点时间。两个分界均允许 `1e-12` 浮点误差，独立于告警。只有单点或每段只有一个有效时刻时保留分位数，方向为「段内时间点不足」，突变显示「—」。
- **端口**　通配、指定非回环、仅回环、无法识别分别归高、中、低、未知。每个套接字计一次，等级不反映实际可达性。多绑定只计 TCP 或 UDP、1–65535 整数端口、可识别的绑定。同协议同号至少两个不同绑定计一组。IPv6 规范化后保留区分大小写的接口后缀，IPv4、IPv6、`*` 和不同接口分别计。重复端点不增加绑定数，仍逐行参与筛选和导出。多绑定与风险叠加原协议、版本、端口段、范围和关键词，隐藏同组行仍提示完整绑定数。清除保留排序。六列 CSV 保留原地址和范围标签。
- **会话快照**　按后端对象和会话 ID 隔离六个列表。按 Date 对象关联时间栏，同毫秒不混用。卸载移除区块，断开后的迟到回复不再登记。零条算已获取，未读、首读中、首读失败均缺失，首读失败也算异常。刷新期间或失败保留上次条数和时间。未满 60 秒新鲜，60–300 秒含两端为一般，超过 300 秒陈旧。刷新失败与陈旧或时间未知可合并为一条异常。沿用可见时间栏的 30 秒计时器，复制时重算。摘要用 LF 分隔 12 行，无尾换行，不含行数据、主机、会话 ID 或错误原文。演示只模拟复制。主机采样和服务日志不计入。
- **本机 WSL 与 Docker**　两栏分别按含未知项的完整快照计算运行中占比，四舍五入到整数，空快照取 0%。发行版仅未知状态列异常。容器精确匹配 `state`，`restarting`、`paused`、`dead` 和未知列异常，忽略健康说明和退出码。汇总选择与关键词、容器分组取交集，分组的「全部」只清分组。零匹配时点「清除筛选」重置该栏条件并聚焦搜索框，保留排序。隐藏当前发行版不改选。容器刷新清空旧结果，失败后重试或日志返回保留条件与排序。切换或刷新发行版重建右栏，左栏筛选保留。无新增导出。

### 第二十三轮功能口径

- **磁盘**　按挂载点计数，同源多次挂载分别算。总容量须为正安全整数，已用、可用须为 0 到总容量间的安全整数。三列逐行转 `BigInt` 独立累加。总容量无效的行仍计入使用率分档和挂载分类，分类容量按零计，三列合计与两组排名均跳过该行。已用或可用无效仅跳过对应列。使用率直接取 `df` 的整数值，低 0–69%、中 70–89%、高 90–100%，其余未知。使用率降序、可用 KiB 升序各取有效前三项，同值按挂载点升序，完全并列保留原序。分级按钮与下拉框共用条件，六列 CSV 只含匹配行。
- **网络接口**　管理状态取 `up`，独立于 `operState`。仅 UP 和非 UP 互斥，无 MAC 可叠加，空白、缺失和非字符串 MAC 均算无。缺失的地址数组按空数组处理，非字符串条目保留原族和位置，计无效、导出留空。回环、链路本地、私有和公网跨两族合计，重复地址逐条算，每类每接口只计一次。仅回环要求非空且全部回环。五项条件按接口取交集，七列 CSV 展开匹配接口全部地址，无地址保留一行。磁盘和接口刷新中或失败后沿用最近成功快照，零匹配均禁用下载，接口有快照仍可排序。
- **主机指纹**　全库按连接计数，`fixed === true` 计已固定，`false` 且指纹缺失或为 `null` 计未固定，其余情况均归格式异常，包括非布尔核验结果。三项占比以全部连接为分母独立四舍五入，空库均为 0%。经跳板按非空 `jumpProfileId` 逐连接计，未固定或异常只看自身。两开关与搜索和状态取交集，JSON 和 CSV 仍为五字段。读取失败隐藏汇总。全库任一异常均阻止导入和重置，已打开的确认窗也拦截提交，允许取消。
- **审计分类**　全部已加载事件分别按类别和来源分组，时间无效或落在七日之外仍计入。汇总仅含固定标签和统计值，不带事件正文、目标或命令。仅 `source === 'mcp'` 归 MCP。15 个已知类别以外归「其他」，含原型属性名。SFTP 取消优先，其余按布尔值判定，合成的非布尔结果单列异常。组内成功率分母含取消和异常，独立四舍五入，零分母取 0%。仅有失败的类别参与前三名，按失败数降序，并列按菜单顺序，「其他」最后。一次选一个汇总行，组消失保留选择，再现后恢复匹配。明细按每页 80 条显示，两种文件导出所有匹配页的原有 15 个字段，四列汇总 CSV、全量统计和七日趋势均不随明细筛选变化。

### 第二十二轮功能口径

以下四项以本节为准。前轮记录保留各轮当时的实现和验证范围。

- **进程**　用户按原显示值精确分组，区分大小写。按 CPU 合计、进程数依次降序，并列保留首次出现顺序。RSS 仅累加非负安全整数，逐项转 `BigInt`，共享内存可能重复计入。异常取 `STAT` 首字符 `Z`、`T/t`、`D`。CPU 有效范围 0–99,999,999.9%，内存 0–100%，分别从 50% 和 10% 起算「高」，100% 和 25% 起算「很高」。无效值按列归未知并排除。完整快照前三名占比以各列有效百分比之和为分母，按十分之一百分点累加后独立舍入到一位小数，零分母取 0%。匹配排名显示原值，按内存并列时先比较 RSS，最终按 PID 升序。清除同时重置关键词、状态、用户及两个资源档位。
- **远端容器**　交叉表是三组 `group` 与五档健康的 15 格，点格清除原始 `state` 限制。健康下拉可选原始组合，顶部运行分组独立生效。仓库先去摘要，再去末段标签，不补默认注册表，保留大小写与注册表端口。裸 ID 和部分残缺引用归未知，仅按展示文本判断。端口摘要按逗号分项，可识别 TCP、UDP、SCTP 和端口范围，两端均需在 1–65535 内且范围正序。每个有映射的容器只计一次，仅暴露端口不算。筛选不改原镜像和端口摘要。本机 WSL 不变。
- **进程与容器刷新**　已选用户、组合或仓库消失后仍保留为 0 项，重现后重新匹配。刷新中或失败时仍可筛选、排序和导出上次成功的结果。零匹配时完整汇总仍可查看，排序和下载禁用。清除筛选保留排序并聚焦搜索框。
- **传输队列**　当前结果为空时隐藏汇总，读取失败时沿用仍有匹配项的上次快照。冲突归等待。已完成、失败、已取消分别按匹配任务数计算占比，独立四舍五入。实际已传含未知大小和中止前的字节。字节完成率只计已知大小项，含失败和取消，逐项封顶后用 `BigInt` 累加并向下取整，分母为零显示「—」。0 B 为已知，缺失、负数或非整数大小算未知，非法已传按零计。无法恢复转成 JS 数字时已损失的精度。总进度、ETA、冲突处理和两种清除仍各按原范围执行。
- **连通性**　可达率按含未知状态的全部已完成数计算。可达、不可达的非负安全整数耗时均参与延迟统计，保留零和重复值。偶数样本中位数取中间两项均值，P95 取升序第 `⌈95 × 样本数 / 100⌉` 项，最慢并列按保存顺序取首条。无样本三项均显示未知。仅已完成且距本机完成时间超过 300,000 ms 才过期，含未知状态和无效耗时，忽略无效或未来时间。过期不剔除样本。弹窗约每 30 秒及可见性变化时更新过期数，关闭时清理计时器和监听器。复测移除旧时间与耗时。跳板只测最外层入口。

### 第二十一轮功能口径

以下四项以本节及 README 对应章节为准。前轮记录保留当时的筛选条件和标签。

- **审计按日趋势**　从成功读取当天往前六天的本地零点到 `loadedAt`，含两端，逐日按午夜分界，空日补零。有效时间为 0 至 8,640,000,000,000,000 的整数毫秒。无效时间与合法但时段外的事件分别列数，仍计入全量汇总。重复事件逐条计。SFTP 取消优先于成败，计入当天分母。失败率四舍五入到整数，空日 0%。连续至少两天每天有失败才提示，按失败条数判断。非空日总量峰值和最长连续段并列均取最近一次。跨午夜的明细筛选不移动趋势窗口。读取失败清空快照，所有导出字段和范围不变。
- **网卡地址分类**　按[地址范围表](README.md#网卡地址分类)逐条统计。前缀只校验，不掩掉主机位。同一类内接口计一次，重复地址逐条计。仅回环要求非空且全部回环，IPv4 映射地址属其他特殊地址。公网和全局标签不判断可达性。四项条件可命中同一接口的不同地址。七列 CSV 先 IPv4 后 IPv6 展开所有地址，无地址保留一行。零匹配可逐项清除，有快照仍可排序。
- **端口协议与绑定**　按套接字统计，只有有效端口号跨协议、版本和绑定去重。系统、注册、动态分别为 1–1023、1024–49151、49152–65535，非法值单列异常。`*` 的版本未知，绑定为全部地址。映射回环算 IPv6 和仅回环。范围下拉框的「其他」含指定地址与地址未知，排序及六列 CSV 仍用「全部地址、仅本机、其他」。五项条件命中同一行。先排除不匹配的端口段，避免异常值干扰默认数值排序。
- **服务状态组合**　按原值 `[load, active]` 分组，以 JSON 数组作为选项键，按首次出现排列。仅 `active/running` 算运行中，`active/exited` 归其他。运行中、失败分别除以服务总数，独立四舍五入，空快照为 0%。`active=failed` 与 `load` 精确匹配 `masked`、`not-found`、`error`、`bad-setting` 可重叠，异常总数按服务去重。组合或异常、状态、关键词取交集，五列 CSV 保留原字段。组合消失保留 0 项，恢复时重新匹配，日志返回保留筛选和排序。
- **三个只读列表**　完整快照统计包含隐藏行。筛选和清除保留排序，清除按钮聚焦搜索框。刷新中或失败后仍可使用上次成功的列表和 CSV。空快照或零匹配均禁用下载，端口和服务同时禁用排序。

### 第二十轮功能口径

以下四项以本节为准，前轮记录保留当时的筛选和汇总范围。

- **转发风险**　同 ID 的启动中或运行中快照原位替换保存值，新活动项追加。已停止规则也参与判重。本地与动态跨连接比较监听端点，`localhost` 等同 `127.0.0.1`，`::1` 独立。远程只按同连接服务器监听端口判重。未知类型、非字符串名称、缺失主机和非法端口先归「异常」，再检查冲突和需注意的监听地址，其余经 `validateForward` 校验后归「异常」或「仅回环」。目标缺失但监听有效仍可使对端冲突。计数只看当前连接。状态不可用时选全部状态仍可按风险筛选。标签无法确认实际绑定或可达性，JSON 不增加风险字段。
- **连通性延迟**　已完成且可达的非负安全整数耗时按 0–19、20–99、100–299、≥300 ms 分极快、正常、偏慢、很慢。建连失败且耗时有效归不可达。未发起、排队和检测中均归未检测，复测时忽略旧回复。已结束但状态未知或延迟无效归未知档，保留已知的建连状态。档位占比分母为全部已保存连接数，状态占比分母为已完成数。空分母取 0%，独立四舍五入。经跳板时只测最外层入口，九列 CSV 保留目标和入口，不增加档位。
- **磁盘挂载分类**　按区分大小写的完整第一段分组，目录对应关系见[分类表](README.md#磁盘挂载分类)。仅 `/` 为系统根，`/root` 属用户家目录，`/var/tmp` 属数据与服务，`/dev/shm` 属临时与运行时。异常路径归其他，非字符串挂载点按空字符串搜索和导出。逐行将 `totalKib` 转为 `BigInt` 后累加，同源挂载分别计入。汇总含零值和隐藏项，清除筛选重置三项并保留排序。刷新中或失败后仍用上次成功快照，CSV 保持六列。
- **指标超限时段**　先打开阈值弹窗并等待读出，重启后重读。成功读取、保存或重置后读回才更新共享快照，草稿和保存失败不改分析。打开弹窗读取失败会清除快照。只处理 `enabled === true` 且百分比为 1–100 整数的项，按 0–100 的有限使用率原值严格大于阈值判断。缺项、无效值或回落只断开本项。时间戳范围同[采样缺口](#第十九轮功能口径)，非法时间中断全部项，倒退或间隔严格超过中位数的 2.5 倍时切段。同毫秒保序，段长为末点减首点，单点为 0。按项累计，峰值并列取最早，最长并列取首段。曲线各自缩减可能引入缺项，不能还原实际告警次数。

### 第十九轮功能口径

- **广播历史**　按命令原文精确去重并置顶，最多 20 条。合法单行可发至 4,096 个 UTF-8 字节，超过 1,024 个 Unicode 码点则整条跳过历史。预览超过 32 码点时保留前 23、后 8 个码点，按序号回填完整原文。回填和清空保留目标、筛选及回车开关，清空还保留草稿。全部失败、取消和未确认均不记录。刷新或卸载清空，历史不含目标、附加回车或结果，不写存储、审计或报告。
- **健康筛选**　只认 `Up` 说明末尾括号内的完整标记，忽略大小写与多余空白，允许 `health:`。健康、不健康、启动中互斥。已识别状态但没显示标记归「无健康检查」，无法推断实际配置。未知、残缺或矛盾归「未知」。两套计数均取完整快照。选「健康不限」保留其余条件，空态「清除筛选」重置三项、聚焦搜索并保留排序。
- **采样缺口**　时间戳限 0 至 8,640,000,000,000,000 的安全整数，含两端。按毫秒去重升序，偶数个间隔取中间两值的平均数。严格超过中位间隔 2.5 倍才计一处，最长连续段按点计。期望点数为 `max(实际点数, round(首末跨度 / 中位间隔) + 1)`，覆盖率为实际点数除以期望点数。空、单点的最长段为 0、1，间隔、期望点数和覆盖率不可估算。缩减也可形成缺口。
- **传输 ETA**　首次取正速度，之后每个任务用 75% 旧平滑值和 25% 新原始值。零速、异常或结束即移除，重试按新 ID 计速。总速通常合计活动任务的平滑值，原始速度之和与快照总速不符，或平滑速度之和溢出时，回退到有效的快照总速。整队累加等待和传输中任务的剩余字节，含隐藏冲突，逐项最低 0，用 `BigInt` 求和后除以队列速度，最后向上取整到秒。任一待传项大小未知、总速不可用或快照读取失败时整队显示「—」，没有待传项时隐藏。单项已传完可为 0 秒，提交和人工等待耗时不在估算内。

### 第十七轮筛选口径

- **快速连接**　范围默认「全部连接」，另有「收藏」「已打开」「最近使用过」。同一已保存连接可计入多个范围，多标签只算一次，断开和未保存的 ID 不计入已打开。`Number.isFinite(lastUsedAt)` 接受 0、负数和未来时间，不转换字符串。改条件或排序选首项，切范围、分组和排序聚焦搜索框。零匹配禁用排序，回车无操作。范围和分组可分别清除，保留另一项、关键词及排序。重开重置。
- **侧栏**　全部、收藏、经跳板、MCP 已授权均按全库计数。非空 `jumpProfileId` 即使失效也计入，仅看 `mcp` 保存开关统计授权。关键词去首尾空白，在名称、空格和 `address(p)` 拼成的文本中忽略大小写连续匹配。分组和标签精确匹配，按全库默认排名首次出现顺序列出。续组共享计数和折叠状态。零匹配仍能一次清除四项并展开各组。空库禁用清单。
- **个人片段**　说明按 `trim()` 分有无，统计包括同名行。仅示例匹配时禁用个人排序。切回「全部」保留关键词，零匹配时「清除筛选」重置两项并聚焦。新建或编辑成功、导入至少一条后重置筛选，取消或删除保留筛选。排序和收藏优先均保留到本次关闭。非空库即使零匹配仍按完整库序导出。
- **设置**　「只看已修改」默认关闭。比较实际配色、字体、光标样式、闪烁布尔值和经 `Number` 转换的字号、回溯。无效值计入已修改，隐藏后仍显示错误，暂停导入并阻止写入无效草稿。数字输入延迟 400 毫秒，写入串行，失败保留原基准。总修改数独立于关键词。关闭开关保留词，清除筛选同时清空词、关闭开关并聚焦。退出预览或重置确认保留筛选，重开恢复默认。

### 第十六轮筛选口径

- **磁盘**　按 `df` 返回的 `usePercent` 整数分高 90–100、中 70–89、低 0–69。缺失、字符串、小数、非有限数和越界值归未知，全部包含未知。只有高档高亮，未知不画容量条，CSV 仍用原值加 `%`。不从容量反推，不联动根磁盘告警。完整快照逐挂载点统计，搜索只查挂载点或来源，叠加分级再排序。零匹配禁用排序与 CSV，可一起清除分级和搜索。
- **接口**　全部、有 IPv4、有 IPv6、双栈、无地址按两组地址数组判断。双栈同时计入有 IPv4、有 IPv6、双栈三个选项，无地址要求两组都空。下拉框按接口计，顶部两族按地址条目计。仅 UP 依据管理标志，独立于 `operState`。搜索查接口名、MAC 和两族全部带前缀地址，三个条件在同一接口取交集。CSV 按匹配接口顺序先 IPv4 后 IPv6 展开全部地址，无地址保留一行。零匹配禁用 CSV，有快照仍能排序，可逐项或全部清除。
- **两项快照**　搜索都去首尾空白、忽略大小写、按单字段连续字面匹配。条件变化回顶部，清除按钮聚焦搜索框并保留排序。刷新中及失败后仍可使用上次成功快照。隐藏保留，按会话隔离，断开销毁。
- **SFTP**　文件名搜索与路径提交分开。名称按连续字面匹配，忽略大小写和首尾空白，与全部、目录、普通文件、其他取交集。未知类型按 `other` 处理。计数、总字节、最大文件、已选占比均基于完整已加载目录，截断只计返回项。四列清单跟随排序后的全部匹配行，含未勾选项。空目录或零匹配禁用排序和清单，读取中禁用清单，失败后可导出旧目录的匹配项。清除条件保留路径草稿、勾选和排序并聚焦名称框。
- **勾选与传输**　全选和取消全选覆盖已加载的全部普通文件。表头批量下载按钮显示总已选数及非零的隐藏数，零匹配也按完整目录原序下载全部已选普通文件。单行只下载该行。下载选择取消保留勾选，下载成功入队后清空。刷新与切目录沿用筛选和排序，手动读取成功清空勾选，上传后后台刷新只保留同名普通文件，面板重新挂载恢复默认。队列九列 CSV 独立。
- **审计**　来源缺省或 `all` 即全部。只有 `source === 'mcp'` 归 MCP，其余含未知值按桌面端显示、统计和筛选，明细保留原始字段。来源与操作类别独立，动作菜单按类别生成。六项条件取交集后稳定排序，每页 80 条，JSON 和 CSV 覆盖全部匹配页。切换来源更新筛选时刻并回首页顶部，清除筛选重置六项并保留排序。刷新沿用条件和排序，读取失败清掉快照。零匹配禁用排序和明细下载，已加载快照非空时仍可导出全量汇总。清空日志仍涉及隐藏事件。

### 第十五轮排序与筛选口径

- **OpenSSH 预览**　完整预览先按状态与警告取交集，再按原序、最终别名、主机地址或状态排序，最后分页。名称和主机用 `Intl.Collator('zh-CN',{numeric:true,sensitivity:'accent'})`，空值和异常值双向稳定置尾。排序只改匹配副本，单选仍传原始下标，隐藏行仍参与全选和确认。七列 CSV 覆盖全部匹配页并跟随当前排序，文件提示不进筛选或导出。
- **监听端口**　协议分 `tcp`、`udp` 和意外值「其他」，范围由 `addressScope` 分为不限、全部地址、仅本机和其他。协议、范围和连续字面关键词取同一套接字交集，关键词只查端口、地址和可见进程名。完整快照逐套接字计数，重复端点不合并，其他协议不污染 TCP/UDP 暴露面。筛选后的数组供端口排序和 CSV，共六列。刷新失败保留旧快照和条件，清除单项不影响另外两项。
- **进程状态**　只读 `STAT` 首字符，R、S、D、Z、T/t 分别归运行、睡眠、不可中断、僵尸、停止，其余归其他。计数先按完整快照逐行累加，状态与名称、用户或 PID 的连续字面关键词取交集。排名、四键排序和九列 CSV 只用匹配集，状态切换回顶，零匹配可清除条件，刷新失败仍保留旧快照。
- **WSL/Docker 排序**　默认沿用筛选返回的运行中优先、名称自然序和完整 ID 顺序。名称、完整镜像或 Docker state 选键后升序，再点同键反转。状态升序为 running、restarting、paused、created、exited、removing、dead，未知非空状态在已知状态后自然排序，空值置尾。同值稳定保留输入顺序，排序不改变计数、日志对象、完整 ID 或本机查询。
- **隔离**　四项都只在前端内存中处理，不因筛选或排序发起额外查询，不写设置、备份或审计，不新增 MCP 权限。

### 第十四轮排序与筛选口径

- **两项排序**　仅排列筛选后的匹配项。首次选键或换键升序，同键反转。名称与组名按原文用 `Intl.Collator('zh-CN',{numeric:true})` 比较，数字段按数值排。两方向的并列均保留输入顺序，换键时重新取原匹配序。无匹配项禁用排序，关闭重开恢复初始状态。
- **快速连接**　默认沿用 `ranked`，收藏在前，收藏和未收藏各自按最近使用时间降序，同时间按名称升序。显式按名称或分组排序时收藏只影响并列次序。只有分组排序将空、缺失、纯空白组双向置尾，自定义「未分组」照常比较。精确分组、多词搜索、清除分组都保留排序。「默认」只恢复顺序。换序后选中首项并聚焦搜索框。全量五项汇总、分组选项、侧栏和清单不跟随换序。
- **个人片段**　初次按 `updatedAt` 降序，保存移到库首，成功导入项倒序前置。搜索后按名称或命令长度排，长度按 Unicode 码点计，含首尾空格，组合序列逐码点计。开启收藏优先时，最后按 ID 判断收藏状态，稳定分组让收藏在前。关闭收藏优先恢复当前排序，「原序」保留搜索和收藏优先。仅命中内置示例时也禁用个人排序。内置示例单独保序。六项汇总、有效收藏数、导入查重、JSON 和三列目录 CSV 都用完整个人库，导出按库序。
- **服务日志分级**　后端仅提供时间戳和消息。`journalLines` 加 ISO UTC 前缀和空格，`journalLevel` 去掉前缀和前导空白后识别开头的 `ERROR`、`WARN` / `WARNING`、`INFO`、`DEBUG`，忽略大小写。支持方括号内留白。裸标记后只接受行尾、空白、冒号、分号、竖线、连字符、短或长破折号。其他行归未知，包含正文中间的标记、相似前缀、数字和 `TRACE`。不推断远端优先级。若改时间格式或分隔符，同步检查识别与 CSV 分列。
- **服务日志范围**　级别初始全选，选中集合与整行关键词取交集。关键词可匹配 UTC 时间或正文，去首尾空白、忽略大小写、连续字面匹配。计数和重复统计取完整成功快照。复制、TXT、CSV 都用交集，保留重复和原序，不加级别列。全不选或无匹配时禁用复制与导出。刷新及切换行数保留条件，刷新失败仍取旧快照。切换视图或标签保留，返回服务列表再开重置。窄窗检查保留控件命中、最小 24 像素和列表至少 90 像素的要求。
- **设置项**　按预览标题原序，在标题、说明或单个关键词（含字段和选项）中连续查找，忽略大小写及首尾空白，保留内部空格。每项完整显示，不拼字段、不拆词，不搜索草稿或生效值。空白全显，清除后聚焦。隐藏不取消排队保存，错误仍可见，无效草稿仍阻止导入。零匹配不改变示例与底部操作。导出取生效六项，预览看全部差异，确认导入和重置作用于整份。预览或重置返回保留查询，关闭重开清空。
- **隔离**　四项排序或筛选只在前端内存中生效，不因切换条件发起连接、读取日志、填入命令或写设置。无新增 IPC、持久化、审计或 MCP 权限。

### 第十三轮排序、筛选与搜索口径

- **连通性范围**　按 `index.values()` 取全部已保存连接的 `done` 结果，排队和复测中的旧结果不参与列表、汇总或 CSV。无回复归未知，有回复但建连失败归不可达。占比分母是全部已完成数。状态筛选与连接名、目标端点、入口名或错误摘要搜索取交集。九列 CSV 保留目标地址和端口，跳板延迟对应最外层入口。排序不改侧栏、检测队列、汇总或导出字段。
- **连通性排序**　原序为连接索引顺序。首次或换键升序，同键反转，主键并列和末尾组均稳定保序。延迟只接受非负安全整数毫秒，0 和不可达耗时有效，无回复、缺失和非法值双向置尾。名称按 `zh-CN` 自然顺序比较数字段，未知状态也可按名称排，空白或缺失名称置尾。状态升序为可达、不可达、未知，降序只交换前两组。改筛选或排序回顶部并清除下载失败提示。清除筛选和新回复保留排序，原序保留筛选。零匹配禁用排序和下载，重开重置。
- **WSL 目标**　发行版只搜名称，保留列举顺序。筛选不改 `current`，即使零匹配，右栏容器、日志和独立终端仍指向标题中的发行版。刷新发行版按完整列表保留仍存在的手动选择，否则取默认或首项。左侧关键词保留，切换或刷新发行版重建右栏，容器条件、列表和日志重置。刷新容器、日志返回保留容器条件。
- **WSL 容器**　按完整快照的 `state` 精确计数。`running` 运行中，`exited` 已停止（行内「已退出」），其余含暂停、重启和未知均为其他。健康和 `status` 说明不参与分组。状态与单字段连续子串搜索取交集，仍可搜完整 ID 片段、端口和状态说明。两处搜索忽略大小写和首尾空白，标题显示匹配数 / 总数。全部只清状态，各清除按钮只清相应关键词。区分无数据和无匹配。
- **全词边界**　`findMatches(term, query, sensitive=false, wholeWord=false)` 保留原三参数调用。Aa 控制 Unicode 大小写匹配，全词独立检查整段字面命中两侧，任一侧为 `[A-Za-z0-9_]` 即排除，中文不分词。软折行拼回逻辑行，跳过双宽占位格，硬换行断开。拒绝候选时从起点前进一个 Unicode 码点继续，接受后不重叠。行数仍按起点所在物理行去重。
- **搜索状态**　改词回首项，切换任一开关保留序号，超出范围取末项，扩大范围不恢复旧序号。零匹配后再命中从首项开始。切换或跳转后聚焦搜索框，起点在视口外才滚动。组字期间暂存草稿、禁用两个开关，提交后更新。活动缓冲区切换时刷新，写入约 150 毫秒合并刷新。关闭或换活动会话丢弃关键词和两个开关，不重建终端。
- **广播筛选**　仅草稿按空白分词，每词须在同一标签的名称或显示登录地址中连续命中，忽略大小写。可选按全部在线会话计，可见按匹配行 / 全部标签计，包含禁用行及滚动区外的匹配项。已选取全部勾选的在线会话，隐藏已选只数其中被筛选隐藏的目标。全选、反选、清空只改匹配的在线会话，按会话 ID 操作。无可操作项时三键禁用，已全选禁用全选，无可见勾选禁用清空。
- **广播确认**　换词和清除筛选均保留勾选。**即使零匹配，隐藏的已选在线目标也会进入核对和发送名单。** 按完整标签顺序核对，取消核对保留草稿与筛选。确认前断开即剔除，核对中断开退回编辑，重连不继承。确认后沿用原名单、发送锁、逐项结果、入队成功率与整批报告。
- **隔离**　上述排序、搜索、筛选与勾选只在前端内存中处理，不触发检测、读取容器或发送终端输入，不新增 IPC、审计、持久化或 MCP 权限。

### 第十二轮本机 WSL 与三项排序口径

- **入口与平台**　`App.tsx` 的底栏 WSL 按钮打开独立对话框，小窗显示方盒图标，无需 SSH。保留 `./WslDocker.jsx` 显式导入，避免大小写不敏感的文件系统把组件解析成 `wslDocker.ts`。仅 Windows 桌面执行本机命令，其他桌面系统提示不支持，浏览器仅模拟。右栏远端容器面板和 MCP 四工具保持独立。
- **发行版与容器**　`list_wsl_distros` 从系统目录调用 `wsl.exe --list --verbose`，支持 UTF-16LE、UTF-8、英中表头、WSL 1/2。按仍存在的手动选择、星号默认、首项的顺序选择。仅明确识别为运行中才自动查询 Docker。停止或未知时手动读取或进入终端可能启动发行版，状态以最近一次列举为准。换发行版清空搜索、列表与日志，忽略旧回复。容器运行中优先，再按英语自然名称、完整 ID 升序。搜索在单个字段中连续匹配名称、镜像、端口、完整 ID、状态原文或中文名、说明。日志返回保留搜索，读取刷新失败不保留旧结果。
- **命令与限额**　`list_wsl_containers` 和 `read_wsl_logs` 通过 `-d` 和 `--exec` 直接启动 Docker，固定 `unix:///var/run/docker.sock`。列表为 `ps --all --no-trunc` 六个制表符分隔字段，空端口有效。日志只取 `logs --tail 100` 加 64 位小写十六进制 ID。无自由命令、主机或行数。发行版名最多 128 个字符，首字符限 ASCII 字母、数字或支持的汉字，另允许内部单空格及点、连字符、下划线。最多 256 个发行版、2,048 个容器，歧义、重复或非法行整批拒绝。读取约 15 秒超时，两路合计限 512 KiB，非零退出不回显诊断。
- **本机日志与终端**　成功日志分 stdout 和 stderr 纯文本显示，不推断合并顺序。坏 UTF-8 有损转换，统一换行、清除颜色序列、替换控制符，保留制表符。`open_wsl_terminal` 用 `CREATE_NEW_CONSOLE` 发起 `wsl.exe -d <发行版>`，不附命令，回执不能保证交互 shell 就绪。面板不向 SSH PTY 写入、不持久化、不记审计，不提供容器管理操作。日志仍可能含敏感内容。
- **进程和磁盘共用边界**　首次成功前不显示排序、CSV 禁用。空列表或零匹配禁用四键和 CSV，保留当前选择。搜索后重排副本，切换排序回到顶部。箭头与辅助名称指示方向，悬停提示下次操作。刷新中或失败后能继续使用旧快照。隐藏保留、按会话隔离、断开销毁。异常数值置尾是排序函数的防御性处理，桌面快照仍严格校验。三项排序都不新增查询、审计、设置或 MCP 权限。
- **进程**　初始 CPU 降序，切到 CPU、内存从降序开始，PID、进程名从升序开始，同键反转。CPU 为生命周期平均值，可超过 100%。只有合法内存百分比相同时才同向比较原始 RSS KiB。名称取完整 `comm`，英语自然顺序忽略大小写、区分重音。无效比较数值双向置尾，并列固定 PID 数字升序，完全相等保序。九列 CSV 与表格同序。CPU 和内存两组前三只随匹配集变化。
- **磁盘**　使用率默认和切回时按 `df` 整数百分比降序，其余三键先升序。总容量、可用空间比较原始 KiB，0 可用有效。挂载点按 UTF-16 码元区分大小写。同键只反转主键，并列按挂载点升序，完全相等保序。总容量非正或非安全整数时四键均置尾。使用率须为 0–100 的整数，可用空间须为 0 至总容量的安全整数，对应键非法值双向置尾，尾组仍按挂载点升序。六列 CSV 跟随匹配行，完整快照按挂载点累计总量并统计 ≥90% 的行。
- **审计**　默认取读取原序。先取筛选交集（第十六轮起含来源共六项），再稳定排序，最后每页 80 条。首次或换键升序，同键反转。时间按 Unix 毫秒，整数范围 0 至 8,640,000,000,000,000，界面遇到无效值显示「无效时间」，时间双向置尾。类别按 15 项菜单顺序，未知归其他，降序时其他在前。结果升序为成功（含恢复）、失败（含超限）、取消，降序反转。同组保留原序，重复项逐条保留。排序不更新筛选时刻。改筛选、刷新成功或换序回首页顶部，清除筛选与刷新保留排序，关闭重开重置。读取中或零匹配禁用排序和明细下载。15 字段明细 JSON、CSV 取全部匹配页，四列汇总 CSV 和成功率仍用完整快照。

### 第十一轮排序与主题口径

- **共用操作**　先筛选，显式排序只重排匹配副本。首次和换键升序，再点同键反转主键，完全并列保序。切换排序回到顶部，箭头与无障碍名称标当前方向。恢复按钮只清排序，筛选变化和刷新保留排序。零匹配或空列表禁用排序与下载。列表和下载共用全部匹配行，排序不改变全量统计、写入保护、IPC、审计、存储或 MCP 权限。
- **监听端口**　「默认」取 `portList` 顺序，TCP、UDP 分组，组内按端口数字、地址原文、可见进程 PID 和名称升序。端口键跨协议比较数值，协议升序为 TCP → UDP。范围复用 `addressScope`，升序为全部地址 → 仅本机 → 其他，降序只交换前两组，指定非回环及无法识别地址始终最后。并列固定按协议、端口、原地址升序，重复端点保留默认进程次序。完整计数逐套接字，六列 CSV 跟随列表，PID 和用途不参与搜索。
- **systemd 服务**　「默认」为最近成功快照原序。完整单元名按英语自然顺序比较数字段，忽略大小写、区分重音，自然序相同再按原文升序。状态升序为失败 → 已停止 → 运行中 → 其他，降序反转四组。组内单元名始终自然升序，`load` 不影响顺序。参与反转的其他项为 `active` 且 `sub` 非 `running` 的服务及 `activating`、`deactivating`、`reloading`。未知或空活动状态仍归其他，按状态排序时始终在四组之后。失败占比分母取完整快照，五列 CSV 保留状态原值。
- **快照与日志**　端口和服务各按在线会话 ID 保留条件，隐藏保留，断开销毁。无成功快照时不显示排序，刷新中或失败可继续排序和下载旧结果。服务刷新中禁用日志入口，查看仍传原单元名，返回保留搜索、筛选与排序，不重排日志。
- **转发规则**　「默认」取当前连接合并顺序，同 ID 活动快照在原位替换，新活动行追加。名称按原始 UTF-16 码元区分大小写，保留空白，数字按文本。类型升序为本地 → 远程 → 动态，状态为运行中 → 启动中 → 已停止 → 出错。未知值在对应排序中始终置尾，并列固定按名称、规则 ID 升序。快照可用时缺项归已停止，警告或停止原因不改分组。读取状态失败时指定状态零匹配，全部状态下按状态排序均视为未知。轮询不重置滚动。JSON 不含运行状态和排序选项，启停、冲突校验不按显示位置取对象。
- **主机指纹**　「原序」取完整索引 `index.values()` 的匹配顺序。连接名和整段登录地址按 `zh-CN` 数字段自然排序，含用户名或「待填用户名」、IPv6 方括号和端口。固定状态只看本连接，升序为已固定 → 未固定 → 格式异常，降序反转。防御性未知值双向置尾，面板仍只有三类。地址或状态并列按连接名升序，同名保序，不按 ID 排。读取中或失败禁用排序和下载，完整索引决定计数、跳板链和异常写入锁。五字段 JSON 和 CSV 不含用户名或异常原文。指纹和转发面板关闭重开均重置筛选与排序。
- **工作区**　顶栏三个面板开关的可见文字为连接、文件、监控，提示与无障碍名称为服务器面板、文件面板、状态面板。宽度 ≥1300 像素显示文字，≤980 像素隐藏底栏主题入口，≤749 像素进入紧凑模式，≤539 像素侧栏浮在终端上。连接清单、目录汇总、历史汇总与导出初始收起，目录排序和清单按钮仍可用。
- **主题兼容**　深海蓝 `dark`、曜石黑 `ink` 对应基础值 `dark`，晴空白 `light`、竹青绿 `jade` 对应 `light`。桌面 `localStorage` 键 `harbor-ssh.palette`、演示键 `harbor-ssh.demo.palette` 各只记一个标识。桌面加载时标识须有效且与文件深浅色一致，否则按基础值回退深海蓝或晴空白。演示加载时可沿用任一有效配色，其余应用偏好刷新重置。读取本地配色异常也回退，写入异常提示只在当前窗口生效。
- **生效与导入**　`settings.json`、设置 IPC 与 v1 设置 JSON 仍用六项，`theme` 只允许 `dark` 或 `light`。导入缺省或同模式沿用当前配色，切换模式使用该模式基础配色，恢复默认回到深海蓝。应用设置保存成功后才切换并尝试记忆配色。更新根元素 `data-theme`、浏览器主题色和全部窗格的 xterm 选项，包括前景、背景、光标、选区及 ANSI 色。新标签取同一配色，不将主题加入创建终端的 effect 依赖。

### 第十轮功能口径

- **共用规则**　容器、接口和队列先筛选再排序，主动排序只重排匹配行的副本。首次选择和换键均升序，再点同一键反转，恢复按钮保留筛选。列表和 CSV 共用同一数组，完整汇总不受影响。容器和接口按在线会话 ID 保留搜索、筛选和排序，隐藏不清除，断开销毁。刷新中或失败仍能使用上次成功的结果。切换条件回到列表顶部。
- **容器**　默认由 `containerList` 将运行中排在前面，其余合为一组，组内按小写名称字典序、短 ID 升序。显式名称和完整镜像使用英语 `Intl.Collator`，按数字段自然排序，忽略大小写、区分重音。状态按 `running → restarting → paused → created → exited → removing → dead`，降序反转，未知值始终最后。按 `state` 排序，`group` 负责筛选计数，`status` 为状态说明，不参与排序。主键并列固定按名称自然升序再按短 ID 文本升序。空快照或零匹配禁用排序与七列 CSV。
- **接口**　默认快照原序。第十六轮起，地址族与仅 UP、关键词取交集。仅 UP 按管理标志 `up` 判断，链路为 DOWN、UNKNOWN 或无地址也可能通过。徽标、UP 计数和 CSV 状态列同口径。零匹配时可单独清除条件。「清除全部筛选」关闭仅 UP、恢复全部地址族并清空搜索，聚焦输入框，保留排序。无匹配时禁用 CSV，排序仍可切换。
- **接口排序和导出**　名称按原文 UTF-16 码元区分大小写。链路按 `operState` 的 `UP → DOWN → NOTPRESENT → LOWERLAYERDOWN → TESTING → DORMANT` 排序，降序反转，UNKNOWN 和未识别值始终最后。地址数为 IPv4 加 IPv6 条目数，无地址计 0。链路或地址数并列时始终按名称升序。匹配数按接口计，七列 CSV 对每个匹配接口依次展开全部 IPv4、IPv6，组内保序，无地址保留一行。
- **片段**　仅个人片段可收藏，按 ID 区分，同名独立，编辑保留，新建或导入不继承旧星标。「收藏共」按全库有效 ID 计。每次打开「收藏优先」默认关闭，开启后只把命中的个人片段按收藏、未收藏稳定分组。内置示例、导入查重、全库六项汇总和导出顺序不变。三列 CSV 与 JSON 均无 ID、更新时间和收藏标记，只有 JSON 含命令原文。
- **收藏存储**　浏览器或 WebView 的 `localStorage` 键 `harbor-ssh.snippet-favorites.v1` 仅存 ID 字符串数组。非数组或坏 JSON 按空集合，重复、空白及非字符串项忽略。成功加载、增删改及导入成功项更新全库后清理失效 ID。读取中和读取失败不清理，不显示计数和开关。存储读写异常时提示仅本次打开有效，读取异常不覆盖旧值。演示刷新后下一次成功加载空库会清理旧收藏。
- **传输排序**　默认按当前队列快照原序。文件名只比源名，UTF-16 码元区分大小写。总大小只排有限正数，零字节、无效和未知同属末尾组，汇总和 CSV 仍保留已知的 0。进度直接看 `progress.percent`，保留 0%、99%、100%，缺失、非有限或超出 0–100 的值均排最后。状态升序为传输中、等待、已完成、失败、已取消，冲突归等待。降序不改变末尾组位置，并列始终按源名、任务 ID 升序。
- **队列操作与隔离**　空队列或零匹配禁用排序和九列 CSV。清除筛选保留排序，轮询更新后沿用当前排序，收起重开重置两者。执行、首项冲突、取消与重试、两种清除、底栏和总进度仍依据原队列。四项新增操作不增加 IPC、审计或 MCP 权限，除星标 ID 外不新增持久化。

### 第九轮功能口径

- **快捷键帮助**　顶栏键盘按钮无需终端。窗口捕获阶段要求 `key === '/'`，Ctrl、Meta 恰选一个，无 Alt、Shift。跳过已阻止、长按重复、组字和键码 229。事件目标或当前焦点任一属于输入框、下拉框、可编辑区、文本框角色或终端输入区时不拦截。已有对话框（含独立的连通性汇总）、核对指纹、导入导出配置期间不打开。帮助打开后聚焦筛选框，阻断终端普通输入和 Ctrl/Cmd+K、Ctrl/Cmd+F。Esc 或关闭按钮通过原生对话框还原焦点。
- **清单与查找**　按工作区、快速连接、终端与搜索、分屏分隔条、对话框列 5 组 18 项，按动作和场景计数。忽略大小写，空白分词后在分组、操作、条件和按键中取交集，保序。Mac 的 `Mod` 显示 Cmd，其他平台显示 Ctrl，两种及 ⌘ 都可查。终端复制仍要求有选区和 Ctrl+Shift+物理 C 键。无匹配给提示，重开清空查询。修改实际处理器时同步核对清单和源码断言。
- **SFTP 排序**　`Files` 初始原序，名称、大小、修改时间首次和换列升序，重复点击反转，原序按钮恢复。切目录、刷新沿用排序，重新挂载重置。主动排序始终目录优先，名称按 UTF-16 码元区分大小写，大小仅比较普通文件非负整数字节，时间按有效 Unix 秒（含 0 和日期范围内的负数）。数值同值按名称升序，仍同名保留原序。缺失或无效值始终在各组末尾按名称升序。
- **已选与清单**　只精确匹配当前普通文件名。勾选字节除以已加载普通文件总字节，用 `BigInt` 四舍五入到整数百分比。零分母为 0%，零字节照计个数，未选只提示「尚未勾选文件」。截断时只计已加载项，含筛选隐藏项。桌面缺长度已填 0，前端直接收到非法长度则表格显示「—」，汇总和清单按 0 处理。四列清单自第九轮起跟随表格排序，自第十六轮起只导出匹配项。并列最大取原序首项，批量下载沿用原序，队列九列 CSV 不变。手动刷新或切目录成功清空勾选，上传后的后台刷新保留仍匹配的项。
- **分屏预设**　仅分屏显示 `3:7`、`1:2`、`1:1`、`2:1`、`7:3`，始终按左 / 右或上 / 下。与拖动共用 `splitGeometry`，扣除 10 像素分隔条。非紧凑且终端宽 ≥610 像素时并排，每格宽 ≥300 像素，否则堆叠，每格高 ≥124 像素。未测量或仅够最小尺寸时平分。标题和 `aria-valuetext` 先将第一格实际百分比四舍五入到一位小数，第二格取补数。按未舍入值找最近档，容差含 ±0.5 个百分点，等距取小档，不吸附，不选中受限档。
- **比例和焦点**　提示列明方向、实际可达百分比和受限原因。点击预设后在内存中记住当前能达到的比例，焦点移到分隔条，活动窗格不变。对应方向键每次调 5 个百分点，Home、End 到允许的两端。单纯缩放不覆盖偏好，切换活动窗格不交换比例。复用会话 key 和原 PTY 行列同步。布局依赖 27 像素标题和 32 像素内容顶部间距，堆叠时终端区宽度不足 500 像素会把读数移到上格。
- **快照新鲜度**　系统服务、进程、容器、端口、磁盘、网络和服务日志按本机成功接收时刻计时。保留本地时分秒、悬停日期时间与 ISO 时间。同日不足 1 秒显示「刚刚」，之后按整秒、整分钟、整小时向下取整。跨本机午夜显示快照日期，回拨时年龄最低为零，日期非法显示「最后刷新时间未知」。按实际毫秒差分级，小于 60,000 为新鲜，60,000–300,000 含两端为一般，大于 300,000 才提示手动刷新。
- **计时与请求**　时间栏可见且未刷新时约每 30 秒重算，后台或休眠可能延后。隐藏时卸载时间栏、清理计时器，重显或刷新结束立即重算。首次失败无成功时间，后续失败保留旧数据和时间。刷新中时间栏只显示「正在刷新…」，相对时间与陈旧提示放在 `role="status"` 外。六个列表首次可见查询一次，随后手动刷新。日志另在打开和切换行数时查询，操作回执优先。计时不触发 IPC、轮询或告警，不影响主机指标采样。

### 第八轮功能口径

连接编辑和分组标签的当前规则见[第二十五轮功能口径](#第二十五轮功能口径)。下文保留当时的行为。

- **侧栏汇总**　`ServerList` 在读取成功后按完整 `servers` 逐条统计，不受排序、搜索、筛选、折叠影响。同名、同地址、同指纹都不合并。收藏看 `favorite`。组名区分大小写，缺失和空组合并，有记录才计组，自定义「未分组」另计。至少有一个非空白标签计一条。固定指纹用 `pinned`。MCP 只数 `mcp` 开关，顶栏另查全路径用户名、私钥认证和指纹。
- **跳板与清单**　经跳板含所有非空 `jumpProfileId`，只有直接 ID 找不到才逐条计失效。`checkEntry` 无法确定入口时该行显示路径异常，不放宽连接检查。空库禁用下载，筛选零匹配仍导出全库。`harbor-connections-YYYY-MM-DD.csv` 按 `servers` 原序写 `名称,分组,标签,主机,端口,用户名,认证方式,跳板连接名,MCP 授权,收藏`。标签以英文逗号合为一格，认证写私钥或密码，开关写是或否。空分组、缺用户名、直连或失效的直接跳板名留空。不含内部 ID、私钥路径、指纹、凭据或使用时间。独立于 v1 配置备份。
- **连接编辑**　`Editor` 渲染和提交时共用 `validateProfile`。名称、主机、端口、用户名、分组、标签每项最多一条提示，通过 `aria-invalid` 和 `aria-describedby` 关联，底部列出待修字段。有问题或正在保存时禁用保存，校验失败不调用 `save_server`。名称、主机和用户名去首尾空白后非空，主机另禁内部空白、`/`、`@`，端口限 1–65535 的整数。私钥路径仍有原生必填检查。桌面后端还会拒绝用户名内部空白、无效主机、非绝对私钥路径等。登录身份或跳板变更的撤权、主机或端口变更的指纹清除仍按原规则执行。
- **分组与标签**　先查原文控制字符、孤立代理码元和 Unicode 行段分隔符，注意上文跨字段例外。按中英文逗号切分，最多 16 项，含重复、空项和末尾空项，超限优先提示。去首尾空白后分组最多 64、每个标签最多 32 个 UTF-8 字节。去空项后区分大小写精确去重，保留首次出现顺序。校验成功返回独立副本。
- **历史汇总**　在线和离线共用 `MetricPanel`。区间统计的三项使用率保留全时段统计，`summarizeHistory` 只用 `metricReport.rows`。`pointCount` 按有效时间的合并行计，`reduced` 表示有曲线返回点数少于原采样数。各项分别跳过无效时间、缺项、非有限数和超出 0–100 的使用率，保留 0 和 100。均值不按间隔加权。比较原值确定最早的并列峰值，界面用本地时间。最小、最大、平均值计算后用 `Number(value.toFixed(2))`。逐点 CSV 保持原精度。
- **汇总 JSON**　至少一项有有效点才能导出。`harbor-metric-history-summary-<hours>h-YYYY-MM-DD.json` 只有 `format` 为 `harbor-metric-history-summary`、数字版本 `version: 1`、`exportedAt`、`hours`（1、24、168）、`sampleCount`（`trend.count` 原始采样数）、`metrics`。后者只含 `cpu`、`memory`、`disk` 的 `min`、`max`、`avg`、`peakAt`。缺项显示「—」，四个值均写 `null`。两种时间用 UTC 毫秒 ISO 字符串。无连接标识、主机、逐点数据、缩减标志、有效点数或阈值。下载不触发查询或采样。
- **终端文本**　`terminalExportStats(snapshot.text)` 与复制和保存共用打开时保留的文本。按软折行拼接、清洗、截断后的逻辑行计，从 1 开始，预览约 2,000 个 UTF-16 单元的限制不影响统计。总码点数含 LF，行长排除 LF，末尾 LF 不再加行。双宽字和代理对各计 1，组合附加符、零宽连接符分别计。行长为零才算空行，最长并列取第一行，平均行长只除以非空行数，空分母取 0，显示最多两位小数。实际制表符每行只计一次，xterm 展开及控制字符过滤后通常为 0。入口先拦截纯空白快照，直接给组件传空字符串则统计全零，隐藏行号并禁用复制和保存。统计不进正文、IPC 或审计。
- **下载与隔离**　连接 CSV 和历史汇总 JSON 按点击时本机日期命名，通过 Blob 和临时链接下载，移除链接后约 1 秒释放对象 URL。CSV 为 UTF-8 BOM、CRLF，转义逗号、双引号和换行，防护前导空白、控制或格式字符后的全半角公式前缀及开头的制表符、回车和换行。演示模式也会发起这两种明文下载，终端复制与保存仍只模拟。四项均未新增 IPC、审计、自动存储或 MCP 权限。

### 第七轮功能口径

- **审计汇总**　`auditSummary(snapshot.events, auditCategories)` 与筛选、翻页和宽窄视图无关，重复事件逐条计数。沿用 `auditResult`，仅 `sftp` 的 `cancelUpload`、`cancelDownload` 归取消，仍计入总数、来源与类别。其余按 `success` 分类，指标恢复算成功、超限算失败。成功率及各组占比均除以已加载总数，独立四舍五入到整数，空分母为 0%。来源按 `source` 区分桌面端与 MCP，类别按标签表顺序，未知值归「其他」。
- **审计导出**　界面只列非零类别。`harbor-audit-summary-YYYY-MM-DD.csv` 按总计、结果、来源、类别写 `维度,名称,数量,占比`，保留成功、失败、两个来源和 15 个已知类别的零值。「取消」与「其他」按需追加。仅输出固定标签和统计，不写任何逐条字段。读取中、失败或零记录禁用。零匹配且快照非空时仍可导出汇总。原 JSON 和 CSV 只取跨页匹配明细，零匹配禁用。
- **终端搜索**　`searchSummary` 依赖 `findMatches` 的有序单元格起点。行号为 `Math.floor(start / cols) + 1`，从活动缓冲区保留的第一行算起。相邻同一行起点去重，软折行单独编号，跨折行只计起点。总匹配数仍按项计。「首」「末」传下标 0 和 `count - 1` 给 `jump`，视口外才滚动，焦点回搜索框。上下与 Enter、Shift+Enter 仍回绕。空查询和无匹配都禁用四键。改词回到首项。自第十三轮起，切换 Aa 或全词保留序号，越界时移到末项。新输出合并刷新并限制显示序号，滚动只更新可见高亮。搜索条内容宽度 ≤600 像素时统计换到第二行，实际布局待验。统计只含数字，不保存文本。
- **阈值草稿**　`LimitDialog` 从 `metric_thresholds` 读取全局值，汇总和下载始终取当前草稿。最低和最高只看启用项，按 CPU、内存、磁盘列全并列项，同值合并。启用项非法时保留计数并隐藏极值，关闭非法项恢复 90%。三项均须为布尔开关和 1–100 的整数百分比，含禁用项。全关可导出。无草稿、校验失败、保存或重置中禁止下载。保存失败后保留草稿。保存成功后所有连接按新阈值判断下一次成功采样。
- **阈值 JSON**　`harbor-metric-thresholds-YYYY-MM-DD.json` 仅含 `format` 为 `harbor-metric-thresholds`、数字版本 `version: 1`、UTC 毫秒时间 `exportedAt` 及 `thresholds`。只选 `cpu`、`memory`、`disk` 的 `enabled`、`percent`。导出不关窗、不保存、不重置、不触发采样。无导入入口，独立于应用偏好、连接备份和历史 CSV。
- **SFTP 目录**　`fileListSummary` 使用最近成功的完整 `Listing.files`，第十六轮起 `fileListCsv` 只取其中筛选、排序后的匹配条目。路径草稿和勾选不影响清单。桌面端最多返回 1,000 项，遇到下一条可用记录才标记 `truncated`。按 `file`、`dir`、`other` 计数，仅普通文件计大小和最大文件，并列取首项，零字节也有效。勾选按当前普通文件名精确匹配。两项合计用 `BigInt` 累加收到的字节，悬停看整数。未加载、空列表、零匹配和读取中禁止导出，失败后旧列表有匹配仍可导出。
- **目录清单**　`harbor-file-list-YYYY-MM-DD.csv` 按列表顺序写 `名称,类型,大小 (B),修改时间 (UTC)`，目录和其他类型留空大小，普通文件保留 0。时间从 Unix 秒转 ISO 8601 UTC，保留纪元，缺失或无效留空。含明文名称，不含路径、会话 ID、勾选、汇总或文件内容。不触发传输，队列九列 CSV 另算。
- **下载与隔离**　三种下载按点击时本机日期命名，通过 Blob 和临时链接发起，用毕移除链接，1 秒后释放对象 URL。两种新 CSV 均带 UTF-8 BOM 和 CRLF，转义逗号、双引号和换行，防护全半角公式前缀、前导空白、控制和格式字符后的公式及开头的制表符、回车、换行。四项新增行为均不新增 IPC、审计、自动存储或 MCP 权限。演示模式也能发起明文下载。

### 第六轮功能口径

- **广播结果**　`useBroadcast` 在弹窗外持有批次。按确认时的标签顺序逐个向原会话 ID 发送，`broadcastCounts(batch.rows)` 统计成功和失败。`done` 且有结果才显示成功率并允许下载，按成功入队数除以目标总数，四舍五入到整数百分比。空结果的函数值为 0，界面隐藏比率。确认后断开的目标保留，同一连接的多个目标不合并。发送中收起不取消，关闭已完成结果会清空批次。成功只说明已入队，不能推断远端执行结果。
- **广播报告**　`harbor-broadcast-YYYY-MM-DD.txt` 和 `.csv` 均按整批逐行取连接名、地址、结果、失败原因。`address` 包含用户名、主机和端口，IPv6 加方括号。成功原因留空，失败直接使用 `Outcome.error`，必须由 `dispatchBroadcast` 先映射为本地脱敏文案。排除命令、片段、回车选项、会话 ID、原始 IPC 错误和终端内容。TXT 无 BOM 和表头，用制表符分列、LF 连接，末尾不加换行。字段内的制表符、CR、LF、NEL、Unicode 行和段分隔符可见转义。下载不重发、不重复记审计。
- **快速连接**　`App.tsx` 传入全量 `ranked` 和连接中、已连接标签的连接 ID 集合 `openIds`。按已保存连接计总数、收藏、已打开、分组、最近使用过，后者只要求 `Number.isFinite(lastUsedAt)`，含 0，不限时间。收藏、已打开和使用记录可重叠。按原组名区分大小写，依首次出现排序。空或缺失组共用 `group:`，存在才计组。自定义「未分组」单列为「未分组（自定义）」。空选项值代表全部，不计组。先精确筛组再用 `quickMatches`，保留排序。更改条件回到首项，切组聚焦搜索框，零匹配回车无操作，可只清分组。关闭重置，不改变侧栏，不提供下载。
- **OpenSSH 预览**　`sshConfigSummary` 优先判断 `blocked`。「连接名称重复」「地址、端口和用户名重复」「名称和登录目标均重复」精确归冲突，文案变更须同步识别表与测试。其余阻止原因归其他受阻。未受阻时按 `requested` 分为可导入和未勾选。顶部跳过为 `rows.length - ready`，页脚为 `preview.total - ready`，后者包含未产生预览行的 `Host` 块。`row.warnings` 非空每行只计一次，重命名成功同时算可导入和含警告，文件提示另列。
- **预览筛选与确认**　状态与含警告取交集，筛选回首页，每页 80 行，重算后页码越界回到最后有效页。单选向 `select_ssh_config` 传完整预览的原始下标。全选、取消全选和确认均含隐藏行，零匹配仍可能有可导入项。`harbor-ssh-config-YYYY-MM-DD.csv` 按原序取所有页的匹配行，含未勾选和受阻行。七列为最终名称、主机、端口、用户名、状态、警告数、行号。空用户名留空，警告数按消息条数，排除诊断原文、其他别名、跳板、认证信息、路径和预览标识。忙时、空预览或零匹配禁用下载。
- **片段库**　`snippetSummary` 与两种导出都取已加载的全部个人 `rows`，排除内置示例。按条统计总数和有无说明，纯空白归无说明。仅比较时对名称做 `trim()`，区分大小写和内部空白，从第二条起同名只计一组。命令总长、最长及目录每行长度均按 Unicode 码点计，含首尾空格，组合序列逐码点计，保存仍限 4096 个 UTF-8 字节。空库显示六个零，读取中或失败不显示汇总，三种情况均禁用两种导出。搜索零匹配仍可导出非空库。`harbor-snippet-catalog-YYYY-MM-DD.csv` 按库序保留同名行，只列名称、说明和命令字符数。`harbor-snippets-v1.json` 含名称、命令原文和说明，二者均无 ID、更新时间。
- **下载与隔离**　新增下载使用本机点击日期、Blob 和临时链接。广播与 OpenSSH 预览移除链接，1 秒后释放对象 URL，片段两种格式 30 秒后释放。三种 CSV 均带 UTF-8 BOM 和 CRLF，转义逗号、双引号和换行，防护全半角公式前缀、前导空白和格式字符后的公式及开头的制表符、回车和换行。广播与预览还检查前导控制字符。统计、筛选和导出均不新增 IPC、审计、自动存储或 MCP 权限。演示模式也能发起下载，明文副本不会随弹窗关闭而清除。

### 第五轮功能口径

- **传输队列**　`transferList` 在筛选前计数，同名冲突归等待，行与 CSV 显示「等待选择」。五种状态以全部任务数为分母独立四舍五入，空队列为 0%。`transferTotals` 用 `BigInt` 累加快照内全部已传字节，含失败、取消、大小未知项。总大小仅累加已知值，另列大小未知的任务数，全部未知时隐藏总大小。后端 `snapshot.progress` 的字节和速度排除失败、取消项。搜索、方向与状态取交集，`matches` 同时用于列表和九列 CSV。冲突选择和两种清除仍覆盖隐藏项，收起重开重置筛选。上传按源、目标映射到本地、远程文件名，下载反向，保留改名结果。大小和进度缺失留空，零值保留。导出含连接名，不含目录、耗时、ID 或原因。读取失败仍可导出保留的匹配行。
- **连通性**　`useSummaryEntry` 在 `.sidebar > .server-filters` 挂载独立 React 根，弹窗通过 portal 渲染。侧栏重建和快捷键变动须复查入口、焦点及 Ctrl+K、Ctrl+F、Esc 隔离。打开和筛选不触发检测。按全部已保存连接的 ID 与索引顺序取 `done`，未检测、排队、检测中单列，复测旧值暂时排除。可达、不可达、未知以全部已完成数为分母独立四舍五入到整数百分比，空分母为 0%。超时、拒绝、DNS 等错误归不可达，无回复对象才是未知，摘要「检测失败」。状态与名称、目标端点、入口名或错误摘要搜索取交集。九列 CSV 保留目标地址和端口，跳板只测最外层入口，缺项留空，保留 0 ms。界面用本地时间，导出用 UTC 毫秒。汇总与导出排除异常原文。
- **服务日志**　`JournalEntry` 只有 `timestamp` 和 `message`。不推测级别。按完整快照正文精确去重，区分大小写和空白，重复行数为总行数减消息种数。第十四轮起，`journalLines` 生成含 UTC 时间的完整行，`filterJournalLines` 叠加关键词和级别筛选。显示、复制、TXT 和 CSV 共用过滤结果，保留顺序和重复行。刷新、复制、零匹配时禁用导出，刷新失败后可导出上次结果。TXT 无 BOM，用 LF 连接且无额外末尾换行。CSV 按第一个 ASCII 空格拆为时间和消息。文件名含单元名，冒号换成下划线，截短到全名最多 255 字节，保留 `.service`、日期与扩展名。下载不触发复制回执或独立审计。
- **应用设置**　`harbor-settings` 数字版本 1 的 JSON 独立于本机 `settings.json`、连接备份和告警阈值。只导出已生效六项与格式、版本、UTC 时间。导入限 16 KiB UTF-8（含 BOM、空白），`exportedAt` 可省略，提供时须为可解析的时间字符串。`settings` 对象缺项沿用当前值，未知字段忽略并提示数量和至多四个名称，已知字段重复或非法整批拒绝。预览只列差异，减少回溯另警告。无变化或有错不可确认。仅确认后通过原队列向 `save_settings` 发送完整六项，成功才应用，失败保留预览和原值。自动保存排队、写入时暂停导入导出，草稿无效或普通保存失败时仅可导出生效值。
- **下载与隔离**　四项均通过临时链接发起 Blob 下载，文件名取点击时本机日期，链接用毕移除，1 秒后释放对象 URL。三类 CSV 均带 UTF-8 BOM 和 CRLF，处理引号、逗号、换行与全半角公式前缀。传输和连通性还检查前导控制字符。筛选、统计、下载和设置预览不新增 IPC、审计、持久化或 MCP 权限。演示模式也能读入所选设置文件和发起下载。断开会话不会清除下载的明文副本。

### 既有功能与环境约束

- **转发规则**　`Forwards.tsx` 按当前连接的规则 ID 合并已保存规则和启动中、运行中的快照。`forwardList.ts` 按名称或单个端点、类型、状态取交集。状态可用时缺项归已停止，读取失败时指定状态无匹配，选全部状态仍可搜索。规则文件读取失败时仍可停止活动转发。筛选不影响完整规则校验、轮询或启停。JSON 仅取 `id`、`profileId`、`name`、`type`、`localHost`、`localPort`，本地另取 `targetHost`、`targetPort`，远程另取 `remotePort`。不序列化连接或运行状态，选中字段出现非字符串、非数字值时整批拒绝。
- **指纹列表**　`fingerprintList.ts` 只对名称、登录地址和有效指纹片段做忽略大小写的搜索，不放宽指纹核验。按连接自身的「已固定」「未固定」「格式异常」状态筛选，跳板链与状态计数使用完整列表。`Fingerprints.tsx` 即使隐藏异常行也禁止所有连接的指纹导入和重置。读取中、失败或零匹配时禁止下载。JSON / CSV 仅取 `name,host,port,status,fingerprint`，「未固定」与「格式异常」保留不同的状态值，两者的指纹在 JSON 中均为 `null`，CSV 中均留空。异常原文不搜索、不导出。`Profile` 不含主机密钥算法，不能从 `SHA256:` 推断密钥类型。
- **进程汇总**　`Processes.tsx` 和 `processExport.ts` 共用表格的 `matches`。CPU 生命周期平均值、内存百分比分别降序取前三，内存并列先按 RSS 降序，最后按 PID 升序，不合并同名进程。排序只改变表格和 CSV 行序。九列按面板显示，百分比一位小数、RSS 用 MiB、状态带中文说明。导出包含用户名和进程名，不含命令参数。
- **端口范围**　`Ports.tsx` 调用 `portRisk.ts` 分 TCP、UDP 按完整快照的套接字行计数。`*`、`0.0.0.0` 与 IPv6 未指定地址归「全部地址」，`127.0.0.0/8`、`::1` 和 IPv4 映射的回环地址归「仅本机」，其他地址保留在总数、列表和导出中，不计入上述两类。分类忽略接口后缀，实际接口限制仍生效，不能推断外部可达性。九个端口的常见用途仅按端口号标注，不参与搜索、排序或告警。CSV 按匹配顺序取 `protocol,port,address,scope,service_hint,processes`，原地址不改写，一行保留全部可见进程与 PID，缺项留空。
- **筛选与下载**　第三、四轮八个面板的筛选和导出都在前端处理，导出按当前列表顺序取全部匹配行，零匹配禁用。不新增 IPC、审计、自动存储或 MCP 工具。进程、端口、容器、磁盘、网络接口和服务在刷新中或失败后仍可导出保留的上次成功结果。文件名取点击时本机日期。CSV 使用 CRLF，转义引号、逗号和换行，对公式前缀加单引号。进程、端口、容器、磁盘、网络接口和服务 CSV 带 BOM，还处理全角前缀和格式控制字符。指纹 CSV 不带 BOM。明文文件的字段、风险和文件名见 [README](README.md#下载筛选结果)。
- **审计明细**　读取中、无记录和筛选无匹配是三种状态。清除筛选重置含来源在内的六项条件和页码，不调用 `clear_audit`。每页 80 条，明细 JSON / CSV 取全部匹配页的 15 个事件字段。清空日志仍需二次确认并包含隐藏记录。「只看成功」和「只看失败」均排除 SFTP 取消。
- **服务日志**　服务列表须经过 `list_services_for_panel`，以本连接最近一次成功的名单精确校验单元名。查询失败保留名单，成功零项清空。只允许 50、100、200、500 行，复用共享阻塞连接。标准输出和错误合计最多 1 MiB，单行 JSON 最多 16 KiB。通信和解析细节见[服务日志记录](docs/parallel/journal.md)。查询不写 PTY、不向 MCP 开放、不提权、不自动重试。
- **日志审计**　读取复用 `services/listServices`，复制复用 `terminal/copyTerminal`，不能按静态动作单独识别日志操作。复制回执只传 `sessionId`、`success`。单元名、消息和过滤词不入审计，日志不进备份或指标历史，也不会自动保存到本机。演示模式模拟复制，主动下载 TXT 或 CSV 仍会发起浏览器下载。
- **指标历史**　「全部」查询 168 小时，最多 100,800 条采样。`metric_history` 每项最多返回 800 个趋势点。三项使用率保留全量统计，CSV 按毫秒合并返回点，不插值。仅在在线面板的读数与历史行唯一匹配且写入未报错时补入负载、运行秒数和容量。离线导出这些列留空。
- **命令片段 JSON**　导出已加载的全部个人片段，只取名称、命令和说明。输入限 2 MiB 和 21,000 条。先校验再按去除首尾空白的名称区分大小写查重。按当前快照优先保留已有记录和批内首条有效项。确认后逐条调用 `save_snippet`，没有批量事务。停止时等待当前请求，成功项不回滚。导入不写 PTY。
- **保存边界**　转发规则、指纹、进程、端口、容器、磁盘、网络接口、服务、审计、指标和片段的导出也使用浏览器 Blob 和临时链接。页面无法确认是否落盘。请勿将模拟检查写成系统剪贴板、原生保存或真实远端验收。

- `tools/call` 要求对象 `params` 和字符串 `name`。缺少 `arguments` 等同于 `{}`，`list_servers` 正常，其余工具由原有参数校验拒绝并记失败。显式非对象（含 `null`）返回 `-32602 Invalid params`，不查目标、不审计。合法通知静默跳过，未知工具仍按 `unknown` 记录。四工具、九条静态命令、逐次授权和指纹校验保持不变。
- 主机状态保留原始 LF，禁止在解析前裁掉换行。恰好两次 CPU 读数以及各一次的 `total`、`available`、`disk`、`load`、`up` 才构成完整批次。警告、空行、重复、截断、计数增量或容量异常会导致整批失败。

- 网络接口面板要求远端 Linux 有 `env` 与支持 JSON 的 iproute2 `ip`。已登录会话只通过共享阻塞连接的独立 exec 通道发送以下静态命令。等锁约 3 秒，单次 SSH 阻塞调用超时 15 秒。不接受用户参数、不创建连接、不写 PTY、不提权、不重试、不回退到 `ifconfig` 或交互 shell，不提供任何写操作。

```sh
env LC_ALL=C ip -j address show
```

- 成功要求零退出码和完整 JSON 数组。只有空数组代表零接口。合并输出最多 512 KiB，最多 1,024 个接口，每个接口的 IPv4 和 IPv6 合计最多 128 个地址。接口索引及名称分别唯一。名称限 15 个 UTF-8 字节，链路类型限 32 字节，MAC 形如六组两位十六进制，IP 最多 45 字节，前缀分别为 0–32 和 0–128。格式限制详见 README。拒绝非法 UTF-8、字段内的控制字符与双向控制符、重复键、位置数组、畸形记录和超限。额外字段的键与字符串值限 256 字节，逐项验证后丢弃，防止重复键覆盖前一个无效值。
- 按 `flags` 的 `UP` 统计管理状态，链路 `operstate` 另列。接口默认按返回顺序显示，搜索仅匹配名称、MAC 或单条带前缀的 IP。完整快照汇总接口总数、UP 数量、IPv4 地址条目数和 IPv6 地址条目数，筛选不改变汇总。CSV 按匹配接口顺序展开地址，列为接口名、索引、状态、链路类型、MAC、地址族和带前缀地址。当前 IPC 未传索引与链路类型，导出对应列留空。分屏跟随焦点，按会话 ID 隔离，首次可见查询一次，之后手动刷新。收起和隐藏保留，失败保留上次结果和成功时间，断开销毁。切换视图不会重启指标采样或终端。
- 审计 `interfaces/listInterfaces` 仅保留「读取网络接口」、已识别连接名与 ID、成败及通用元数据。未知会话目标为空。禁止写入接口名、IP、MAC、数量、搜索词、命令或错误原文。快照与搜索仅存会话内存，用户主动下载的 CSV 会产生明文副本，界面提醒请勿外发，不进入备份或指标历史。MCP 不新增工具，白名单拒绝该命令。

- 磁盘面板只用已有的共享阻塞连接，等锁约 3 秒，SSH 单次阻塞调用超时 15 秒。只发送以下静态命令，不新建 SSH、不拼入参数、不写 PTY、不提权、不重试、不回退交互 shell。远端需要 Linux、GNU coreutils `df`、`env`、`&&` 和 `printf`。

```sh
env LC_ALL=C df -P -k && printf 'HARBOR_DISKS_END\n'
```

- 要求退出码为零、英文 POSIX 表头、至少一条完整数据行和完整结束标记加 LF。GNU `df` 没有处理任何文件系统时会报错，只有表头时不能当作零项。拒绝含空白的挂载点或来源，不拼接多余列。按默认 `df` 返回行计数，`tmpfs`、`overlay` 等有则全部显示，`proc`、`sysfs` 等可能被 `df` 自身排除。不合并同一来源的不同挂载点，重复挂载点整批失败。
- 合并输出和标记最多 512 KiB，2,048 项，每行 16 KiB，来源和绝对挂载点各限 4,096 个 UTF-8 字节。容量为非负安全整数 KiB，使用率为 0–100 的整数百分比。按已用与可用检查百分比，考虑各数向上取整和保留空间。不支持负可用量或非数字容量。非法 UTF-8、控制字符、双向文本控制符、截断、坏行、超限均整批失败。
- 搜索只匹配挂载点和来源。完整快照计数，≥90% 标记高使用率，与原有根分区指标及告警无关。总容量和总可用空间按每个挂载点逐行用 `BigInt` 累加，同一来源的不同挂载点重复计入，按 1024 进制显示到 ZiB。使用率默认降序，可用空间首次升序，重复点击反转，同值按挂载点升序。CSV 按当前排序的匹配行导出六列，容量保留原始 KiB，使用率带百分号。会话 ID 隔离，首次可见查询一次，之后手动刷新。收起与隐藏保留，失败保留上次成功时间和列表，断开销毁，分屏跟随焦点。切换视图不触碰终端创建和指标定时器。
- 审计 `filesystems/listFilesystems` 只记「读取文件系统容量」、可识别连接名与 ID、成败及通用元数据。未知会话目标留空。不要写入挂载点、来源、容量、搜索词、命令或错误原文。快照仅在会话内存中，用户主动下载的 CSV 含远端来源与挂载路径。MCP 的 `exec_command` 仍允许原有 `df -h`，精确白名单拒绝面板命令。面板与原有终端片段及指标采样 `df -Pk /` 分开。

- 端口面板只发送下方固定命令，要求远端 Linux 有支持这些选项的 iproute2 `ss`。使用已验证指纹和认证的共享阻塞连接。等锁约 3 秒，阻塞调用各 15 秒，返回前复核原连接引用和取消标志。不新建 SSH、不进 PTY、不拼接参数、不提权、不重试、不回退 `netstat` 或交互 shell，不提供任何写操作。内置命令片段 `ss -lntu` 是另一项须用户主动选择的功能。

```sh
env LC_ALL=C ss -H -O -l -n -t -u -p && printf 'HARBOR_PORTS_END\n'
```

- 只接受 TCP LISTEN 和 UDP UNCONN，按套接字行计数，保留同端点的多条记录。进程字段缺失可接受，界面提示可能权限不足。存在时须完整解析全部进程描述，按 PID 和名称去重，不下发文件描述符。零退出且只有完整标记加 LF 才表示零监听。合并输出和标记最多 512 KiB，最多 2,048 项，每行 32 KiB，地址 64 字节，接口 15 字节，进程名 255 字节，每行最多 256 个进程描述。控制字符、双向文本控制符、非法 UTF-8、坏行、超限、非零退出或截断均整批失败。尚未用真实 `ss` 核对不同版本的输出。
- 搜索只匹配端口、地址和进程名，协议筛选不影响全量计数。默认先列 TCP，再列 UDP，然后按端口数字、地址文本及可见进程 PID 和名称升序。手动排序见第十一轮口径。每个在线会话按 ID 独立挂载，首次显示查询一次，之后手动刷新。隐藏保留，失败保留上次快照和成功时间，断开销毁，分屏跟随焦点。右栏可见性不加入指标计时器或终端创建逻辑的依赖。
- 审计 `ports/listPorts` 仅包含「读取监听端口」、已识别连接名和 ID、成败及通用元数据。未知会话留空目标。禁止记录地址、端口、进程名、远端 PID、搜索词、命令或错误原文。应用不自动保存快照或筛选条件，也不将其写入备份。用户主动下载的 CSV 含明文地址和进程信息。MCP 保持原四工具，白名单拒绝此命令。
- 设置异步保存后，下一帧可能早于 React 提交，仍打开的模态框会拦住终端聚焦。要在移除弹窗之后恢复活动窗格焦点。导出、广播和快速连接沿用各自的原焦点恢复，不能用一条全局逻辑抢走搜索框焦点。

- 文本只来自 xterm 当前活动缓冲区的渲染单元格，不拼入其他会话或替代屏幕后方的历史。保留缩进和行间空行，去掉行末普通空格与末尾空行，LF 分行，无额外结尾换行。设置限制保留的屏幕行，导出另限最近 10,000 个逻辑行及 1 MiB，字节截取不能切断字符。预览仅显示末段。复制和保存使用打开时的同一快照，先提醒，不另做二次确认。
- 复制走浏览器剪贴板 API，审计 IPC 只传连接 ID 与成败。保存只接收清洗后的默认文件名、文本与连接 ID，目的地仅由原生选择器提供。审计 `terminal/copyTerminal` 和 `terminal/exportTerminal` 仅用已存目标与成败，取消不记事件。不得把正文、文件名、路径、搜索词或错误原文写入审计，不开放给 MCP。
- 只卸载对话框会丢失原窗格焦点，需在卸载前关闭原生对话框。模拟登录后文件区挂载会触发延迟 fit，测试先等布局稳定再统计导出期尺寸变化。断开后 xterm 可能停在滚动历史，先等「重新连接」出现，再从导出快照核实关闭提示。

- Docker 查询固定为 README 的 `docker --host=unix:///var/run/docker.sock ps --all --format` 模板加成功结束标记。要求远端已安装支持对应字段和 `json` 函数的 Docker CLI，当前账号已有 Docker 权限或等价只读访问。固定远端本机套接字，避免 Docker 上下文另连其他主机。只提供其他路径的 rootless 或自定义套接字不支持。不要拼接参数、读取启动命令或标签、提权、回退 shell、自动重试或新增容器操作。
- 退出码必须为零，末行必须是完整的 `HARBOR_DOCKER_END` 和 LF。只有标记才表示合法零容器。合并标准输出、错误及标记最多 512 KiB、2,048 个容器。短 ID 固定 12 位小写十六进制，名称、镜像、状态说明、创建时间和端口摘要分别限 255、512、256、64、2,048 个 UTF-8 字节。每行只收七个具名字段，拒绝数组、重复 ID 和字段、未知字段、非法时刻、非法 UTF-8、控制字符和双向文本控制符。任何坏行整批失败。
- 按 `State` 归类。`running` 为运行中，`exited` 为已停止，`created`、`paused`、`restarting`、`removing`、`dead` 为其他。从状态说明单独识别健康档位，健康筛选不改变运行状态分组。完整快照的四组计数各自除以总数并四舍五入到整数，空快照全为零，三组占比合计允许为 99%、100% 或 101%。默认排序为运行中优先，再按名称忽略大小写升序，短 ID 升序打破平局。搜索仅匹配名称、镜像和短 ID，计数始终基于完整快照。CSV 只导出当前匹配行的短 ID、名称、镜像、状态、状态说明、创建时间和端口摘要。
- 审计类别 `containers`、动作 `listContainers`，只记录「读取 Docker 容器状态」、已识别连接名和 ID、成败与通用元数据。MCP 保持四工具，精确白名单拒绝固定命令。容器数据与筛选只在各会话内存中，用户主动下载的 CSV 含容器名称、镜像和端口信息。共用连接锁等待约 3 秒，SSH 单次阻塞调用 15 秒。视图首次可见时查询一次，之后手动刷新。断开销毁，失败保留上次成功列表和时间。

- 同一会话 ID 始终作为同一个父节点下 `TerminalPane` 的 React key。不能按左右位置重排或重复挂载终端。隐藏标签仍有布局，窗格的可见性与活动状态分开。应用设置、分屏、弹窗、搜索、右栏视图都不要加入创建终端的 effect 依赖。普通输入用活动状态和弹窗状态把关，用户明确确认的广播仍可写入选中的后台会话。
- 已断开标签可作为只读窗格查看历史。重连才创建新会话，退出分屏。按会话 ID 而非连接 ID 关联尺寸、回溯、队列和回调。分屏与比例只在页面内存中，不向连接文件、设置、备份、审计或 MCP 添加字段。
- 并排时每格最小宽度 300 像素，堆叠时每格最小高度 124 像素，分隔条 10 像素。按实际可用宽度小于 610 像素或浏览器窗口小于 750 像素切换为上下排列。右栏切到进程时也会改变终端可用宽度，不能只监听窗口。绝对定位的 grid 子项必须显式指定起止线，否则第一格可能覆盖第二格。xterm 自身也有 `.terminal` 类，外层最小高度只应作用于 `.center>.terminal`。
- 尺寸观察器停顿约 90 毫秒再 fit，卸载取消计时。初始连接和更新设置仍立即 fit，登录等待期间的行列变化由原连接成功后的复核补发。浏览器回归要同时检查实际几何交集、点击命中、原有 DOM 节点身份、各会话的 IPC 行列和按键目的地。模拟结果不能替代实际 PTY 验收。

- 进程查询只发以下固定命令，要求 Linux procps-ng。只取 `comm`，绝不改用 `args`。不接受参数、不进 PTY、不重试、不回退交互 shell。SSH 共用服务面板的连接锁，等待约 3 秒。阻塞调用各自超时 15 秒，没有整次请求的总时限。桌面端按原会话引用复核连接，不重新认证。

```sh
env LC_ALL=C ps -e -ww -o pid=PID -o ppid=PPID -o user:64=USER -o pcpu=CPU -o pmem=MEM -o rss=RSS -o stat=STAT -o etime=ETIME -o comm=COMM --sort=-pcpu
```

- 固定英文表头用来区分合法零项与缺失输出。必须成功退出，最后一行也必须有换行。只按 ASCII 空格提取前八列，保留末列进程名内部空格。输出含错误流合计最多 512 KiB，固定表头之外最多 2,048 行。用户和进程名限 64、255 个 UTF-8 字节，数值、状态和时长另有格式与长度限制。非法 UTF-8、控制字符或双向文本控制符、空行、坏字段、重复 PID 和超限均整批失败。
- CPU% 是进程生命周期平均值，多核可超过 100%。默认 CPU 降序，切到内存默认降序，内存百分比相同再看 RSS，切到 PID 默认升序，重复选择反转。搜索只按名称、用户、PID 匹配，各在线会话在内存中独立维护数据和排序，用户可主动下载当前匹配行。隐藏保留，断开销毁，失败不清掉上次快照和成功时间。只查询首次可见的标签或用户手动刷新的标签，切换视图不重启指标定时器。
- 进程审计类别 `processes`，动作 `listProcesses`，未知会话不记录目标。不要加入进程号、用户名、进程名、筛选词、命令或错误原文。审计自带的 `processId` 只标识本机写入端。MCP 不暴露进程面板，也不允许用 `exec_command` 执行该固定命令。

- 广播选择只按本次会话 ID，当前标签没有特殊权限。确认前断开要剔除，核对中断开要回到编辑。确认后按原名单逐个尝试，已关闭的会话仍在结果中记为失败，不能用同一连接的新会话替换。发送锁和进度位于面板外，收起不会中止或重新提交。
- 单次广播正文最多 4096 个 UTF-8 字节，保留首尾空格。禁止空白、换行、控制字符、双向文本控制符。单行框可能先改写换行，须同时检查原始粘贴和原生 `beforeinput` 数据，不能只检查 `onChange`。片段只填入面板，不带 `snippetName`。普通终端和顶栏片段的语义保持原样。
- `terminal_input` 中省略 `broadcastEnter` 表示普通输入或原有片段，广播须显式传布尔值。仅 `true` 允许且要求正文后附一个 `\r`，以单笔队列项提交。成功仅表示输入已入队。命令会进入目标终端当前光标处，远端 shell 可能自行记录历史。客户端仅在内存中保留符合条件的[广播命令历史](README.md#广播命令历史)，不显示原始 IPC 拒绝内容，不新增 MCP 入口。
- 广播结束后桌面端 `audit_broadcast` 只接收前端逐项报告的连接 ID 与成功布尔值，按批统计，在本机存储中匹配连接名与 ID。未识别的目标只计数，不抄写传入字符串。日志仍为尽力写入，若退出发生在批次结束前可能没有记录。审计失败不重发。

- 服务查询固定为 `env LC_ALL=C SYSTEMD_COLORS=0 systemctl list-units --type=service --all --output=json --full --no-pager --no-ask-password`，仅查系统管理器当前加载的服务单元。不要把它加入通用命令白名单，不拼接名称或参数，不回退到交互 shell。要求远端支持该命令的 JSON 输出。错误流和标准输出共用 256 KiB 限制，成功时混入警告导致 JSON 非法也会整批报错。
- 最多 4,096 行、2,048 个服务。名称和每个状态分别限 255、64 个 UTF-8 字节。描述超过 2,048 字节时[桌面缩短，严格入口拒绝](#第三十一轮功能口径)。拒绝重复名称、控制字符和双向文本控制符等异常。合法 `[]` 代表零项，空输出或坏行整批失败，避免低估失败数。边界复核发现 Serde 默认能按字段顺序接受位置数组，已用具名状态字段展开并加入回归样例，桌面仍只收到五个平铺字段。
- 服务请求等共享连接锁最多约 3 秒，等待时检查断开标志。SSH 阻塞调用超时沿用 15 秒，并非整次请求总时限。网络操作不持有会话表锁，返回前复核原连接。服务查询不调用指标历史写入路径。审计动作不接受列表、搜索词或错误参数，无法识别会话时留空目标。
- 服务视图首次可见时查询一次，之后手动刷新。搜索只匹配名称、描述，统计基于完整成功快照。`active/running` 算运行中，`failed` 算失败，`inactive` 算已停止，其余含 `active/exited` 归其他。失败占比以完整服务数为分母并四舍五入到整数，空快照为 0%。CSV 按当前服务列表导出单元名、加载状态、活动状态、子状态和描述五列。各在线标签由会话 ID 隔离，隐藏时保留内存状态，失败保留上次结果和时间，断开后销毁。用户主动下载的 CSV 含单元名和描述等明文。不要把右栏切换加入指标定时器或终端创建的 effect 依赖。

- 本机收藏和时间只存在 `servers.json` 的对应记录中，未收藏或无时间时省略字段。旧客户端可能拒绝含新增字段的本机文件，跨版本迁移使用 v1 导出。不可将存储列表本身按使用情况排序，MCP 即使不返回时间也可能由顺序泄露。收藏标记、最近使用字段和搜索词不进审计，原有终端成功与失败审计保留。
- 连接时允许同时收藏。不能因星标或其他会话更新跳板使用时间而误判登录路径变化，仍须比对所有其他字段。桌面连接回复只把指纹和时间合并到当前列表，避免覆盖并发星标。首次指纹写入失败必须中止会话。时间来自本机，时钟回拨可能影响排序。每次切换标签不更新使用时间。
- Ctrl+K 在窗口捕获阶段处理，避免 xterm 抢先发送控制字符。面板复用原生 HTML 对话框焦点管理，关闭时还原之前的终端、终端搜索框或侧栏输入框。面板状态不进入终端创建 effect 的依赖。输入法组字期间不处理选择和回车。Meta 快捷键仅经 Chromium 模拟，原生菜单和输入法待复核。
- 选择器不能限制为 `.json` 或必须有扩展名。输入只接受普通 UTF-8 文件，最多 2 MiB 和 20,000 条指令。`~/` 由后端按用户主目录拼接，其他私钥路径必须是绝对路径。路径处理不做文件探测、规范化或内容读取。测试必须传入项目内临时目录作为假主目录。只读取 `Host` 块，完整 OpenSSH 的全局继承、通配展开、变量、`Include`、`Match` 和执行外部命令均不支持。
- 桌面只保留一份已解析的预览。变更选择后返回新标识，过期标识不能提交。提交先锁连接存储，再锁预览，重新读取并比较完整本机连接快照。用户修改源文件后须重新选择。跳过数量按 `Host` 块计，包含无效、模式、未勾选及冲突项。不要把文件原文、文件路径、私钥路径或错误原文写进审计。
- `ProxyJump` 优先查同批别名，然后查已有名称或唯一主机地址。显式用户名和端口须匹配。被去重的直连只可映射到唯一的同一登录目标直连。缺失、歧义、循环、未选择父项、逗号串联多跳和依赖代理命令的连接都跳过，不能静默直连。逐级引用支持多跳。依赖顺序先于冲突判定，失效路径不能占用其他有效项的名称或目标。
- 新连接使用独立 UUID，指纹为空、MCP 关闭。缺用户名的连接需编辑补填，旧客户端可能拒绝含空用户名的 v1 备份。首次直连仍按既有指纹流程，跳板路径全程要求已固定指纹。浏览器演示只覆盖固定样例，原生选择、实际存储重启和平台路径行为仍待桌面复核。
- 终端搜索不使用 proposed API，不重新创建终端。搜索框复用工具栏高度，避免打开搜索时改变 PTY 尺寸。只在搜索打开时监听缓冲区更新，输入立即扫描，新输出约 150 毫秒合并一次，手动滚动只更新可见高亮。全屏应用的替代缓冲区与普通历史互相隔离。
- 匹配使用 xterm 单元格，不能将 JS 字符串索引直接当作终端列数。双宽字符在行尾被挤到下一行时会留一个空格，拼接文本时跳过它。横跨该边界的高亮区可能连带涂到这一空格。覆盖层定位依赖 xterm.js 5.5 的 `.xterm-screen`，升级渲染器时应复查。浏览器用模拟 Meta 快捷键验证，未验收 macOS 原生菜单快捷键。
- 应用偏好文件 `settings.json` 与指标阈值文件 `metrics-settings.json` 独立。偏好文件只接受 16 KiB 以内的 JSON 对象。读磁盘允许缺字段，保存 IPC 须提供全部六项。写入只序列化类型化字段，未知字段不会被回写。不要把字体栈改成可自由填写的 CSS 或外部字体地址。重置同样拒绝目录与符号链接。
- 不要把设置加入创建终端和连接的 effect 依赖。每个标签持有一个 xterm 实例，隐藏标签仍保留布局。直接更新 `term.options` 并调用 FitAddon，行列变化复用原来的 `terminal_resize`。减少回溯上限会丢弃历史，无法通过调大恢复。输入数字后等约 400 毫秒再提交，关闭面板会加快提交并等待完成。保存成功后才应用，避免写入失败时提前裁掉历史。重置失败后仍须再次确认。
- 演示应用设置在内存中模拟，另用本地存储记住配色。模拟 IPC 的设置快照跨页面重载由测试进程保存。它只能验证界面如何调用和消费桌面命令，原生存储重启要在具备运行库的桌面机复核。
- 每个会话的命令、指标和 SFTP 仍共享同一条阻塞连接。不要在阻塞读写期间持有队列锁。冲突等待会释放 SSH 锁，前端默认跳过，应用范围只限本批后续冲突。取消在 64 KiB 分块读写之间生效，阻塞调用可能要等其返回。最后的改名与取消互斥，已开始提交的任务按真实结果收尾。
- 下载先写同目录临时文件，正常中止自动清理。上传中止后可能留下 `.harbor-<UUID>.part`，记录中提示具体文件名，不按路径盲删。确认覆盖前不替换已有目标。标准 SFTP v3 改名可能拒绝覆盖，优先协商 OpenSSH 的 `posix-rename@openssh.com`。未声明扩展才尝试标准改名。不先删除旧文件，不在响应不明时自动重复提交。
- 目录提供的长度只供等待时估算。实际源文件大小未知时，进度为不定值，不能退回目录中的零字节占位值。提交成功后以实传字节数结算。总进度排除已取消与失败项。重试和重连均不恢复之前的覆盖授权。
- 采样节奏为一次采集完成后再等待 5 秒。CPU 采样本身间隔 1 秒，大文件传输会延迟采样。时间戳使用客户端时钟。时钟回拨至最后一条记录以前会暂停历史写入，实时值仍可见。过期数据查询时过滤，下次追加时落盘裁剪。不要为告警增加网络请求、系统通知或自动执行命令。
- 指标历史和阈值为本机明文。历史文件中只包含时间和数值，连接 ID 仅用于目录隔离。出现损坏先备份或修复，只有明确确认才可清空该连接全部时段或重置全局设置。不要把任意路径作为清理目标。指标写入与删除串行，远端采样期间不能持有历史锁。
- 指纹按连接保存。指纹管理只改 `servers.json` 的 `fingerprint` 和相关 `mcp` 字段，不访问 OpenSSH 配置。手动导入必须来自独立可信渠道。大小写敏感的 `SHA256:` 后接标准 Base64 的 43 个字符，可另加一个 `=`。解码必须正好 32 字节，拒绝非零尾位、空白、URL 安全变体或错误填充。存储、SSH、MCP 和 v1 备份保持严格无填充。相同指纹不写文件、不撤权。不同指纹必须另行重置。勿通过普通编辑接口接受用户提交的指纹。
- 只能经跳板访问的目标可在面板单独导入已核实的指纹。v1 备份仍会跳过重复项，无法给已有项补填。跳板路径上的登录弹窗不能补入缺失指纹。重置和手动写入撤销本连接及下游的 MCP 授权，下一次请求生效，不中断已开始的 MCP 调用。重新固定不会恢复被撤销的授权。
- 三类转发直连也必须固定指纹。远程规则只向服务器请求 `127.0.0.1`。不要给 libssh2 传空的绑定地址，`None` 会请求通配监听。客户端不请求或修改 `GatewayPorts`。SSH 的成功响应不能证明实际绑定范围，服务器强制通配绑定时仍可能对外开放。不能确认服务器策略时请勿启用。服务器上其他进程可访问本机服务。
- 本机目标只认 `127.0.0.1`、`::1` 和 `localhost`。后者直接转为 IPv4 回环，绝不调用 DNS。远程规则同一连接按服务器端口去重。不同连接即使指向同一服务器也能保存相同端口，实际监听冲突由服务器拒绝。本地和动态转发仍按规范化本机地址和端口全局去重，目标只交给末跳的 `channel_direct_tcpip`。
- 桌面命令先锁存储再锁运行时，网络操作和等待退出在锁外。启动中的握手和认证可通过关闭第一跳中断，系统解析与首次 TCP 建连可能等待当前调用返回。运行中的远程转发先由工作线程释放 `ssh2::Listener`，其析构请求 `cancel-tcpip-forward`，再关闭专用传输。该请求不等待服务器确认，断线或发送未完成时依赖 SSH 会话结束清理。规则文件损坏时仍能从运行时快照停止。
- 审计是本机明文，来源和 PID 仅标识写入端。MCP 不新增工具，不信任调用者传来的身份。只记命中白名单的静态命令、已保存目标或能识别的 UUID。不要把请求、错误、终端输入输出、配置内容或路径直接序列化进事件。不要在名称、ID 或文件名中填写秘密。配置备份与 SFTP 下载禁止选用数据目录中的审计文件作为目的地。
- 写日志是尽力而为。文件锁竞争约 500 毫秒后放弃，权限、磁盘和进程退出均可能造成缺失。桌面退出会请求线程收尾，最多轮询约 1 秒，阻塞中的建连可能来不及记录。读取或清空失败应向用户报错。不可用锁当前日志文件的办法代替独立的 `audit.lock`，轮转会改变当前文件。不要在服务运行时删除锁文件。
- 统计区分测试进程、浏览器模拟和原生验证。先前的跨进程审计测试使用 4 个真实 MCP 子进程，桌面写入方由 Rust 测试进程调用共享实现模拟。浏览器只能验证页面与模拟 IPC，工作区内的脚本和 Puppeteer 依赖位于 `.local/browser/`。模拟 Tauri 需要在页面载入前设置 `window.isTauri=true`。
- 个人命令是本机明文数据。仅用户点击填入才向当前 PTY 发送原文，应在 shell 等待命令时使用。片段与 MCP 完全隔离，保持 SSH 指纹严格校验、MCP 显式授权及命令白名单精确匹配。
- Cargo 直连官方索引曾超时。前期已将校验过的官方包缓存同步至 `.local/cargo` 并关闭临时回环服务。锁文件没有本地源地址，直接使用 `--offline --locked`。前期确认 stable 缺少 rustfmt 和 Clippy，本轮未调用这两个组件。
- 系统默认 pkg-config 缺少 GLib、GTK/GDK、WebKitGTK 等开发文件。前期核验 Ubuntu noble 索引签名和包哈希后，在 `.local/gui` 准备开发文件。项目内 pkg-config 可识别 GLib 2.80.0、GTK/GDK 3.24.41、WebKitGTK/JavaScriptCoreGTK 2.44.0、libsoup 3.4.4。该路径仅用于本工作区编译检查，切勿用于桌面链接与打包。本机仍缺 WebKitGTK、JavaScriptCoreGTK、libsoup 3 等运行库和 patchelf。
- Chromium 调整窗口尺寸后，xterm 有时仍停在滚动历史中，调用 `scrollToBottom()` 在滚动距离为零时无效。填入前定位到缓冲区最后一行，已在缩放后复验 4 条示例的输入行、回车后结果和下一行提示符。模拟 IPC 不能代替原生窗口或真实 PTY 验收。
- `ssh2` 的内层握手需要操作系统套接字，不能直接传 `Channel`。Unix 使用本地套接字对，Windows 实现用核对对端的临时回环连接。不要用两个阻塞线程同时操作同一 SSH 会话。每个跳板通道使用一个非阻塞线程。三类转发均由每条规则的一个线程轮流处理多个接入通道，短写及重试保留待写字节。真实转发性能和跨平台运行仍需实测。
- 动态代理只支持 SOCKS5 无认证 TCP CONNECT，回环监听仍可被本机其他进程使用。客户端必须选择代理端 DNS 解析才能向代理传递域名。成功回复的绑定地址为协议占位值 `0.0.0.0:0`，不会绑定该地址。libssh2 一次只能挂起一个通道打开请求。等待队列与已经开始的打开操作分别计时，后者持续 15 秒未完成会终止规则，避免后续请求串用目标。
