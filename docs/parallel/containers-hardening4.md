# 第三十六轮 · 远端 Docker 容器解析第四轮加固

沿用[首轮](containers-hardening.md)、[第二轮](containers-hardening2.md)和[第三轮](containers-hardening3.md)的七字段模板、按短 ID 判重、限额和整批失败规则。固定只读查询、返回字段、状态分组和依赖均保持不变。测试只用合成的 JSON 行、退出码和内存字节流。

## 复现与修正

前三轮集成基线 29/29 通过。修改前首批 4 项新测试均复现问题，随后又单独复现了诊断与记录同一行时的误报。

- **控制字符**　对齐同一 crate 的服务日志解析器。原始 JSON 行和解码后的展示文本都拒绝高棉文固有元音标记 U+17B4–U+17B5、埃及象形文字格式控制符 U+13430–U+1343F。18 个码点分别在镜像、状态说明和时区名中测试原文及 JSON 转义，含代理对。
- **看似空白的字段**　镜像、状态说明、存在的时区名须包含空白与变体选择符以外的内容。时区名仍可整体省略。逐一覆盖 260 个蒙古文、基本和补充变体选择符。与文字共用时保留原值，仍按解码后的 UTF-8 字节计长。
- **失败提示**　退出码 127、126、124、255 分别优先提示命令缺失、权限不足、超时、断连。其余非零退出只检查每行首个 `{` 之前的文本，保留行界。即使记录前有 BOM、控制字符、变体选择符或诊断，记录内的文字也不会参与匹配。该规则也会略过普通诊断中首个左花括号及之后的内容。缺少其他依据时返回通用失败，错误不回显远端原文。

## 其余边界

| 输入 | 验证结果 |
| --- | --- |
| 空快照与截断 | 在结束标记内部逐个位置删字节或插入控制字符、换行、变体选择符、转义文本，空列表和带记录的响应均失败。独立完整标记配合成功退出仍返回零项。 |
| 分块读取 | 在四字节字符内逐字节分块，保留完整后缀与结束标记。合法字符可还原，过长编码的 NUL、UTF-8 编码的代理项和超出 U+10FFFF 的序列均失败。 |
| 字段长度 | 镜像、状态说明、创建时间带转义变体选择符，分别在 512、256、64 字节保留原文，增加 1 字节后整批拒绝。检查了新增控制区两侧的相邻字符。 |
| 端口与绑定地址 | IPv4 及 IPv4 映射的 IPv6 地址对照末段 255 和 256。IPv6 对照 `ffff` 和 `10000`。负数、超出 u64 的十进制数、全角数字和超长补零均失败。 |
| 叠加限额 | 同一份合成快照同时达到 512 KiB、2,048 行、首行 16 KiB 和端口摘要 2,048 字节。分别多 1 字节或 1 行，检查对应错误。调整行内填充，避免某项超限掩盖另一项。 |
| 重复条目 | 在总字节、单行及行数均到上限的快照里，首尾容器改名、改状态但 ID 相同仍失败。只改首行 ID 后通过，同名异 ID 和重复端口摘要按原文保留。 |

## 本工作树验证

在工作树根目录执行，借用主线离线缓存，构建产物与临时数据放在本工作树的 `target` 下。

```bash
export RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}" RUSTUP_TOOLCHAIN=stable
export CARGO_HOME=/home/hatch/workspace/ssh-ops-client/.local/cargo
export CARGO_TARGET_DIR="$PWD/target" CARGO_BUILD_JOBS=1 CARGO_NET_OFFLINE=true RUST_TEST_THREADS=1
export TMPDIR="$CARGO_TARGET_DIR/tmp" HOME="$CARGO_TARGET_DIR/home" HARBOR_SSH_DATA="$CARGO_TARGET_DIR/fixture-data"
mkdir -p "$TMPDIR" "$HOME" || exit 1
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --lib containers::tests::
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked --test containers_hardening4
cargo test --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
cargo build --manifest-path crates/ops-ssh/Cargo.toml --offline --locked
```

| 检查 | 结果 |
| --- | --- |
| 容器单元测试 | 12/12，含新增的分块读取测试 1 项 |
| 容器集成测试 | 四轮分别为 11/11、8/8、10/10、10/10，共 39/39 |
| `ops-ssh` 单元测试 | 169/169 |
| `ops-ssh` 集成测试 | 48 个测试程序，558/558 |
| `ops-ssh` 文档测试 | 1/1 |
| `ops-ssh` 整包 | **728/728 通过，0 失败、0 忽略、0 过滤**，退出码 0。已含容器专项，按 Cargo 执行次数统计 |
| 离线开发构建 | 通过，退出码 0 |

当前 stable 工具链未安装 `rustfmt`，未运行自动格式化。未跑浏览器回归。原生桌面、Windows 真机、实际 Docker、真实主机及真实数据库均未验收。
