# 第四十六轮 · 连通性检测加固（七）

分支 `parallel/reachability-hardening7`，基线 `983a74b`。对照[第六轮记录](reachability-hardening6.md)和前六轮用例，修改[连通性模块](../../crates/ops-ssh/src/reachability.rs)，新增[六项集成测试](../../crates/ops-ssh/tests/reachability_hardening7.rs)和本文。保留第一跳校验顺序、六个结果字段、共用期限、并发上限和去重规则。未新增写操作、远端命令、公开接口或依赖。

## 复现与修正

修正前第六轮 **9/9 通过**，第七轮 **3/6 通过**，退出码 101。失败的三项分别复现了前置格式符独自充当入口名称、IPv4 零网络地址进入连接回调，以及带作用域的映射地址让截断错误变成成功。

- **入口名**　13 个 Unicode 前置格式符（U+0600–U+0605、U+06DD、U+070F、U+0890–U+0891、U+08E2、U+110BD、U+110CD）可以随数字等正文保留。单独出现或仅与空白、连接符和填充符混用时，零预算也报「检测入口名称无效」。只检查检测入口，不改写已保存的名称。
- **解析结果**　按 RFC 1122 §3.2.1.3，在去重和 TCP 回调前跳过 IPv4 `0.0.0.0/8` 及其 IPv4 映射 IPv6 形式，包括带作用域的结果。部分系统允许将该段用于单播，这些地址也会被跳过。入口字面量仍按原语法检查。仅剩无效项且未到期时返回 `dns`。

## 新增边界

探测不解析 SSH 命令输出。新增测试仅使用内存中的假入口 JSON、解析地址和模拟连接结果，不调用存储、DNS 或套接字。

| 边界 | 核对内容 |
| --- | --- |
| Unicode 和长度 | 13 个格式符逐一验证原文与 JSON 转义。带数字的名称解码后恰好 128 个 UTF-8 字节时原样保留，再加 1 字节即拒绝 |
| 控制字符 | 32 个 C1 控制字符逐一放在解码后第 128 字节末尾并拒绝。同长度的字面反斜杠转义保留，不做二次解码 |
| 数值边界 | IPv4 四段分别替换成转义的 255、256、负数和 18446744073709551616，点号也用转义。零预算下区分合法地址、数字地址错误和主机格式错误 |
| 空结果及相邻段 | `0.0.0.1`、`0.255.255.255` 及映射地址均未触发回调。保留映射的 `1.0.0.0`、IPv4 兼容 IPv6 和 NAT64 地址 |
| 异常、截断和重复项 | 两个有效端点后混排映射别名、带作用域的零网络地址及重复端点。只尝试两个端点，保留最后一次 `UnexpectedEof` 的 `other` 分类，不越过首个结束标记 |

## 离线验证

中断后首次续跑时工作树只读，测试和构建均在打开 Cargo 构建锁时退出 101，未执行测试。恢复写权限后沿用[第三轮环境设置](reachability-hardening3.md#离线验证)，仅借用主线 `.local/cargo/registry` 的 `cache` 和 `index`，复用本工作树 `target/` 下的 Cargo 主目录、编译缓存、临时目录和假数据。Cargo 和 rustc 均为 1.101.0。

```sh
export CARGO_HOME="$PWD/target/cargo-home" CARGO_TARGET_DIR="$PWD/target"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test reachability_hardening6
cargo test --manifest-path "$manifest" --offline --locked --test reachability_hardening7
cargo test --manifest-path "$manifest" --offline --locked --lib reachability::tests::
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```
