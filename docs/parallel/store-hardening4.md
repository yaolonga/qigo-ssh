# 第三十八轮 · 本地连接存储加固（四）

分支 `parallel/store-hardening4`，基线 `87d41cb`。改动限于 [store.rs](../../crates/ops-ssh/src/store.rs)、[store_hardening4.rs](../../crates/ops-ssh/tests/store_hardening4.rs) 和本文。沿用[首轮](store-hardening.md)的文件限额与原子替换、[第二轮](store-hardening2.md)的解码和诊断、[第三轮](store-hardening3.md)的字段长度、最终 ID 和跳板引用检查。未改 JSON 格式，未新增写操作。

## 文本校验

连接名称、用户名、分组、标签、私钥路径、最终 ID 和跳板引用对齐可达性检查的不可见格式字符规则。原有控制字符检查仍在去首尾空白前执行。新增拒绝以下 139 个码点，JSON 转义后同样检查。

- U+00AD、U+180E、U+2061–U+2064、U+206A–U+206F、U+FFF9–U+FFFB。
- U+034F、U+1D173–U+1D17A、U+E0001、U+E0020–U+E007F。
- U+17B4–U+17B5、U+13430–U+1343F。

零宽连接符和非连接符、260 个变体选择符、韩文填充符 U+115F、U+1160、U+3164、U+FFA0 和盲文空格 U+2800 可以随文字保留，参与字节计数和精确判重。去掉空白后只剩这些字符的字段会被拒绝。原本允许的空用户名、空白分组和空标签仍按原规则处理。路径按完整文本校验，未读取任何私钥文件。

读取、保存和导入共用字段校验。旧配置即使出于正常排版使用了新增禁用字符，也会整份读取失败。原件保留，需先备份并核对相关字段和跳板引用。程序不会自动删除字符或合并 ID。

## 只读集成测试

新测试只在隔离临时目录写入合成的 `servers.json`。拒绝样本核对 `list`、`get`、`route`、`desktop_profiles`、`shared_profiles` 的错误一致，核对文件原始字节及目录项数量。首条合法记录具备模拟共享条件，末项损坏时不能返回前缀。

| 边界 | 新增检查 |
| --- | --- |
| Unicode | 在解码后恰好 128 字节的名称末尾逐一放入 139 个码点，分别使用原文和转义。检查相邻码点、字面反斜杠文本、267 个修饰或填充字符各自单独及与文字混用的情形。带表情和补充平面选择符的名称检查 128 与 129 字节 |
| 空结果与截断 | 2 MiB 纯 JSON 空白提示第 2 行意外结束。末两字节替换成空数组后列表清空，多一个换行则超限。标签中夹过长编码、代理码点、越界码点、孤立续字节或四字节字符的残片，即使后续 JSON 完整也失败 |
| 超长字段 | 转义主机名解码后总长 253 字节、中间段 63 字节可用。总长保持 253 时将中间段加到 64，或每段均合规而总长增至 254，分别拒绝 |
| 重复条目 | 解码后相同的 MCP、指纹、认证、端口和时间键不能覆盖原值。重复键的值截在布尔值、代理对或指数内部仍报意外结束。同一登录目标下含选择符的不同 ID 保留各自授权、标签和引用，真正重复的 ID 整批拒绝 |
| 数值 | 对端口与最近使用时间直接插入原始数值，覆盖上限后极小小数尾数、负上限、负指数下溢、超出无符号整数范围的正负数及超大指数。恢复整数上限后同一实例可重读 |

## 单并发离线验证

Rust 和 Cargo 均为 1.101.0。仅复用主线 `.local/cargo/registry` 的缓存和索引。构建、依赖解包、临时目录和模拟用户目录均在本工作树的 `target/` 下。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
registry="$HOME/workspace/ssh-ops-client/.local/cargo/registry"
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-home"
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
mkdir -p "$CARGO_HOME/registry" "$TMPDIR" "$HOME"
# 仅首次准备本工作树缓存时执行
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test store_hardening4 -- --test-threads=1
cargo build --manifest-path "$manifest" --offline --locked
cargo test --manifest-path "$manifest" --offline --locked -- --test-threads=1
```

原实现运行新增专项，6 项通过、5 项失败，复现不可见格式字符和仅含修饰或填充字符的字段被接受。修改后专项 **11/11 通过**，离线开发构建退出码 0。重启前未完成的运行及只读沙箱下未能打开构建锁的尝试均不计入结果。

| 最终整包实跑范围 | 结果 |
| --- | --- |
| 单元测试 | 183/183 通过 |
| 集成测试（56 个目标） | 636/636 通过，含四轮存储专项 14 + 11 + 12 + 11 及 `usage` 8 项 |
| 文档测试 | 1/1 通过 |
| `ops-ssh` 合计 | **820/820 通过**，0 失败、0 忽略、0 过滤，退出码 0 |

本轮使用合成数据，整包包含已有的本机回环测试。未运行浏览器回归或 Tauri 构建。原生桌面、Windows 真机、真实主机与真实数据库均未验收。
