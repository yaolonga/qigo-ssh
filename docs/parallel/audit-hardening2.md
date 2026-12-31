# 第三十二轮 · ops-ssh 审计记录读取第二轮加固

分支 `parallel/audit-hardening2`。本轮只处理审计快照的读取和校验，保留既有 JSONL 字段、文件名、轮转和尽力写入约定。未增加新的审计写入动作，也未修改审计文件格式。

## 对照既有边界后的补充

上一轮[审计日志加固](audit-hardening.md)已经覆盖单行坏 JSON、非法 UTF-8、无换行末行、时间回拨、普通摘要 UTF-8 截断、批量名单上限和显式凭据标记。本轮补上跨代混合记录及重复字段等读取组合，并把每项边界集中到独立的 `audit_hardening2` 集成测试。

| 场景 | 当前行为 | 新增覆盖 |
| --- | --- | --- |
| 坏行和截断行 | 每行独立解码。残缺 JSON、非法 UTF-8、位置数组和截断尾行只丢弃自身，后续完整行继续读取。读取不会修写原文件 | `damaged_and_truncated_rows_are_local_and_read_is_non_mutating` |
| 超长字段 | 普通摘要在完整 UTF-8 字符边界截到 1,024 字节并加 `…`。来源、类别和动作超限时丢弃整行。连接标识、文件名和片段名超限时整项省略 | `ordinary_long_summary_truncates_at_utf8_boundary_and_long_labels_drop_whole` |
| 异常时间戳 | 只接受 0 至 `8_640_000_000_000_000` 的无符号整数毫秒。负数、浮点、布尔、空值、字符串和上界外的值只影响所在行。有效上界、纪元和回拨记录仍按时间降序保留 | `abnormal_timestamps_are_skipped_while_valid_extremes_and_rollback_survive` |
| 敏感字段 | 扩展大小写不敏感的密码、令牌、密钥、授权和秘密标记。可选字段单独省略，摘要等必需文本含标记时丢弃整行。MCP 命令继续经过静态白名单 | `sensitive_optional_fields_are_omitted_and_sensitive_rows_are_rejected` |
| 空文件和混合版本 | 当前代为空时仍读取上一代。缺少可选字段的旧行、含 MCP 可选字段的新行和未知字段行逐行独立处理，未知字段行跳过 | `empty_current_file_and_mixed_legacy_rows_do_not_hide_each_other` |
| 重复字段 | 顶层 JSON 字段重复时丢弃整行，避免后出现的值覆盖脱敏、来源或时间校验 | `duplicate_fields_cannot_bypass_row_validation_or_redaction` |
| 不新增写操作 | 读取快照不追加事件、不轮转、不创建上一代文件。锁文件仍沿用既有读取锁机制 | `read_does_not_create_a_new_event_or_rotate_generations` |

新增实现位于 [`crates/ops-ssh/src/audit.rs`](../../crates/ops-ssh/src/audit.rs)。读取先拒绝重复顶层键，再按原有 `deny_unknown_fields` 规则解码，因此未知版本字段不会被误当作当前字段。测试只写入临时目录中的虚构 JSONL 字节，不连接主机、数据库或 MCP 服务。

## 离线验证

使用主线 Cargo 缓存，构建并行度为 1，测试线程为 1，产物和临时目录位于本 worktree 的 `target/`。仅运行 `ops-ssh` crate。

```sh
set -eo pipefail
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

专项测试 7/7 通过。完整命令实际结果如下。

| 检查 | 通过 | 失败 | 忽略/过滤 | 说明 |
| --- | ---: | ---: | ---: | --- |
| `ops-ssh` 单元测试 | 153 | 0 | 0 | `cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked` |
| `tests/audit.rs` | 17 | 0 | 0 | 原审计集成测试 |
| `tests/audit_hardening.rs` | 22 | 0 | 0 | 上一轮审计加固 |
| `tests/audit_hardening2.rs` | 7 | 0 | 0 | 本轮新增 |
| 其他集成测试 | 328 | 0 | 0 | 同一 crate |
| 文档测试 | 1 | 0 | 0 | 同一 crate |
| **合计** | **528** | **0** | **0** | 无失败、忽略或过滤 |

`cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked` 实际通过，`dev` 构建退出码为 0。原生桌面、Windows 真机、真实主机、真实数据库和全量浏览器回归仍未验收。

`cargo fmt --check` 未能运行，因为当前 stable toolchain 未安装 `cargo-fmt`。本轮没有安装系统组件，源码已通过编译和测试。
