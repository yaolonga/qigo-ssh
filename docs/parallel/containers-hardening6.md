# 第四十二轮 · 远端 Docker 容器解析第六轮加固

在 `parallel/containers-hardening6`（基线 `89ed244`）上核对了[第五轮记录](containers-hardening5.md)和前五轮测试。本轮只扩展[容器解析器](../../crates/ops-ssh/src/containers.rs)的不可见字符检查。固定只读命令、七字段模板、状态分组、端口语法、各项限额和返回结构均未改动。

## 复现与修复

改动前，[本轮集成测试](../../crates/ops-ssh/tests/containers_hardening6.rs)通过 3/7。原始 JSON 中的 U+2065 和 U+1BCA0 均被接受。另两项失败涉及转义损坏后仍然合法的 JSON，以及非法字段与重复 ID 同行时的报错顺序。修复后通过 7/7。

镜像、状态说明和可选时区名沿用原始行与解码后字段两次校验。此次与系统服务对齐，新增拒绝以下 3,773 个码点。即使夹在可见文字中也整批失败，正常使用速记格式控制符的文本同样受影响。

- 3,769 个 Unicode 默认可忽略的保留码点，范围为 U+2065、U+FFF0–U+FFF8、U+E0000、U+E0002–U+E001F、U+E0080–U+E00FF、U+E01F0–U+E0FFF。
- 4 个速记格式控制符 U+1BCA0–U+1BCA3。

补充变体选择符 U+E0100–U+E01EF 仍能随正文原样保留。单独使用时沿用前几轮的内容校验。字面反斜杠开头的文本不会二次解码。

## 新增边界

| 假输出 | 实测行为 |
| --- | --- |
| Unicode 原文和 JSON 转义 | 三行样本的首尾两行正常，中间一行的镜像、状态说明和时区名分别遍历 3,773 个码点。原文触发行格式错误，转义值触发字段错误，提示不回显样例名称或镜像地址。 |
| 转义缺字 | `\uDB40\uDDEF0` 表示 U+E01EF 后跟数字 0。删除 E 后，末尾 0 补入低代理项，结果变成 U+E01F0，JSON 仍可解码但整批失败。 |
| 字段字节上限 | 包含 U+1BC9F、两端的补充变体选择符及字面 `\u2065` 时，镜像 512、状态说明 256、创建时间 64 字节均保留原文。把末尾三字节汉字换成四字节选择符，字符数不变、字节数加一，均拒绝。 |
| 空列表与截断 | 完整空列表后接第二份空列表或非空快照的任一非空截断前缀都失败。 |
| 读取中断 | 单元测试在结束标记的每个字节前模拟一次 `Interrupted`。随后遇到 EOF 时，空响应和残缺标记都失败，补齐标记才返回空列表。读取恰好 512 KiB 后中断仍会探测下一字节，多一字节报超限。 |
| 重复 ID 与限额 | 第 2,048 行恰好 16 KiB，重复首行 ID 时，转义的 U+E01EF 随文字出现报重复，换成 U+E01F0 先报字段错误。多一个空格先报行超限。2,048 个不同 ID 可通过，追加重复 ID 先报条数超限。 |
| 端口负数与溢出 | 在 2,048 字节摘要的末项使用旧式 IPv6 映射，分别替换两端端口。65,535 通过，65,536、负数、超出有符号 64 位范围的负数和 `1e309` 均拒绝。合法摘要再加一个允许的空格也因超长失败。 |

## 本工作树验证

借用主线离线缓存，构建产物、临时目录和测试数据均放在本工作树的 `target` 下。

```bash
export RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 CARGO_NET_OFFLINE=true RUST_TEST_THREADS=1
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME" || exit 1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test containers_hardening6
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --lib containers::tests::
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

专项实跑第六轮集成 7/7、容器单元 14/14（含新增的读取中断测试）。整包实跑 72 个集成测试程序，共 790 项通过，单元测试 199 项通过，文档测试 1 项通过，合计 **990/990**，0 失败、0 忽略、0 过滤。离线开发构建通过，退出码 0。中断前未取得完整结果的运行不计数。

仅使用合成数据和内存字节流，未新增远端写操作，未安装系统包。当前 stable 工具链未安装 `rustfmt`。未跑浏览器回归，原生桌面、Windows 真机、实际 Docker、真实主机和真实数据库均未验收。

按要求只尝试一次本地提交。沙箱禁止写主线 worktree 的 `.git/worktrees/containers-hardening6/index.lock`，`git add` 退出码 128，随后一次 `git commit` 因未暂存的新文件退出码 1。三个文件和 `node_modules` 软链均留在工作区，未推送。
