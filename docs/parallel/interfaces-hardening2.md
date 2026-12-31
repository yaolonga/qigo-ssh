# 第三十轮 · 网络接口解析加固（二）

分支 `parallel/interfaces-hardening2`，基线 `af994af`。改动限于 [解析器](../../crates/ops-ssh/src/interfaces.rs)、[新增集成测试](../../crates/ops-ssh/tests/interfaces_hardening2.rs)和本文。

## 与上一轮的差异

[上一轮](interfaces-hardening.md)已覆盖空数组与无地址接口、七种链路状态、地址族和前缀、IPv4 映射地址、名称字节上限及解码后判重。本轮沿用 `env LC_ALL=C ip -j address show`，未增加统计采集。测试直接向 `NetworkInterface::parse_output` 传入内存中的假输出和退出码。返回字段仍为 `name`、`up`、`operState`、`mac`、`ipv4`、`ipv6`。

| 边界 | 本轮处理与验证 |
| --- | --- |
| IPv6 | 沿用标准库解析。补测未指定、展开回环、大小写混写、末尾压缩、ULA、链路本地、组播、十六进制映射和点分尾段。拒绝多处压缩、组数或组宽错误、方括号、端口、内嵌前缀、空白和畸形 IPv4 尾段 |
| 接口名 | 保留引号、反斜杠、前导标点和补充平面字符。转义代理对解码后按 UTF-8 检查 15 与 16 字节边界。名称、附加字段键及字符串值新增拒绝 U+00AD、U+180E、U+2061–2064、U+206A–206F、U+FFF9–FFFB，防止不可见字符混淆标识 |
| MTU | 接口层 `mtu` 可省略，提供时要求非零 `u32` 整数，允许 65536。检查字段表示范围，不按具体设备推断可用 MTU。零、负值、越界、浮点数、指数、字符串、布尔、空值和容器均使整批失败 |
| 收发计数 | 可选的 `stats`、`stats64` 及各自的 `rx`、`tx` 须为对象。收发对象中的计数分别按 `u32`、`u64` 校验，沿用解码后键判重与 256 字节限制。原始 JSON 覆盖最大值加一和非整数。计数只校验后丢弃 |
| DOWN 与 UNKNOWN | 双栈接口在两种链路状态下都保留两族地址。`RUNNING` 和 `LOWER_UP` 不能代替 `UP`，有 `NO-CARRIER` 也不抵消 `UP`。空值、数值及拼写异常的状态均失败 |
| 空输出 | 补测恰好 512 KiB 的空格、BOM、零宽字符、JSON 空字符串和非零退出时的空响应。命令失败保留对应错误，只有零退出且收到完整空数组才返回零接口 |

**回绕与重置**　两种位宽均按最大值减一、最大值、零、小值的顺序重复读取同一假接口。各次快照独立，不累加、不相减，也不区分回绕与设备重置。未引入流量速率或历史状态。

## 本工作树验证

改动前原集成测试 14/14 通过。首批新增测试 8/13 通过，5 项失败，复现不可见格式字符、异常 MTU、计数溢出、错误计数类型和非对象统计字段被接受。修正后 13/13 通过，随后增加不可见字符混淆字段键的测试。

工作树无独立 `.local/cargo`。按锁文件从项目离线缓存只读复制索引条目和本平台所需的 46 个包到 `target/cargo-offline`。以下命令在工作树根目录使用已准备的缓存，Rust 与 Cargo 均为 1.101.0。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-offline"
export TMPDIR="$PWD/target/tmp" HOME="$PWD/target/home" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true CARGO_INCREMENTAL=0
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
mkdir -p "$HOME" "$TMPDIR"
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test interfaces_hardening --test interfaces_hardening2 -- --test-threads=1
cargo test --manifest-path "$manifest" --offline --locked --lib interfaces::tests:: -- --test-threads=1
cargo test --manifest-path "$manifest" --offline --locked --no-fail-fast -- --test-threads=1
cargo build --manifest-path "$manifest" --offline --locked
```

| 检查 | 实测结果 |
| --- | --- |
| 接口专项 | 单元 11/11、原集成 14/14、新增集成 14/14，共 39/39 通过 |
| `ops-ssh` 完整测试 | 单元 146、24 个文件的集成测试 300、文档测试 1，共 **447/447 通过**，0 失败、0 忽略、0 过滤。已包含接口专项 |
| 离线开发构建 | 通过，退出码 0 |

新增专项只解析假输出。整包既有网络测试使用本机回环。未运行浏览器回归，原生桌面、真实主机、实际远端 `ip` 输出和真实数据库均未验收。当前 stable 工具链缺少 rustfmt，未安装组件。
