# 第四十四轮 · ops-ssh 跳板机桥接加固（六）

分支 `parallel/bridge-hardening6`，基线 `c45c131`。改动限于 `crates/ops-ssh/src/bridge.rs`、`crates/ops-ssh/tests/bridge_hardening6.rs` 和本文。

## 读端改动了未报告的字节

[第五轮](bridge-hardening5.md)清除了已写出的前缀、读计数越界的整块和销毁时的缓冲区。本轮检查读端用整块做临时存储后，只报告部分字节、返回零或报错的情形。

修复前，第五轮专项 9/9 通过，第六轮专项 4/10 通过。5 项失败显示复用同一个 `Pending` 时，下一次读取仍能看到临时数据。另 1 项在双向假端点上复现误发。第一次读取填满缓冲区后返回 `WouldBlock`，第二次只填 1 字节却报告 16,384 字节，前一次留下的 16,383 字节随之发出。误发需要后一次读取违反 Rust 的 `Read` 约定。

`Pending::read_block` 先核对计数，只保留成功读取报告的前缀。短读检查余下部分，零读、报错或计数越界检查整块。检查范围内存在非零字节时才清零。空闲轮询仍需比较最多 16 KiB，已清零的区域无需反复写入。两个方向共享一份只读全零数组。错误只保留种类，计数越界仍返回 `InvalidData`。

桥接无法从范围内的计数推断读端实际填了多少字节。复现中第二次报告的长度保持不变，未填部分现在全为零。清理范围限于桥接缓冲区。短写重试、跳板零读排空和端口转发半关闭逻辑保持原样，未新增远端操作或本地持久化写入。

## 新增 8 项假数据测试

| 场景 | 核对内容 |
| --- | --- |
| 零读、可重试错误、显式截断及失败（3 项） | 改动整块后返回 0、`WouldBlock`、`Interrupted`、`UnexpectedEof`、`ConnectionReset` 或 `InvalidData`。无输出，下次读取看到全零，显式失败不带假诊断或系统错误码 |
| 短读与短写（2 项） | 重复报告 1、16,383 和 16,384 字节，保留 NUL、换行、ESC、方向控制符、非法字节和截断的 UTF-8。只剩 1 字节待发时，写端报告 2、16,385、负数转无符号值或 `usize::MAX` 均被拒绝，重试只发最后 1 字节 |
| 双向复用（1 项） | 两侧均经历暂时阻塞、中断或短读，随后只填首字节却报告整块。核对两个方向各自的前缀、首字节和全部零填充，断言失败时不打印缓冲内容 |
| 下一跳主机名（2 项） | 重复的下划线和连字符标签，段首尾连字符、空段、单段 63/64 字节、总长 253/254 字节。变体选择符、标签字符、控制字符组合和表情符号落在上限或跨过上限，另测超过 64 KiB 的拼接假字段。非法输入只返回固定提示，开通道回调不会执行 |

## 离线验证

Rust 和 Cargo 1.101.0。使用主线 Cargo 缓存，构建、临时目录和测试数据放在本工作树 `target/`。

```bash
set -eo pipefail
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo
export CARGO_TARGET_DIR="$PWD/target"
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
mkdir -p "$TMPDIR" "$HOME"
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test bridge_hardening6
cargo build --manifest-path "$manifest" --offline --locked
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 修复后检查 | 实跑结果 |
| --- | --- |
| 第六轮专项 | **10/10 通过**，含 8 项新增用例和 2 项既有单测 |
| 离线开发构建 | 通过，退出码 0 |
| 整包库单测 | 208/208 通过 |
| 整包集成测试 | 80 个目标，857/857 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **1,066/1,066 次通过**，失败、忽略、过滤均为 0，退出码 0 |

整包集成测试包含六轮桥接专项的 15 + 11 + 16 + 13 + 9 + 10 = **74 次通过**。每个桥接目标通过 `#[path]` 重新编入 2 项既有库单测。仅扣除这 12 次重复执行后为 1,054 项。单跑专项的结果未再次计入整包合计。

新增测试只用内存假数据和假开通道回调。既有用例会使用本地套接字对和回环地址。未跑浏览器回归或 Tauri 构建。原生桌面、Windows 真机、真实跳板机及其他真实主机、真实数据库均未验收。

## 本地提交状态

沙箱内 Git 工作树元数据只读，`git add` 无法创建 `index.lock`。按指定身份执行一次 `git commit --only` 时，两个新文件尚未被 Git 跟踪，退出码 1。三个文件均留在工作区，未暂存、未重试、未推送。`node_modules` 软链和构建产物未纳入提交。
