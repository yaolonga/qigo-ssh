# 第三十八轮 · 服务日志解析加固（四）

分支 `parallel/journal-hardening4`，基线 `87d41cb`。对照[首轮](journal-hardening.md)、[折叠摘要](journal-hardening2.md)和[第三轮](journal-hardening3.md)，本轮改动限于[日志解析器和读取单测](../../crates/ops-ssh/src/journal.rs)、[假输出集成测试](../../crates/ops-ssh/tests/journal_hardening4.rs)和本文。桌面仍逐条读取，折叠仅供 Rust 调用。服务名单、查询命令、权限、返回字段和固定错误保持不变，未新增远端操作或依赖。

## 复现与修正

改动前，新增集成测试 **7/12 通过、5 项失败**。原解析器接受空字段名、超出范围和超长补零的 `_PID`。摘要还将只有韩文填充符的函数名和含空位置的 `demo.js::2:3` 当成栈帧。

- **来源进程编号**　可选 `_PID` 沿用本 crate 进程解析的十进制位宽和数值上限。解码后须为 1 至 10 位 ASCII 数字字符串，范围为 0 至 2,147,483,647。保留既有的零值兼容性。负数、负零、加号、非 ASCII 数字、超限一位或一单位、非字符串及整行补零均使整批失败。分组仍比较解码后的原文，`0` 和 `0000000000` 分开，转义与直接写出的同一数字串可合并。应用提供的 `SYSLOG_PID` 仍按文本处理。
- **字段名与正文**　字段名不能为空或仅含空白、韩文填充符 U+115F、U+1160、U+3164、U+FFA0、空白盲文 U+2800 和变体选择符。与普通文字混用时保留原文。此要求不施加于正文，空消息和单独出现的空格、填充符或变体选择符仍按原序保留。
- **折叠判定**　同样检查栈帧名称、路径、Java 线程异常头中的原因、Python 上下文和调用名各段。文件名末尾不能再藏一段空的或带可选正负号的十进制位置。保留盘符、带端口的路径、`node:events` 和有文字的 Unicode 名称。不能识别的独立记录单列，同样的内容作为单条消息的续行时拒绝整批。

## 其他新增验证

| 场景 | 假输出与检查点 |
| --- | --- |
| 空输出、截断与重复 | 零字节、空消息、坏编号和诊断文本在零行预算下均优先报告对应的非零退出码错误。重复段后从转义的 `_PID` 键开始逐字节截断末行，检查缺 LF 和残缺对象补 LF。来源出现、消失再出现的三条空消息分成三组 |
| 字节与条数 | 64 条相同来源的空消息用元数据填到 1 MiB，末行恰好 16 KiB（不含 LF），摘要计数 64。单独增一字节、去掉最后一个 LF 或让重复项超出请求数均失败。16 KiB 行尾还覆盖原文与代理对解码后同名的键、转义的 ESC、NEL 和补充平面标签字符 |
| 读取器 | 在零字节、完整一行或恰好 1 MiB 的末尾模拟超时和异常断流，检查固定错误。若 1 MiB 边界落在四字节字符中间，恰好结束时报编码错误，有剩余内容时只再读一字节并报超限 |

## 离线验证

主线 `.local/cargo/registry` 的 `cache` 和 `index` 只读借用。解包、构建、临时文件和假数据均放在本工作树 `target/`。使用 Cargo 和 rustc 1.101.0，构建和测试串行。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
registry="$HOME/workspace/ssh-ops-client/.local/cargo/registry"
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-home"
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$CARGO_HOME/registry" "$TMPDIR" "$HOME"
# 首次准备时执行一次
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
args=(--manifest-path crates/ops-ssh/Cargo.toml --offline --locked -p ops-ssh)
cargo test "${args[@]}" --test journal_hardening4 -- --test-threads=1
cargo test "${args[@]}" --lib journal:: -- --test-threads=1 --quiet
cargo test "${args[@]}" --test journal_hardening --test journal_hardening2 --test journal_hardening3 -- --test-threads=1 --quiet
cargo build "${args[@]}"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked -p ops-ssh -- --test-threads=1 --quiet
```

| 检查 | 修复后实测 |
| --- | --- |
| 离线开发构建 | 通过，退出码 0 |
| 日志专项 | 单测 17/17，四轮集成依次为 14/14、14/14、15/15、12/12，共 **72/72** |
| `ops-ssh` 单元测试 | 185/185 通过 |
| 集成测试 | 56 组，637/637 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计，已含日志专项 | **823/823 通过，0 失败、0 忽略、0 过滤**，退出码 0 |

机器重启前中断的编译未计入结果。恢复时只读沙箱无法打开 Cargo 构建锁，退出码 101。恢复写权限后重新运行。当前 stable 工具链未安装 rustfmt，未安装额外组件。

新增测试只用内存假输出和模拟读取器，整包既有测试使用本机回环及临时假数据。未跑浏览器回归或 Tauri 构建，原生桌面、Windows 真机、真实主机、实际 `journalctl` 输出和真实数据库均未验收。
