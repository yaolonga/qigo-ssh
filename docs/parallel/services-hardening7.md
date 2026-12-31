# 第四十六轮 · systemd 服务状态解析加固（七）

分支 `parallel/services-hardening7`，基线 `983a74b`。对照[第六轮记录](services-hardening6.md)和前六组集成测试，本轮在[服务解析器](../../crates/ops-ssh/src/services.rs)补查 66 个 Unicode 非字符。范围与[进程列表](processes-hardening7.md)一致，包括 U+FDD0–U+FDEF 和 17 个平面各自末尾两个码点。固定只读命令、五列输出、字节和行数限制均不变，未增加依赖或写操作。

## [七项内存假输出测试](../../crates/ops-ssh/tests/services_hardening7.rs)

| 场景 | 检查内容 |
| --- | --- |
| 完整字段 | 在第二项的单元名前缀、实例、描述、作业文本、附加键、嵌套键和值中逐一放入 66 个非字符。原文和 JSON 转义均使严格与桌面入口整批失败，错误不回显原文 |
| 合法相邻字符 | 保留 U+FDCF、U+FDF0、U+1FDD0 和各平面倒数第三个码点，包括 U+FFFD。字面反斜杠序列 `\uFFFF` 不做二次解码 |
| 名称与重复项 | 255 字节单元名的实例分别为 U+FFFFD 和 U+10FFFD 时两项共存。代理对解码后同名、名称增至 256 字节或末字变为 U+10FFFE 均失败 |
| 描述截断 | 2,045 字节前缀加 U+FFFD 恰好 2,048 字节。换成四字节 U+10FFFD 后仅桌面入口可缩短并加省略号。省略部分含非字符、NUL 或截断代理对时仍失败 |
| 作业文本和嵌套键值 | 末尾代理对解码为 U+10FFFD 时，2,048 字节通过，2,049 字节失败。换成等长非字符 U+10FFFF 也失败 |
| 作业编号 | `job` 和 `job_id` 取 4,294,967,295 通过。超一、负数和指数写法失败。键尾添加 U+FFFD 后按普通元数据校验，添加 U+FFFE 或 U+10FFFF 时整批失败 |
| 空输出与总量 | 256 KiB 时空数组返回零项，纯空白报未返回。混入非字符、NUL 或残缺转义时报格式异常，再多一字节先报总量超限 |

## 复现与离线验证

恢复工作树写权限后，既有服务单测 **15/15 通过**。新增集成测试在修改解析器前 **2/7 通过**，退出码 101。原实现会接受带非字符的单元名、作业文本和近似作业键，也会在桌面缩短描述时丢掉含非字符的后缀并返回成功。修复后复跑 **7/7 通过**，退出码 0。

沿用[第六轮的环境隔离步骤](services-hardening6.md#本工作树离线验证)，Cargo 与 rustc 均为 1.101.0。借用主线离线缓存，HOME、临时目录和假数据放在本工作树 `target/` 内。

```sh
export PATH="$HOME/.cargo/bin:$PATH" RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$HOME/workspace/ssh-ops-client/.local/cargo" CARGO_TARGET_DIR="$PWD/target"
export HOME="$CARGO_TARGET_DIR/home" TMPDIR="$CARGO_TARGET_DIR/tmp" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$HOME" "$TMPDIR"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```
