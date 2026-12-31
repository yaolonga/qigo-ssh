# 第三十一轮 · 连通性检测加固（二）

分支 `parallel/reachability-hardening2`，基线 `586cc8b`。改动限于 `crates/ops-ssh/src/reachability.rs`、`crates/ops-ssh/tests/reachability_hardening2.rs` 和本文。

## 与前轮的衔接

[第一轮加固](reachability-hardening.md)已有路由、数字 IPv4、端口解码、零预算、上限、地址去重和错误分类测试。[延迟分级](reachability-bands.md)已有前端七档规则。本轮保留第一跳范围、默认 3 秒、上限 10 秒、并发限制和原有六个 JSON 字段。新增两个 Rust 纯逻辑方法，桌面命令和前端不变。

| 本轮补测 | 处理与边界 |
| --- | --- |
| 入口校验 | `Profile::reachability_budget` 对第一跳先复用 `ops_core::validate_host_port`，再检查纯数字 IPv4 歧义，最后计算预算。零预算也拒绝非法入口。覆盖含 126 个分隔符的 253 字节名称、254 字节名称、中间标签的 63/64 字节、不可见字符和十六进制与十进制混合段 |
| IPv6 与端口 | 覆盖 45 字节的 IPv4 嵌入形式、压缩符必须省略至少一组、末尾数字组与附带端口、数字及编码作用域。端口为 `u16`，0 优先报错，1、2、65534、65535 与极端预算组合验证。越界 JSON 仍由上一轮测试覆盖 |
| 时间与分档 | 结果是否过期与耗时共用同一次计时。按完整精度判定到期，再向下取整为毫秒。测试截止点及前后 1 ns、上限前后 1 ns 和 `Duration::MAX`。模拟超大耗时超出 `u64` 毫秒时饱和，避免回绕 |
| 延迟分级 | `Reachability::latency_band` 仅处理已完成结果。可达按 0–19、20–99、100–299、≥300 ms 返回 `fast`、`normal`、`slow`、`verySlow`。不可达返回 `unreachable`，超过 JS 安全整数上限的耗时优先返回 `unknown`。覆盖三个分界前后 1 ns 及整数边界。未检测阶段由前端管理，分档不写入 JSON |
| 错误信息 | 校验错误不带原始输入。假登录信息和查询参数由片段拼接。模拟 DNS、拒绝、超时和其他 TCP 错误，逐字段核对跳板回复，不转发底层错误文本。`checkedName` 仍为保存的入口显示名 |

## 离线验证

Cargo 和 rustc 1.101.0。本工作树没有独立 `.local/cargo`，从项目离线缓存按锁文件只读复用 46 个包及索引条目，校验包摘要。首次缺少离线索引元数据，补齐工作树内的缓存后通过。构建、临时文件和假数据均在本工作树的 `target/` 下。下列命令使用已准备的离线缓存。

```bash
set -eo pipefail
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-offline" CARGO_NET_OFFLINE=true
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export TMPDIR="$PWD/target/tmp" HOME="$PWD/target/home" HARBOR_SSH_DATA="$PWD/target/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
manifest=crates/ops-ssh/Cargo.toml
skip=(--skip loopback_returns_latency_sends_nothing_and_preserves_file
      --skip closed_loopback_port_is_refused --skip multihop_checks_only_the_outermost_listener)
cargo test --offline --locked --manifest-path "$manifest" --lib reachability::tests:: -- --test-threads=1 "${skip[@]}"
cargo test --offline --locked --manifest-path "$manifest" --test reachability_hardening --test reachability_hardening2 -- --test-threads=1
cargo build --offline --locked --manifest-path "$manifest"
cargo test --offline --locked --manifest-path "$manifest" --quiet -- --test-threads=1 "${skip[@]}" \
  --skip forwards::tests:: --skip bridge::tests::local_pairs_relay_both_directions_and_stop_when_owner_drops
```

| 项目 | 实测 |
| --- | --- |
| 连通性专项 | 单元 10/10（新增 3）、第一轮集成 8/8、本轮纯逻辑集成 8/8。共 **26/26**，新增 11 项 |
| `ops-ssh` 开发构建 | 通过，退出码 0 |
| 本 crate 过滤后回归（含专项） | 单元 123、集成 335、文档 1，合计 **459 通过，0 失败，0 忽略**。另过滤 29 项（单元 28、集成 1） |

过滤了 3 项连通性回环测试、`forwards::tests` 组及桥接本地套接字对测试。桥接用例还在 `bridge_hardening` 集成目标中编入一次，两个目标都已过滤。新增集成测试只用内存数据，单元测试用固定耗时、临时假路由和模拟回调，不实际解析或建连。

当前工具链缺少 `rustfmt`，未安装组件。未跑前端或浏览器回归。原生桌面、系统 DNS、真实 TCP/SSH、真实主机、跳板和真实数据库均未验收。
