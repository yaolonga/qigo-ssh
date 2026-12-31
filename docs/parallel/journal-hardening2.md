# 第三十二轮 · 服务日志解析加固（二）

分支 `parallel/journal-hardening2`，基线 `fbd146b`。本轮修改[解析器](../../crates/ops-ssh/src/journal.rs)，新增[假输出集成测试](../../crates/ops-ssh/tests/journal_hardening2.rs)。沿用[第二十六轮](journal-parse-hardening.md)和[第二十九轮](journal-hardening.md)的 JSONL 校验、固定错误和整批失败规则。

## 原始快照与可选折叠

[统计和导出](journal-export.md)依赖原始行序、次数和空消息。[级别筛选](journal-filter.md)依赖正文开头。桌面 `Remote::read_journal` 和 `JournalEntry::parse_output` 继续逐条返回 `timestamp`、`message`，拒绝解码后含换行的消息。查询、服务名单、行数档位和权限不变。没有增加远端命令、写操作或 MCP 入口。

新增 `JournalEntry::parse_folded_output(output, code, lines)`，调用方可对已有的内存文本生成摘要。桌面未接入此入口。每组含 `firstTimestamp`、`lastTimestamp`、`lines` 和 `occurrences`，时间取原序首尾记录的毫秒值，即使时钟回拨也不排序。每个数组元素都是一行无控制符的文本。

- **堆栈**　识别错误头后的空格缩进 `at` 栈帧、`Caused by:` 异常和 `... N more`，以及 Python `Traceback` 的 `File` 行、紧跟文件行的一行简单调用或 `raise` 调用、异常末行。支持相邻 JSONL 记录和单条 `MESSAGE` 中经 JSON 转义的 LF、CRLF。递归栈帧逐行保留。普通缩进、孤立帧和 `at 12:30` 在独立记录中各自保留。
- **识别限制**　只接受上述常见格式。单条消息里出现无法识别的续行、空续行、尾换行、单独 CR 或制表符，整批失败。字面反斜杠序列不做二次解码。原始 JSONL 中的裸换行始终分隔记录。
- **折叠**　先归并栈帧，再按完整行数组逐字比较，仅相邻且相同的事件累计次数。大小写、空格和 Unicode 规范形式不同会分组。空消息可折叠，非连续重复另起一组。首尾时间包含所有参与归并的记录。
- **来源和优先级**　`_MACHINE_ID`、`_BOOT_ID`、`_SYSTEMD_UNIT`、`_SYSTEMD_INVOCATION_ID`、`_STREAM_ID`、`_PID`、`SYSLOG_IDENTIFIER`、`SYSLOG_PID`、`PRIORITY` 任一值或有无发生变化，都会切断归并和折叠。游标和单调时间的变化不切断。原查询只显式请求 `MESSAGE`，缺少来源字段时无法区分未提供的来源。元数据不进入摘要。

## 新增边界

| 项目 | 实测样本与预期 |
| --- | --- |
| 优先级 | 解码后的键和值参与校验。转义的 0、7 与直接写出的值等价。紧邻下界的斜杠、8、拼出的多位值、非 ASCII 数字、附加变体选择符、同值重名键均拒绝 |
| Unicode | 两个入口均增加拒绝 U+034F、U+1D173–U+1D17A、U+E0001、U+E0020–U+E007F。覆盖原文、转义代理对、元数据键值和栈帧。相邻合法字符、组合重音及补充变体选择符保留 |
| 空输出与截断 | 摘要入口仅零退出且零字节返回空数组。重复段后接空白行、裸帧、缺末尾 LF 的完整对象、转义中途截断、孤立代理项或坏字段时均整批失败。超时始终使用固定提示 |
| 上限 | 以原始输入检查请求记录数、每行 16 KiB 和整批 1 MiB。50 条可归为一个堆栈，51 条不能绕过 50 条限制。64 条相同记录恰好 1 MiB 可折叠，超限失败 |

## 本工作树验证

改动前日志单测 15/15、原集成 14/14 通过。首批新增 3 项在旧实现上 2 通过、1 失败，复现 U+034F 被接受。扩展到 14 项时 11 通过、3 失败，随后收紧 `at` 位置判断，补上 Python 调用行及来源边界。

按[上一轮离线环境](transfer-hardening2.md#离线验证)只读复用项目 Cargo 的 registry 索引和包缓存，构建、临时目录、测试主目录和假数据均隔离在本工作树 `target/`。Rust 与 Cargo 均为 1.101.0 stable。

```bash
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
args=(--manifest-path crates/ops-ssh/Cargo.toml -p ops-ssh --offline --locked)
cargo test "${args[@]}" --lib journal:: --quiet -- --test-threads=1
cargo test "${args[@]}" --test journal_hardening --test journal_hardening2 --quiet -- --test-threads=1
cargo build "${args[@]}"
cargo test "${args[@]}" --no-fail-fast --quiet -- --test-threads=1
```

| 检查 | 修复后实测 |
| --- | --- |
| 日志专项 | 单测 15/15，原集成 14/14，本轮集成 14/14，共 **43/43** |
| `ops-ssh` 单元测试 | 153/153 通过 |
| 集成测试 | 32 组，381/381 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计，已含日志专项 | **535/535 通过，0 失败、0 忽略、0 过滤** |
| 离线开发构建 | 通过，退出码 0 |

本轮专项只用虚构 JSONL。整包既有测试涉及本机回环及临时假数据。工具链未安装 rustfmt，未运行自动格式检查。未跑浏览器回归或 Tauri 构建。原生桌面、真实主机、实际 `journalctl` 输出和真实数据库均未验收。
