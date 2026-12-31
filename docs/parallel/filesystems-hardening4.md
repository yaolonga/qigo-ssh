# 第三十六轮 · 文件系统容量解析第四轮加固

分支 `parallel/filesystems-hardening4`，基线 `e2789ec`。对照[第一轮](filesystems-hardening.md)、[第二轮](filesystems-hardening2.md)和[第三轮](filesystems-hardening3.md)，本轮只调整[文件系统解析器](../../crates/ops-ssh/src/filesystems.rs)的来源与挂载点字符检查。固定的只读查询、结束标记、六个返回字段和错误提示保持不变，未增加远端写操作。

## 复现与修复

原实现的文件系统单测 10/10 通过。[新增集成测试](../../crates/ops-ssh/tests/filesystems_hardening4.rs)首批 3 项中 1 项通过、2 项失败。来源中插入 U+17B4 仍会被接受，挂载点 `/数据` 和在两字之间插入该字符的路径也能同时进入快照。

沿用[服务日志第三轮](journal-hardening3.md)的两段范围，逐一检查高棉文固有元音标记 U+17B4–U+17B5 和埃及象形文字格式控制符 U+13430–U+1343F，共 18 个码点。任一名称命中就拒绝整批，即使用于正常排版也会触发。相邻码点和字面反斜杠序列按原文保留。按原始挂载点判重，重复含字面转义文本的路径时，即使来源、容量和数字写法不同也会失败。

## 本轮补测

| 场景 | 实测行为 |
| --- | --- |
| 分段读取 | 四字节字符跨两次读取的三种切分均完整还原。中途出现过长编码、代理码点或超出 U+10FFFF 的字节序列，即使尾部完整也失败。收到标记后继续读取遇到超时或连接重置，仍报错且不回显诊断原文 |
| 空输出与截断 | 零退出时区分空响应、完整表头与标记间无记录、空白数据行。沿 UTF-8 字符边界逐段截去开头，或从最简表头删除任一字节，均失败 |
| 字段与行长 | 来源与路径各 4096 字节、数据行 16 KiB 时保留双字节字符。行长不变，分别把 1 字节填充移入来源或路径均失败。名称不变，行长多 1 字节也失败 |
| 记录与总量 | 2048 条记录连同表头、换行、标记恰好 512 KiB 时完整返回。总字节不变增至 2049 条，或条数不变多 1 字节，分别触发对应限制 |
| 数字宽度与溢出 | 三列容量补零至 16 位、使用率补零至 3 位可通过。每列分别再加一位或在原宽度内改为负数均失败。将任一数值加上 2 的 64 次方，拒绝整批 |
| 取整极值 | 已用和可用分别取 1 KiB 和最大安全整数 9,007,199,254,740,991 KiB，交换前后仅接受 1% 和 100%，拒绝相邻的 2% 和 99%。总量和较大一列同步加 1 KiB 后仍保持相同比例档位，但越过安全整数上限会失败 |

## 本工作树离线验证

Rust/Cargo 1.101.0 stable，在工作树根目录执行。仅借用主线的 Cargo 离线包和索引，解包、构建、测试主目录与临时数据留在当前工作树的 `target/`。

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
# 首次准备此工作树时建立缓存链接
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
cargo test --manifest-path "$manifest" --offline --locked --lib filesystems::tests::
cargo test --manifest-path "$manifest" --offline --locked --test filesystems_hardening4
cargo test --manifest-path "$manifest" --offline --locked
cargo build --manifest-path "$manifest" --offline --locked
```

| 检查 | 修复后实测结果 |
| --- | --- |
| 文件系统单测 | 12/12 通过，含新增 2 项，按模块运行时过滤 158 项 |
| 文件系统集成 | 第四轮 10/10 通过，前三轮在整包运行中分别通过 14/14、10/10、10/10 |
| `ops-ssh` 整包 | 单元 170/170，48 组集成 558/558，文档测试 1/1 |
| 整包合计 | **729/729 通过**，失败、忽略、过滤均为 0。文件系统 56 项已计入 |
| 离线开发构建 | 通过，退出码 0 |

文件系统专项只用内存假输出，未执行 `df`。整包沿用已有的本机回环测试。当前工具链未安装 `rustfmt`。未跑浏览器回归或 Tauri 构建，原生桌面、Windows 真机、真实主机及实际 `df` 输出、真实数据库均未验收。
