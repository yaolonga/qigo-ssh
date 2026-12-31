# 第四十五轮 · 远端 Docker 容器解析第七轮加固

分支 `parallel/containers-hardening7`，基线 `b85dad8`。核对[第六轮记录](containers-hardening6.md)和既有六组容器测试后，本轮只改[容器解析器与读取单测](../../crates/ops-ssh/src/containers.rs)，新增[假输出集成测试](../../crates/ops-ssh/tests/containers_hardening7.rs)和本文。固定只读查询、七字段模板、返回结构、分组与各项限额不变，未增加写操作或依赖。

## 复现与修复

改动前容器单测 **14/14 通过**。首批 7 项集成测试只通过 2 项，复现了非字符被接受、诊断短语误匹配，以及截断 JSON 后单独的回车遮住下一条诊断。修复后同一组 **7/7 通过**。补入短 ID 和端口范围两项交叉测试后，第七轮集成 **9/9 通过**。

- **非字符**　用本机 Node.js 22.14.0 的 Unicode 16.0 属性 `Noncharacter_Code_Point` 核对了 66 个码点，即 U+FDD0–U+FDEF 和 17 个平面各自末尾两个码点。与[监听端口](ports-hardening6.md)一致，即使非字符夹在正文中也拒绝整批。远端若把这些码点用作内部标记，列表同样会失败。
- **非零退出诊断**　按 CR 或 LF 分隔，只检查每段首个 `{` 之前的文本。截断记录内字面 `\r` 不开启新段。成功快照仍只接受 LF。退出码 124、126、127、255 和各类提示的原有优先级不变。
- **短语边界**　24 个短语均忽略 ASCII 大小写，末尾不能紧跟 Unicode 字母、数字或下划线。两种 `docker:` 命令缺失提示只接受段首、ASCII 空格、制表符、冒号或斜杠前缀。另 22 个短语开头也检查字母、数字和下划线。跳过片段后继续查找完整提示，避免把 `mydocker: not found`、`docker: not foundry` 和 `broken pipeline` 误报为缺命令或断连。匹配不足时返回本地通用失败，不回显远端文本。

## 新增边界

| 假输出 | 实测结果 |
| --- | --- |
| 原文与转义 | 两条有效记录中间分别在镜像、状态说明和时区名内放入 66 个非字符，逐一检查单独出现和夹在汉字之间两种情形。原文报格式异常，JSON 转义后报字段异常，共 792 种组合。 |
| 字段长度 | U+FDCF、U+FDF0、U+FFFD、字面 `\uFFFF` 和代理对解码的 U+10FFFD 在镜像 512、状态说明 256、创建时间 64 字节时原样保留。分别再加一个 ASCII 字节均失败。 |
| 空输出与截断 | 512 KiB 纯 CRLF 与空输出在退出码 0、1 下分别报相同错误。末尾换成截断 JSON 和 CR 后的权限诊断，恰好 512 KiB 时识别权限错误，退出码 124 优先提示超时。多一字节均先报总量超限。空列表标记或记录用单独 CR、双 CR 加 LF 或 LF 加 CR 结束均失败。 |
| 读取上限 | 完整快照恰好 524,288 字节时可读取。再接 0xFF 和四字节尾串，先报超限，只读取第 524,289 字节，尾串留在内存流中。 |
| 数字与行长 | 七个字符串字段分别替换成不带引号的负零、负数、超出 u64 的整数、`1e-9999` 或 `1e309` 均报格式异常。用连续的 9 把记录填至 16 KiB 仍报格式异常，追加一个 9 先报单行超限。 |
| 短 ID 与条数 | `00000001e309` 和 `00000002e309` 按十六进制文本区分。第 2,048 行把 e 转义，解码后与第一行相同报重复，不同则保留。第 2,049 行重复时先报条数超限。 |
| 端口范围 | 2,048 字节摘要中，前后各 45 条全范围映射。中间一条两端均为 1–65,535 时全部保留，末端同时换成 65,536、负数、六位补零或超过 u64 的整数均拒绝。合法摘要再加一个允许的空格也因超长失败。 |

## 本工作树验证

Cargo 和 rustc 均为 1.101.0。借用主线离线缓存，构建产物、临时目录和测试数据放在本工作树的 `target/` 下。

```bash
export RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 CARGO_NET_OFFLINE=true RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME" || exit 1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test containers_hardening7
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --lib containers::tests::
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 检查 | 实测结果 |
| --- | --- |
| 容器专项，已计入整包 | 单测 14/14，七轮集成依次通过 11、8、10、10、8、7、9 项，共 **77/77 通过** |
| `ops-ssh` 单元测试 | 209/209 通过 |
| 集成测试 | 84 个测试程序，898/898 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **1,108/1,108 通过**，0 失败、0 忽略、0 过滤，退出码 0 |
| 离线开发构建 | 通过，退出码 0 |

四个本地文档链接均可解析，三份文件的行尾空白检查通过。仅用假输出和内存流。中断前未取得完整结果的运行不计数。当前 stable 工具链缺少 rustfmt，未安装组件或系统包。未跑浏览器回归，原生桌面、Windows 真机、实际远端 Docker、真实主机和真实数据库均未验收。

按指定身份尝试了一次本地提交。沙箱内 Git 工作树元数据只读，无法创建 `index.lock`，`git add` 退出码 128。两个新文件未进入索引，随后 `git commit --only` 退出码 1。三份改动保留在工作区，未暂存、未重试、未推送，未纳入 `node_modules` 软链或构建产物。
