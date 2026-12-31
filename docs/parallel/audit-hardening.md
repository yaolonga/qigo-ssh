# 第二十九轮 · ops-ssh 审计日志加固

分支 `parallel/audit-hardening`。在[共享审计模块](../../crates/ops-ssh/src/audit.rs)实现，沿用[第二十五轮](audit-store-hardening.md)已有的[集成测试文件](../../crates/ops-ssh/tests/audit_hardening.rs)，保留原 12 项。日志文件名、轮转、锁和 JSON 字段不变。

## 记录与查询

- `audit.jsonl` 和 `audit.jsonl.1` 每行一个对象。快照的 `path`、`sizeBytes` 指当前文件，`events` 合并两代各自末尾 5 MiB 内的完整记录。空文件、缺失或只有坏行时该代贡献零条。读取时只处理快照，不改写原日志。
- 写入包含 `timestamp`、`source`、`processId`、`category`、`action`、`serverId`、`serverName`、`success`、`summary`。两项连接字段可为 null。另有按需写入的 `fileName`、`sizeBytes`、`snippetName`、`tool`、`command`、`durationMs`。行中多出 `error` 等未知字段会跳过整行。
- `Event::source_key()` 与[前端来源分组](../../src/auditFilter.ts)对齐。只有精确小写 `mcp` 归 MCP，其他有效来源含空串、大小写变体和带空格的值均归桌面端。类别独立，快照保留原始来源，分组键不增加序列化字段。
- Rust 按 Unix 毫秒稳定降序，同毫秒先当前代、各代后追加者在前。回拨后仍按时间值排，完全重复的事件逐条保留。前端按来源、类别、动作、结果、时间和关键词取交集，默认沿用读取顺序，[显式排序](../../src/auditSort.ts)按时间、类别或结果稳定排序。前端只读核对。

## 边界处理

| 项目 | 行为 |
| --- | --- |
| 时间 | 写入时纪元前取 0，超出 JavaScript Date 上界取 8,640,000,000,000,000。读取只接受此闭区间的无符号整数毫秒。用固定值模拟回拨和两代同毫秒，无需改变系统时间。MCP 耗时超出 `u64` 取上限。 |
| 文本 | 复用 crate 的控制字符、行段分隔符和双向控制符检查，另拦 U+200B、U+2060、U+FEFF。保留中文、组合字符、阿拉伯文和含 U+200D 的组合表情。写入动作来自枚举。读取时来源、类别、动作或摘要含不安全文本就跳过该行，类别、动作和摘要也不能全为空白。非法可选标签单独省略。 |
| 字节上限 | 来源、类别和动作各限 128 个 UTF-8 字节，超长跳过该行，避免截短后误匹配。单个连接 ID、连接名、规则名和片段名仍各限 128 字节，SFTP 文件名限 1,024 字节，超长整项省略。读取普通摘要超过 1,024 字节时，在完整 UTF-8 字符边界截断，末尾加 `…`，总长含省略号。 |
| 旧名单 | 广播目标列表和 OpenSSH 导入摘要仍可读取窗口内超过 64 KiB 的旧值。新写入继续执行 64 KiB 预算，超限时广播省略两列，导入只留计数。 |
| 失败与隐私 | 记录操作结果和固定说明，不带原始错误。快照只为 MCP 来源保留工具相关字段，未知工具归 `unknown`，仅 `exec_command` 可保留精确命中白名单的命令。创建和替换清空临时文件失败时只传递 I/O 错误类别。 |

对文本先检查再截断。大小写不敏感地拦截指纹、私钥及部分显式凭据标记（如 `password=`、`token=`）。这只能覆盖已知形式，也可能误拦含标记的普通名称。日志为本机明文，无法保证识别任意自由文本中的秘密或防止改写，请勿在可记录的名称中填写敏感信息。

## 离线验证

从本 worktree 根目录执行，使用主线 Cargo 缓存。编译产物、临时目录及假数据均在本 worktree 的 `target/`。

```bash
set -eo pipefail
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked -- --quiet
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

原审计基线 17 + 12 项通过。首次新增 8 项后，`audit_hardening` 为 15 通过、5 失败，复现了空白摘要、不安全写入标签、读取时未检查的文本、过长字段和未经白名单校验的 MCP 元数据。修复后又补测来源分组和显式凭据标记。

| 最终整包复验 | 通过 | 说明 |
| --- | ---: | --- |
| 单元测试 | 143 | 含新增写入时间边界 1 项 |
| `tests/audit.rs` | 17 | 原审计集成 |
| `tests/audit_hardening.rs` | 22 | 保留 12 项，本轮新增 10 项 |
| 其他集成测试 | 211 | 其余 19 个测试文件 |
| 文档测试 | 1 | `ops_ssh` |
| **合计** | **394** | **0 失败、0 忽略、0 过滤** |

离线开发构建（`dev`）通过。仅在 Linux 上验证 `ops-ssh`，未跑全量浏览器回归。原生桌面、Windows 真机、真实主机和真实数据库均未验收。
