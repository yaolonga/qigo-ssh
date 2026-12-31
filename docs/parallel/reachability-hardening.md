# 第二十八轮 · 连通性检测加固

分支 `parallel/reachability-hardening`，基线 `b561e01`。改动仅涉及 `crates/ops-ssh/src/reachability.rs`、`crates/ops-ssh/tests/reachability_hardening.rs` 和本记录。

## 检测范围与输入

桌面命令按已保存的连接 ID 取 `Store::route` 快照，释放存储锁后调用 `Route::check_reachability(None)`。每次只检测第一跳的主机和端口。经跳板时 `checkedName` 是最外层入口的显示名，`isJump` 为真。TCP 成功后立即关闭，不做 SSH 握手、收发应用数据、读取私钥或更新配置。公开 API 和返回字段保持不变。

| 边界 | 处理位置与行为 |
| --- | --- |
| 空库、找不到目标、空或重复的连接 ID | 取路由时失败。检测入口也用 `first()` 防止对空路径取下标 |
| 空主机、非法名称、IPv6 | 沿用存储层的 `ops_core::validate_host_port`。主机最多 253 字节，每个名称标签 1–63 字节，使用 ASCII 字母、数字、下划线和非首尾连字符。IPv6 须为裸地址，可内嵌 IPv4。拒绝方括号、作用域后缀、URL、用户信息和内嵌端口 |
| 端口 | JSON 必须能解码为 `u16`。负数、65536、小数、字符串等在解码时失败。0 在字段校验时失败。1 和 65535 均可用 |
| 数字形式的入口 | 共享名称语法允许纯数字标签。检测时若所有段都是十进制数字或带 `0x` / `0X` 的十六进制数字，整个入口须通过 Rust `Ipv4Addr` 解析。拒绝单整数、缩写、前导零、十六进制、越界和多余段，避免系统按另一地址解析。含普通名称标签的 `192.0.2.999.invalid` 仍可使用 |
| 重复目标 | 一次解析按首次出现顺序尝试不同的 `SocketAddr`，端口不同仍分别处理。不同 ID 共用地址、共用跳板或单独复测时各自返回结果，无跨次缓存 |

新增的 IPv4 限制只作用于本次被检测的入口。旧配置仍可读取，后续跳点不参与本机解析。输入校验失败返回固定错误，未产生网络检测结果。

## 期限与结果

默认 3 秒，最大 10 秒，先截断再计算截止时间，覆盖 `Duration::MAX`。有效入口的零预算直接返回 `timeout` 和 0 ms，不占并发名额，不建线程、不解析。正预算从解析前开始计时，线程启动、DNS 和各次 TCP 尝试共用同一截止时间。工作线程启动时若已到期便跳过解析，每次 TCP 尝试只拿剩余时间。接收时已到期的排队结果按超时处理。系统解析不能取消，调用方超时后仍在运行的解析会占用四个名额之一，直到线程完成。

| 结果 | `reachable` | `error` | `message` |
| --- | --- | --- | --- |
| 首次成功，停止尝试 | true | null | TCP 可达 |
| 期限耗尽或 TCP 超时 | false | timeout | 检测超时 |
| TCP 连接被拒绝 | false | refused | 连接被拒绝 |
| 解析失败或无地址 | false | dns | DNS 解析失败 |
| 其他 TCP 错误 | false | other | 其他网络错误 |

期限内所有尝试均失败时沿用最后一个不同地址的错误类别。消息不拼接解析器和套接字的原始错误，也不回显主机、用户名、私钥路径或指纹。`checkedName` 仍按约定显示保存的入口名称。并发已满、线程启动失败或中断沿用固定的调用错误。

## 离线验证

使用 Cargo / rustc 1.101.0，单并发，只跑 `ops-ssh`。所有新增用例均使用临时假配置或内存回调。首次集成测试 7/8，空 ID 样本同时清空了名称，先触发名称校验。保留有效名称后复测通过。

| 项目 | 最终实测 |
| --- | --- |
| `reachability_hardening` 集成 | 8/8 通过，覆盖路由、名称和地址、端口、零预算、跳板、重复连接、返回字段与配置不变 |
| `reachability::tests` 无网络单测 | 7/7 通过，包含模拟解析与 TCP、极大预算、过期、地址去重和错误脱敏 |
| 本 crate 过滤后回归，已含上述专项 | **314 通过，0 失败，0 忽略**。单元 111、集成 202、文档 1。另过滤 28 项 |
| `cargo build --offline --locked` | dev 构建通过，退出码 0 |

复验时从本 worktree 根目录执行。临时 Cargo 目录只复用项目离线缓存的 `registry/cache` 和 `registry/index`。本 worktree 无独立 `.local/cargo`，使用项目已有缓存。

```bash
set -eo pipefail
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="$PWD/target/cargo-home" CARGO_TARGET_DIR="$PWD/target" CARGO_NET_OFFLINE=true
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export TMPDIR="$PWD/target/tmp" HOME="$PWD/target/home" HARBOR_SSH_DATA="$PWD/target/fixture-data"
mkdir -p "$TMPDIR" "$HOME" "$CARGO_HOME/registry"
registry="$PWD/.local/cargo/registry"
if ! test -d "$registry"; then registry=/home/hatch/workspace/ssh-ops-client/.local/cargo/registry; fi
for part in cache index; do
  test -d "$CARGO_HOME/registry/$part" || ln -s "$registry/$part" "$CARGO_HOME/registry/$part"
done
manifest=crates/ops-ssh/Cargo.toml
skip=(--skip loopback_returns_latency_sends_nothing_and_preserves_file
      --skip closed_loopback_port_is_refused --skip multihop_checks_only_the_outermost_listener)
cargo test --manifest-path "$manifest" --offline --locked --test reachability_hardening -- --test-threads=1
cargo test --manifest-path "$manifest" --offline --locked --lib reachability::tests:: -- --test-threads=1 "${skip[@]}"
cargo test --manifest-path "$manifest" --offline --locked --quiet -- --test-threads=1 "${skip[@]}" \
  --skip forwards::tests:: --skip bridge::tests::local_pairs_relay_both_directions_and_stop_when_owner_drops
cargo build --manifest-path "$manifest" --offline --locked
```

过滤了 3 项既有连通性回环测试、整个 `forwards::tests` 组和 1 项本地套接字对测试。未实测系统 DNS、真实 TCP 或 SSH 连接。原生桌面、真实主机、真实数据库均未验收。未跑浏览器回归。
