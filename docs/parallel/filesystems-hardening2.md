# 第三十轮 · 文件系统容量解析第二轮加固

分支 `parallel/filesystems-hardening2`，基线 `af994af`。对照[上一轮记录](filesystems-hardening.md)和[磁盘查询约定](../../README.md#磁盘查询要求与校验)，保留固定的 `df -P -k` 命令、结束标记、六个序列化字段和整批失败规则。

## 复现与修复

原有单元测试 9/9 和上一轮集成测试 14/14 通过。[新增集成测试](../../crates/ops-ssh/tests/filesystems_hardening2.rs)在原实现上通过 9/10。向 `/数据/归档` 的「归」和「档」之间插入软连字符 U+00AD 后，两条看起来相同的路径能同时进入快照。

[解析器](../../crates/ops-ssh/src/filesystems.rs)沿用本 crate [日志解析器](journal-hardening.md)的字符范围，来源和挂载点各增查 15 个字符，包括 U+00AD、U+180E、U+2061–U+2064、U+206A–U+206F 和 U+FFF9–U+FFFB。任一命中均拒绝整批，合法名称按 UTF-8 原文保留。实际名称即使用这些字符表达排版意图，也会触发此限制。

## 补测边界

| 场景 | 本轮验证 |
| --- | --- |
| 空格与 Unicode | 反斜杠后接真实空格，以及 U+1680、U+2007、U+2009、U+202F、U+205F 均失败。字面量 `\040`、`%20`、可见符号 `␠` 和普通表情分别原样保留 |
| 容量与取整 | MiB 至 EiB 五个 1024 进制分界各测前后 1 KiB 和正好到界，三列均保留原始 KiB。总量、已用、可用各为 1 KiB 时，1%、50%、100% 均可能合法。接近安全整数上限时，移动 1 KiB 仍能区分 99% 和 100% |
| 超过 100% | 满盘、负可用量与 101% 组合整批失败。256% 和 356% 不能回绕成 0% 和 100% |
| 只读挂载 | 只读镜像与写满的数据盘均可返回 100% 和 0 KiB 可用。路径内的 `(ro)` 原样保留，独立第七列 `(ro)` 失败。六列没有挂载选项，无法判断读写权限 |
| 伪文件系统 | 有效的 `tmpfs`、`devtmpfs`、`proc`、`sysfs` 假记录保留来源、路径和顺序。零容量或占位符行仍使整批失败。来源不代表文件系统类型，[前端分类](disk-group.md)仍按路径区分 `/dev/shm` 和 `/var/tmp` |
| 空输出与截断 | 含两行数据的响应从空串到缺末尾 LF 的所有不完整 UTF-8 文本前缀均失败。即使补回换行和结束标记，第二行在绝对路径前截断也失败。读取层另测四字节字符缺末尾 1、2、3 字节。若路径本身缩短后仍是合法绝对路径且行尾和标记完整，协议无法识别这种改写 |

## 本工作树验证

Rust/Cargo 1.101.0，离线复用项目 `.local/cargo/registry` 的 `cache` 和 `index`。临时 Cargo 主目录、构建产物、测试主目录和临时数据均隔离在本工作树的 `target/`。仅运行 `ops-ssh`。

```sh
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
registry="$HOME/workspace/ssh-ops-client/.local/cargo/registry"
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-home"
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$TMPDIR" "$HOME" "$CARGO_HOME/registry"
# 首次使用此工作树时链接离线缓存
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_NET_OFFLINE=true CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test filesystems_hardening2 --test filesystems_hardening
cargo test --manifest-path "$manifest" --offline --locked --lib filesystems::tests::
cargo test --manifest-path "$manifest" --offline --locked --quiet
cargo build --manifest-path "$manifest" --offline --locked
```

| 检查 | 修复后结果 |
| --- | --- |
| 文件系统专项 | 单元 10/10，上一轮集成 14/14，本轮集成 10/10 |
| 整包单元测试 | 147/147 通过 |
| 整包集成测试 | 24 组，296/296 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计，含专项 | **444/444 通过**，失败、忽略、过滤均为 0 |
| 离线开发构建 | 通过，退出码 0 |

专项只用内存假输出，未执行 `df`。整包沿用已有的本机回环测试。工具链未安装 `rustfmt`，未自动格式化。未跑浏览器回归或 Tauri 构建，原生桌面、真实主机及其实际 `df` 输出、真实数据库均未验收。
