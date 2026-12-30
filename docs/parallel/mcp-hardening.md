# MCP stdio 协议硬化

分支 `parallel/mcp-hardening`，基线 `49a97fb`。本路只改动 `crates/ops-mcp/src/main.rs`、`crates/ops-mcp/tests/stdio.rs` 和本文档。依赖及锁文件未变。

## 行为与边界

- `respond` 先验证 JSON-RPC 2.0 对象和字符串方法名。非对象（包括批量数组）、无效请求和非法 ID 返回 `-32600 Invalid Request`，响应 ID 为 `null`。字符串和能以 `i64` 或 `u64` 表示的整数原值回显。显式 `null`、布尔值、对象、数组和浮点数（含 `1.0`、`1e3`）均为非法 ID。
- 有效消息省略 ID 时按通知处理。包括初始化、取消、未知通知及无 ID 的 `tools/call`，均在参数检查前结束，不回复、不执行工具、不写审计。携带合法 ID 的未知方法即使参数异常也返回 `-32601 Method not found`。
- `initialize`、`ping`、`tools/list`、`tools/call` 的 `params` 一旦提供就必须是对象。`tools/call` 必须提供 `params` 和字符串 `name`。省略 `arguments` 时按空对象处理，显式提供时必须是对象（含 `null` 在内的其他值均拒绝）。协议参数缺失或类型不符返回 `-32602 Invalid params`，不进入工具执行、目标查找或审计。
- `initialize` 省略 `params` 或 `protocolVersion` 时沿用服务端默认版本 `2025-11-25`。字符串交给 `mcp::negotiate`，支持的版本原样返回，未知版本回退到默认值。显式非字符串（含 `null`）返回 `-32602 Invalid params`。服务端只按版本协商，不使用客户端声明做授权，因此继续忽略 `capabilities` 和 `clientInfo` 的形状与内容。
- 将 stdio 循环提取为可用内存输入输出验证的 `serve`。复用 `ops-core::read_frame` 的 1 MiB 限额（含行尾 LF）。超限帧返回 `-32600 Request too large`，坏 JSON 或非法 UTF-8 返回 `-32700 Parse error`。每个错误只写一行 JSON-RPC 并刷新 stdout，下一帧独立处理。

四个只读工具仍为 `list_servers`、`exec_command`、`get_status`、`list_files`。协议形状通过后，未知工具仍返回 `-32602 Unknown tool` 并以 `unknown` 记失败。已知工具的参数名、字符串值、必填字段、远端路径及九条静态命令的精确匹配继续交给 `ops-core::mcp::validate`。这些校验失败仍返回 `result.isError = true` 并走原有脱敏审计。共享列表过滤、逐次读取授权、整条跳板路径校验和指纹要求未改。

## 本路验证

在本 worktree 根使用 `HANDOFF.md` 的复验 shell、项目内缓存及 Rust/Cargo 1.101.0。另设 `HARBOR_SSH_DATA="$PWD/.local/data-mcp"` 和 `CARGO_BUILD_JOBS=2`。测试使用虚构数据，各子进程将数据目录覆盖为测试专用临时目录。

| 命令 | 最终结果 |
| --- | --- |
| `cargo test --offline --locked --manifest-path crates/ops-mcp/Cargo.toml` | 23 通过，0 失败，0 忽略。单元测试 6 项，stdio 子进程测试 17 项 |
| `cargo test --offline --locked` | 根工作区 `ops-core` 18 通过，0 失败，1 忽略，文档测试 0 项。未加 `--include-ignored`，未执行本机 Linux 采样 `status::tests::local_linux_sample` |
| `git diff --check` | 通过 |

基线 MCP 为 1 项单元测试和 12 项子进程测试，全部通过。新增两类测试各 5 项。先用原分发逻辑运行扩展后的单元测试，6 项中 3 项失败，复现了接受空值参数、非字符串版本和空值 ID 的问题。修复后两套测试合计 **41 通过，0 失败，1 忽略**。

子进程逐行解析 stdout，核对行数、响应 ID、错误码、消息及行尾换行，并确认仅发送协议错误、通知和握手等请求时临时目录保持为空。覆盖超限时已读到 LF 和仍需丢弃本行余下字节两种情况，后者使用形似工具请求的行尾验证不会误执行。每个异常帧后紧跟有效 `ping`。

## 合并注意事项

- **合并后兼容性**　已撤回本路要求显式传入 `arguments` 的限制。`"params":{"name":"list_servers"}` 与 `"params":{"name":"list_servers","arguments":{}}` 均可列出符合授权要求的连接。其余三个工具省略该字段仍缺少 `serverId`，返回 `result.isError = true` 并记脱敏失败审计。显式传入非对象仍是协议错误，不记工具审计。合并后的回归结果见 [README](../../README.md#验证)。
- 本路未改根 README、HANDOFF、共享 crate 或桌面代码。合并阶段统一更新文档与全量验证。本路未运行 `ops-ssh` 全量测试、npm 构建或浏览器回归。未安装系统包，未连接真实主机。原生桌面、真实 SSH 与跳板、外部 AI 客户端和打包均未验收。
- 本次交付时 Git 元数据只读，`git add` 无法创建 `index.lock`，未生成提交。改动保留在本 worktree，合并时需一并收录尚未跟踪的本文档。
