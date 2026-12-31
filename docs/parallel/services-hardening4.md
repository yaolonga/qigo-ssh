# 第三十七轮 · systemd 服务状态解析加固（四）

分支 `parallel/services-hardening4`，基线 `e08557d`。沿用[首轮](services-hardening.md)的固定只读查询和五列输出、[第二轮](services-hardening2.md)的两种描述处理方式，以及[第三轮](services-hardening3.md)的作业编号规则。修改限于[服务解析器及读取单测](../../crates/ops-ssh/src/services.rs)、[假输出集成测试](../../crates/ops-ssh/tests/services_hardening4.rs)和本文。没有新增远端操作或依赖。

## 复现与修正

改动前新增集成测试 **5/10 通过**。五项失败涉及解码后字段和桌面省略部分中的不可见字符、看似空白的单元名、退出码优先级和 JSON 文本干扰错误分类。

- **不可见字符**　对齐本 crate 的服务日志，增加 U+17B4–U+17B5 和 U+13430–U+1343F 共 18 个码点。分别用原文和 JSON 转义检查单元名、完整描述、作业文本、附加字段键和嵌套字符串。即使只在桌面将省略的后缀中出现，也拒绝整批。相邻码点和字面反斜杠序列仍原样保留。
- **单元名**　去掉 `.service` 后按首个 `@` 拆分。前缀和非空实例不能只由 260 个变体选择符、韩文填充符 U+115F、U+1160、U+3164、U+FFA0 和空白盲文 U+2800 组成。测试逐个覆盖这 265 个字符。有其他文字时保留原文，仍按 UTF-8 字节计长。真正的空模板 `fixture@.service` 仍合法，描述仍可为空。
- **非零退出**　124、126、127、255 分别优先报超时、权限不足、命令缺失和断开。其他非零退出只在双引号外匹配诊断，识别字符串内的反斜杠转义，保留引号两侧和不同行的文字边界。未闭合字符串只遮住当前行余下部分。普通诊断中被双引号包住的词也会忽略，缺少其他依据时显示通用失败。错误不回显远端原文。

## 其余边界

| 场景 | 实测行为 |
| --- | --- |
| 空输出与截断 | 同时占满 256 KiB、4,096 行时，仅零退出的完整空数组返回零项。纯空白、缺右括号、单独多一字节或一行均失败。读取上限落在四字节字符中间时，恰好到限就结束报编码异常，仍有数据时只再读一字节并报超限 |
| 超长与重复 | 含字面 `\x2d` 和补充变体选择符的实例名覆盖 255、256 字节。嵌套键覆盖 2,048、2,049 字节。到限时不同 JSON 写法解码后同名仍拒绝，同一键可在不同对象复用。字面 `\x2d` 与连字符保持不同 |
| 作业与数值 | 2,049 字节描述之后同时提供 `job` 和 `job_id`。轮流令一个为 0，另一个为 4,294,967,295，桌面可缩短描述并保留失败状态。上限加一、负数、指数、非 ASCII 数字、65,536 位数字和从末尾编号开始逐字节截断均失败。嵌套同名字段仍按普通元数据处理 |
| 数量 | 2,048 个不同单元共用同一对作业编号，保留全部行和原序。加到 2,049 项时仍在字节预算内，按条数拒绝 |

## 离线验证

使用 Cargo 和 rustc 1.101.0，按[第三轮离线环境](services-hardening3.md#离线验证)借用主线 `.local/cargo` 缓存。构建、临时目录和假数据放在本工作树 `target/` 下。中断前未收到完成结果的命令不计入统计。

```sh
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --lib services::tests:: -- --test-threads=1
cargo test --manifest-path "$manifest" --offline --locked --test services_hardening --test services_hardening2 --test services_hardening3 --test services_hardening4 -- --test-threads=1
cargo test --manifest-path "$manifest" --offline --locked -- --test-threads=1
cargo build --manifest-path "$manifest" --offline --locked
```

修正后服务专项 **59/59 通过**，含 13 项单元测试及四组集成测试（13、12、11、10 项）。本轮新增 1 项读取单测、10 项集成测试。专项计入整包结果。

| 检查 | 实测结果 |
| --- | --- |
| `ops-ssh` 单元测试 | 176/176 通过 |
| 集成测试 | 52 组，598/598 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **775/775 通过，0 失败、0 忽略、0 过滤** |
| 离线开发构建 | 通过，退出码 0 |

新增测试只用内存假输出、退出码和模拟字节流，未执行 `systemctl`。整包既有测试使用本机回环和临时假数据。stable 工具链未安装 rustfmt，未运行自动格式检查。未跑浏览器回归，原生桌面、Windows 真机、真实主机及其 `systemctl` 输出、真实数据库均未验收。
