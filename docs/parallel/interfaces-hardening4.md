# 第三十六轮 · 网络接口解析加固（四）

分支 `parallel/interfaces-hardening4`，基线 `e2789ec`。改动限于[网络接口解析器及读取单测](../../crates/ops-ssh/src/interfaces.rs)、[第四轮集成测试](../../crates/ops-ssh/tests/interfaces_hardening4.rs)和本文。

## 本轮新增检查

[第一轮](interfaces-hardening.md)已覆盖主名、索引、地址、重复键和快照限额，[第二轮](interfaces-hardening2.md)覆盖 IPv6、MTU 和收发计数，[第三轮](interfaces-hardening3.md)覆盖字符边界截断、发送队列长度和地址有效期。本轮沿用只读命令 `env LC_ALL=C ip -j address show`。新测试仅使用内存中的假输出、退出码和模拟读取错误。

| 边界 | 处理与验证 |
| --- | --- |
| 别名与重复条目 | 接口层 `altnames` 可以省略或为空数组。出现时必须是字符串数组。主名与别名在同一快照内按 JSON 解码后的原文区分大小写并判重，覆盖自身、前后接口和同一数组内的冲突。1,024 个接口各带一个别名且引用同一链路时仍只返回 1,024 行。地址原有的顺序和重复项保留 |
| 超长字段 | Linux 的 `IFNAMSIZ` 和 `ALTIFNAMSIZ` 含末尾 NUL，主名最多 15 字节，别名最多 127 字节。用原文和转义代理对检查别名的 127、128 字节分界，另测 128 KiB 的单个别名。转义后的链路类型和本地地址分别检查解码后 32/33、45/46 字节 |
| Unicode | 与本 crate 的服务日志一致，主名、别名、附加字段的键和字符串值、收发计数键增查 U+17B4–U+17B5 和 U+13430–U+1343F 共 18 个码点。逐一检查原文与转义，保留相邻字符。另逐个检查 260 个变体选择符，单独或仅与其他选择符组成名称时拒绝，附在文字后原样保留 |
| 数值与字段层级 | 接口的 `link_index` 和地址的 `metric` 可省略。出现时仅接受 0 至 4,294,967,295 的 JSON 整数。覆盖最大值加一、超出 64 位的整数、负数、负零、浮点数、指数、错误类型及转义重复键。其他层级的同名字段仍按附加字段处理。链路引用可能来自其他命名空间，允许重复或未出现在本批中的索引 |
| 空响应与截断 | 512 KiB 全换行或缺右括号均失败，最后一个字节刚好闭合空数组则返回零行，超出 1 字节即拒绝。字节读取单测覆盖第二个接口名内两到四字节字符的全部 6 个内部截断点，以及空流、半个数组、完整空数组和完整非空数组后发生的超时或异常 EOF |

整批校验通过后仍只返回 `name`、`up`、`operState`、`mac`、`ipv4`、`ipv6`。没有新增采集、写操作或 IPC 字段。

## 本工作树验证

改动前前三轮集成测试 **41/41 通过**。首批新增集成测试 **3/9 通过，6 项失败**，复现了错误别名类型、长度超限、名称冲突、不可见字符、仅含变体选择符的主名和负链路索引被接受。修正后 **9/9 通过**。补充满额接口和转义字段长度测试后，新增集成 **11/11 通过**。接口单元测试 **13/13 通过**，单跑时过滤其他 157 项。

| 检查 | 实测结果 |
| --- | --- |
| 接口专项 | 单元 13，四轮集成依次为 14、14、13、11，共 **65/65 通过**，已计入整包 |
| `ops-ssh` 整包 | 单元 170、48 个集成测试目标共 559、文档测试 1，共 **730/730 通过**，0 失败、0 忽略、0 过滤，退出码 0 |
| 离线开发构建 | `cargo build` 通过，退出码 0 |

在工作树根目录使用 Rust 与 Cargo 1.101.0，单并发复用主线 Cargo 离线缓存。复验命令如下。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$HOME/workspace/ssh-ops-client/.local/cargo" CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$HOME" "$TMPDIR"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test interfaces_hardening4 -- --test-threads=1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --lib interfaces::tests:: -- --test-threads=1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

整包含既有本机回环测试。未运行浏览器回归。原生桌面、Windows 真机、真实主机、实际远端 `ip` 输出和真实数据库均未验收。stable 工具链未安装 `rustfmt`，未安装额外组件。
