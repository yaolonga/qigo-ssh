# 第三十二轮 · ops-ssh 跳板机桥接加固（二）

分支 `parallel/bridge-hardening2`，基线 `fbd146b`。改动限于 `crates/ops-ssh/src/bridge.rs`、`crates/ops-ssh/tests/bridge_hardening2.rs` 和本文。

## 与首轮的衔接

[首轮记录](bridge-hardening.md)已覆盖主机与端口基本边界、短写、重试、EOF、计数越界及 I/O 诊断脱敏。本轮在 `open_channel` 先按 UTF-8 字节数拒绝超过 253 字节的主机，避免共享校验先扫描长串首尾空白。其余输入继续交给 `ops_core::validate_host_port`。校验失败统一返回固定地址提示，不附带输入、底层诊断，也不调用开通道函数。合法目标沿用原始拼写和端口。

`Bridges::attach` 固定打开 `direct-tcpip`，没有可选命令名。SSH 字节流仍原样转发。命令用例直接调用 `Remote::exec` 在开命令通道前使用的 `ops_core::allowed_command`，没有执行远程命令。配置解码与白名单沿用既有实现。

| 补测边界 | 结果 |
| --- | --- |
| 未知命令与大小写 | 未知名、通道名、空串、全角空格、合法前缀追加 256 KiB 空格和带假参数的输入均返回固定白名单错误。逐个切换九条命令及选项中每个小写字母的大小写，均被拒绝 |
| 参数名与类型 | `Profile` 拒绝额外命令或通道字段、缺失或大小写错误的地址字段。主机不接受空值、布尔、数值、数组或对象。端口不接受空字符串、空白、浮点数、数组或对象 |
| 地址与长度 | 127 个单字母标签加分隔符恰好 253 字节，追加 1 字节拒绝。中间标签测 63/64 字节。混合大小写名称和含大写十六进制的 IPv6 原样传入。零宽字符、首尾空白和 384 KiB 全角空格均拒绝 |
| 脱敏与失败路径 | 拼接的假登录信息、编码分隔符和查询参数均不出现在地址错误中。模拟开通道返回 EAGAIN 或超时，含换行和假字段的诊断只产生固定开通道错误，不进入转发循环 |

## 离线验证

Cargo 与 rustc 1.101.0。本工作树无独立 `.local/cargo`，从项目离线 registry 按锁文件只读复用 46 个本机构建包，逐包核对摘要。首次离线解析缺少 `wasi` 索引，补齐锁文件依赖的索引条目后通过。以下命令在已准备好缓存的工作树根目录执行。

```bash
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-offline"
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
mkdir -p "$TMPDIR" "$HOME"
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked -p ops-ssh --test bridge_hardening2 -- --test-threads=1 --skip bridge::tests::
cargo build --manifest-path "$manifest" --offline --locked -p ops-ssh
cargo test --manifest-path "$manifest" --offline --locked -p ops-ssh --test bridge_hardening --test bridge_hardening2 -- --test-threads=1
cargo test --manifest-path "$manifest" --offline --locked -p ops-ssh --quiet -- --test-threads=1
```

| 检查 | 实跑结果 |
| --- | --- |
| 本轮新增纯逻辑 | 9/9 通过，过滤 2 项既有单测 |
| 两轮桥接集成目标 | 首轮 15/15，本轮 11/11 |
| 离线开发构建 | 通过，退出码 0 |
| 整包回归，已含专项 | 单元 153、集成 32 组 378、文档 1，合计 **532 次通过**，失败、忽略、过滤均为 0 |

两份集成测试通过 `#[path]` 编译私有模块，各自带入 `bridge.rs` 中的 2 项单测。扣除相对库单测多出的 4 次执行，整包为 **528 项**。专项单跑不另计。

新增用例只用内存假数据和模拟回调。整包包含既有本地套接字对及回环测试。工具链缺少 rustfmt，未安装组件。未跑浏览器回归或 Tauri 构建。原生桌面、Windows 真机、真实跳板机、其他真实主机及真实数据库均未验收。
