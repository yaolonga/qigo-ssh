# 第四十四轮 · ops-ssh 审计记录加固（六）

分支 `parallel/audit-hardening6`，基线 `c45c131`。对照[第五轮记录](audit-hardening5.md)和既有测试，只改[审计文本校验](../../crates/ops-ssh/src/audit.rs)，新增[第六轮集成测试](../../crates/ops-ssh/tests/audit_hardening6.rs)。文件格式、读取窗口、排序、锁和轮转逻辑不变，未新增写操作。

## 复现与修正

改动前第五轮专项 **10/10 通过**。第六轮专项首跑 **6 项通过、4 项失败**。两项失败涉及非字符，另两项在序列化快照中检出了拼接的假数据标记。修正后第六轮 **10/10 通过**。

- 与[监听端口](ports-hardening6.md)对齐，拒绝 U+FDD0–U+FDEF 及 17 个平面各自末尾两个码点。用本机 Node 的 Unicode 16.0 属性 `Noncharacter_Code_Point` 逐码点核对，范围一致，共 66 个。若旧记录把非字符当作内部标记，相关行或标签也会被过滤。
- 仅在敏感标记匹配副本中把全角英文字母、数字、连字符、下划线、单双引号及弯引号转成对应的半角形式，继续合并空白、识别全角冒号和等号。补查带分隔符的 `api key`、`privateKey` 和 `private-key`。保留原文大小写、UTF-8 字节预算、URI 路径与查询边界及 MCP 精确匹配规则。
- 解码后检查全文。来源、类别、动作或摘要命中则跳行，连接 ID、连接名、片段名、文件名分别省略。已有记录路径复用标签校验。含同样字样的普通名称可能误命中，显式标记无法覆盖任意自由文本中的秘密，旧日志仍是本机明文。

## 新增边界

专项只在本工作树的 `target/` 临时目录构造假 JSONL。通过 `AuditLog::read` 检查当前路径和字节数，逐字节比对两代原件，并检查序列化快照不含假数据标记。

| 输入 | 实测结果 |
| --- | --- |
| 66 个非字符逐个嵌入原文或单独用 JSON 转义表示，覆盖四个必需文本和四个可选标签 | 660 行中只保留 132 条标签已省略的事件。相邻的 U+FDCF、U+FDF0、U+FFFD、U+10FFFD 和字面反斜杠序列保留 |
| 1,024 字节正文后追加转义的全部 C0、DEL、C1 或非字符样例 | 均跳过整行，截短不会隐藏非法尾部 |
| 全角或混排的键、弯引号及变体拼写，标记起点在 1,024 字节或 64 KiB 前一字节、到界及超一字节 | 普通摘要及旧导入摘要跳行。旧广播名单在 64 KiB 后命中标记或非字符只省略连接名，保留连接 ID。无对应赋值的说明文字原样保留 |
| 全角字母用 JSON 转义表示，解码后为 128 / 129 或 1,024 / 1,025 字节 | 到界保留，超限来源跳行、标签省略，普通摘要留下 1,020 字节正文及省略号。全角近似拼写不能获得 MCP 来源、工具或命令匹配 |
| 两代均空，或两代混排缺失、空串、null 与重复键 | 空快照无事件。可选字段清理后相同的三条事件逐条保留。原键与多处转义的同名键按两种顺序混排均跳行 |
| 时间、进程 ID、大小和耗时取上限、上限加一及其负值，另测补 96 个零后配负指数、带超大指数的零和负零及残缺指数 | 只有四项都为合法上限整数的事件保留 |
| U+10FFFD 的 JSON 代理对逐位置截断、错序、缺失或错配 | 只保留坏行两侧和另一代的三条完整重复事件 |
| 5 MiB 与 5 MiB 加 1 字节，另把窗口起点移到四字节字符的三个续字节 | 恰好到界保留首尾事件，超一字节时即使只裁去行首空格也跳过首行。三个续字节位置均只保留完整末行 |

## 离线验证

在本工作树根目录使用 stable Rust 1.101.0 和主线 Cargo 缓存。第五轮专项在改动前执行，第六轮专项在修正前后各执行一次。

```sh
set -eo pipefail
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$HOME/workspace/ssh-ops-client/.local/cargo" CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test audit_hardening5
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test audit_hardening6
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

修正后的第六轮专项、开发构建和整包测试均退出 0。下表按整包实际输出统计，单跑的专项不重复累计。

| 检查 | 结果 |
| --- | --- |
| 离线开发构建 | `dev` 通过 |
| 单元测试 | 208/208 通过 |
| 审计集成测试 | 原审计和第一至第六轮依次为 17、22、7、10、10、10、10，共 7 组，86/86 通过 |
| 其他集成测试 | 73 组，771/771 通过。含审计共 80 组，857/857 通过 |
| 文档测试 | 1/1 通过 |
| **整包合计** | **1,066/1,066 通过，0 失败、0 忽略、0 过滤** |

整包包含既有本机回环测试。stable 工具链缺少 rustfmt，未安装组件。未运行浏览器回归或 Tauri 构建。原生桌面、Windows 真机、真实主机和真实数据库均未验收。

## 本地提交

沙箱内本工作树的 Git 元数据目录不可写，两个新文件未加入索引。按指定身份仅对上述源码、测试和本文尝试一次 `git commit --only`，Git 因不识别两个新文件的路径退出 1。三份改动留在工作区，未暂存、未重试、未推送，未纳入 `node_modules` 软链或构建产物。
