# 第三十五轮 · ops-ssh 跳板机桥接加固（三）

分支 `parallel/bridge-hardening3`，基线 `148e77d`。本轮只改 `crates/ops-ssh/src/bridge.rs`，新增 `crates/ops-ssh/tests/bridge_hardening3.rs` 和本文。

## 双向转发结束时保留已读字节

[首轮](bridge-hardening.md)覆盖了单方向短写、计数越界、原始字节和错误脱敏。[第二轮](bridge-hardening2.md)补了地址预检和开通道失败。两轮均未在一个方向短写时让另一个方向结束。

修复前的首批 11 项新用例有 5 项失败。例如，假通道只写入 16 KiB 块的前 16,381 字节，随后读到 0。原循环立即退出，丢掉末尾 3 字节。反向也会丢失未写完的后缀，最后一次写入的错误和异常计数也无法被检查。

- `relay` 区分正常零读和读写器显式返回的 `UnexpectedEof`。正常零读后停止两侧读取，只继续写完反方向缓冲区内的余量，最多 16 KiB。排空后沿用原有的 `UnexpectedEof` 结束信号。任一侧显式报错时，除可重试错误外立即结束，仅保留错误种类。
- 末尾仍按原偏移重试短写。零写、`WouldBlock` 和 `Interrupted` 每次等待 4 毫秒。为防止通道持续阻塞，本轮把排空阶段的总时限设为 1 秒，与既有通道清理超时取相同数值。超时返回 `TimedOut`，取消时停止重试。超时、取消或写入失败均可能留下未送达的余量。
- `Pending::step` 对端口转发保留原签名和 EOF 语义，半关闭仍由 `forwards::relay` 管理。未新增远端操作、命令或通道类型，未改变开通道流程。工作线程仍在结束时关闭连接，内部错误种类不直接展示给桌面。

## 14 项新增用例

10 项使用两个脚本化内存端点驱动完整循环，4 项用原始 JSON 解码 `Profile` 并按需传给假开通道回调。保留原始 JSON 可以发现重复键、转义和数字拼写问题。

| 边界 | 新增检查 |
| --- | --- |
| 空输出与截断 | 首次零读不再访问另一端。两个方向分别在短写期间遇到零读。显式读写截断、连接重置及尾部写入失败均不继续转发，检查错误对象已移除 |
| Unicode、控制字符与重复数据 | 重复记录、组合字符、方向控制符、NUL、ESC、非法字节和残缺 UTF-8 原样透传。地址中的转义控制符、零宽字符、全角点和表情不开通道，孤立代理项与残缺转义解码失败 |
| 双向阻塞与计数 | 两侧交错重试，核对 16,384 和 16,385 字节的分块。已写 1 字节后，余量 16,383 恰好写完，虚报 16,384 或 `usize::MAX` 返回 `InvalidData`。覆盖正常转发和排空期间取消，以及持续零写超时 |
| 重复字段与长度 | 同值键、转义后同名的 `host` 或 `port` 均拒绝。转义后按解码字节核对标签 63/64、整名 253/254 和合法前缀后追加 32 KiB 的输入 |
| 数值 | 原始端口 65,535 可传入，65,536、负数、超出 64 位范围的整数、4,096 位数字、近似整数的小数、溢出和截断的指数均解码失败 |

## 离线验证

Rust 和 Cargo 1.101.0，借用主线离线缓存，构建产物、临时目录和假数据目录均在本工作树 `target/` 下。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
mkdir -p "$TMPDIR" "$HOME"
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test bridge_hardening --test bridge_hardening2 --test bridge_hardening3 -- --test-threads=1
cargo build --manifest-path "$manifest" --offline --locked
cargo test --manifest-path "$manifest" --offline --locked -- --test-threads=1
```

| 检查 | 结果 |
| --- | --- |
| 三轮桥接专项 | 15/15、11/11、16/16 通过。本轮含 14 项新增和 2 项既有单测 |
| 离线开发构建 | 通过，退出码 0 |
| 整包单元测试 | 168/168 通过 |
| 整包集成测试 | 44 个目标，511/511 通过，已含三轮专项 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **680/680 次通过**，失败、忽略、过滤均为 0，退出码 0 |

三轮集成目标都通过 `#[path]` 编译同一份私有模块，分别带入 2 项库单测。扣除这 6 次重复执行后为 674 项，专项单跑不另计。中途的只读沙箱曾阻止 Cargo 打开构建锁，也限制了直接运行既有套接字对测试。恢复工作树写权限后已完整复跑，表中为最终未过滤结果。

新增用例只用假数据。整包含既有本地套接字对和回环测试。工具链未安装 rustfmt，未安装新组件。未运行浏览器回归或 Tauri 构建。原生桌面、Windows 真机、真实跳板机与其他真实主机、真实数据库均未验收。
