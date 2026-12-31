# 第三十七轮 · 连通性检测加固（四）

分支 `parallel/reachability-hardening4`，基线 `e08557d`。改动限于[连通性模块](../../crates/ops-ssh/src/reachability.rs)、[新增集成测试](../../crates/ops-ssh/tests/reachability_hardening4.rs)和本记录。

[第一轮](reachability-hardening.md)已覆盖第一跳、端口和基础去重，[第二轮](reachability-hardening2.md)已覆盖时限和耗时分档，[第三轮](reachability-hardening3.md)已覆盖名称字节数、解析开始前到期、IPv6 作用域和错误脱敏。本轮沿用原有六个返回字段、超时上限和并发限制。没有新增写操作、远端命令、依赖或公开接口。

## 复现与修正

修复前新增集成测试 **5/9 通过**。两个失败用例表明入口显示名可以只含看似空白的字符，或夹带隐藏格式字符。另两个失败用例表明端口为 0 的解析结果会进入连接回调。修正后 **9/9 通过**。

- **入口显示名**　沿用[服务日志](journal-hardening3.md)对 U+17B4–U+17B5、U+13430–U+1343F 的限制。即使这些字符用于正常排版，检测也会提示「检测入口名称无效」。与[进程列表](processes-hardening4.md)一致，四个韩文填充符 U+115F、U+1160、U+3164、U+FFA0 和空白盲文 U+2800 不能单独或配合空白、连接符、变体选择符组成名称。与正文共用时保留原文，计入 128 个 UTF-8 字节。检测不改写已有连接。
- **异常地址**　保存的入口端口仍须为 1–65535。解析结果中的端口 0 在去重和连接前跳过。期限内没有可用地址时返回 `dns`，夹杂无效项时保留最后一个不同有效端点的错误。
- **共用期限**　原先的 `for` 循环会在一次连接失败后先取下一条地址，再判断是否到期。现在每次取地址前检查剩余时间，取出并去重后在连接前重新计时。取到末尾或连接返回时恰好到期仍报 `timeout`。已经开始的系统解析仍无法取消。

## 边界验证

本模块不读取 SSH 命令输出。新增用例只用内存中的假入口、地址迭代器、错误和连接回调。时间测试使用可控的剩余时长，无需等待系统时钟。

| 边界 | 实测行为 |
| --- | --- |
| 空结果与截断 | 地址流立即结束返回 `dns`。首条连接报 `UnexpectedEof` 后流结束返回 `other`。两种情况都没有再次读取结束标记之后的内容。缺位的 Unicode 转义和孤立高代理项无法解码为主机名 |
| Unicode、控制字符与超长字段 | 逐一检查 18 个码点的原文和 JSON 转义，包括位于第 128 字节末尾的代理对。相邻码点及字面反斜杠序列保留。中文、五个填充符和补充变体选择符组成的名称解码后 128 字节通过，129 字节拒绝。转义的 NUL 和双向控制符不能进入主机名 |
| 重复项 | 解码后重复的 `host` 或 `port` 即使同值也拒绝。IPv6 作用域为 `u32::MAX` 时，端口 65535 和 1 各尝试一次，流信息不同的重复地址及端口 0 不覆盖最后一次拒绝 |
| 数值与长度 | 单整数十进制和十六进制的 `u32::MAX` 及其后一值均不能回退到 DNS。纯数字形式的混合进制主机占 253 字节、最长段 63 字节时触发 IPv4 校验，增至 254 字节或单段 64 字节时先报主机格式错误。另测负数地址段、IPv6 溢出段、负系统错误码及 `i32` 两端 |
| 到期时机 | 连接成功或被拒绝时恰好用完最后 1 ns，尾项都保留未读。取到重复项、新地址或流末尾时耗尽预算均返回超时，不再发起连接 |

## 离线验证

Cargo 和 rustc 均为 1.101.0。沿用[第三轮的离线环境](reachability-hardening3.md#离线验证)，仅借用主线 `.local/cargo/registry` 的 `cache` 和 `index`。本工作树的 `target/` 存放独立的 Cargo 主目录、构建产物、临时文件和假数据。首次编译过程中外部中断，以下只统计恢复后有完整结果的命令。

```sh
export CARGO_TARGET_DIR="$PWD/target" CARGO_HOME="$PWD/target/cargo-home"
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test reachability_hardening4
cargo test --manifest-path "$manifest" --offline --locked --lib reachability::tests::
cargo test --manifest-path "$manifest" --offline --locked --test reachability_hardening --test reachability_hardening2 --test reachability_hardening3
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 检查 | 实测结果 |
| --- | --- |
| 连通性专项 | 单元 17 项，四轮集成分别为 8、8、12、9 项，合计 **54/54 通过**。本轮新增 2 项单元、9 项集成。专项已计入整包 |
| `ops-ssh` 整包 | 单元 177 项、52 组集成 597 项、文档 1 项，合计 **775/775 通过**。0 失败、0 忽略、0 过滤，退出码 0 |
| 离线开发构建 | 通过，退出码 0 |

整包保留既有的本机回环和套接字对测试。未连接外部主机或数据库。原生桌面、Windows 真机、真实主机、真实跳板和真实数据库均未验收。未跑浏览器回归。当前工具链缺少 rustfmt，未运行自动格式检查。
