# 第三十轮 · 进程列表解析加固（二）

沿用[上一轮](processes-hardening.md)的九列固定查询、输出限额和整批失败规则。末列只取 `comm`，不采集 `args`。新增测试直接向 `Process::parse_output` 传入假输出和退出码，不运行 `ps`，不新增远端操作。

## 复现与修复

旧解析器通过新增测试中的 8/10，以下两项误收了异常行。修复后 10/10 通过。两种错误都沿用固定的字段异常提示，不回显输入，也不返回部分列表。

- **自身作为父进程**　把 PID 和父 PID 解析成数字再比较，拒绝 `27 0000000027` 等数值相同的组合。父 PID 仍可为零。允许多个进程共享父进程，父进程可稍后出现或不在本次快照中。
- **空白进程名**　与[监听端口的进程名检查](ports-hardening.md)一致，只有空白、U+200C 和 U+200D 的名称无效。正常文字与组合表情中的连接字符保留原样。

## 补充覆盖

| 边界 | 假输出与预期 |
| --- | --- |
| 引号与 Unicode | 单双引号、未配对引号、反斜杠、形似其他列的文本、连续空格和尾空格均按末列原文保留 |
| CPU 与内存 | CPU 100.1% 与内存 00000100.0% 可同时出现。CPU 整数部分达 9 位、内存 00000100.1%、过多小数位均失败，前导零计入位数 |
| 僵尸状态 | 原样保留 `Z`、`Zs+` 和零 RSS。进程名带 `<defunct>` 不会改变 `S`，也不能使小写 `z`、重复标记或全角标记合法 |
| 空输出与截断 | 从零字节起检查 41 个不完整表头前缀，各测有无 LF。有效行后再接 46 个缺少 LF 的非空 UTF-8 前缀，均失败。其中 33 个在进程名前结束的前缀即使补 LF 也失败 |
| 超长末列 | 引号、汉字和尾空格合计 255 字节原样返回。追加空格或用四字节字符跨至 256 字节均失败。73,730 字节的带引号名称整批拒绝，不裁剪 |

仅有完整表头和 LF 且成功退出仍表示零项。如果传入的 `comm` 已经缩短，但仍满足字段规则并带 LF，单凭九列文本无法判断原始长度。

## 离线验证

在本工作树根目录按[系统服务加固记录](services-hardening.md)隔离 Cargo 主目录、构建产物、临时目录和测试数据到 `target/`，离线复用项目 `.local/cargo/registry` 的 `cache` 和 `index`。使用 Cargo 和 rustc 1.101.0。

```sh
export CARGO_BUILD_JOBS=1 RUST_TEST_THREADS=1 RAYON_NUM_THREADS=1
manifest=crates/ops-ssh/Cargo.toml
cargo test --manifest-path "$manifest" --offline --locked --test processes_hardening2
cargo test --manifest-path "$manifest" --offline --locked --test processes_hardening
cargo test --manifest-path "$manifest" --offline --locked --lib processes::tests::
cargo test --manifest-path "$manifest" --offline --locked --no-fail-fast
cargo build --manifest-path "$manifest" --offline --locked
```

| 本工作树检查 | 实际结果 |
| --- | --- |
| 进程专项 | 模块 8/8、上一轮 11/11、本轮 10/10，均已计入整包 |
| `ops-ssh` 单元测试 | 146/146 通过 |
| `ops-ssh` 集成测试 | 24 组，296/296 通过 |
| 文档测试 | 1/1 通过 |
| 整包合计 | **443/443 通过，0 失败，0 忽略** |
| 离线开发构建 | 通过，退出码 0 |

整包既有测试使用本机回环和临时假数据。工具链缺少 rustfmt，未执行自动格式检查。未运行浏览器回归，原生桌面、真实主机上的 procps-ng 输出和真实数据库均未验收。
