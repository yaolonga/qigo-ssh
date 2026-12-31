# 第四十一轮 · ops-ssh 跳板机桥接加固（五）

分支 `parallel/bridge-hardening5`，基线 `f41b429`。改动限于 `crates/ops-ssh/src/bridge.rs`、`crates/ops-ssh/tests/bridge_hardening5.rs` 和本文。

## 缓冲区复用

[第四轮](bridge-hardening4.md)已覆盖读后取消、异常计数、跨块转发和 IPv6 边界。本轮检查下一次 `Read::read` 能看到哪些旧字节。修复前，前四轮专项 55 次全部通过，第五轮 9 次中 4 次通过、5 次失败。内存假读端只填 1 字节却报告读满 16 KiB 时，写端再次收到上一块的末尾 16,383 字节。复现需要读端违反 Rust 的 `Read` 约定。

- 每次校验写入计数后，`Pending` 清零写端已接收的前缀。短写保留余量，零写和暂时阻塞不清除待发数据。空闲重试无需反复清空整块。
- 读取计数超过 16 KiB 时，整块清零后返回 `InvalidData`。复用同一对象的测试检查下次读入前的缓冲区。实际跳板循环遇到该错误直接结束。
- 缓冲区用已有依赖 `zeroize::Zeroizing` 包装，销毁时清除整块，包括取消或出错时尚未写出的部分。范围限于这块内存。未检查释放后的内存、系统套接字或第三方库内部副本。

桥接仍按读端报告的有效长度转发原始字节。仅靠合法范围内的计数无法识别读端少填了多少字节，复现中的未填部分现在为零。未增加通道、命令、远端读写或本地持久化操作。共享的端口转发半关闭、短写重试和跳板零读排空规则保持不变。

## 新增 7 项集成用例

| 场景 | 检查内容 |
| --- | --- |
| 空输入、重复块与短写（2 项） | 1、16,383、16,384 字节写完后，返回 EOF 的读端看到全零缓冲。两个重复整块各在最后 1 字节前短写、零写再恢复，逐字节核对拼接的假数据、NUL、换行、ESC、方向控制符、跨块 Unicode 和非法字节 |
| 虚报计数（2 项） | 只填 1 字节却报告 16,384，未填部分不能重发旧记录。填满后报告 16,385、负数转为无符号值或 `usize::MAX`，均无输出，下一次读取看不到被拒绝的内容 |
| 双向异常结束（1 项） | 两侧写完整块后，一侧再发 1 字节，另一侧报告截断或连接重置。核对两侧缓冲复用、最终输出和错误种类，错误不附带原始诊断或系统错误码 |
| 纯数字主机标签（2 项） | 按 README 的点分名称规则原样传递前导零、重复标签和超过 64 位的数字。覆盖单段 63/64 字节、总长 253/254 字节及 64 KiB 输入。符号、非 ASCII 数字、相似点号和控制字符返回固定错误。只用假开通道回调 |

## 离线验证

Rust 和 Cargo 1.101.0，使用主线缓存和本工作树的 `target/`。当前工具链缺少 rustfmt，未安装组件。

```bash
set -eo pipefail
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo CARGO_TARGET_DIR="$PWD/target"
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
mkdir -p "$TMPDIR" "$HOME"
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test bridge_hardening5
cargo build --manifest-path "$manifest" --offline --locked
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 修复后检查 | 实跑结果 |
| --- | --- |
| 第五轮专项 | **9/9 通过**，其中 7 项新增、2 项既有单测 |
| 离线开发构建 | 通过，退出码 0 |
| 整包库单测 | 198/198 通过 |
| 整包集成测试 | 68 个目标，750/750 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **949/949 次通过**，失败、忽略、过滤均为 0，退出码 0 |

整包集成测试已含五轮桥接的 15 + 11 + 16 + 13 + 9 = **64 次通过**。每轮通过 `#[path]` 重跑 2 项既有库单测。仅扣除这 10 次重复执行后为 939 项。专项单跑不另计。

新增测试只用内存假数据，既有测试包含本地套接字对和回环测试。未运行浏览器回归或 Tauri 构建。原生桌面、Windows 真机、真实跳板机及其他真实主机、真实数据库均未验收。
