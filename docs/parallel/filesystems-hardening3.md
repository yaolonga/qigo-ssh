# 第三十三轮 · 文件系统容量解析第三轮加固

分支 `parallel/filesystems-hardening3`，基线 `b9ca303`。对照[第一轮](filesystems-hardening.md)、[第二轮](filesystems-hardening2.md)和[磁盘查询约定](../../README.md#磁盘查询要求与校验)，本轮仅调整[解析器](../../crates/ops-ssh/src/filesystems.rs)的名称校验。[新增集成测试](../../crates/ops-ssh/tests/filesystems_hardening3.rs)通过 `Filesystem::parse_output` 传入内存假输出，未执行 `df`。固定只读命令、六列格式、错误提示和序列化字段保持不变，未增加写操作。

## 名称校验

挂载点按 UTF-8 原文判重。原校验允许在 `/数据` 末尾加 U+034F，两个字节序列不同的挂载点可能显示成同一名称。来源也存在这个问题。

沿用[日志解析器](journal-hardening2.md)的字符范围，来源和挂载点各增查 106 个码点，包括 U+034F、U+1D173–U+1D17A、U+E0001、U+E0020–U+E007F。任一命中均拒绝整批，不剥离字符或归一化路径。合法名称若使用这些排版控制符或含标签字符的旗帜表情，也会被拒绝。

## 新增边界

| 场景 | 假输出与预期 |
| --- | --- |
| Unicode 与控制字符 | 逐个检查新增码点在来源中间和挂载点末尾的情况。相邻组合符、音乐符号及 U+FE0F、U+E0100 变体选择符按原文保留。记录分隔符和 C1 控制符出现在行首、数字前或路径尾均失败 |
| 空输出 | 空串、仅空白或仅 BOM 加换行时，超时和其他非零退出码仍返回对应的固定提示。表头与标记间的空白行不能充当记录 |
| 异常与截断 | 来源或路径可以包含标记文本。中途出现独立标记、标记断行、标记后又接截断的快照均失败。路径缩短后仍满足完整协议的情况仍无法识别 |
| 字段与重复项 | 四字节字符恰好占满 4096 字节时完整保留，越界 1 字节失败。第 2048 行与首行挂载点仅末字节不同可并存，完全相同时即使容量变化也拒绝整批 |
| 数值 | 三列容量和使用率均检查符号、超出安全整数范围的值、64 位整数边界和 12 KiB 连续零。总量为最大安全整数时，已用加可用多 1 KiB 合法，多 2 KiB 失败 |

## 本工作树验证

Rust/Cargo 1.101.0。仅借用主线 Cargo 的离线包缓存和索引，独立的 Cargo 主目录、构建产物、假数据目录与测试主目录均位于本工作树的 `target/`。在工作树根目录执行以下命令。

```sh
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
registry="$HOME/workspace/ssh-ops-client/.local/cargo/registry"
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-home"
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$TMPDIR" "$HOME" "$CARGO_HOME/registry"
# 仅首次准备缓存链接时执行
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_NET_OFFLINE=true CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test filesystems_hardening3
cargo test --manifest-path "$manifest" --offline --locked --lib filesystems::tests::
cargo test --manifest-path "$manifest" --offline --locked
cargo build --manifest-path "$manifest" --offline --locked
```

| 检查 | 实测结果 |
| --- | --- |
| 新增集成测试 | 10/10 通过 |
| 文件系统单元测试 | 10/10 通过，按模块筛选时过滤 143 项 |
| 前两轮文件系统集成测试 | 在整包运行中分别通过 14/14、10/10 |
| 整包单元测试 | 153/153 通过 |
| 整包集成测试 | 36 组，420/420 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计，含文件系统专项 | **574/574 通过**，失败、忽略、过滤均为 0 |
| 离线开发构建 | 通过，退出码 0 |

中断前的原实现专项运行未取得完整结果，不统计修复前通过数。整包沿用已有的本机回环测试。当前工具链未安装 `rustfmt`。未跑浏览器回归或 Tauri 构建，原生桌面、真实主机及实际 `df` 输出、真实数据库均未验收。
