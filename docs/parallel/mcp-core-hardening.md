# 第二十五轮 · MCP 核心协议加固

分支 `parallel/mcp-core-hardening`，基线 `783fde6`。本路仅修改 [mcp.rs](../../crates/ops-core/src/mcp.rs)，新增 [mcp_hardening.rs](../../crates/ops-core/tests/mcp_hardening.rs) 和本文。依赖、锁文件、根文档及其他 crate 均未改动。

## 核对结果与接入范围

基线的 `ops-core::mcp` 提供版本协商和工具参数校验。`ops-core::read_frame` 负责分帧。[ops-mcp 的 serve、respond 和 tool_call](../../crates/ops-mcp/src/main.rs) 负责 JSON 解码、ID 与通知判定、错误响应、工具分发和审计。

- 保留 `mcp::validate` 签名。原先直接调用它时，未知工具带参数可能先报参数名或类型错误。现在先精确匹配工具名，未知工具统一返回「未知工具」，不遍历参数。现有 stdio 服务在调用 `validate` 前已有自己的未知工具检查。
- 新增纯内存入口 `mcp::classify`。调用者用 `RpcValue` 提供已解码的对象成员、字符串和整数，核心层返回 `Decision`。两条入口共用同一份工具匹配和参数校验逻辑。核心层不读取配置、不解析原始 JSON、不执行工具、不写审计。
- **接入限制**　此次文件范围不含 `ops-mcp`。现有服务继续调用 `negotiate` 和 `validate`，尚未调用 `classify`。服务先解码为 `serde_json::Value`，同名键在对象映射中已经合并。核心层只能拒绝解码器仍提供的重复项。要在 stdio 入口保留这项检查，需要在生成映射前保留或拒绝重复成员。

## 请求判定与边界

| 输入 | 核心判定 |
| --- | --- |
| 非对象、缺少或错误的 `jsonrpc`、缺少或非字符串 `method`、重复的 `jsonrpc`、`method`、`id` 或 `params` | `-32600 Invalid Request`，响应 ID 为 `null` |
| 合法外层对象省略 `id` | `Notification`。未知方法、无 ID 的 `tools/call` 及畸形参数都在检查参数内容前结束，服务应静默跳过 |
| 字符串 ID 或 `i64::MIN` 至 `u64::MAX` 的整数 ID | 保留原值和类型，包括空串、前导零字符串和整数零。请求 ID 不充当目标 `serverId` |
| 显式 `null`、布尔值、数组、对象、浮点数或越界整数 ID | `-32600 Invalid Request`，响应 ID 为 `null`。适配器须保留整数与浮点、指数形式的区别 |
| 合法 ID 加未知方法 | `-32601 Method not found`，忽略参数内容。帧内超长方法名也按完整字符串精确匹配，不截断或回显 |
| `initialize`、`ping`、`tools/list`、`tools/call` 显式传入非对象 `params` | `-32602 Invalid params`。初始化缺省或未知版本沿用 `2025-11-25`，非字符串或重复的 `protocolVersion` 被拒绝 |
| `tools/call` 缺少对象 `params`、缺少字符串 `name`、显式非对象 `arguments`、重复的 `name` 或 `arguments` | `-32602 Invalid params`，先于工具匹配 |
| 形状有效，工具名未命中 | `-32602 Unknown tool`，不读取参数值。现有服务以 `unknown` 记失败 |
| 已知工具缺少必填项、参数值非字符串、额外或重复参数、命令或路径非法 | `Decision::Call` 携带固定错误，对应 `result.isError = true`，不给出可执行的 `Operation` |

`arguments` 省略等同于空对象。`list_servers` 无参数，`get_status`、`exec_command`、`list_files` 都要求 `arguments.serverId`。目标 `serverId` 上限 128 个 UTF-8 字节，目录路径上限 4096 字节，缺省路径为 `.`。命令仅接受原有九条静态字面量，调用者不能通过附加参数声明授权。错误消息不拼接方法名、工具名、参数值或目标详情。

**授权顺序**　按源码核对，列表仍由 `shared_profiles` 过滤。其他工具先校验参数，再解析路径、校验整条路径授权，最后才建立连接并核对指纹。工具参数校验成功不授予访问权。现有服务在已知工具失败后仍可能为审计查找目标。测试覆盖了 `check_access` 三个条件的八种组合，七种拒绝均返回同一固定消息。

## 本工作树验证

使用 Rust 和 Cargo 1.101.0，所有新增用例使用内存假数据。在工作树根目录串行执行。

```bash
export CARGO_HOME="$HOME/workspace/ssh-ops-client/.local/cargo"
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1
export CARGO_NET_OFFLINE=true RAYON_NUM_THREADS=1
cargo test -p ops-core --offline --locked --test mcp_hardening
cargo build -p ops-core --offline --locked
cargo test -p ops-core --offline --locked
```

基线 43 项通过、1 项忽略。在原实现上运行首批 3 项回归，2 项通过、1 项失败，复现未知工具带 `serverId` 返回「工具或参数名无效」。修复后首批 3 项均通过。

| 最终验证 | 实测结果 |
| --- | --- |
| 专项集成测试 | 20/20 通过，含保留重复键的输入、禁止提前读取参数的断言、UTF-8 临界值与超长参数 |
| 离线构建 | 退出 0 |
| 完整 `ops-core` 测试 | 单元 43 通过、1 忽略，集成 20 通过，文档测试 0 项。合计 **63 通过、0 失败、1 忽略**，专项已计入 |
| Git 空白检查 | `git diff --check` 通过，两个新增文件另用 `git diff --no-index --check` 检查通过 |

分帧测试用内存字节流验证含 LF 恰好 1 MiB 的一行，以及多出 1 字节和需要继续丢弃行尾的两种超限情况。两次超限后都能完整读取下一条 `ping`。协议判定测试直接传入解码后的值。

未启用 `status::tests::local_linux_sample`。当前工具链未安装 `rustfmt`，未执行自动格式化。未运行 `ops-mcp` 子进程、`ops-ssh`、前端或浏览器回归。原生桌面、外部 MCP 客户端、真实主机和跳板、真实数据库均未验收。
