# 第二十六轮 · 端口转发规则加固

分支 `parallel/forwards-hardening`，基线 `aa241cf`。改动限于 `crates/ops-ssh/src/forwards.rs`、`crates/ops-ssh/tests/forwards_hardening.rs` 和本记录。

## 规则与入口

桌面命令通过 `Forwards::save` 和 `Forwards::start` 操作规则。原有字段校验、已保存规则判重和文件读写在 `crates/ops-ssh/src/store/forwards.rs`，目标格式还复用 `ops_core::validate_host_port`。保存时先调用 `check_endpoints` 再写入。启动时先核对已保存规则与连接路径快照，再检查端点和指纹，全部通过后才创建工作线程。

| 类型 | 监听与冲突范围 | 目标 |
| --- | --- | --- |
| 本地 `-L` | 本机 `localHost:localPort`，与动态一起跨连接判重 | 末跳访问 `targetHost:targetPort` |
| 动态 `-D` | 与本地相同 | 无固定目标，不能填目标字段或 `remotePort` |
| 远程 `-R` | 仅请求服务器监听 `127.0.0.1:remotePort`，同一连接的服务器端口不能重复 | 本机 `localHost:localPort`，可共用，不接受额外目标或自定义服务器监听地址 |

- 所有必需端口均为 1–65535。JSON 反序列化拒绝负数、65536、超大整数、小数、字符串和布尔值。0 能进入 `u16`，由规则校验拒绝。
- 三类规则的 `localHost` 只接受字面值 `127.0.0.1`、`::1`、`localhost`。后者固定按 IPv4 回环处理，不查 DNS。IPv6 回环另算。已保存的停止规则也参与判重。
- 通配绑定提示沿用前端口径。本地和动态的 `*`、`0.0.0.0`、IPv6 未指定地址仍提示「监听全部地址」，保存仍拒绝。远程的 `localHost` 是本机目标，非回环归异常。本地的固定目标不参与监听风险判断。服务器策略可能改变远程实际绑定范围。
- 名称必须非空、单行，最多 128 个 UTF-8 字节。本地转发的固定目标接受 IPv4、无方括号的 IPv6 和主机名。主机名总长最多 253 字节，单标签 1–63 字节，允许 ASCII 字母、数字、下划线与非首尾连字符，不接受空标签或末尾根点。

## 本轮补齐的边界

1. **本地转发按 IPv4 校验纯数字点分目标。** 原主机名语法会接受 `192.0.2.256`。现在仅由数字和点组成且含点的输入须通过 Rust `Ipv4Addr` 解析，拒绝越界、前导零、缩写和多余分段。`192.0.2.999.invalid` 仍按主机名处理。底层 `Store` 和前端预检保持原语法，旧数据仍可列出、修正或删除，桌面端拒绝保存或启动未修正的规则。动态 SOCKS5 请求解析未改动。
2. **保存和启动都会检查活动快照。** 外部替换规则文件后，磁盘可能缺少仍在启动或运行的监听。额外的快照检查使用与存储层相同的地址规范化和冲突提示。停止或出错的快照不单独占用端点。单元测试直接构造内存状态，不创建监听或工作线程。

## 专项验证

| 检查 | 实测结果 |
| --- | --- |
| 既有 `tests/forwards.rs` | 11/11 通过 |
| 新增 `tests/forwards_hardening.rs` | 12/12 通过，覆盖五个端口字段、地址与名称边界、空缺和错放字段、归属及编辑冲突、旧数据修复、启动快照和 2 MiB 文件边界 |
| 指定的无网络单元测试 | 2/2 通过，含新增活动快照用例和既有远程两端校验，129 项过滤 |
| **Rust 专项合计** | **25 通过，0 失败，0 忽略** |
| `cargo build -p ops-ssh --offline --locked` | dev 构建通过 |
| `scripts/test-forward-health.mjs` | 21/21 通过，0 失败、取消或跳过，Node 提示类型剥离为实验功能 |

修复前已复现数字点分目标可保存、旧异常目标进入指纹检查、文件替换后漏判活动监听。表中仅计修复后各项结果一次。使用 Cargo 和 rustc 1.101.0、Node.js 22.14.0。根工作区排除了 `ops-ssh`，从本 worktree 根目录执行以下命令。

```bash
set -eo pipefail
export PATH="$HOME/workspace/tools/node/bin:$PATH"
export RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
(
  cd crates/ops-ssh
  cargo test -p ops-ssh --offline --locked --test forwards --test forwards_hardening -- --test-threads=1
  cargo test -p ops-ssh --offline --locked --lib -- --test-threads=1 --exact \
    forwards::rule_tests::live_listeners_survive_replacement_of_the_saved_rules \
    forwards::tests::reverse::remote_validates_both_ends_before_listening_and_never_resolves_localhost
  cargo build -p ops-ssh --offline --locked
)
UV_THREADPOOL_SIZE=1 node --experimental-strip-types --test --test-concurrency=1 \
  --test-reporter=spec --v8-pool-size=1 scripts/test-forward-health.mjs
```

仅用假数据和 worktree 内临时文件。未执行会绑定端口或连接的测试，未跑整包测试或全量浏览器回归。当前 stable 未安装 rustfmt。原生桌面、真实主机、真实数据库、实际 SSH 转发和服务器绑定策略均未验收。
