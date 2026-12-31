# 第三十八轮 · ops-ssh 跳板机桥接加固（四）

分支 `parallel/bridge-hardening4`，基线 `87d41cb`。本轮改动限于 `crates/ops-ssh/src/bridge.rs`、`crates/ops-ssh/tests/bridge_hardening4.rs` 和本文。

## 读取期间取消

[首轮](bridge-hardening.md)覆盖了单向缓冲、计数和诊断脱敏，[第二轮](bridge-hardening2.md)补了主机长度预检和开通道失败，[第三轮](bridge-hardening3.md)补了零读排空和写入期间取消。本轮检查从读到写之间的取消时机。

修复前，`bridge_hardening4` 首次完整执行 13 项，10 项通过、3 项失败。假端点在返回数据前设置停止标志，原循环仍会发起一次写入。三个复现分别为本地首次读满 16 KiB、通道返回残缺的多字节字符、前一块已写完后再读到 1 字节。

现在两个方向都在正数读取通过计数校验后再次检查停止标志。若已取消，丢弃本次读取，保留已经写出的前缀，停止转发。普通循环和排空阶段检测到取消后都跳过空闲重试等待。取消是协作式的，无法撤回已经发起的写入。

正常零读仍只排空反向已缓存的字节，最长 1 秒。显式读写错误仍按种类处理。`Pending::step` 的签名和端口转发的半关闭逻辑保持原样。没有新增远程操作、命令或通道类型。

## 新增 11 项集成用例

内存端点逐次核对读写顺序和提交给写端的完整切片，额外读写或未消费的预期操作均会导致测试失败。地址用例使用真实的 `Profile` 类型和假开通道回调。

| 场景 | 覆盖 |
| --- | --- |
| 取消（4 项） | 三种正数读取期间取消，以及零读同时取消时不续写反向余量 |
| 空输出与截断（2 项） | 双向暂时阻塞后通道零读，无写入。已完成整块转发后本地显式报告 `UnexpectedEof`，反向短写停止，错误不携带原始诊断 |
| 计数（2 项） | 反向整块零写、排空中断后，报告 16,384 字节成功，16,385 字节拒绝。两侧异常读计数覆盖上限加一、模拟负数转成无符号值以及 `usize::MAX` |
| 原始字节（1 项） | 四字节字符横跨 16 KiB 边界，两个方向交错短写和重试。重复记录、组合字符、NUL、ESC、Unicode 控制符、非法字节和截断尾部都按原始字节核对 |
| IPv6 地址（2 项） | 8/9 组、十六进制 FFFF/10000、内嵌 IPv4 的 255/256、负数、超出 64 位的数字、重复压缩符、缺失末段、隐藏控制符、全角冒号和 64 KiB 追加字段。合法拼写原样传入，拒绝时不调用开通道回调 |

## 离线验证

Rust 和 Cargo 1.101.0。借用主线离线缓存，构建产物、临时目录和假数据目录均位于本工作树的 `target/`。

```bash
set -eo pipefail
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo CARGO_TARGET_DIR="$PWD/target"
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
mkdir -p "$TMPDIR" "$HOME"
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test bridge_hardening --test bridge_hardening2 --test bridge_hardening3 --test bridge_hardening4 -- --test-threads=1
cargo build --manifest-path "$manifest" --offline --locked
cargo test --manifest-path "$manifest" --offline --locked -- --test-threads=1
```

| 修复后检查 | 实跑结果 |
| --- | --- |
| 四轮桥接专项 | 15/15、11/11、16/16、13/13，合计 **55/55** 通过 |
| 离线开发构建 | 通过，退出码 0 |
| 整包库单测 | 183/183 通过 |
| 整包集成测试 | 56 个目标，638/638 通过，已含四轮桥接专项 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **822/822 次通过**，失败、忽略、过滤均为 0，退出码 0 |

四个桥接集成目标通过 `#[path]` 编译同一份私有模块，每个目标都带入 2 项已有库单测。本轮 13 次执行中新增 11 项。扣除四轮桥接重复执行的 8 次后，整包为 814 项。专项单跑不另计。

重启前中断的构建和恢复初期只读沙箱阻止 Cargo 打开构建锁的尝试均未计入。表中列出恢复写权限后完整跑完的结果。工具链缺少 rustfmt，未安装组件。

新增用例只用内存假数据。既有测试包含本地套接字对和回环测试。未跑浏览器回归或 Tauri 构建。原生桌面、Windows 真机、真实跳板机与其他真实主机、真实数据库均未验收。
