# 第二十五轮 · ops-ssh 审计存储加固

分支 `parallel/audit-store-hardening`。本轮核对了 [审计存储](../../crates/ops-ssh/src/audit.rs) 和[原有审计测试](../../crates/ops-ssh/tests/audit.rs)，新增[边界集成测试](../../crates/ops-ssh/tests/audit_hardening.rs)。桌面端与 MCP 仍共用原有事件字段、文件名和独立文件锁。

## 写入、读取与保留

| 边界 | 本轮核对与改动 |
| --- | --- |
| 尽力写入 | `record` 在加锁前生成 JSON 行，追加失败不改变主操作结果。主动 `read` 和 `clear` 向调用方返回 I/O 错误。普通追加没有逐条同步到磁盘，强制退出仍可能丢记录。 |
| 锁竞争 | 追加、轮转、取两代快照和清空共用 `audit.lock`。继续使用单调时钟计时，每次等待最多 2 毫秒，本轮将等待限制到剩余时间，达到 500 毫秒后停止重试。主动操作返回 `TimedOut`，被动记录放弃该条。该时限只约束锁竞争，文件系统 I/O 和线程调度仍会影响实际耗时。 |
| 文件与目录 | 首次加锁会创建缺失的父目录和锁文件。读取时缺失或空的日志按零条处理，仍独立读取另一代。新建日志和锁文件在 Unix 上使用 `0600`。日志或锁路径已被目录、符号链接等占用时，常规文件检查会报错。 |
| 轮转 | 预计大小包含当前字节数、新行的 JSON 转义和结尾换行，以及非空未换行末尾所需的 1 字节。恰好 5 MiB 仍原地追加，多 1 字节即轮转为 `audit.jsonl.1`，仅保留一份旧日志。轮转时新文件直接从事件开始。本轮对大小相加使用饱和运算，单行本身超出 5 MiB 时在轮转前拒绝。 |
| 坏行和截断 | 锁内按代读取字节，锁外按换行分割后逐行解码。跳过无效 UTF-8、残缺 JSON、字段不符、空摘要和越界时间。本轮只接受 JSON 对象，避免 Serde 将位置数组解成事件。末行无换行但对象完整时仍可读，原地追加前补换行隔离残片。 |
| 外部超限 | 每代只解析末尾 5 MiB，多看前面 1 字节判断边界是否恰好为行首。落在行内时丢弃残段。`sizeBytes` 仍为当前文件实际大小。 |
| 时间倒退 | 保留事件的 Unix 毫秒值，早于纪元时写 0。读取保留 0 至 8,640,000,000,000,000 的时间戳，按时间稳定降序排序。同毫秒内当前代在前，各代后追加的在前。用两代假记录模拟回拨，没有调整系统时钟。 |
| 清空 | 在同目录准备并同步含「日志已清空」事件的临时文件，删除上一代后替换当前代。两次文件操作之间仍可能发生 I/O 故障。 |

## 字段与隐私

- 单项连接 ID、连接名、规则名和片段名仍限 128 个 UTF-8 字节。SFTP 只取最后一个路径分量，限 1024 字节。超长时省略整个值，保留操作和结果。
- 本轮对新写入的批量字段采用 **64 KiB** 上限，按 JSON 转义前的 UTF-8 字节计，含分隔符。广播的 ID 列表或名称列表任一超限就同时省略两列，仍统计每个目标的成败。OpenSSH 导入摘要连同计数和名称超限时仅保留导入数、跳过数。两者均不留下部分名单。旧版较长的批量记录仍按原读取窗口解析。
- 终端广播不保存命令原文。MCP 仅为 `exec_command` 保留精确命中只读白名单的静态命令。未识别工具记为 `unknown`。测试核对了未识别输入、参数、目录、指纹及私钥标记不会随这些事件落盘。日志仍是本机明文，不能防篡改，也无法识别用户自行写入普通名称的所有敏感信息。

## 实际验证

修改实现前，原有 `tests/audit.rs` 17 项通过。首批新增测试 8 项通过、3 项失败，分别复现位置数组被接收、广播名单无上限、超大导入事件轮转掉上一代日志。最后一项直接用假名称构造 `Action::ImportSshConfig`，只验证存储层，不代表 OpenSSH 解析器能接受同样大小的输入。

修复后补测了 64 KiB 刚好到界和多 1 字节的两类批量字段、旧版长摘要，以及转义后整行含换行的 5 MiB 临界值。锁竞争测试用独立文件句柄持锁，核对读、清空和记录三次等待、两代内容不变及解锁后恢复。

| 复验项 | 通过 | 说明 |
| --- | ---: | --- |
| 单元测试 | 130 | 含新增的序列化行大小测试 1 项 |
| `tests/audit.rs` | 17 | 原有审计集成测试 |
| `tests/audit_hardening.rs` | 12 | 本轮新增集成测试 |
| 其他 `ops-ssh` 集成测试 | 96 | 同一 crate 的其余 9 个测试文件 |
| 文档测试 | 1 | `ops_ssh` |
| **合计** | **256** | **0 失败、0 忽略、0 过滤** |

`cargo build -p ops-ssh --offline --locked` 通过，使用 dev 构建。根 Cargo 工作区排除了 `ops-ssh`，因此从 worktree 根目录按以下步骤复验。使用主线已有 Cargo 缓存，编译产物和测试临时目录均位于本 worktree 的 `target/`。

```bash
set -eo pipefail
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
cd crates/ops-ssh
cargo test -p ops-ssh --offline --locked
cargo build -p ops-ssh --offline --locked
```

本轮只验证 Linux 上的 `ops-ssh`，使用假数据和项目内临时目录。未跑全量浏览器回归或独立 MCP 子进程回归。原生桌面、Windows 真机、真实主机和真实数据库未验收。
