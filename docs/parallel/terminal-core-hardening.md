# 第二十六轮 · 终端核心逻辑加固

分支 `parallel/terminal-core-hardening`，基线 `aa241cf`。本路修改 [terminal.rs](../../crates/ops-core/src/terminal.rs)，新增[内存集成测试](../../crates/ops-core/tests/terminal_hardening.rs)和本文。`Input` 的变体、`broadcast_input` 和 `pump` 的公开签名均保留，依赖及锁文件未改动。

## 调用边界

- [桌面端](../../src-tauri/src/main.rs)在创建 PTY 和调整尺寸时都限制为 2–1000 列、1–500 行。普通输入单次上限 64 KiB 由桌面端检查。广播经 `broadcast_input` 校验后入队，入队成功只代表本机已接收该项。
- [SSH 层](../../crates/ops-ssh/src/lib.rs)把非阻塞通道、尺寸回调和输出回调交给 `pump`。核心每轮最多处理一项待写或待调整的输入，并尝试读取最多 16 KiB。输出按字节交给 [xterm](../../src/Terminal.tsx) 解码。
- [滚动回溯设置](../../src/settings.ts)、[搜索定位](../../src/findMatches.ts)和[导出快照](../../src/terminalText.ts)由前端处理。回溯默认 5,000 个屏幕行，范围 1,000–50,000 行。搜索按活动缓冲区的单元格定位，导出从末端保留最多 10,000 个逻辑行和 1 MiB UTF-8 文本。本次仅核对这些源码，核心未增加滚动、搜索或导出逻辑。

## 边界与行为

| 场景 | 处理及验证 |
| --- | --- |
| 尺寸 | 直接调用 `pump` 也按桌面范围分别钳制列和行。测试将 7 个列值与 6 个行值交叉组合，覆盖 0、上下界、刚越界和 `u32::MAX`。回调暂不可写时用同一尺寸重试，后续输入不能越过该项 |
| 广播 | 要求回车时先核对并排除末尾一个 CR，再按 UTF-8 字节判定上限。超长整条拒绝，超长纯空白也先报长度错误。合法内容保留空格、组合附加符、零宽连接符和原始字节，连同请求的 CR 一次入队。两种回车模式均测 4,095、4,096、4,097 字节 |
| 空白与控制字符 | 广播拒绝空串、仅含 Unicode 空白和 BOM 的命令、额外回车、C0、DEL、C1、行与段分隔符和双向控制符。错误不回显命令。普通空字节串跳过写调用，普通控制键和非 UTF-8 字节按原样传输 |
| 短写和分块 | `pump` 只保留一项待处理输入。短写仅推进成功写出的字节数，`WouldBlock` 和 `Interrupted` 后以同一缓冲区和偏移重试。测试覆盖含全部 256 种字节值的 64 KiB 输入，并在中文、组合字符、连接符表情及 CR 构成的样本中逐字节切分读写。跨 16 KiB 边界和 EOF 前不完整的 UTF-8 尾部均按字节交付 |
| 异常长度 | 写入计数须在未写后缀长度以内，先校验再加偏移。读取计数须在缓冲区长度以内，先校验再切片。传输层虚报长度时返回固定读写错误，即使报告 `usize::MAX` 也不会出现偏移回绕、切片越界或误报成功 |
| 关闭和取消 | 非空写入返回 0 或当前文本尚未写完就读到 EOF 时报告「终端输入通道已关闭」。正常写完后的 EOF 和主动取消正常结束，均不再处理后续队列项。尺寸或输出回调失败立即返回该回调的错误 |

## 本工作树验证

2026-12-30，Rust 和 Cargo 1.101.0。使用内存队列和模拟读写通道，离线串行执行。构建产物位于本工作树的 `target/`。

```bash
export RUSTUP_TOOLCHAIN=stable CARGO_HOME="$HOME/workspace/ssh-ops-client/.local/cargo"
export CARGO_TARGET_DIR="$PWD/target" CARGO_NET_OFFLINE=true
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
cargo test -p ops-core --offline --locked --test terminal_hardening
cargo test -p ops-core --offline --locked
cargo build -p ops-core --offline --locked
cargo build -p ops-core --offline --locked --release
cargo test -p ops-core --offline --locked --release --test terminal_hardening
```

| 检查 | 实测结果 |
| --- | --- |
| 改动前 | 原有测试 78 通过、1 忽略。首批 4 项回归在旧实现上全部失败，复现尺寸直传、读切片越界、短写后计数超出剩余长度和偏移加法溢出 |
| 迭代复验 | 首批修复后 4 项回归和 4 项原有终端单测均通过。扩至 16 项时 15 通过、1 失败，复现输入未写完遇 EOF 仍返回成功，随后修复 |
| 终端专项 | 默认测试和发布模式各 **19/19 通过** |
| 完整 `ops-core` | 单元测试 43 通过、1 忽略，集成测试 MCP 20、终端 19、WSL 15 全部通过，文档测试 0 项。合计 **97 通过、0 失败、1 忽略**。专项已计入，忽略项为原有本机 Linux 采样 |
| 构建 | `dev`、`release` 均退出 0 |

当前 stable 工具链未安装 rustfmt 和 Clippy，未执行自动格式检查或 Clippy。未跑浏览器回归。原生桌面、真实 PTY、真实主机和真实数据库均未验收。

**本地提交**　仅对本路三个文件尝试一次暂存并提交。Git 元数据只读，`git add` 无法创建 `index.lock`，退出 128，后续 `git commit` 未执行。未重试、未推送，三个文件留在工作区，未纳入 `node_modules` 软链。
