# 第四十三轮 · 连通性检测加固（六）

分支 `parallel/reachability-hardening6`，基线 `bfa4e66`。改动限于[连通性模块](../../crates/ops-ssh/src/reachability.rs)、[第六轮集成测试](../../crates/ops-ssh/tests/reachability_hardening6.rs)和本记录。

[第五轮](reachability-hardening5.md)已检查默认可忽略的保留码点、残缺 UTF-8、IPv6 内嵌 IPv4、未指定地址和映射地址去重。本轮沿用第一跳校验顺序、六个结果字段、超时和并发上限。没有新增写操作、远端命令、依赖或公开接口。

## 复现与修正

修正前第五轮集成测试 **9/9 通过**，第六轮 **5/9 通过**。一项失败表明非字符能单独充当入口名。另三项失败表明组播和有限广播地址可以进入 TCP 回调，模拟连接甚至能误报成功。修正后第六轮 **9/9 通过**。

- **显示名**　Unicode 的 66 个非字符可以通过 JSON 解码。本轮在检测前拒绝包含这些码点的 `checkedName`，即使预算为零也提示「检测入口名称无效」。检测不改写旧配置，不改存储层校验。相邻码点仍按原有规则检查。
- **解析结果**　TCP 需要单个对端。在去重和连接前跳过 IPv4 组播 `224.0.0.0/4`、IPv6 组播 `ff00::/8` 和 IPv4 有限广播 `255.255.255.255`。IPv4 映射 IPv6 地址按内嵌 IPv4 判断，带作用域也一样。保留入口字面量的语法校验，不根据地址末尾猜测子网广播。
- **结果分类**　期限内全部跳过返回 `dns`。有有效端点时，无效项和重复项不会覆盖最后一个不同端点的错误。若取到无效项时恰好到期，返回 `timeout`。

## 补测边界

探测不读取 SSH 命令输出。新增集成用例只用内存中的假入口 JSON、地址列表和模拟连接结果，不访问存储、DNS 或套接字。

| 边界 | 验证内容 |
| --- | --- |
| 入口名 | 遍历 U+FDD0–U+FDEF 和 17 个平面末尾各两个非字符。检查单独出现、夹在中文中、JSON 转义解码后恰好落在第 128 字节末尾的情况 |
| 截断与长度 | 高代理项 U+DBFF 后跟截断的转义、非十六进制字符或错误的第二个码元。另用相邻码点及 U+10FFFD 检查名称 128 和 129 个 UTF-8 字节 |
| 主机名 | 标签和点号都用 JSON 转义，检查解码后单段 63、64 字节和全名 253、254 字节。将第 253 字节逐一换成 32 个 C0 控制字符 |
| 数值 | 对未压缩 IPv6 的八个十六进制段分别检查 `fFfF`、`10000`、五位零、负数、负零和超过 `u64` 上限的值，使用零预算 |
| 空结果与重复项 | 模拟只有组播或有限广播的地址列表。另在两个有效端点前后混排组播、映射广播和重复地址，检查连接顺序及最后一次 `UnexpectedEof` 的分类 |
| 相邻地址 | 检查 IPv4 组播范围两侧、有限广播前一地址、IPv6 组播范围之前的地址，以及低 32 位恰似组播或有限广播的普通 IPv6 和 NAT64 地址 |
| 共用期限 | 新增单测模拟取出一个 IPv6 组播和一个映射广播地址，每项消耗 1 ns。预算 2 ns 时返回 `timeout`，未读取结束标记。预算 3 ns 时读到结束标记并返回 `dns`。两种情况都不调用连接回调 |

## 离线验证

Cargo 和 rustc 均为 1.101.0。沿用[第三轮的环境设置](reachability-hardening3.md#离线验证)，只借用主线 `.local/cargo/registry` 的 `cache` 和 `index`。本工作树的 `target/` 存放独立的 Cargo 主目录、构建产物、临时文件和假数据。依赖编译中断后复用本工作树缓存继续。

```sh
export CARGO_HOME="$PWD/target/cargo-home" CARGO_TARGET_DIR="$PWD/target"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test reachability_hardening5
cargo test --manifest-path "$manifest" --offline --locked --test reachability_hardening6
cargo test --manifest-path "$manifest" --offline --locked --lib reachability::tests::
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 检查 | 实测结果 |
| --- | --- |
| 连通性专项 | 定向单测 19/19 通过，过滤其他单测 184 项。整包中六轮连通性集成分别通过 8、8、12、9、9、9 项。连同单测共 **74/74 通过**，含本轮新增 1 项单测、9 项集成 |
| `ops-ssh` 整包 | 单元 203 项、76 组集成 828 项、文档 1 项，共 **1032/1032 通过**，已包含连通性专项。0 失败、0 忽略、0 过滤，退出码 0 |
| 离线开发构建 | 通过，退出码 0 |

整包保留既有本机回环和套接字对测试。未连接外部主机或数据库，未跑浏览器回归。原生桌面、Windows 真机、真实主机、真实跳板和真实数据库均未验收。当前工具链缺少 `rustfmt`，未运行自动格式检查。

**本地提交**　仅对上述三份文件尝试一次。沙箱中的 Git 元数据只读，`git add` 无法创建 `index.lock`，退出码 128，后续 `git commit` 未执行。三份改动保留在工作树，未暂存、未重试、未推送。未纳入 `node_modules` 软链和构建产物。
