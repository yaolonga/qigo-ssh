# 第三十九轮 · 文件系统容量解析第五轮加固

分支 `parallel/filesystems-hardening5`，基线 `5187c80`。对照[第四轮记录](filesystems-hardening4.md)和前四轮测试，本轮只调整[文件系统解析器](../../crates/ops-ssh/src/filesystems.rs)的名称检查。固定只读命令、六列格式、容量算法和错误提示保持不变，未增加写操作。

## 复现与修复

原有文件系统单测 **12/12 通过**。[第五轮集成测试](../../crates/ops-ssh/tests/filesystems_hardening5.rs)修复前 **7/9 通过**。两项失败分别复现了仅含 U+115F 的来源和斜杠后仅含 U+115F 的挂载点被接受。这种路径看起来可能与根目录相同。

沿用 [SFTP 路径段](transfer-hardening4.md)对空白名称的判断。来源和挂载点按 `/` 分段，任一非空段只含下列字符就拒绝整批，即使真实目录采用这种命名也会触发。

- 韩文填充符 U+115F、U+1160、U+3164、U+FFA0 和空白盲文 U+2800。
- 260 个变体选择符，范围为 U+180B–U+180D、U+180F、U+FE00–U+FE0F、U+E0100–U+E01EF。

上述字符与正文同段时按原文保留，计入 UTF-8 字节数。根目录、连续斜杠和末尾斜杠仍按原文处理。既有控制字符和零宽连接符禁用规则不变。

## 新增假输出边界

| 场景 | 验证内容 |
| --- | --- |
| 名称和判重 | 逐个检查 265 个字符单独作为来源、设备名、挂载点末段和中间段，另测全部混用。与正文共用时允许不同原文并存，换来源和容量再重复同一路径则失败 |
| 控制字符 | 在正文和选择符或空白盲文后插入 C0、DEL、C1 和双向控制字符，来源和路径均拒绝 |
| 空输出和截断 | 退出码 126、127、255 下，零字节与表头加标记的空列表返回相同的对应提示。空列表与正常快照前后拼接均失败。路径以标记文本结尾时，删除整个标记行、标记正文任一字节或两条数据间的 LF 均失败 |
| 同时达到上限 | 一份 512 KiB 快照包含 2,048 条记录，表头和末行各 16 KiB，末行来源和挂载点各 4,096 字节。逐项多 1 字节或多 1 条都失败。除总量越界用例外，调整首行填充使总量保持 512 KiB |
| 溢出与负数 | 在最大安全整数 9,007,199,254,740,991 KiB 的满盘和空盘上，逐列把容量上限加 1，或把零已用、零可用和零使用率改为负数，均拒绝整批。满盘 101% 也失败 |
| 取整 | 取总量为最大安全整数，让两侧百分比校验中的整数乘积仅差 1。两组计数分别允许 11% 与 12%、89% 与 90%。保持总量及已用加可用之和不变，在两列间移动 1 KiB 后，原来的 11% 或 90% 即不再合法 |

## 本工作树离线验证

Rust/Cargo 1.101.0 stable。只借用主线 Cargo 缓存的包和索引，构建与测试数据留在当前工作树的 `target/`。首次准备时执行下列命令。

```sh
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
registry="$HOME/workspace/ssh-ops-client/.local/cargo/registry"
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-home"
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_NET_OFFLINE=true CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
manifest=crates/ops-ssh/Cargo.toml
mkdir -p "$CARGO_HOME/registry" "$TMPDIR" "$HOME" "$HARBOR_SSH_DATA"
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
cargo test --manifest-path "$manifest" --offline --locked --lib filesystems::tests::
cargo test --manifest-path "$manifest" --offline --locked --test filesystems_hardening5
cargo test --manifest-path "$manifest" --offline --locked
cargo build --manifest-path "$manifest" --offline --locked
```

| 检查 | 修复后实测结果 |
| --- | --- |
| 第五轮集成测试 | **9/9 通过**，单跑与整包结果一致 |
| 文件系统专项 | 单元 12，五轮集成 14 + 10 + 10 + 10 + 9，合计 **65/65 通过**，已计入整包 |
| `ops-ssh` 整包 | 单元 185/185，60 组集成 680/680，文档测试 1/1。共 **866/866 通过**，失败、忽略、过滤均为 0，退出码 0 |
| 离线开发构建 | `cargo build` 通过，退出码 0 |

修复后首次验证被外部中断，表中只统计恢复后完整结束的运行。新增集成测试只向 `Filesystem::parse_output` 传入内存假输出，未执行 `df`。整包沿用既有本机回环测试。当前工具链未安装 `rustfmt`。未跑浏览器回归或 Tauri 构建，原生桌面、Windows 真机、真实主机及实际远端 `df` 输出、真实数据库均未验收。
