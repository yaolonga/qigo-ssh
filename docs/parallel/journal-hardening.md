# 第二十九轮 · 服务日志解析加固

分支 `parallel/journal-hardening`，基线 `a39a96d`。本轮修改 [日志解析器](../../crates/ops-ssh/src/journal.rs)，扩展第二十六轮已有的 [集成测试](../../crates/ops-ssh/tests/journal_hardening.rs)。

## 读取和级别

- 桌面仍通过 `Remote::read_journal` 在同一连接上读取服务日志。服务名单、50/100/200/500 行四档限制和 `journalctl --output=json --output-fields=MESSAGE` 查询保持不变。未新增命令、写操作或 MCP 入口。
- `JournalEntry::parse_output` 与远端读取共用解析流程。每条记录只返回毫秒时间 `timestamp` 和原文 `message`。可缺省 `PRIORITY`，如有则只接受字符串 `"0"` 至 `"7"`，校验后丢弃。
- [前端分级](../../src/journalFilter.ts) 在本机识别消息开头的 `ERROR`、`WARN` / `WARNING`、`INFO`、`DEBUG`。无标记、`TRACE`、`<3>`、`ERRORish` 或只在正文中间出现的标记归为未知。后端原样返回这些消息，集成测试核对返回字段和正文。

## 假输出边界

| 输入 | 预期行为 |
| --- | --- |
| 空响应 | 仅退出码为零且输出为零字节时得到空快照。空白行失败，空消息、首尾空格、重复行和顺序保留 |
| 级别 | 覆盖八个合法优先级。空值、文字、数字类型、全角数字、多位字符串和解码后重复的 `PRIORITY` 均使整批失败 |
| 多行消息 | 原文或 JSON 解码后含 CR、LF、CRLF、NEL、行分隔符或段分隔符时整批失败。反斜杠与字母 n 组成的可见文本原样保留 |
| 时间戳 | `__REALTIME_TIMESTAMP` 必须是 1 至 20 位 ASCII 十进制数字字符串，宽度按 `u64` 上限计算，前导零计入位数。拒绝缺失、符号、空格、小数、指数、日期文本及溢出。微秒整除 1,000 后检查 JavaScript Date 上限 8,640,000,000,000,000 毫秒 |
| Unicode | 中文、普通表情、变体选择符和组合字符原样保留，合法 JSON 代理对正常解码。拒绝孤立代理项。原行、解码后的键和所有值（包括舍弃的元数据）都检查控制字符 |
| 不可见字符 | 在原有检查上增加软连字符 U+00AD、蒙古文元音分隔符 U+180E、不可见运算符 U+2061–U+2064、已弃用的格式控制符 U+206A–U+206F 和行间注释控制符 U+FFF9–U+FFFB |
| 截断尾行 | 非空响应每行必须以 LF 结尾。测试在完整首行后逐个字符边界截断末行，同时覆盖仅缺 LF 和残缺 JSON 补上 LF 的情况。读取器单测另覆盖 UTF-8 多字节字符内部截断 |
| 行长和总量 | 每行按解码前的 UTF-8 字节计，最多 16 KiB，不含 LF。合并输出最多 1 MiB，计入 LF。两项均验证恰好到界和多一字节 |

任一坏行使整批失败，不返回已解析的前缀。错误使用固定中文提示，不携带正文或远端诊断。

## 本工作树离线验证

先用扩展后的 14 项集成测试运行原解析器，12 通过、2 失败。旧实现接受了 21 位前导零填充的时间戳和含软连字符的消息。本轮还为旧单测中的畸形字段、重复字段和异常时间戳补齐末尾 LF，确保这些样本能到达字段校验。

本工作树没有独立的 `.local/cargo`。按 `crates/ops-ssh/Cargo.lock` 从项目已有的 `.local/cargo/registry` 只读复制索引及本平台所需的 46 个缓存包到本工作树的 `target/cargo-offline`。使用 Rust/Cargo 1.101.0 stable，从工作树根目录串行执行。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$PWD/target"
export CARGO_HOME="$CARGO_TARGET_DIR/cargo-offline" TMPDIR="$CARGO_TARGET_DIR/tmp"
export HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked -p ops-ssh --test journal_hardening -- --test-threads=1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked -p ops-ssh --lib journal:: -- --test-threads=1
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked -p ops-ssh
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked -p ops-ssh -- --test-threads=1 --quiet
```

| 范围 | 修复后实测 |
| --- | ---: |
| 日志集成测试 | 14/14 通过 |
| 日志单元测试 | 15/15 通过 |
| `ops-ssh` 单元测试 | 143/143 通过 |
| `ops-ssh` 集成测试 | 21 组，247/247 通过 |
| `ops-ssh` 文档测试 | 1/1 通过 |
| 整包合计，已含两项日志专项 | **391/391 通过，0 失败，0 忽略** |
| 离线开发构建 | 通过，退出码 0 |

测试使用虚构数据，未运行浏览器回归或 Tauri 构建。工具链未安装 rustfmt，未运行自动格式化。原生桌面、真实主机、真实 `journalctl` 输出和真实数据库均未验收。
