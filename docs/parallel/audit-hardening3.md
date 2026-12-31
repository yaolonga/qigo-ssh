# 第三十五轮 · ops-ssh 审计记录加固（三）

分支 `parallel/audit-hardening3`，基线 `148e77d`。对照[首轮](audit-hardening.md)与[第二轮](audit-hardening2.md)，本轮修改[共享审计模块](../../crates/ops-ssh/src/audit.rs)的文本校验，补充[快照集成测试](../../crates/ops-ssh/tests/audit_hardening3.rs)。沿用 JSONL 字段、锁、两代读取窗口、排序和轮转规则。未新增写操作。测试只在本工作树的临时目录放置虚构 JSONL 字节，通过 `AuditLog::read` 取快照，每次均核对当前文件大小和两份原文件的内容。

## 复现与修正

改动前，原审计及前两轮加固集成测试分别通过 17、22、7 项。新增的首批 8 项有 5 项通过、3 项失败。修正后 8 项全部通过，再补两项精确匹配回归，共 10 项。

- **格式控制字符**　按同包进程名和传输路径的规则补查 121 个码点，含 U+00AD、U+034F、U+180E、U+2061–U+2064、U+206A–U+206F、U+FFF9–U+FFFB、U+1D173–U+1D17A、U+E0001 和 U+E0020–U+E007F。来源、类别、动作或摘要命中时跳过整行。可选标签单独省略。既有写入路径复用同一套标签校验。使用这些码点的合法排版文字和标签序列表情也可能被拒绝。
- **看似空白的文字**　逐一检查两个零宽连接字符和 260 个变体选择符。类别、动作、摘要及可选标签必须含有空白、连接字符和变体选择符以外的内容。合法文字中的连接字符、组合音标、变体选择符和组合表情原样保留。仍兼容空来源。
- **被隔开的敏感标记**　只在匹配已有显式标记的临时副本中忽略上述连接字符和变体选择符，整段检查后再截短普通摘要。原文仍决定 UTF-8 字节数、来源分组、工具和命令白名单以及旧批量字段的例外。该检查无法识别任意自由文本中的秘密，审计文件仍为本机明文。

## 其他新增边界

| 假输出 | 快照结果 |
| --- | --- |
| 逐字节截断含两、三、四字节字符及 JSON 转义的记录，混入孤立代理项、相邻对象、尾随 NUL，另将一个表情截成两代残片 | 两代只有坏行时返回零项，不跨行或跨代拼接。补入 CRLF 记录和无末尾换行的完整对象后，两项等值记录均保留 |
| 可选键用原文和 Unicode 转义重复出现，值含 null。两代含多条相同事件 | 重复键只淘汰所在行。等值事件逐条保留，同毫秒先当前代，各代后追加者在前 |
| 进程 ID 取 u32 上限，文件大小和 MCP 耗时取 u64 上限，三项另测零和上限加一 | 零和上限原值保留。逐字段注入负数、负零、浮点数、指数、前导零、字符串及 16 KiB 十进制数时只跳过坏行。时间戳另测超出 u64 的原始数字 |
| JSON 转义解码后含补充平面变体选择符，短字段 128 / 129 字节，文件名和摘要 1,024 / 1,025 字节 | 恰好到上限原样保留，多一字节时必需标识淘汰整行、可选标签整项省略、普通摘要退至完整字符再加省略号 |
| 单条无末尾换行记录占满 5 MiB，另加一字节后窗口内仍像完整 JSON | 原记录可读。超限后整条残片跳过，另一代不受影响。把窗口前一字节换为 LF 后整行可读 |
| 来源、工具、命令和动作名中插入连接字符或变体选择符，旧导入摘要和广播名单达到 64 KiB 加一字节 | 近似拼写不获得 MCP 字段或批量例外。旧版精确动作保留完整长字段，末尾的格式控制字符仍会被检出 |

## 离线验证

在本工作树根目录借用主线 Cargo 缓存，构建和测试并发均为 1。只运行 `ops-ssh`。

```sh
set -eo pipefail
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$HOME/workspace/ssh-ops-client/.local/cargo" CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test audit_hardening3
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

整包复验与开发构建均以退出码 0 结束。专项的 10 项已计入整包，未重复累加。

| 本工作树检查 | 实测结果 |
| --- | --- |
| 单元测试 | 168/168 通过 |
| 审计集成测试 | 原审计 17、首轮 22、第二轮 7、本轮 10，共 56/56 通过 |
| 其他集成测试 | 40 组，449/449 通过。含审计在内共 44 组，505/505 通过 |
| 文档测试 | 1/1 通过 |
| **整包合计** | **674/674 通过，0 失败、0 忽略、0 过滤** |
| 离线开发构建 | `dev` 通过 |

当前 stable 工具链未安装 rustfmt，未执行自动格式检查。未运行浏览器回归。原生桌面、Windows 真机、真实主机和真实数据库均未验收。
