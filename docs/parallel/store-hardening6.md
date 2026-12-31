# 第四十四轮 · 本地连接存储加固（六）

分支 `parallel/store-hardening6`，基线 `c45c131`。改动限于 [store.rs](../../crates/ops-ssh/src/store.rs)、[route.rs](../../crates/ops-ssh/src/store/route.rs)、[第六轮集成测试](../../crates/ops-ssh/tests/store_hardening6.rs) 和本文。沿用[第五轮](store-hardening5.md)的文件格式、字节上限、重复键校验和悬空跳板定位，未新增写操作。

## 修复与兼容性

- **Unicode 非字符**　与[连通性检测](reachability-hardening6.md)对齐。JSON 能解码的 U+FDD0–U+FDEF 和 17 个平面末尾的两个码点共 66 个，原先可单独作为名称，也能嵌入正文。现在名称、用户名、分组、标签、私钥路径、最终 ID 和跳板引用均拒绝这些码点。含这类文本的旧列表整份读取失败，原文件保留，程序不会自动删字符或合并 ID。读取、保存和导入沿用共享校验。
- **空用户名**　未授权的导入草稿仍可读取。逐跳检查登录信息时，错误只指出目标主机或第几跳，避免 MCP 授权失败时披露未共享跳板的名称。
- **逐跳名称**　指纹检查和连接阶段共用的跳点提示，仅在名称全部由 Unicode 字母数字、点、下划线或连字符组成时附上名称。带空格、表情、连接串或赋值语法的名称只显示位置。原始名称、引用和授权不变。此规则无法识别仅含字母数字的秘密，连接名称仍应避免填写敏感信息。

## 新增只读用例

测试夹具仅在隔离临时目录放置合成的 `servers.json`，模拟敏感文本在运行时由片段拼接。损坏列表逐项核对 `list`、`get`、`route`、`desktop_profiles`、`shared_profiles`，要求错误一致、不包含测试标记、不返回合法前缀，文件字节与目录项保持原样。私钥路径只作文本校验。

| 边界 | 实测内容 |
| --- | --- |
| 非字符与控制字符 | 66 个码点逐个单独作名称，再以原文和 JSON 转义放在解码后第 128 字节结束的位置。另查 U+0080、U+009F、相邻可用码点和字面反斜杠 |
| 字段上限 | 以 U+10FFFD 结尾的用户名、分组、标签、绝对路径分别达到 128、64、32、4,096 个 UTF-8 字节。多 1 字节拒绝，同长度替换为非字符也拒绝 |
| 空项和重复条目 | 前 15 个标签相同，末项为空白或重复时归并，藏有禁用字符时整批拒绝，第 17 项即使为空也超限。字面转义和已解码 ID 可独立引用，解码后相同的 ID 拒绝。引用和目标同时含非字符也拒绝 |
| 异常与截断 | 代理项倒序、跨标签拆分、低代理项损坏均拒绝。删除一个十六进制位后，U+10FFFD 和后续字母 E 变成 U+10FFFE，JSON 仍完整但标签无效。文件恰好 2,097,152 字节时区分合法分组与第 2 行低代理项截断，再加 1 字节优先报大小超限 |
| 数值与重复键 | 端口与最近使用时间的首值分别放入上限、上限加一、最小有符号 64 位整数、负浮点零和超出无符号 64 位的整数，再用全转义键重复提交合法上限，均拒绝 |
| 敏感信息 | 空用户名分别位于未共享的第 1 跳和目标。异常指纹分别位于第 2 跳和目标，检查模拟连接串、全角等号赋值和 Bearer 文本不进入错误，普通中文名称仍可定位 |

## 单并发离线验证

Cargo 和 rustc 均为 1.101.0。仅借用主线 Cargo 的 registry 缓存和索引，依赖解包、构建、临时文件及模拟用户目录均在本工作树 `target/` 下。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
registry="$HOME/workspace/ssh-ops-client/.local/cargo/registry"
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-home"
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
mkdir -p "$CARGO_HOME/registry" "$TMPDIR" "$HOME"
# 仅首次准备缓存时执行
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test store_hardening5
cargo test --manifest-path "$manifest" --offline --locked --test store_hardening6
cargo build --manifest-path "$manifest" --offline --locked
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

原实现第五轮专项 **11/11**。第六轮首跑 **2/10**，其中一处夹具误把长转义 ID 当作标签，触发既有 32 字节上限。修正夹具后原实现 **3/10**，5 项复现非字符漏检，2 项复现名称回显。修复后第六轮 **10/10**，离线开发构建退出码 0。

| 最终整包实跑范围 | 结果 |
| --- | --- |
| 单元测试 | 208/208 通过 |
| 集成测试（80 个目标） | 857/857 通过，含六轮存储专项 14 + 11 + 12 + 11 + 11 + 10 = **69** 项，以及 `backup` 14 项、`fingerprints` 10 项、`proxy_jump` 9 项、`ssh_config` 17 项和 `usage` 8 项 |
| 文档测试 | 1/1 通过 |
| `ops-ssh` 合计 | **1,066/1,066 通过**，0 失败、0 忽略、0 过滤，退出码 0 |

整包包含既有的本机回环测试。未运行浏览器回归或 Tauri 构建，原生桌面、Windows 真机、真实主机与真实数据库均未验收。当前工具链未安装 `rustfmt`，未运行自动格式化。

**本地提交**　Git 元数据只读，暂存时无法创建 `index.lock`。按指定身份尝试一次 `git commit --only`，因两个新文件未能加入索引而退出，退出码 1。上述四个文件保留在工作区，未暂存、未重试、未推送，未纳入 `node_modules` 软链。
