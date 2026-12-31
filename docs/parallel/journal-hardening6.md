# 第四十四轮 · 服务日志解析加固（六）

分支 `parallel/journal-hardening6`，基线 `c45c131`。已核对[第五轮记录](journal-hardening5.md)和前五组测试。本轮仅改[日志解析器和读取单测](../../crates/ops-ssh/src/journal.rs)，新增[内存假数据集成测试](../../crates/ops-ssh/tests/journal_hardening6.rs)和本文。查询命令、服务名单、权限、返回字段和大小上限不变。未引入依赖、远端写操作或新的查询。

## 复现与修复

修复前日志单测 **17/17** 通过。第六轮集成测试在旧实现上 **3/12** 通过，9 项失败，复现了来源编号越界、不同来源误合并、异常续行误识别和直接反序列化时的错误回显。修复后单独运行第六轮集成测试 **12/12** 通过。

- **来源编号**　可选的 `_SYSTEMD_OWNER_UID`、`_AUDIT_LOGINUID`、`_AUDIT_SESSION` 沿用无符号 32 位编号的表示范围。解码后须为 1 至 10 位 ASCII 十进制数字字符串，允许 0 至 4,294,967,295，前导零计位。只校验表示范围，不查用户或会话。无前导下划线的应用字段仍按普通文本处理。
- **来源分组**　折叠时增加上述三个编号和 `_SYSTEMD_USER_UNIT`。即使系统单元、进程和用户相同，其中任一字段改变、出现或消失都会切断堆栈和重复分组。按解码后原文比较，前导零保留。查询仍只显式请求 `MESSAGE`，未提供的来源无法区分。桌面仍逐行读取，折叠仅供 Rust 调用。
- **异常续行**　Python 简单调用按嵌套顺序检查 `()`、`[]` 和 `{}`，保留引号内的括号和转义。路径内的方括号和花括号仍是普通字符。Java 的 `... N more` 结束当前帧列表，允许后接 `Caused by:` 引出的下一段。多出的帧、第二个省略标记和括号错配的调用作为独立记录时单列，作为消息内续行时整批失败。只识别常用堆栈格式，不检查完整 Python 语法。
- **错误与隐私**　直接用 Serde 反序列化 `JournalEntry` 时，错误类型的 JSON 标量可能被原样引用。现在将记录解码错误统一映射为固定格式错误，调用方不再收到该层的详细类型诊断。两个整批入口继续使用固定错误，成功时不返回来源元数据，正文保留原文。

## 新增组合边界

| 输入 | 核对内容 |
| --- | --- |
| 零字节与重复空消息 | 零条预算接受零字节。每个新编号分别测试六条空消息，逐行返回六条，折叠次数为 2、1、1、1、1。转义数字和相同明文合并，十位零和单个零分开 |
| 异常与截断 | 重复记录之间插入上限加一、超过 `u64` 的十进制字符串、负数、负零、11 位补零、全角数字、指数及非字符串。末条从转义键开始逐字节截断，分别检查缺 LF 和残缺对象补 LF。解码后同值重名也使整批失败 |
| Unicode 与控制字符 | 第五轮抽查了保留区间端点。本轮遍历 3,769 个默认可忽略的保留码点，分别插入用户单元原文和 JSON 转义的近似 `_AUDIT_SESSION` 键。两个入口均拒绝。U+E0100 的原文和代理对写法可合并，U+E01EF 和字面反斜杠序列分别成组 |
| 单行 16 KiB，不含 LF | 行尾为转义数字且编号恰好到界时成功。数值加一或整行补零报格式错误，单独多一个字节报行长超限 |
| 整批 1 MiB，含 LF | 500 条空消息只有最后一条用户单元的末段不同，逐行返回 500 条，折叠为 499 次和 1 次。请求 499 条、低于字节上限时加入第 501 条、单独多一字节分别报对应错误 |
| 读取中断 | 模拟一次 `Interrupted`。空流仍返回空串，四字节字符中途重试可恢复原文。在 1 MiB 末尾中断后，正常结束保留完整输出，再多读一个 LF 报超限 |

## 离线验证

Cargo 和 rustc 均为 1.101.0。只读借用主线 Cargo 缓存及索引，解包、编译和临时数据留在本工作树的 `target/`。下列软链仅在首次准备时创建。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
registry="$HOME/workspace/ssh-ops-client/.local/cargo/registry"
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-home"
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$CARGO_HOME/registry" "$TMPDIR" "$HOME"
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
args=(--manifest-path crates/ops-ssh/Cargo.toml --offline --locked)
cargo test "${args[@]}" --test journal_hardening6 -- --quiet
cargo test "${args[@]}" --lib journal:: -- --quiet
cargo build "${args[@]}"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 检查 | 修复后实测 |
| --- | --- |
| 第六轮集成测试单独运行 | **12/12** 通过，退出码 0 |
| 日志单测单独运行 | **18/18** 通过，退出码 0 |
| 离线开发构建 | 通过，退出码 0 |
| 日志专项，已计入整包 | 单测 18 项，六轮集成依次为 14、14、15、12、12、12 项，共 **97/97** 通过 |
| `ops-ssh` 单元测试 | 209/209 通过 |
| 集成测试 | 80 组，859/859 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **1,069/1,069** 通过，0 失败、0 忽略、0 过滤，退出码 0 |

当前 stable 工具链缺少 `rustfmt`，未安装组件，已手工检查改动和空白。新增用例只使用内存假数据，整包既有用例使用本机回环和临时假数据。未运行浏览器回归或 Tauri 构建。原生桌面、Windows 真机、真实主机、实际 `journalctl` 输出和真实数据库均未验收。

**本地提交**　仅对本文、解析器和第六轮集成测试尝试一次提交。沙箱内 Git 工作树元数据只读，`git add` 无法创建 `index.lock`，退出码 128，后续 `git commit` 未执行。三份改动保留在工作区，未暂存、未重试、未推送。已排除 `node_modules` 软链和构建产物。
