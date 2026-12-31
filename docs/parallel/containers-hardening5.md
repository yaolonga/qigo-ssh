# 第三十九轮 · 远端 Docker 容器解析第五轮加固

沿用[第四轮](containers-hardening4.md)的七字段模板、状态分组、端口规则、诊断优先级和各项限额。只用合成的 JSON 行、退出码和内存字节流，未改固定只读命令、连接方式、返回结构或依赖。

## 看似空白的展示字段

改动前，前四轮集成测试共 39/39 通过，本轮新增集成测试 6/8 通过。两个失败用例分别复现了仅含 U+115F 和混用四种韩文填充符、空白盲文及补充变体选择符的镜像被接受。

韩文填充符 U+115F、U+1160、U+3164、U+FFA0 和空白盲文 U+2800 均不属于 Rust 的 Unicode 空白字符。与进程和服务名称的处理一致，镜像、状态说明、已提供的时区名不能仅由这些字符、空白和变体选择符组成。镜像仍禁止任何空白，时区名仍可省略。与可见文字一起出现时保留原文，按 JSON 解码后的 UTF-8 字节计长。

## 新增边界

[集成测试](../../crates/ops-ssh/tests/containers_hardening5.rs)调用 `Container::parse_output`，将坏记录放在两条正常记录之间，检查整批失败和错误提示不含样例名称、镜像地址。

| 输入 | 检查内容 |
| --- | --- |
| 填充符与字段限额 | 五种字符分别用原文和 JSON 转义传入。混合填充符的字段补入一个可见字节后分别达到镜像 512、状态说明 256、创建时间 64 字节，再多一个字节则失败。 |
| 控制字符 | 在三个展示字段逐个检查 U+0000–U+001F 和 U+007F–U+009F。原始及转义的控制字符均拒绝，转义反斜杠得到的字面文本原样保留。 |
| 截断与重复键 | 逐一截断七个键名末字符的 JSON 转义，保留字段值、后续记录和结束标记。两种不同的转义写法同时解码为 `ports` 时，16 KiB 行报格式异常，多一字节优先报单行超限。 |
| 读取异常 | 单元测试将 512 KiB 上限分别放在四字节 UTF-8 字符内部三个位置。恰好到限时按无效编码拒绝，多一个字节优先报超限。另在空响应、只有标记、缺标记和完整响应之后模拟连接重置。 |
| 空输出 | 512 KiB 纯空格与空响应在相同退出码下报错相同，再多一字节优先报总量超限。零退出且仅有完整结束标记仍返回空列表。 |
| 数值 | 双向检查错开一个端口的等长映射，覆盖 0、负数、65,535、65,536 及超过 u64 的连续端点。创建时间从 `9999-12-31 23:59:59 -2359` 开始，逐项替换为上限加一和负数。 |

## 本工作树验证

在工作树根目录执行，借用主线离线缓存。构建产物、临时文件和测试数据均指向本工作树的 `target`。

```bash
export RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 CARGO_NET_OFFLINE=true RUST_TEST_THREADS=1
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME" || exit 1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test containers_hardening5
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 检查 | 实测结果 |
| --- | --- |
| 容器单元测试 | 13/13，含新增的读取上限测试 1 项 |
| 容器集成测试 | 五轮分别为 11/11、8/8、10/10、10/10、8/8，共 47/47 |
| 容器合计 | **60/60**，已计入整包 |
| `ops-ssh` 整包 | 单元 186/186，60 个集成测试程序 679/679，文档 1/1。合计 **866/866**，0 失败、0 忽略、0 过滤，退出码 0 |
| 离线开发构建 | 通过，退出码 0 |

容器单元与集成测试计数取自中断恢复后完整的整包运行，单独运行的第五轮集成测试不重复计数。当前 stable 工具链未安装 `rustfmt`，未做自动格式化。未跑浏览器回归。原生桌面、Windows 真机、实际 Docker、真实主机和真实数据库均未验收。

本地提交尝试一次。沙箱内 Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128。解析器、第五轮集成测试及本文档留在工作区，未暂存、未重试、未推送，未纳入 `node_modules` 软链。
