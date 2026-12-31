# 第二十七轮 · 网络接口解析加固

分支 `parallel/interfaces-hardening`。本路只涉及 [interfaces.rs](../../crates/ops-ssh/src/interfaces.rs)、[集成测试](../../crates/ops-ssh/tests/interfaces_hardening.rs) 和本文。

## 输入与返回值

桌面端 `Remote::list_interfaces` 沿用已有连接和固定命令 `env LC_ALL=C ip -j address show`。合并输出经过字节上限和 UTF-8 校验后，与集成测试共用 `NetworkInterface::parse_output(&str, i32)`。这个入口只读取传入的文本和退出码。所有集成样本都在内存中构造。

| 情形 | 处理 |
| --- | --- |
| 空输出、截断、混入诊断、非零退出 | 整批失败，错误不回显原文。仅成功返回的空数组 `[]` 表示零接口 |
| 无地址 | 保留 `addr_info: []` 的接口，两族均返回空数组。缺失或为 `null` 的 `addr_info` 无效 |
| 状态 | 管理状态 `up` 仅取决于 `flags` 是否含 `UP`，`operState` 独立保留链路状态 |
| IPv4、IPv6 | `inet`、`inet6` 分别匹配本地地址和 0–32、0–128 的整数前缀。每族保留拼写、顺序及重复条目，IPv4 映射的 IPv6 地址归 IPv6 |
| 链路地址 | 缺失时返回空 MAC。以太网要求六组两位 ASCII 十六进制数，冒号分隔。回环占位地址、隧道 IP 和 20 字节 InfiniBand 地址不显示为 MAC |
| 接口标识 | 正整数索引和解码后的名称分别唯一，名称区分大小写。允许 `eth0.42`、`veth-0@if7` 和中文。拒绝空名、`.`、`..`、斜杠、冒号、空白和超过 15 个 UTF-8 字节的名称 |
| 大快照 | 紧凑 JSON 可整份落在一行，单行和多行共用 512 KiB 总上限。最多 1,024 个接口，每接口两族合计最多 128 条。额外字段的键和字符串值分别最多 256 个 UTF-8 字节 |

测试中多项异常放在有效接口或地址之后，核对后续错误会使整批失败。输出仍只包含 `name`、`up`、`operState`、`mac`、`ipv4`、`ipv6`。

## 修正与复验

首次运行 13 项新集成测试，11 项通过、2 项失败。两项失败分别复现了含零宽空格的接口名被接受、InfiniBand 误收 IP 地址。

- 接口名、额外字段的键和字符串值在 JSON 解码后统一校验。除控制字符、行分隔符和双向控制符外，也拒绝 U+200B 至 U+200D、U+2060 和 U+FEFF。原文与 JSON 转义写法都覆盖，重复键也按解码后的文本判断。
- 先检查以太网、回环和 InfiniBand 的固定地址长度与格式，再处理其他链路可能使用的 IP 地址。InfiniBand 提供地址时必须有 20 组两位十六进制数。
- `flags` 读取时逐项检查，遇到重复、未知或超过 32 个标志即拒绝，避免先保存整份超长数组。新增一项覆盖 32,768 个重复标志、空标志、七种链路状态和额外 `up` 字段的测试。修正后专项测试 **14/14 通过**。

## 本工作树验证

在工作树根目录使用项目已有的 Cargo 离线缓存，构建与测试均限制为单并发。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$HOME/workspace/ssh-ops-client/.local/cargo"
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1
export RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test interfaces_hardening
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --quiet
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --lib interfaces::tests::
```

| 检查 | 实际结果 |
| --- | ---: |
| `ops-ssh` 单元测试 | 134/134 通过，含接口 11 项 |
| `ops-ssh` 集成测试 | 158/158 通过，含新增接口 14 项 |
| `ops-ssh` 文档测试 | 1/1 通过 |
| 本 crate 合计，专项复跑不重复计数 | **293/293 通过，0 失败，0 忽略** |
| `cargo build` 离线开发构建 | 退出码 0 |

原生桌面、真实主机、实际远端 `ip` 输出和真实数据库均未验收。未运行浏览器回归。当前 stable 工具链缺少 rustfmt，未安装组件。
