# 第四十一轮 · 服务日志解析加固（五）

分支 `parallel/journal-hardening5`，基线 `f41b429`。对照[第四轮记录](journal-hardening4.md)和前四轮测试，本轮仅改动[日志解析器](../../crates/ops-ssh/src/journal.rs)，新增[内存假数据集成测试](../../crates/ops-ssh/tests/journal_hardening5.rs)和本文。服务名单、查询命令、权限、行数菜单、返回字段和固定错误保持不变。桌面仍逐行读取，折叠仅供 Rust 调用。未新增写操作或依赖。

## 复现与行为

修复前日志单测 **17/17** 通过，新增集成测试 **5/12** 通过。7 项失败复现了编号越界仍被接受、跨账号合并、不可见字符漏检、括号残缺的栈帧和调用被误并。

- 可选的 `_UID`、`_GID` 按 Linux 无符号 32 位编号的表示范围校验。解码后须为 1 至 10 位 ASCII 十进制数字字符串，允许 0 至 4,294,967,295，前导零计位。只检查表示范围，不判断账号是否存在或编号是否保留。负数、带符号的零、超长补零、溢出和非字符串使整批失败。应用自定义的 `UID`、`GID` 仍按普通文本处理。
- 和 `_PID` 一样，折叠时比较解码后的原字符串。编号改变、出现或消失均会切断堆栈和重复分组。`0` 与 `0000000000` 分开，转义数字和相同明文数字可合并。命令仍只显式请求 `MESSAGE`，无法区分未提供的来源。两种结果均不暴露来源字段，错误不回显正文或诊断，成功读取的消息保留原文。
- 与服务列表对齐，新增拒绝速记格式控制符 U+1BCA0–U+1BCA3，以及默认可忽略的保留码点 U+2065、U+FFF0–U+FFF8、U+E0000、U+E0002–U+E001F、U+E0080–U+E00FF、U+E01F0–U+E0FFF。用于正常速记排版也会整批失败。原文和 JSON 转义测试覆盖四个控制符及保留区间端点，包括消息、字段名、来源、丢弃字段和后续栈帧。保留补充变体选择符 U+E0100–U+E01EF 与字面反斜杠序列。
- 折叠摘要检查 `at` 位置内的圆括号和 Python 简单调用中的圆括号、引号及引号内的转义。残缺、提前闭合或串联的调用作为独立记录时单列，作为消息内续行时拒绝整批。保留带括号、撇号的路径和带嵌套调用、引号内括号的参数。该检查仅用于识别常见堆栈，不校验完整 Python 语法。

## 组合边界

| 输入 | 两个入口的检查 |
| --- | --- |
| 空输入与重复 | 零字节成功返回空结果。六条空消息原序保留，按编号原文、转义和缺失情况折叠成五组，次数依次为 1、1、2、1、1 |
| 异常与截断 | 两条相同记录之后，从末条元数据的反斜杠、引号到补充平面代理对逐字节截断。缺末尾 LF 或残缺对象补 LF 均报固定错误。有效前缀不返回，恢复完整输入后计数为 3 |
| 单行 16 KiB，不含 LF | 末字段转义数字恰好达到上限时成功。数值加一、同值键解码后重名、整行补零均报格式错误。单独多一个字节报行长超限 |
| 整批 1 MiB，含 LF | 500 条同源记录恰好填满，逐行返回 500 条，折叠返回一组双行堆栈、出现 250 次。限 499 条、低于字节上限的第 501 条、单独多一字节分别检查。非零退出码优先于超限错误 |

## 本工作树离线验证

复用中断前已建立的主线 Cargo 缓存和索引软链，解包、构建、临时目录和假数据留在本工作树的 `target/`。使用 Cargo 和 rustc 1.101.0。首次准备新工作树时执行下列命令，已有软链时跳过 `ln`。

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
cargo test "${args[@]}" --lib journal:: -- --quiet
cargo test "${args[@]}" --test journal_hardening5 -- --quiet
cargo build "${args[@]}"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 检查 | 修复后实测 |
| --- | --- |
| 第五轮集成测试单独运行 | **12/12** 通过，退出码 0 |
| 离线开发构建 | 通过，退出码 0 |
| 日志专项，已计入整包 | 单测 17/17，五轮集成依次为 14/14、14/14、15/15、12/12、12/12，共 **84/84** |
| `ops-ssh` 单元测试 | 198/198 通过 |
| 集成测试 | 68 组，753/753 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **952/952 通过，0 失败、0 忽略、0 过滤**，退出码 0 |

中断前未完成的编译不计入结果。新增用例只使用内存假数据，整包既有测试使用本机回环和临时假数据。未运行浏览器回归或 Tauri 构建。原生桌面、Windows 真机、真实主机、实际 `journalctl` 输出和真实数据库均未验收。

**本地提交**　仅对上述三个文件尝试一次。沙箱内 Git 工作树元数据只读，`git add` 无法创建 `index.lock`，退出码 128，后续 `git commit` 未执行。三份改动留在工作区，未暂存、未重试、未推送，未纳入 `node_modules` 软链。
