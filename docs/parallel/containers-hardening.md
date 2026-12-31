# 第二十七轮 · 远端 Docker 容器列表解析加固

## 查询与返回值

`ops-ssh` 的 `Remote::list_containers` 固定执行远端 Docker CLI 的 `ps --all --format`，使用 `unix:///var/run/docker.sock`。现有实现没有 Podman 分支。本轮沿用原命令和 SSH 通道，未增加容器操作、重试、提权或写入。

`Container::parse_output(&str, i32)` 接收完整的 UTF-8 输出与退出码。远端查询和假数据集成测试共用这个纯解析入口。成功时按输入顺序返回 `id`、`name`、`image`、`state`、`status`、`createdAt`、`ports` 及派生的 `group`。失败时整批拒绝，错误只含本地提示，不回显远端内容。

## 边界与兼容性

| 输入 | 处理 |
| --- | --- |
| 空输出与截断 | 只有退出码为零且仅收到完整的 `HARBOR_DOCKER_END\n` 才是空快照。每个 JSON 对象单独占一行并以 LF 结束。缺标记、缺 LF、空行、CRLF、半行、夹杂诊断或多余标记都会失败。 |
| 总量与单行 | 合并输出含结束标记仍限 512 KiB、2,048 个容器。新增每行 16 KiB 上限，按 UTF-8 字节计入 JSON 转义和空格，不计 LF，在反序列化前检查。该限制给七个展示字段的转义留出空间，同时限制单行填充。 |
| 名称与镜像 | 名称最多 255 字节，首字符为 ASCII 字母或数字，其余可再用点、下划线和连字符。名称拒绝空格和非 ASCII。镜像最多 512 字节，保留普通 Unicode，拒绝空值及任何空白。状态说明和创建时间分别限 256 和 64 字节。字段长度按 JSON 解码后的 UTF-8 字节计算。 |
| 原始状态 | 精确匹配小写 `running`、`exited`，分别归入 `running`、`stopped`。其余五种 `created`、`paused`、`restarting`、`removing`、`dead` 归入 `other`。大小写变体、前后空格和未知值均拒绝。健康说明不参与分组。 |
| 重复容器 | 按 JSON 解码后的 12 位小写十六进制短 ID 判重。非相邻重复、改名或转义 ID 仍使整批失败。同名不同 ID 的行保留原顺序。 |
| 控制字符 | 沿用严格 UTF-8 解码及控制字符、双向控制符和行段分隔符检查。新增拒绝 U+200B 至 U+200D、U+2060 和 U+FEFF，原文与 JSON 转义均覆盖。 |

## 端口摘要

端口摘要原先仅校验长度、空白和控制字符。本轮保留空字符串和 2,048 字节上限，对非空摘要按逗号逐项校验。通过后原样展示和导出，不推断连通性。

- 暴露端口可写作 `6379/tcp` 或 `8000-8002/udp`。映射可带 IPv4、带方括号的 IPv6、旧式 `:::9053->53/udp` 或省略绑定地址。解析仅使用本地 IP 语法检查。
- 端口用 1 至 5 位 ASCII 十进制数字，数值为 1–65535，范围起点不得大于终点。协议接受 TCP、UDP、SCTP，忽略大小写。与前端映射识别兼容，映射可省略协议，项首尾和箭头两侧可有普通空格。
- 任一项为空、端点缺失、箭头重复、地址或协议非法、端口越界或范围倒序，整批失败。即使同一行另有可识别的映射也不放行。原有前端筛选逻辑未改动。

## 本工作树验证

用虚构的 Docker JSON 行和退出码测试，逐个字符边界截断含 Unicode 和转义箭头的记录，逐字段注入原始与转义控制字符。另测同名异 ID、转义后的重复 ID、合法映射前后混入坏项，以及 16 KiB 单行、2,048 字节端口、512 KiB 总量和 2,048 行各自的临界值。

从工作树根目录串行执行，构建产物与临时数据均在本工作树的 `target` 下。

```bash
export RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 CARGO_NET_OFFLINE=true RUST_TEST_THREADS=1
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test containers_hardening
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 检查 | 最终结果 |
| --- | --- |
| 新增容器集成测试 | 11/11 通过，已计入下方集成测试 |
| `ops-ssh` 单元测试 | 134/134 通过，含容器 9 项 |
| `ops-ssh` 集成测试 | 155/155 通过 |
| `ops-ssh` 文档测试 | 1/1 通过 |
| `ops-ssh` 合计 | **290/290 通过，0 失败，0 忽略** |
| 离线开发构建 | 退出码 0 |

当前 stable 工具链未安装 `rustfmt`，未运行自动格式化。未跑浏览器回归。原生桌面、实际 Docker 输出、真实主机和真实数据库均未验收。
