# 第三十一轮 · systemd 服务状态解析加固（二）

分支 `parallel/services-hardening2`，基线 `586cc8b`。沿用[首轮](services-hardening.md)的固定只读查询、五列返回值、单元名判重及整批校验。[新增集成测试](../../crates/ops-ssh/tests/services_hardening2.rs)只向[解析器](../../crates/ops-ssh/src/services.rs)传入内存中的假输出和退出码，不执行 `systemctl`，未增加远端操作。

## 超长描述

原有 `Service::parse_output` 保持严格模式，描述超过 2,048 个 UTF-8 字节就拒绝整批。`Remote::list_services` 改用 `Service::parse_output_for_panel`。两者共用解析器，唯一差别是桌面允许缩短通过校验的超长描述。

- 按 JSON 解码后的字节数判断。恰好 2,048 字节原样保留，超出时取不超过 2,045 字节的最长完整字符前缀，再加一个 `…`。保证 UTF-8 完整，不保证组合字形完整。桌面搜索和 CSV 只拿到缩短后的描述。
- 先检查整份响应的 256 KiB 限额和编码，再检查完整 JSON 和解码后的字段。即使错误藏在将被舍弃的后缀里，控制符、残缺的 UTF-8、错误的代理对和不完整 JSON 仍使整批失败。附加字段的长度上限和后续行的校验不变。
- 假输出覆盖一至四字节字符在切点的所有偏移、转义后解码为 2,048 和 2,049 字节的描述，以及完整响应刚好 256 KiB 和多一字节。读取层另测描述超长后最后一个四字节字符缺少 1、2、3 字节。

## 其他新增边界

| 边界 | 处理与验证 |
| --- | --- |
| 特殊字符和模板 | 同批保留带冒号、点、下划线、连字符的模板和实例。JSON 转义先解码，systemd 的字面 `\x2d`、`\x2f` 不展开。模板前缀和实例中的非法标点即使用 JSON 转义也拒绝 |
| 不可见实例 | 旧解析器接受只含软连字符的实例，显示时容易与空模板混淆。按同 crate 日志解析范围，名称、描述、附加字段键和值新增拒绝 U+00AD、U+180E、U+2061–2064、U+206A–206F、U+FFF9–FFFB |
| 未知状态与失败 | 合法的未知 `active` 或 `sub` 分别保留。`Service::is_failed()` 与桌面规则一致，只认 `active=failed`。即使子状态是 `running` 或未知值也算失败。`failed-later`、`not-failed`、其他字段或附加键中的 `failed` 不计入，序列化仍只有五列 |
| 空响应 | 只有成功的完整空数组表示零项。满 256 KiB 空格、BOM、零宽字符、空 JSON 字符串、空字符串数组和带 NUL 的数组均失败。空响应、空白或空数组遇到非零退出，仍按退出码区分失败原因 |

## 离线验证

改动前服务单测 9/9、原集成 13/13 通过。首批新增 6 项中 5 项通过，1 项复现软连字符实例误收。修正后服务单测 10/10、原集成 13/13、新增集成 12/12 通过，专项共 35 项，均计入整包。

按[首轮离线环境](services-hardening.md#离线验证)把构建、临时目录和测试数据隔离在本工作树 `target/`，只读复用项目 Cargo 离线索引和包缓存。Cargo 与 rustc 均为 1.101.0。

```sh
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --lib services::tests:: -- --test-threads=1
cargo test --manifest-path "$manifest" --offline --locked --test services_hardening --test services_hardening2 --no-fail-fast -- --test-threads=1
cargo test --manifest-path "$manifest" --offline --locked --no-fail-fast -- --test-threads=1
cargo build --manifest-path "$manifest" --offline --locked
```

| 本工作树检查 | 实测结果 |
| --- | --- |
| `ops-ssh` 单元测试 | 149/149 通过 |
| 集成测试 | 28 组，340/340 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **490/490 通过，0 失败、0 忽略、0 过滤** |
| 离线开发构建 | 通过，退出码 0 |

整包既有测试使用本机回环和临时假数据。工具链未安装 rustfmt，未运行自动格式检查。未跑浏览器回归，原生桌面、真实主机及其 systemctl 输出、真实数据库均未验收。
