# 第三十五轮 · 本地连接存储加固（三）

分支 `parallel/store-hardening3`，基线 `148e77d`。改动限于 [store.rs](../../crates/ops-ssh/src/store.rs)、[store_hardening3.rs](../../crates/ops-ssh/tests/store_hardening3.rs) 和本文。沿用[首轮](store-hardening.md)的文件大小、原子替换和指纹处理，以及[第二轮](store-hardening2.md)的解析位置、名称长度和备份归并规则。未增加写操作或更改 JSON 格式。

## 校验变化

- 连接名称、用户名、分组、标签、私钥路径、落盘 ID 和跳板引用统一检查控制字符、Unicode 行段分隔符和双向控制符。沿用审计标签对零宽空格（U+200B）、词连接符（U+2060）和 U+FEFF 的限制。普通双向文字、组合音标、零宽连接符与非连接符、变体选择符仍可保留。分组和标签在去首尾空白前检查。未授权的导入项仍可暂缺用户名。
- 用户名和私钥路径超长时分别提示原有的 128 和 4096 个 UTF-8 字节上限。私钥路径只作为文本校验。草稿分配 ID 和备份重映射之后，再检查最终 ID 和跳板引用。空白、超限或含控制字符的引用会在查找跳板前失败，提示不包含连接名。
- 共享的 `Profile::validate` 同样用于现有保存及导入流程。旧配置含上述新增拒绝的字符时，读取整份失败，原文件保留。请先备份，核对并修复涉及的字段及引用后重读。程序不会自动清洗或重写标识、用户名及路径。

## 新增只读集成测试

临时目录仅存放合成的 `servers.json`。每个拒绝样本都核对 `list`、`get`、`route`、`desktop_profiles` 和 `shared_profiles` 的错误一致，确认没有返回部分连接、原始字节不变且目录中未增加文件。

| 边界 | 实测内容 |
| --- | --- |
| 空列表和截断 | 合法 JSON 空白包围的空数组可读。仅含 BOM 或 Unicode 空白、数组中夹零宽空格、尾随 NUL 或行分隔符均拒绝。可选字段截在负号、指数符号、布尔值、空值或代理对内部时提示第 3 行意外结束 |
| 末尾括号 | 两条完整记录的右方括号落在第 2,097,152 字节时成功。恰好读满但缺括号时报意外结束，补在第 2,097,153 字节时报超限 |
| 字符和长度 | 六个字段各测 21 个转义控制或不可见字符。含转义代理对的用户名、绝对路径、ID 和跳板引用分别核对 128、4096、128、128 字节及各加 1 字节。分组和单标签按去首尾空白后的 64/65、32/33 字节检查 |
| 重复和归一化 | 转义后重复的可选键即使先写了空值或假值也拒绝。字面 ID 与等价转义 ID 能互相引用，重复出现时整份失败。预组合与分解形式的文本保持不同。标签含重复项和空项时先按 16/17 项检查，再按首次出现顺序去重 |
| 数值 | 端口 1、65535 与最近使用时间 0、8,640,000,000,000,000 可读并按时间排序。上限加 1 拒绝，恢复原文件后同一实例可重读。直接插入负零、负数、整数形式的指数值、指数上溢与下溢、`u64::MAX`、再加 1 和 4096 位十进制数，均不能转为有效字段 |

## 单并发离线验证

Rust 和 Cargo 均为 1.101.0。仅复用主线 `.local/cargo/registry` 的包缓存和索引。依赖解包、构建、测试临时目录及模拟用户目录均在本工作树 `target/` 下。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
registry="$HOME/workspace/ssh-ops-client/.local/cargo/registry"
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-home"
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
mkdir -p "$CARGO_HOME/registry" "$TMPDIR" "$HOME"
# 仅首次准备本工作树缓存时执行
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked -p ops-ssh --test store_hardening --test store_hardening2 --test usage --quiet -- --test-threads=1
cargo test --manifest-path "$manifest" --offline --locked -p ops-ssh --test store_hardening3 -- --test-threads=1
cargo build --manifest-path "$manifest" --offline --locked -p ops-ssh
cargo test --manifest-path "$manifest" --offline --locked -p ops-ssh -- --test-threads=1
```

改动前，前两轮存储专项及 `usage` 共 14 + 11 + 8 = 33 项通过。新增专项初跑 8 通过、4 失败，复现双向控制符被接受（含空用户名场景）、无效跳板引用回显名称、超长用户名提示不准确。修正后新增专项 12/12 通过，离线开发构建退出码 0。

中断后在可写工作树重新执行构建和整包测试，均以退出码 0 完成。以下按最后一次完整运行的执行次数统计，专项已计入集成测试。

| 最终实跑范围 | 结果 |
| --- | --- |
| 三轮存储专项和 `usage` | 14 + 11 + 12 + 8 = 45 项通过 |
| `ops-ssh` 单元测试 | 168/168 通过 |
| 集成测试（44 个目标） | 507/507 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **676/676 通过，0 失败，0 忽略，0 过滤** |

新增测试只使用临时目录和假数据，整包包含既有的本机回环测试。未安装额外组件，stable 工具链缺少 `rustfmt`，未运行自动格式检查。未运行浏览器回归或 Tauri 构建。原生桌面、Windows 真机、真实主机及真实数据库均未验收。
