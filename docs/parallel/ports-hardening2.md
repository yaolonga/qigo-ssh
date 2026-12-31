# 第三十一轮 · 监听端口解析加固（二）

本路只改 `crates/ops-ssh/src/ports.rs` 和新增的集成测试。测试直接把内存中的 `ss` 假输出交给 `ListeningPort::parse_output`，没有执行远端命令、连接主机或写入端口状态。固定查询、退出码处理、批量失败和资源上限沿用[上一轮](ports-hardening.md)。

## 本轮补充边界

- **IPv6 监听地址**　保留压缩、展开、大小写、IPv4 映射、链路本地地址和接口范围的原文。方括号内外的范围写法继续按地址解析，非法组数、压缩、IPv4 尾段和接口组合会拒绝整批。
- **进程名**　引号内的首尾空格、连续空格、中文、组合字符、标点和表情原样保留。进程名仍按 UTF-8 字节限制，PID 与名称排序后按同一套接字合并重复文件描述。补充拒绝软连字符、蒙古元音分隔符、不可见操作符、过时方向控制符和行内注释格式字符，避免看起来相同的名称混入列表。U+200C 和 U+200D 仍可出现在有效文字或表情中，单独由空白和连接符组成的名称无效。
- **端口号**　复测动态边界 1、1023、1024、49151、49152、65534 和 65535。只接受最多五位 ASCII 十进制，数值为 1–65535，前导零不改变数值。零、溢出、非 ASCII 数字、符号、下划线、服务名和空白均拒绝。
- **未知协议**　只接受 `tcp LISTEN` 与 `udp UNCONN`。`sctp`、`udplite`、`mptcp`、大小写变体、协议状态错配和诊断文本均不能变成监听行。
- **空输出与截断行**　只有成功退出且完整的 `HARBOR_PORTS_END\n` 返回空列表。标记任一字节缺失、标记重复、空输出、仅有换行、有效行截断或结束标记后有数据都会失败。完整行之后的每个 UTF-8 截断位置均按整批失败处理。
- **重复监听归并**　一个套接字的重复文件描述按 `(PID, 名称)` 排序去重，队列、文件描述符和对端不进入返回值。不同套接字即使端点相同仍按输入顺序逐条保留，因此监听计数不会因解析器擅自合并而改变。

## 假输出验证

```sh
export PATH="$HOME/.cargo/bin:$PATH" RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$HOME/workspace/ssh-ops-worktrees/ports-hardening2/target/cargo-home"
export CARGO_TARGET_DIR="$PWD/target" TMPDIR="$CARGO_TARGET_DIR/tmp"
export HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_NET_OFFLINE=true CARGO_INCREMENTAL=0
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
mkdir -p "$TMPDIR" "$HOME"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked \
  --lib ports::tests:: -- --test-threads=1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked \
  --test ports_hardening --test ports_hardening2 -- --test-threads=1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked \
  --quiet -- --test-threads=1
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 检查 | 实测结果 |
| --- | --- |
| 端口模块单元测试 | 10/10 通过 |
| 上一轮与本轮端口集成 | 15/15 + 8/8 通过 |
| `ops-ssh` 全 crate 测试 | 单元 148/148、集成 336/336、文档 1/1，共 485/485 通过 |
| 离线开发构建 | 通过，退出码 0 |

所有新增用例只使用内存假数据。当前 stable 工具链未安装 rustfmt，格式检查未执行。未运行浏览器回归，原生桌面、真实主机、实际 `ss` 版本、真实数据库和真实凭据均未验收。
