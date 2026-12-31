# 第三十轮 · 远端 Docker 容器状态解析第二轮加固

沿用[首轮解析约定](containers-hardening.md)。`Remote::list_containers` 仍只执行固定的 `docker ps --all --format` 查询。假输出和远端查询共用 `Container::parse_output`，一行异常就拒绝整批，错误不回显远端字段。未增加远端命令、写操作或返回字段。

## 本轮修正

- **端口映射**　已发布的映射按一一对应校验。原先两端各自合法就能通过，现要求两端包含相同数量的端口。单端口与等值范围都算一个，`8000-8002->80-81/tcp` 会使整批失败。用受检整数运算计算端口数，`1-65535` 无需展开。保留暴露端口、可选协议的映射、IPv4、IPv6 和原显示文本。
- **不可见字符**　对原始行与解码后的展示文本采用与日志解析器相同的检查范围。新增拒绝软连字符 U+00AD、蒙古文元音分隔符 U+180E、不可见运算符 U+2061–U+2064、已弃用格式控制符 U+206A–U+206F 和行间注释控制符 U+FFF9–U+FFFB。镜像保留普通 Unicode、组合音标和合法 JSON 代理对解码后的字符。

## 其余新增假输出用例

| 边界 | 验证结果 |
| --- | --- |
| 名称与镜像 | 名称解码后仍遵守 Docker 的 ASCII 规则，转义的点、下划线、连字符可用，形似 ASCII 的 Unicode 字符、斜杠、冒号和 @ 被拒。镜像保留方括号、注册表端口、标签和摘要文本。 |
| 状态 | `state` 按解码后的七个小写值分组。形似合法值的字符、未知值、健康标签、转义后的重复键均拒绝。`status` 可保留未知健康说明。 |
| 资源占用 | 七字段模板不采集资源数值。额外 CPU、内存和进程数字段按未知字段拒绝，零值也拒绝。另将负数、超出 u64 的整数和正负溢出指数直接放入应为字符串的 `status`，验证无数值转换或部分成功。 |
| 空列表与重复容器 | 拼接空与非空快照、用 JSON 空数组冒充零容器、同批同 ID 改状态均失败。单独的成功结束标记可清空快照，下一次查询可复用原 ID。 |
| 截断 | 在完整 JSON 后缀和结束标记前逐字节截断转义代理对，另测孤立及错序代理项。读取层单测在四字节 UTF-8 字符内部三个位置截断，分别测试直接结束和后缀完整的情形。 |

## 验证

修正前首轮集成测试 11/11 通过。新增前四项中有两项复现了不等长映射和含软连字符的镜像被接受。所有容器测试使用假数据。

```bash
export RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 CARGO_NET_OFFLINE=true RUST_TEST_THREADS=1
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME"
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test containers_hardening --test containers_hardening2
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 检查 | 最终结果 |
| --- | --- |
| 容器专项集成测试 | 首轮 11/11、本轮 8/8，通过的 19 项已计入下方集成测试 |
| `ops-ssh` 单元测试 | 147/147，含容器 10 项，其中本轮新增 1 项 |
| `ops-ssh` 集成测试 | 294/294 |
| `ops-ssh` 文档测试 | 1/1 |
| `ops-ssh` 合计 | **442/442 通过，0 失败，0 忽略，0 过滤** |
| 离线开发构建 | 通过，退出码 0 |

当前 stable 工具链未安装 `rustfmt`，未运行自动格式化。未跑浏览器回归。原生桌面、实际 Docker 输出、真实主机和真实数据库均未验收。
