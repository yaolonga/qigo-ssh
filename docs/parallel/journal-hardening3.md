# 第三十五轮 · 服务日志解析加固（三）

分支 `parallel/journal-hardening3`，基线 `148e77d`。对照[第一轮](journal-hardening.md)和[第二轮](journal-hardening2.md)，本轮仅调整[日志解析器](../../crates/ops-ssh/src/journal.rs)并新增[假输出集成测试](../../crates/ops-ssh/tests/journal_hardening3.rs)。桌面仍逐条读取，折叠仅供 Rust 调用。查询模板、权限、服务名单和返回字段保持不变，没有新增远端命令或写操作。

## 本轮新增边界

| 场景 | 校验与保留行为 |
| --- | --- |
| 可选计数器 | 解码后的 `__MONOTONIC_TIMESTAMP` 和 `__SEQNUM` 如有提供，须为 1 至 20 位 ASCII 十进制数字字符串，前导零计入位数。接受 0 和 `u64::MAX`，拒绝上限加一、21 位补零、负数、带符号的零、指数和非字符串值。两者均不返回，也不切断折叠。仅 `__REALTIME_TIMESTAMP` 从微秒截到毫秒并检查日期上限，另测转义数字恰好到界和下一毫秒 |
| 不可见字符 | 新增拒绝高棉文固有元音标记 U+17B4–U+17B5 和埃及象形文字格式控制符 U+13430–U+1343F。逐个覆盖原文、转义或代理对写法，检查消息、键、来源值和后续栈帧。相邻字符、补充变体选择符和字面反斜杠序列保留 |
| 异常及重复 | 两段相同记录之间插入残缺代理对、截断元数据、异常类型或解码后重名的键，包括同值键和丢弃字段。两个入口均以固定错误拒绝整批。不同记录仍可重复 |
| 空输入与大小 | 两个纯解析入口在零行预算、零退出时接受零字节，单条空消息仍占一行。极端非零退出码优先报错。附加键、游标或来源字段将整行填到 16 KiB 时通过，再加一字节失败。500 条空消息恰好占 1 MiB 时原始快照有 500 条，摘要计数 500。独立检查多一字节和第 501 条 |
| 折叠边界 | 行号、列号和省略帧数复用无符号整数校验。带秒的时刻、残缺的 Java 线程异常头和缺少上下文的 Python `, in ` 后缀不能将独立记录并入堆栈。单条消息内部有不合法续行则整批失败。保留递归帧、含盘符或协议前缀的路径、无 `in` 子句的 Python 文件行 |

## 本工作树离线验证

旧实现上首批 13 项通过 8 项，复现计数器溢出、过长补零、不可见字符漏检、负行号和残缺 Python 上下文。修复后 13 项全过。扩展为 15 项时又复现带秒时刻和截断线程异常头误归并，随后修正。

在工作树根目录运行。只读借用主线 Cargo 的离线包和索引，解包、构建、临时目录与假数据均留在本工作树 `target/`。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
registry="$HOME/workspace/ssh-ops-client/.local/cargo/registry"
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-home"
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$CARGO_HOME/registry" "$TMPDIR" "$HOME"
# 首次准备缓存时执行一次
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
args=(--manifest-path crates/ops-ssh/Cargo.toml --offline --locked -p ops-ssh)
cargo build "${args[@]}"
cargo test "${args[@]}" --lib journal:: --quiet -- --test-threads=1
cargo test "${args[@]}" --test journal_hardening --test journal_hardening2 --test journal_hardening3 --quiet -- --test-threads=1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked -p ops-ssh -- --test-threads=1 --quiet
```

| 检查 | 实测结果 |
| --- | --- |
| 开发构建 | 通过，退出码 0 |
| 日志专项 | 单测 15/15，三轮集成分别为 14/14、14/14、15/15，合计 **58/58** |
| `ops-ssh` 单元测试 | 168/168 通过 |
| 集成测试 | 44 组，510/510 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计，已含日志专项 | **679/679 通过，0 失败、0 忽略、0 过滤** |

中断恢复期间，沙箱一度只读，Cargo 无法打开构建锁。恢复写权限后，上表构建和测试均重新执行并正常退出。本轮专项只用虚构 JSONL，整包既有测试使用本机回环及临时假数据。未运行浏览器回归或 Tauri 构建。原生桌面、真实主机、实际 `journalctl` 输出和真实数据库均未验收。
