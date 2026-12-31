# 第二十八轮 · 监听端口解析加固

`Remote::list_ports` 和假输出集成测试共用 `ListeningPort::parse_output(&str, i32)`。该入口只处理 UTF-8 文本和退出码。读取层仍限制合并输出大小并拒绝非法 UTF-8。固定查询保持不变，不回退到 `netstat`。

```sh
env LC_ALL=C ss -H -O -l -n -t -u -p && printf 'HARBOR_PORTS_END\n'
```

## 修正与复现

仅接入解析入口时，新增测试 13 项通过、2 项失败。失败用例分别复现了 `*%.` 和进程名中的零宽空格被接受。修正后 15 项全部通过。

- 绑定地址的接口名沿用 1–15 字节的 ASCII 字符限制，新增拒绝 `.` 和 `..`，与网卡解析一致。保留 `ens3.7` 等含点名称以及 IPv6 方括号内外的接口后缀。
- 进程名拒绝零宽空格（U+200B）、单词连接符（U+2060）和 BOM（U+FEFF）。文字和组合表情可含 U+200C、U+200D，但名称不能仅由这些字符和空白组成。校验不改写名称。

## 假输出覆盖

| 边界 | 结果 |
| --- | --- |
| 空列表和表头 | 仅零退出且单独收到 `HARBOR_PORTS_END\n` 表示零监听。空输出、只有表头、`netstat` 行、空行、缺失或重复标记、截断及非零退出均失败 |
| 协议与端点 | 只接受 `tcp LISTEN` 或 `udp UNCONN`、两列无符号十进制队列值和通配对端。保留 IPv4、IPv6、IPv4 映射地址、`*` 和接口后缀的原始写法 |
| 本地端口 | 1–5 位 ASCII 数字，数值 1–65535。接受 `00053` 和 `65535`，拒绝 0、65536、正负号、服务名、全角数字和超长数字 |
| 重复与进程 | 按输入顺序保留重复套接字。每行最多 256 个进程描述，先计数再按 PID 和名称排序去重。无可见进程返回空数组。队列、对端和文件描述符不进入返回值 |
| 进程名与控制字符 | 保留引号内的首尾空格、连续空格、逗号、中文和组合字符。255 个 UTF-8 字节通过，256 字节失败。拒绝双引号、控制字符、双向文本控制符、行段分隔符和不完整的进程描述 |
| 资源上限 | 单行 32 KiB（计填充，扣除 LF）、整份 512 KiB（含 LF 和标记）、2,048 个套接字均可到界。各自多 1 字节或多 1 行整批失败 |

坏行夹在两条有效记录中时，整批返回固定中文错误，不回显远端字段或诊断原文。

## 离线验证

在独立工作树根目录执行，仅使用项目已有的 Cargo 缓存。编译产物、临时目录和测试数据位于本工作树的 `target/`。

```bash
export PATH="$HOME/.cargo/bin:$PATH" RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME="/home/hatch/workspace/ssh-ops-client/.local/cargo" CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --lib ports::tests::
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test ports_hardening
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --quiet
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 本工作树检查 | 实际结果 |
| --- | --- |
| `ops-ssh` 单元测试 | 134/134 通过，含端口模块 10 项 |
| 集成测试 | 209/209 通过，含新增 `ports_hardening` 15 项 |
| 文档测试 | 1/1 通过 |
| 全 crate 合计 | **344/344 通过，0 失败，0 忽略**。专项测试已含在内 |
| 离线开发构建 | 通过，退出码 0 |

新增测试仅使用内存中的假输出，未执行 `ss` 或 `netstat`。未运行浏览器回归。原生桌面、真实主机上的各版本 `ss` 输出和真实数据库均未验收。
