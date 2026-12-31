# 第二十七轮 · 进程列表解析加固

`Remote::list_processes` 与假数据集成测试共用 `Process::parse_output(&str, i32)`。该入口只解析内存中的 UTF-8 文本和退出码。远端仍用固定的 procps-ng 查询，只取 `comm`，不请求 `args`。读取层继续拒绝非 UTF-8 字节。

## 本轮改动

- 表头和每条数据行各限 **1,024 个 UTF-8 字节**。去掉分隔用的 LF 后、剥离填充空格前计长。九列内容按各字段上限相加不足 400 字节，剩余空间留给对齐。单行超限即整批失败。
- 在原有控制字符、行段分隔符和双向文本控制符检查之外，拒绝零宽空格（U+200B）、单词连接符（U+2060）和 BOM（U+FEFF）。保留文字和组合表情中的零宽连接符（U+200D）。
- 错误仍用固定中文提示，不回显远端文本。桌面审计仍只传固定动作、已识别的连接目标和成败，不写入查询命令、远端 PID、用户、进程名、快照或诊断原文。

## 核对的既有规则

| 边界 | 预期 |
| --- | --- |
| 空列表 | 仅退出码为零且只有完整九列表头和行尾 LF 时返回空列表。空白输出、表头错位、空数据行、末行截断或非零退出均失败 |
| 用户和进程名 | 仅用 ASCII 空格分隔前八列。用户限 64 字节，进程名限 255 字节，保留内部连续空格、尾空格和 Unicode，按输入顺序返回 |
| CPU 和内存 | 非负 ASCII 十进制，整数部分 1 至 8 位，可带一位小数。拒绝符号、指数、非数字及非有限值。CPU 可超过 100%，内存最多 100% |
| PID 和父 PID | 最多 10 位 ASCII 数字，最大 2,147,483,647。仅父 PID 可以为零。按数值检查重复 PID，前导零和间隔行不影响判定 |
| RSS、状态和时长 | RSS 以 KiB 计，最多 16 位且小于 2⁵³。保留原始 `STAT`，状态后最多 6 个不重复的合法标记。时长检查时分秒范围，天数最多 8 位 |
| 快照 | 合并输出最多 512 KiB，表头以外最多 2,048 行。任一行失败均不返回前面的有效行 |

## 离线验证

从 worktree 根目录使用项目已有 Cargo 缓存，编译产物、临时目录和测试数据隔离在本 worktree 的 `target/`。新增测试只构造假输出，不执行本机或远端的进程查询。

```bash
export PATH="$HOME/.cargo/bin:$PATH" RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test processes_hardening
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

只接入解析入口时，新增集成测试通过 9 项，超长填充和零宽空格两项失败。加固后 **11/11 通过**。单行验证覆盖 1,024 和 1,025 字节。总量验证用 2,048 行各 256 字节的模拟输出（含表头和 LF）达到 512 KiB，再独立检查多一字节和多一条进程的情况。

| 本工作树检查 | 实际结果 |
| --- | --- |
| `ops-ssh` 单元测试 | 134/134 通过，含进程模块 8 项 |
| `ops-ssh` 集成测试 | 155/155 通过，含新增 11 项和既有进程审计检查 |
| 文档测试 | 1/1 通过 |
| 全 crate 合计 | **290/290 通过，0 失败，0 忽略** |
| 离线开发构建 | 通过，退出码 0 |

仅验证本 crate。未运行浏览器回归，原生桌面、真实主机上的 procps-ng 输出及真实数据库均未验收。
