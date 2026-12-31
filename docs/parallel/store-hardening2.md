# 第三十二轮 · 本地连接存储加固（二）

分支 `parallel/store-hardening2`，基线 `fbd146b`。改动限于 `crates/ops-ssh/src/store.rs`、`crates/ops-ssh/tests/store_hardening2.rs` 和本文。

## 与首轮的衔接

[首轮加固](store-hardening.md)已覆盖 2 MiB 读写上限、文件类型、旧字段默认值、重复键与重复 ID、指纹保护和原子替换。沿用原有文件格式与失败处理。读取损坏的 `servers.json` 会整份报错，保留原字节。文件或目录缺失时返回空列表。失败操作仍可单独追加审计。

本轮把连接解码与共享的限长文件读取分开。先检查对象数组、必需字段和 `auth` 类型，再从原字节解码，保留对重复键和未知字段的检查。解析提示只取位置、记录序号或预先列出的字段名，不转发解析器的原始错误。名称超长时明确提示 128 个 UTF-8 字节上限。备份归并和版本校验沿用现有实现，未改动 `store/` 子目录。

| 补测范围 | 结果与边界 |
| --- | --- |
| 损坏 JSON | 对含中文和转义代理对的两条记录逐字节截断。语法错误提示行列，意外结束提示行号，覆盖 CRLF 后截断、孤立代理码元、非法转义、残缺指数和 160 层嵌套。损坏时收藏、导入、导出均失败，未生成导出文件，修复后同一实例可重试 |
| 字段缺失与类型错误 | 逐个移除 `id`、`name`、`host`、`port`、`username`、`auth`，核对第二条记录及缺失字段的提示。检查错类型和未知认证方式，验证即将跳过的重复项仍须解码。路径、指纹、跳板和最近使用时间允许 `null`，收藏和 MCP 开关不允许 |
| 名称长度 | 对 ASCII、四字节字符、混合文本检查解码后的 128 和 129 字节。覆盖创建、编辑、无用户名的落盘记录和备份中转义的重复项。超长时不截断，不部分导入 |
| 重复项归并 | 本地 ID 仍须唯一。v1 导入按登录目标归并，等价的 IPv6 写法命中同一地址，用户名区分大小写。保留本地收藏和最近使用时间、批内首条的标签。前向引用经两次归并后指向保留项。首次新增 2 条、跳过 2 条，重开后再次导入跳过 4 条，文件字节不变 |
| 版本 | 只有备份外层含 `version`。补测空值、布尔值、对象、数组、负数、浮点、指数、溢出和转义后重复的版本键。单个转义键配整数 1 可导入。版本化对象不能直接作为本地列表，单条连接也不能携带版本字段 |

## 离线验证

Rust 和 Cargo 均为 1.101.0。本工作树无独立 `.local/cargo`，按[上一轮离线环境](transfer-hardening2.md#离线验证)只读复用项目 Cargo 的 registry 缓存和索引。构建、临时目录与假数据隔离在本工作树的 `target/` 下。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
registry="$HOME/workspace/ssh-ops-client/.local/cargo/registry"
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-home"
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
mkdir -p "$CARGO_HOME/registry" "$TMPDIR" "$HOME"
# 首次准备离线缓存时执行一次
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --locked --offline -p ops-ssh --test store_hardening2 -- --test-threads=1
cargo build --manifest-path "$manifest" --locked --offline -p ops-ssh
cargo test --manifest-path "$manifest" --locked --offline -p ops-ssh --quiet -- --test-threads=1
```

改动前 `store_hardening`、`backup`、`proxy_jump`、`usage` 合计 45/45 通过。首批新增测试在原实现上 7 通过、3 失败，复现解析位置缺失、普通操作和备份导入的超长名称提示不准确。修正后 10/10 通过，再补 CRLF 截断测试并复验。

| 最终实跑范围 | 结果 |
| --- | --- |
| `store_hardening2` 专项 | 11/11 通过 |
| `ops-ssh` 单元测试 | 153/153 通过 |
| 集成测试（32 个测试文件，含上述专项） | 378/378 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **532/532 通过，0 失败，0 忽略，0 过滤** |
| 离线开发构建 | 通过，退出码 0 |

新增测试仅使用临时文件和假数据，整包沿用已有本机回环测试。当前 stable 工具链未安装 `rustfmt`，未安装组件。未运行浏览器回归或 Tauri 构建。原生桌面、Windows 真机、真实主机和真实数据库均未验收。
