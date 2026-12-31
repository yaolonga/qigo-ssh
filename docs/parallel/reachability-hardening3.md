# 第三十四轮 · 连通性检测加固（三）

分支 `parallel/reachability-hardening3`，基线 `fe2d9aa`。改动限于[连通性模块](../../crates/ops-ssh/src/reachability.rs)、[本轮集成测试](../../crates/ops-ssh/tests/reachability_hardening3.rs)和本文。

[第一轮](reachability-hardening.md)已有第一跳、端口、地址去重和错误分类测试，[第二轮](reachability-hardening2.md)已有名称标签、IPv6、超时和分档测试。沿用默认 3 秒、最长 10 秒、并发 4 项和原有六个 JSON 字段。未增加写操作、远端命令或依赖。

## 本轮修正

- **入口显示名**　`Profile::reachability_budget` 先校验主机和端口，再校验数字地址和将要返回的 `checkedName`，最后计算预算。零预算也执行校验。名称按原文计入 128 个 UTF-8 字节，保留首尾空格、组合音标和含连接符的表情。拒绝空白、只有连接符或变体选择符的名称，以及含控制字符、行段分隔符、双向控制符或进程面板同类不可见格式字符的名称。检测层固定提示「检测入口名称无效」。已保存的名称不会被改写，部分先前可用的含隐藏字符的入口需要改名才能检测。
- **截断的数字地址**　其他各段均为数字形式时，单独的 `0x` 或 `0X` 也按残缺数字处理。此类入口须通过标准 IPv4 校验。含普通名称段的 `0x.invalid` 仍可使用。
- **解析结果**　把原有地址尝试逻辑提取为 Rust 方法 `Reachability::probe_resolved`。它接收已有解析结果、截止时间和连接回调。桌面仍只调用原有的路由检测。到期后连第一条地址都不取，空列表和解析错误也优先返回超时。第二轮在接收结果时的到期检查继续保留。
- **重复地址**　IPv6 去重键忽略流信息，保留地址、端口与作用域。回调拿到首次出现的原地址。同一接口上的重复项不会覆盖最后一个不同端点的错误，不同接口上的链路本地地址仍分别尝试。
- **并发名额**　仅在计数小于 4 时原子加一，第 5 项直接失败。保留工作线程退出时释放名额的约定，调用方超时不会提前释放仍在解析的线程所占的名额。

## 补测边界

模块没有远端文本输出或 SSH 握手。新增测试使用内存中的假入口、地址迭代器和 I/O 错误，连接回调不创建套接字。

| 边界 | 实际检查 |
| --- | --- |
| 空与异常结果 | 模拟空地址、解析中断、提前结束、无效数据、空诊断、含控制字符的超长诊断。期限内按错误来源和类别返回 `dns` 或 `other`，不从诊断文字推测状态。到期后禁止取下一条或调用连接回调 |
| 编码与长度 | 假入口 JSON 在每个字节处截断，另测未配对代理项、转义控制字符、转义后重名的字段。名称含中文和连写表情时恰好 128 字节通过，追加一个空格到 129 字节失败 |
| 重复项 | 流信息不同而作用域相同的 IPv6 地址仅尝试一次。连续 4,096 个相同答案后仍能找到不同作用域的成功项，成功后不再读取尾项 |
| 数值 | 原始 JSON 端口覆盖负零、负数、指数下溢、近似整数的小数、65535/65536、超过 `u64` 的整数和 800 位数字。模拟毫秒数在 `u64::MAX` 前一位、到界及多一时检查饱和与序列化 |
| 并发 | 使用独立计数器验证第 4 项成功、第 5 项失败、释放后可重用和计数到 `usize::MAX` 不回绕 |

## 离线验证

Cargo 和 rustc 均为 1.101.0。仅借用主线 `.local/cargo/registry` 的离线缓存和索引，构建、临时目录和假数据均在本工作树的 `target/` 下。以下命令从干净工作树根目录执行。

```bash
set -eo pipefail
export PATH="$HOME/.cargo/bin:$PATH" RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
registry=/home/hatch/workspace/ssh-ops-client/.local/cargo/registry
export CARGO_HOME="$PWD/target/cargo-home" CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$TMPDIR" "$HOME" "$CARGO_HOME/registry"
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test reachability_hardening --test reachability_hardening2
cargo test --manifest-path "$manifest" --offline --locked --test reachability_hardening3
cargo test --manifest-path "$manifest" --offline --locked --lib reachability::tests:: -- --test-threads=1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

前两轮集成测试 16/16 通过。接通模拟回调后，首批新增测试 4/10 通过，6 项失败，复现了名称校验缺失、截断数字地址、到期空响应和 IPv6 重复尝试问题。修正后 10/10 通过，再补充编码和错误优先级测试，最终新增集成测试 12/12 通过。

| 本工作树验证 | 实测结果 |
| --- | --- |
| 连通性专项 | 单元 15、三轮集成分别 8、8、12，共 **43/43 通过**。新增 2 项单元、12 项集成，均已计入整包 |
| `ops-ssh` 整包 | 单元 157、40 组集成 465、文档 1，共 **623/623 通过**，0 失败、0 忽略、0 过滤，退出码 0 |
| 离线开发构建 | 通过，退出码 0 |

整包保留既有本机回环与套接字对测试。未实际解析外部主机或建立远端连接。原生桌面、真实主机、真实跳板和真实数据库均未验收。未运行浏览器回归。当前工具链没有安装 rustfmt，未运行自动格式检查。
