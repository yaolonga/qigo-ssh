# 第四十六轮 · SFTP 文件传输加固（七）

分支 `parallel/transfer-hardening7`，基线 `983a74b`。接续[第六轮](transfer-hardening6.md)的冲突重开和重试检查，本轮补查首次打开源文件就失败的情况。改动限于[传输队列](../../crates/ops-ssh/src/transfer.rs)、[上传单测](../../crates/ops-ssh/src/transfer/tests.rs)、[假输出集成测试](../../crates/ops-ssh/tests/transfer_hardening7.rs)和本文。

## 首次打开失败与已核实的大小

等待和打开源文件期间保留目录或本地元数据估值。复制开始前失败时清除估值，快照和审计仍可使用本次已检查的大小，包括 0。复制中或提交阶段发生错误时保留已有进度。重试继续分配新任务和批次，清空估值、进度、检查结果及覆盖授权。未增加写操作、远程请求或快照字段。

| 场景 | 验证内容 |
| --- | --- |
| 上传首次打开失败 | 模拟本地估值为 `u64::MAX`，执行器在检查大小前返回错误。失败快照和唯一一条审计的大小均为未知 |
| 四次同名下载 | 前两项估值分别为 0 和 `u64::MAX`，打开即断流。错误含 ESC、双向控制符、换行及 65,536 个汉字，快照仅显示固定错误，大小和百分比均为未知。第三项已检查大小为 `u64::MAX` 却返回空流，失败时保留检查值。第四项未知长度，正常读到 EOF，提交后为 0 字节。核对四条审计，输出目录仅留一份空文件 |
| 末项先读大小再读文件名 | 同名记录分别使用原文表情和转义代理对，解码后均为 255 个 UTF-8 字节，保留 0 和 `u64::MAX`。末项多 1 字节、大小为正负 2 的 64 次方，或在代理对转义的 12 个字节位置逐一截断时，整批解码失败 |

## 离线验证

复用[第六轮的隔离环境](transfer-hardening6.md#离线验证)。`CARGO_HOME=$PWD/target/cargo-home` 仅链接主线 `.local/cargo/registry` 的索引与包缓存，`CARGO_TARGET_DIR=$PWD/target`，`CARGO_BUILD_JOBS=1`，`RUST_TEST_THREADS=1`。临时文件、测试数据和依赖解包均在本工作树的 `target` 内。

修复前新增上传单测 **0/1**，新增集成 **1/2**。首次打开失败后，上传仍显示 `u64::MAX`，下载仍显示 0 字节和 0%。代理对截断、重名和数值边界检查已通过。

初版对所有失败都清除估值，传输单测 **42/43**，模拟提交失败的既有用例丢失了 99% 进度。随后把清理条件收窄到复制尚未开始，保留原有重试逻辑。

```sh
manifest=crates/ops-ssh/Cargo.toml
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo test --manifest-path "$manifest" --offline --locked --lib transfer:: -- --test-threads=1
cargo test --manifest-path "$manifest" --offline --locked --test transfer_hardening7
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```
