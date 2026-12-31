# 第二十九轮 · ops-ssh 跳板机桥接加固

## 接口核对

`Remote::handshake` 在已有父会话时调用 `Bridges::attach`。下一跳的
`Profile.host` 和 `Profile.port` 传给父会话的 `channel_direct_tcpip`，
来源地址参数仍为 `None`。成功后子会话持有本地套接字的一端，工作线程在另一端
与 SSH 通道之间双向搬运字节。打开通道失败时直接返回，不尝试直连。

这里没有按名称分发操作的 RPC 接口。任意字节都可能属于 SSH 数据，包括空字节、
无效 UTF-8、未知操作名和跨块的多字节字符。桥接层不解析、不改写这些内容。
建通道、建套接字、配置非阻塞模式和启动线程各有固定的本地错误提示。
调用方添加的跳点名称、指纹检查和登录流程不在本轮修改范围内。

## 边界与兼容

| 场景 | 处理 |
| --- | --- |
| 下一跳地址 | 打开通道前复用 `ops_core::validate_host_port`。空白、内嵌 NUL、Unicode 主机名、超过 63 字节的标签或超过 253 字节的主机名均拒绝。有效主机名和 IPv6 原样传入 |
| 端口 | `Profile.port` 的 `u16` 类型在反序列化时拒绝负数、越界和非整数类型。桥接层拒绝 0，接受 1 至 65535 |
| 空读、短写和重试 | 读到 0 返回 `UnexpectedEof`。写入 0、`WouldBlock` 和 `Interrupted` 表示本次没有进展。短写仅消耗已写部分，余下数据写完才会再次读取 |
| 计数越界 | 每个方向使用 16 KiB 缓冲区。读取计数超过缓冲区、写入计数超过待写切片均返回 `InvalidData`，在切片或更新偏移前检查 |
| 诊断 | 读写和控制操作的错误仅保留 `ErrorKind`，包含 `Unsupported` 和 `Other`。不向上层传递底层错误对象、原文或载荷 |

`Pending` 和 `progress` 同时供端口转发使用。保留既有 EOF 语义，端口转发仍由
`forwards::relay` 分别处理两个方向的半关闭。

## 专项覆盖

原实现通过既有 2 项桥接测试。首次运行新增用例复现了 4 项失败。含 NUL 的主机名
被归为开通道失败，读端报告 16,385 字节会触发切片越界，写端对剩余 4 字节报告写入
5 字节会被当成成功，I/O 错误仍持有原始诊断对象。异常计数由内存读写器模拟。

- 目标校验覆盖空串、空白、控制字符、Unicode、超长文本、63/64 字节标签、
  253/254 字节主机名、IPv6 和端口边界。假开通道函数检查目标参数与返回值，
  非法输入不得调用它。含 NUL 的用例只创建未连接的会话。
- 字节流覆盖 1 字节、16 KiB 前后各 1 字节、整块和双整块、跨块表情、组合字符、
  二进制和超过 1 MiB 的数据。短写、零写、暂时阻塞、中断、EOF 和 `usize::MAX`
  分别检查已写偏移和待写数据。
- 使用带假诊断的读写器和合成的 `ssh2::Error`，覆盖通道拒绝、超时、重试和未知错误码。
  检查固定提示、错误种类和底层错误对象是否被移除。

## 离线验证

在本工作树根目录用 Rust/Cargo 1.101.0 执行。本地没有独立的 `.local/cargo`，
默认离线缓存缺少 `base64`。按锁文件从项目已有的 `.local/cargo/registry`
只读复制索引条目及 46 个依赖包到本工作树的 `target/cargo-offline`，构建产物放在 `target/`。
以下命令使用已准备的离线缓存。

```bash
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1 CARGO_NET_OFFLINE=true
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-offline"
export TMPDIR="$PWD/target/tmp" HOME="$PWD/target/home" HARBOR_SSH_DATA="$PWD/target/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
cargo test --offline --locked --manifest-path crates/ops-ssh/Cargo.toml --test bridge_hardening -- --test-threads=1
cargo test --offline --locked --manifest-path crates/ops-ssh/Cargo.toml -- --test-threads=1
cargo build --offline --locked --manifest-path crates/ops-ssh/Cargo.toml
```

| 最终检查 | 实跑结果 |
| --- | --- |
| `bridge_hardening` 专项 | 15/15 通过，含新增 13 项和既有 2 项 |
| 整包单元测试 | 142/142 通过 |
| 整包集成测试 | 255/255 通过，含上方专项 |
| 文档测试 | 1/1 通过 |
| Cargo 合计 | **398/398 通过**，失败、忽略、过滤均为 0 |
| 离线开发构建 | 通过，退出码 0 |

为保留私有模块边界，集成测试通过 `#[path]` 编译同一份 `bridge.rs`，使用
`ops_ssh::Profile`。该文件中的两项既有单元测试也随集成测试执行，整包去重后为
**396 项**。专项单跑结果不再累加。

仅使用假数据。既有测试使用本机套接字对和回环服务。当前工具链缺少 rustfmt，
未安装组件。未跑浏览器回归或 Tauri 构建。原生桌面、Windows 真机、真实跳板机、
其他真实主机和真实数据库均未验收。
