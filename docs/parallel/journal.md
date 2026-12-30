# systemd 服务日志只读查看

分支 `parallel/journal`，基线 `c79c619`。进入「系统服务」，在某项下点击「查看日志」。首次读取最近 200 行。可选 50、100、200、500 行，换档立即查询一次，也可手动刷新。点「返回服务列表」保留服务搜索和状态筛选，并释放本次日志视图。

## 改动清单

| 文件 | 本路改动 |
| --- | --- |
| `crates/ops-ssh/src/journal.rs`（新增） | 本连接的服务名单、固定命令、限额、逐行 JSON 验证、静态审计动作映射和测试 |
| `crates/ops-ssh/src/lib.rs` | 每个 Remote 独立保存名单。私有 ChannelCommand 只为静态命令和校验后的日志命令实现 |
| `src-tauri/src/main.rs` | 服务列表成功后更新名单，注册 read_journal 与 audit_journal_copy，复用快照的锁等待、连接复核和审计 |
| `src/Services.tsx`、`src/serviceList.ts`、`src/api.ts` | 服务行入口、日志详情、行数与 IPC 类型、过滤、隐私提醒、复制和本地演示 |
| `scripts/test-services.mjs`、`scripts/check-services.mjs` | Node 单测、Chromium 模拟 IPC 与剪贴板、窄窗布局和会话生命周期检查 |
| `docs/parallel/journal.md`（新增） | 本路验证和合并记录 |

## 命令和数据边界

只在已认证会话的共享阻塞连接上开一次 exec 通道。等锁约 3 秒，等待时检查断开，单次 SSH 阻塞调用沿用 15 秒超时，整次请求没有统一的 15 秒上限。网络期间不持有会话表锁，返回前复核取消标志和原连接引用。不新建连接、不写 PTY、不提权、不自动重试、不回退交互 shell。示例使用虚构单元。

```sh
env LC_ALL=C SYSTEMD_COLORS=0 journalctl --no-pager --quiet --all --output=json --output-fields=MESSAGE -n 200 -u 'demo.service'
```

- `read_journal` 仅需 `sessionId`、`unit` 和数值 `lines`。后端只接受四档行数，最大 500。服务查询成功后从桌面序列化的 `name` 字段生成本连接的名单。失败保留旧名单，成功零项清空。只取区分大小写的精确命中值，要求 ASCII 字母或数字开头、以 `.service` 结尾，最多 255 字节。其余字符仅允许 ASCII 字母、数字和 `:._-@`，拒绝连续点。带反斜杠转义的单元仍可出现在服务列表，日志入口提示不支持。无自定义命令、附加参数、通配符或远端搜索。
- 选择 JSON 逐行输出，便于区分记录边界并检查转义后的文本。只请求 MESSAGE，保留 journalctl 自动附加的时间字段用于显示。要求远端支持 `--output-fields`。使用 `--all` 避免长字段被省略，`--quiet` 关闭信息提示。仅能看到当前账号有权读取的条目。
- 退出码必须为零，成功的零字节输出代表零行。非零退出、空白行、混入的非 JSON 诊断、非法 UTF-8、畸形或重复字段、非字符串值（含二进制数组和 null）、缺少消息或无效时间戳均整批失败。原始行和解码后所有键值都拒绝控制字符、双向控制符和 Unicode 行或段分隔符。含换行或制表符的消息也会使整个快照失败。标准输出和错误合计最多 1 MiB，单行 JSON 最多 16 KiB（不含 LF），记录数不得超过请求档位。读流上限外只多读 1 字节检测超限。
- 桌面只接收毫秒时间和消息。时间按 UTC ISO 格式显示，保留原序、重复行和空格。过滤词去首尾空白，忽略大小写，逐行按字面匹配。复制前显示敏感信息提醒，复制所有匹配行，LF 连接，末尾不追加换行。浏览器演示使用内存样例，模拟复制，不写系统剪贴板。桌面复制回执仅传 `sessionId` 与 `success`。
- 读取失败保留上次成功快照和时间。成功零行与过滤无匹配分别提示。切换标签、切换视图或收起右栏保留各会话的日志状态，不触发轮询。返回列表或断开时卸载日志视图，迟到响应不会覆盖其他单元或重连后的内容。日志和过滤词不进本地存储、指标历史、备份或审计。

## 本工作树验证

沿用根目录 HANDOFF.md 的复验 shell，设置 `HARBOR_SSH_DATA="$PWD/.local/data-journal"`、`CARGO_BUILD_JOBS=2`。Node.js 22.14.0、npm 10.9.2、Rust 1.101.0 stable、Chromium 143.0.7499.0。初始没有 `.local/browser`，用下面的离线命令从本工作树 npm 缓存恢复了 83 个包，未改依赖清单或锁文件，未安装系统包。

```sh
npm install --offline --ignore-scripts --no-audit --no-fund --no-save --package-lock=false --prefix "$PWD/.local/browser" puppeteer-core@24.43.1 @sparticuz/chromium@143.0.4
```

| 验证命令 | 最终结果 |
| --- | --- |
| `cargo test --offline --locked --manifest-path crates/ops-ssh/Cargo.toml --lib -- --quiet journal:: services:: processes:: containers:: interfaces:: filesystems:: ports:: command_channel_failures` | 66 通过，0 失败，63 未选。含 11 项日志测试，覆盖注入、名单更新与隔离、命令白名单、解析上限、整批失败、审计文件字段与 MCP 拒绝 |
| `cargo test --offline --locked --manifest-path crates/ops-ssh/Cargo.toml --test audit -- --quiet service_events terminal_copy` | 2 通过，0 失败，15 未选。验证复用的两类审计动作 |
| `cargo test --offline --locked --manifest-path crates/ops-ssh/Cargo.toml --doc journal` | 新增 1 项跨公开 API 的 MCP 拒绝示例通过。以上 Rust 共 69 项通过 |
| `PKG_CONFIG_PATH="$PWD/.local/gui/pkgconfig" cargo check --offline --locked --manifest-path src-tauri/Cargo.toml` | 通过，使用工作树现有 RGBA 图标 |
| `npm run build` | TypeScript 和 Vite 6.4.6 通过，87 个模块，dist 共 6 个文件、754,637 字节 |
| `node --experimental-strip-types --test scripts/test-services.mjs` | 9/9 通过，其中新增 5 项。0 失败、取消或跳过，Node 提示类型剥离为实验性 |
| `node scripts/check-services.mjs` | 通过。3 个会话共 10 次日志读取、2 次复制回执（成功和失败各一次）。覆盖 4 档行数、500 条记录、16,000 字符长文本、255 字节服务名、纯文本显示、无匹配、零行、刷新失败、迟到响应和重连。未出现额外 IPC、终端输入、通用命令或加载后网络请求 |
| `git diff --check` 与一次性 Node 范围核对 | 通过。逐一比对 `git status --porcelain=v1 -uall` 和允许清单，正好 9 个文件。另检查了两个新增文件的行尾空白 |

**布局复验**　390×680、640×580、750×520、940×650、1360×860 共 5 种尺寸。深浅主题预览、模拟失败、500 行大列表各跑一组，共 20 次，日志列表最小可用高度 108 像素。初次窄窗检查遇到应用自动收起右栏，脚本改为先通过「状态面板」重新打开。750×520 刷新失败时曾出现 355 像素内容占用 340 像素区域的问题，已缩短提示。增加标题换行和控件可点击区域断言后，又发现 390 像素宽时标题折行、输入框不足 24 像素高，已在组件内收紧标题间距并让输入框填满搜索栏。保留溢出与最小高度断言，未改 style.css。

## 合并注意事项和未验收边界

- 本路提交流程在 `git add` 创建工作树的 `index.lock` 时被只读 Git 元数据阻止，未进入 commit 步骤，未重试。9 个文件保留在工作区，合并时请一并纳入新增的 journal.rs 和本文。
- **静态审计动作目前无法单独区分日志操作。** 本路未修改范围外的 `crates/ops-ssh/src/audit.rs`。读取复用 `services/listServices`（读取 systemd 服务状态），复制复用 `terminal/copyTerminal`（复制终端文本）。除通用事件元数据，仅记录已识别的连接名和 ID、静态动作与成败，未知会话目标留空。合并时若需独立标签，可在审计枚举新增读取和复制服务日志两个动作，同步替换 journal.rs 的动作映射和测试期望。浏览器演示不模拟这两种新的日志操作审计，模拟 IPC 覆盖桌面回执。
- 保留共享快照的可变连接借用和会话引用复核，服务列表入口须调用 `list_services_for_panel`。合并时同步保留 Tauri 命令注册与 API 类型。MCP 未新增工具或命令。README、HANDOFF 和全量回归留给合并阶段。
- 仅用虚构数据、临时审计目录和本地浏览器模拟。未启动原生桌面、未写系统剪贴板、未连接真实 SSH 主机或跳板、未执行真实 journalctl。远端 systemd 版本兼容性、实际权限与可见范围、共享连接竞争和网络中断、原生剪贴板权限与打包均未验收。
