# 第二十八轮 · systemd 服务列表解析加固

分支 `parallel/services-hardening`。桌面端与[假数据集成测试](../../crates/ops-ssh/tests/services_hardening.rs)共用 [Service::parse_output](../../crates/ops-ssh/src/services.rs)。入口只处理内存中的 UTF-8 文本和退出码。远端仍只执行原有固定查询，没有新增命令、写操作或权限。

```sh
env LC_ALL=C SYSTEMD_COLORS=0 systemctl list-units --type=service --all --output=json --full --no-pager --no-ask-password
```

## 解析口径

| 输入 | 结果 |
| --- | --- |
| 空输出与截断 | 只有命令成功且返回完整的空数组 `[]` 才表示零项。完整 JSON 可以没有末尾 LF。空白、截断、混入诊断、多个顶层值、表格输出或非零退出都整批失败，错误不回显远端文本 |
| 加载与活动状态 | `load`、`active`、`sub` 分别保留，均为 1–64 字节的小写 ASCII 字母、数字或连字符。合法未知值原样返回。前端按 `active/running`、`failed`、`inactive` 分别显示运行中、失败、已停止，其他组合含 `active/exited` 归其他，加载状态单独展示 |
| 单元名 | 含 `.service` 后缀在内最多 255 个 UTF-8 字节。允许 `worker@blue.service`、`同步@北京.service` 和原样的反斜杠转义。拒绝空前缀、开头的 `@`、空白和非法 ASCII 符号。日志查询仍独立限制 ASCII 字符和会话内名单 |
| 重复与顺序 | 按 JSON 解码后的完整单元名区分大小写，保留原序，不做 Unicode 归一化。相隔多项、写法不同但解码后相同的名称也会使整批失败 |
| 描述与附加字段 | 描述可为空，保留首尾和连续空格。描述、附加字段的键和字符串值各限 2,048 个 UTF-8 字节。嵌套对象也检查重复键。仅返回 `name`、`load`、`active`、`sub`、`description` 五列 |
| 编码与控制字符 | 读取时拒绝无效或截断的 UTF-8。解码后拒绝控制字符、行段分隔符、双向控制符、U+200B 至 U+200D、U+2060 和 BOM。包含零宽连接符的组合表情也会触发该限制 |
| 长行与总量 | `systemctl` 可以把整份数组放在一行。单行和多行共用标准输出与错误合计 256 KiB 的上限，另限 4,096 行、2,048 个单元。三项均覆盖刚好到界和多一的情况 |

## 离线验证

原有服务单元测试 7/7 通过。仅接入解析入口时，首批 12 项集成测试有 8 项通过、4 项失败，复现了 Unicode 名称及其字节边界被拒、描述中的零宽空格和附加字段中的双向控制符被接受。修正后补测了重复键和读取层字节校验。测试全用假数据，没有执行上面的查询。

| 检查 | 实测结果 |
| --- | --- |
| 服务专项 | 单元测试 9/9、集成测试 13/13 通过，均已计入下方总数 |
| `ops-ssh` 完整测试 | 单元 136、集成 207、文档 1，合计 **344/344 通过，0 失败，0 忽略** |
| 离线开发构建 | 通过，退出码 0 |

从本工作树根目录运行，Cargo 离线复用项目 `.local/cargo/registry` 下的 `cache` 和 `index`。Cargo 主目录、编译产物、临时目录和测试数据均隔离在本工作树的 `target/`。首次在干净工作树复验时使用以下命令。

```sh
export PATH="$HOME/.cargo/bin:$PATH" RUSTUP_HOME="$HOME/.rustup" RUSTUP_TOOLCHAIN=stable
registry="$HOME/workspace/ssh-ops-client/.local/cargo/registry"
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-home"
export HOME="$PWD/target/home" TMPDIR="$PWD/target/tmp" HARBOR_SSH_DATA="$PWD/target/fixture-data"
export XDG_CONFIG_HOME="$HOME/config" XDG_CACHE_HOME="$HOME/cache"
mkdir -p "$TMPDIR" "$HOME" "$CARGO_HOME/registry"
ln -s "$registry/cache" "$registry/index" "$CARGO_HOME/registry/"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 CARGO_NET_OFFLINE=true CARGO_INCREMENTAL=0
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test services_hardening
cargo test --manifest-path "$manifest" --offline --locked --lib services::tests::
cargo test --manifest-path "$manifest" --offline --locked --quiet
cargo build --manifest-path "$manifest" --offline --locked
```

仅验证 `ops-ssh`。未运行浏览器回归，原生桌面、真实主机及其 `systemctl` 输出、真实数据库均未验收。
