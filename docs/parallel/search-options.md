# 终端搜索选项

第十三轮并行开发，分支 `parallel/search-options`，基线 `00ae37c`。在当前终端按 Ctrl+F 或 Cmd+F 打开搜索。**Aa** 区分大小写，**全词** 检查匹配两侧的字符。两项可独立切换，默认都关闭。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/findMatches.ts` | 沿用第三个布尔参数 `sensitive`，增加第四个布尔参数 `wholeWord`，均默认为 `false`。按逻辑行检查边界，返回原有的有序单元格起点、排他终点和列数 |
| `src/TerminalSearch.tsx` | 复用原有 Aa，增加全词按钮。切换后重算并钳制序号，组字时保留输入草稿。监听活动缓冲区切换，调整窄栏内的间距 |
| `scripts/test-search-options.mjs` | 新增 17 项基于 xterm 假数据的 Node 测试 |
| `docs/parallel/search-options.md` | 记录行为、验证、合并与验收范围 |

## 搜索规则

- 仍按字面查找，保留查询里的空格和标点。默认沿用 Unicode 忽略大小写匹配，开启 Aa 后按原文大小写匹配。空查询没有结果，不执行扫描。
- **全词**只检查整段命中紧邻的左右两侧。任一侧是 ASCII 字母、数字或下划线 `[A-Za-z0-9_]` 就排除。逻辑行首尾、空白、中文、其他非 ASCII 字符和句点、连字符等标点都可以作边界。边界判断不随 Aa 改变。
- 例如搜 `hit` 可命中 `中hit文`、`hit.log` 和 `hit-test`，排除 `_hit`、`hit2` 和 `xhit`。中文不做分词，搜 `中` 能命中 `中文` 中的首字，不能命中 `a中`。查找短语或带标点的查询也只检查外侧。
- 接受的匹配不重叠。候选被排除时从起点前进一个 Unicode 码点再找，这样不会跳过可接受的重叠起点，也不会从代理对中间重新查找。例如在 `x.....` 中全词搜 `..`，按零基列号命中第 2 和 4 列。
- 只读 `term.buffer.active`。软折行拼回逻辑行后再检查边界，硬换行断开。双宽字折行前的空占位格不参与匹配，跨过该格的高亮仍可能覆盖它。按 xterm 单元格映射宽字符、组合字符和代理对。普通与替代缓冲区独立，切换时通过 `onBufferChange` 刷新。缺少该事件的精简预览接口沿用写入刷新。

## 计数、跳转和输入

- 基线的 Aa 会回首项。本轮修改关键词仍回首项，**切换任一选项保留当前序号**，超出新范围时移至末项。例如 `6/6 → 4/4 → 3/3 → 3/5`，扩大范围后不会恢复到原来的第 6 项。结果清零后再有命中从第 1 项开始。
- 总数按匹配项计，行数按有序起点所在的物理行去重，行号为 `Math.floor(start / cols) + 1`。跨折行只计起点，按视口逐行裁剪高亮。首、末分别定位下标 0、总数减 1。上下按钮与 Enter、Shift+Enter 回绕。空查询清空统计，无命中显示「无匹配」，两种状态都禁用四个导航按钮。
- 切换选项和跳转后聚焦输入框，目标起点在视口外才滚动。写入保持约 150 毫秒合并刷新，手动滚动只更新可见高亮，不主动拉回视口。两个按钮复用 `.square`、`aria-pressed`、中文名称和标题。组字期间暂存输入、禁用两个开关，提交后更新查询。快捷键检查 `isComposing` 和键码 229。
- 关闭或切换活动会话会丢弃查询和开关状态。不新增 IPC、审计、持久化或快捷键，不向 PTY 写入搜索词，不改终端创建与行列同步逻辑。

## 本工作树验证

沿用根目录 HANDOFF 的复验 shell，`$PWD` 为本 worktree 根，`HARBOR_SSH_DATA="$PWD/.local/data"`。使用现有依赖、Node.js 22.14.0、npm 10.9.2 和假数据。

| 命令 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-search-options.mjs` | 17/17 通过。首次跑时重排用例 1 项失败，核对发现 xterm 缩列时会截断光标所在行。用例先将光标移到下一行，再断言实际形成软折行并核对位置 |
| `node --experimental-strip-types --test --test-concurrency=1 scripts/test-search.mjs scripts/test-search-summary.mjs scripts/test-search-options.mjs scripts/test-shortcuts.mjs` | 54/54 通过，含上行 17 项。失败、取消、跳过、待办均为 0，仅有 Node 类型剥离实验性提示 |
| `npm run build` | TypeScript 检查通过。Vite 默认加载器写入共享的 `node_modules/.vite-temp` 时遇到只读文件系统 `EROFS`，退出码 1 |
| `node node_modules/typescript/bin/tsc --noEmit && node node_modules/vite/bin/vite.js build --configLoader runner` | 最终代码复验通过。TypeScript 5.8.3、Vite 6.4.6，转换 130 个模块，生成 6 个文件，共 1,015,965 字节。主 JS 包 504.56 kB，Vite 提示超过 500 kB |

以下为一次性内存检查，不计入 54 项。

- `node --experimental-strip-types --input-type=module` 枚举字符集 `aA1_.中` 的全部 1,296 个四字符行及 259 个长度 0 至 3 的查询。关闭全词的两种大小写设置共 518 组与基线代码逐项一致，省略参数另比对 259 组。开启全词的 518 组与独立的逐位置检查一致，均核对起点、终点和列数。
- `node --input-type=module` 使用 esbuild 在内存编译组件，React DOM 挂载到模拟 DOM，直接调用事件处理器并使用 xterm 假数据。核对开关状态、序号缩小再扩大、空态、焦点、跳转、回绕、可见高亮坐标、组字提交和取消、关闭与切换会话、缓冲区切换和写入刷新。检查滚动调用目标，观察到 0 次终端输入事件。另用 TypeScript API 套用 `scripts/build.mjs` 内精简的 xterm 声明检查搜索组件，诊断 0 项。
- 按 CSS 静态计算 750×520 下左右侧栏共 8 种组合。内容宽度不超过 600 像素时，控件 28 像素加统计 12 像素，合计 40 像素，沿用原工具栏内高。宽度不超过 340 像素时隐藏装饰图标并收紧输入框间距。最窄组合内容宽 279 像素，扣除 7 个 28 像素按钮和 7 个 3 像素间距，输入框剩 62 像素。未实测浏览器排版与字体。

## 合并注意事项与未验收边界

- **未生成提交。** 四文件范围与行尾空白检查通过。准备按指定身份提交时，`git add` 无法在只读 Git 元数据目录创建 `index.lock`，退出码 128。`git commit` 未执行，未重试。两个源码文件留在工作区，新增的测试和本文档仍未跟踪。
- 合并时仅纳入上述四个文件，排除既有 `node_modules` 软链和构建产物。保留 `.terminal-find output` 的原有格式和 `findMatches` 的三参数调用。主线同步 README 和 HANDOFF 时请更新 Aa 回首项的旧说明，补充全词边界和两项开关的重置规则。
- `src/searchSummary.ts`、`src/Terminal.tsx`、全局样式和根文档均未修改。工作树未备浏览器运行环境，未跑浏览器回归。待实测 750×520 双侧栏、长计数、不同字体、真实输入法、辅助技术、视口滚动与 PTY 尺寸稳定性。原生桌面、真实主机、SSH 和真实 PTY 均未验收。
