# 第三十三轮 · 网络接口解析加固（三）

分支 `parallel/interfaces-hardening3`，基线 `b9ca303`。仅涉及[接口解析器](../../crates/ops-ssh/src/interfaces.rs)、[新增集成测试](../../crates/ops-ssh/tests/interfaces_hardening3.rs)和本文。

## 本轮范围

[第一轮](interfaces-hardening.md)已检查快照与地址条数、接口标识、标志、链路地址和重复键。[第二轮](interfaces-hardening2.md)增加 IPv6、不可见字符、MTU 和收发计数检查。本轮沿用固定的只读命令 `env LC_ALL=C ip -j address show`。新增测试只向 `NetworkInterface::parse_output` 传入内存中的假输出和退出码。

| 边界 | 本轮补测 |
| --- | --- |
| 异常与截断 | 多行样本含两个接口、双栈地址、中文、JSON 代理对、转义引号和整数。对所有 397 个 UTF-8 字符边界上的不完整前缀逐一检查，不能只返回前一条有效记录。完整数组后拼接半截数组、其他 JSON 值或诊断文字也须整批失败 |
| 空输出 | 区分空响应、只有半个数组、含空字符串的数组与单独的空数组。检查空数组接在其他快照之前或之后、极端非零退出码、成功读取空数组后再次读取正常快照 |
| Unicode 与控制字符 | 对照原字符和 JSON 转义，检查接口名、地址附加字段键及嵌套值、计数键。畸形代理对和无效转义一并拒绝。保留普通组合重音、补充平面汉字和不同 Unicode 拼写 |
| 长字段 | 64 个转义代理对在解码后恰为 256 个 UTF-8 字节，地址附加字段的键和值各多 1 字节均失败。单独加长接口名、标志、链路状态、链路类型、链路地址、地址族或本地 IP，整份未超 512 KiB 仍须失败 |
| 重复项 | 检查转义后与原文相同的标志、队列长度和地址有效期键、补充平面字符键。相同键可以出现在不同对象中。沿用按族保留重复地址的约定 |
| 数值 | 原始 JSON 保留负零、负数、越界整数和小数的写法。检查接口索引及前缀不能因窄化、舍入或下溢变成合法值，另检查发送队列长度和地址有效期 |

## 修正

改动前，前两轮集成测试 **28/28 通过**。新增测试首跑 **9/13 通过，4 项失败**，复现了接口名和附加字段键接受 U+034F，以及接口发送队列长度接受负值和 `null`。改动后新增专项 **13/13 通过**。

- 接口名、附加字段的键和字符串值、收发计数键在 JSON 解码后新增拒绝 U+034F、U+1D173–U+1D17A、U+E0001、U+E0020–U+E007F，范围与本 crate 已有的日志检查一致。先验证接口名的 15 字节上限，再复制名称判重，避免为超长名称额外分配同样大小的副本。
- 接口层 `txqlen` 以及每条 `addr_info` 内的 `valid_life_time`、`preferred_life_time` 可各自省略。出现时须为 0 至 4,294,967,295 的无符号 JSON 整数，允许表示永久有效的最大值。拒绝负数、溢出、浮点和指数写法、字符串、布尔值、空值与容器。其他层级的同名附加字段仍按普通元数据处理。
- 仅检查数值表示，不计算到期时间或推断两种有效期的先后关系。返回字段仍为 `name`、`up`、`operState`、`mac`、`ipv4`、`ipv6`，没有新增采集、写操作或 IPC 字段。

## 本工作树验证

在工作树根目录复用主线离线缓存，构建产物、临时目录和测试数据均位于本工作树的 `target/`。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$HOME/workspace/ssh-ops-client/.local/cargo" CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$HOME" "$TMPDIR"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test interfaces_hardening --test interfaces_hardening2 -- --test-threads=1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test interfaces_hardening3 -- --test-threads=1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 检查 | 实测结果 |
| --- | --- |
| 接口专项 | 单元 11、三轮集成分别 14、14、13，共 **52/52 通过**，已计入整包结果 |
| `ops-ssh` 完整测试 | 单元 153、36 个文件的集成测试 423、文档测试 1，共 **577/577 通过**，0 失败、0 忽略、0 过滤，退出码 0 |
| `cargo build` 离线开发构建 | 通过，退出码 0 |

未运行浏览器回归。原生桌面、真实主机、实际远端 `ip` 输出和真实数据库均未验收。stable 工具链缺少 rustfmt，未安装额外组件。
