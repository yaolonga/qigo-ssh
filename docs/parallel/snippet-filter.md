# 个人片段说明筛选

第十七轮并行开发，分支 `parallel/snippet-filter`，基线 `b7cc97a`。筛选只在本次打开的片段库中生效。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/snippetFilter.ts` | 定义三个选项及对应的全库汇总字段，以纯函数分别匹配个人片段和内置示例 |
| `src/SnippetLibrary.tsx` | 在搜索和排序之间加入说明下拉框，显示匹配数，零匹配时可清除两项条件 |
| `scripts/test-snippet-filter.mjs` | 12 项假数据测试，覆盖说明分类、关键词交集、全库计数、内置示例、空库、排序收藏、查重导出及 21,000 条输入 |
| `docs/parallel/snippet-filter.md` | 记录操作规则、验证结果和合并注意事项 |

## 筛选和数据范围

- 默认「全部」。与 `snippetStats.ts` 一致，说明经 `trim()` 后非空归「有说明」，空串和纯空白归「无说明」。下拉框直接使用 `snippetSummary(rows)` 的 `total`、`withDescription`、`withoutDescription`，重名逐条计数，搜索和筛选不会缩减计数。读取中或读取失败时不显示下拉框，空库显示零并禁用。
- 关键词去首尾空白、忽略大小写，在名称、命令、说明任一字段中连续匹配。个人片段须同时符合说明条件。内置巡检示例只匹配关键词，保留原有相对顺序，不计入个人库。
- 匹配后调用 `sortSnippets`，再按开关调用 `favoritesFirst` 稳定分组。无个人匹配时禁用排序，即使还有内置示例也一样。切换「全部」只撤销说明条件。「清除筛选」同时清空关键词并选回「全部」，焦点回到搜索框。搜索、切换说明条件和排序会让列表回顶。
- 沿用保存成功后清空搜索的行为，新建、编辑成功或至少导入一条时同时重置说明筛选。取消和删除保留筛选。重置筛选保留排序与收藏优先，重开恢复默认。
- 六项汇总、有效收藏及失效 ID 清理、导入预览查重、JSON 和目录 CSV 始终读取完整个人库 `rows`。非空库即使零匹配也能按库序导出。JSON 保留命令原文，CSV 仅含名称、说明和命令字符数。两者都排除内置示例。筛选不填入终端，不新增 IPC、持久化、审计或 MCP 权限。

## 本路验证

在本 worktree 根目录沿用 `HANDOFF.md` 的复验 shell，`HARBOR_SSH_DATA="$PWD/.local/data"`，离线使用已有依赖。Node.js 22.14.0、npm 10.9.2、TypeScript 5.8.3、Vite 6.4.6。

| 命令 | 实际结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-snippet-filter.mjs` | 最终退出码 0，**12/12 通过**。首跑 11/12，测试误以为两条无说明记录中只有一条含 `disk`，已分别校验 `任务2` 部分命中与 `disk` 整组命中 |
| `node --experimental-strip-types --test --test-concurrency=1 --test-reporter=spec scripts/test-snippet-{filter,sort,favorites,stats,io}.mjs` | Bash 串行执行，退出码 0，**64/64 通过**。含筛选 12、排序 13、收藏 14、汇总及目录 11、导入导出 14。失败、取消、跳过、待办均为 0，Node 提示类型剥离仍为实验功能 |
| `npm run build` | 默认加载器退出码 1。类型检查通过，Vite 在共享只读目录 `node_modules/.vite-temp` 写临时配置时遇到 `EROFS` |
| 下方临时使用 runner 的 `npm run build` | 最终退出码 0。类型检查和生产构建通过，转换 **144 个模块**，`dist/` 共 6 个文件、1,040,545 字节。主 JS 529.14 kB，gzip 后 167.17 kB，Vite 提示分块超过 500 kB |

仅为本次 Vite 构建子进程追加 `--configLoader runner`，保留原构建脚本和依赖软链。

```bash
loader="if(process.argv[2]==='build'&&process.argv[1].endsWith('/vite/bin/vite.js'))process.argv.push('--configLoader','runner')"
NODE_OPTIONS="--import=data:text/javascript,$loader" npm run build
```

另用 Node 标准输入做一次性离线核验，未计入上述 64 项。

- **组件交互**　用 esbuild 在内存中打包实际组件，配合 React 静态渲染，模拟 Hook、存储、后端、焦点、滚动和下载链接，调用组件事件处理函数。核对了读取中、失败、空库、交集、回顶、收藏分组、原序、清除及填入目标。取消编辑保留条件，编辑说明和新建成功后清空条件。删除至零匹配或删除最后一条后仍可清除。
- **导入导出**　部分匹配、仅示例匹配、完全零匹配、清除后共 4 组，8 份 Blob 与完整库序列化结果一致，CSV 逐字节核对 BOM 和 CRLF。零匹配时导入 3 条，隐藏的已有同名项和批内重复各跳过 1 条，与内置示例同名的 1 条可导入。模拟取消及确认后核对筛选和计数。
- **750×520 静态估算**　按组件文本、内联尺寸及 PostCSS 读取的现有样式核算。5 种排序状态 × 2 种收藏优先状态 × 3 档说明 × 2 种关键词状态 × 1 位或 5 位计数 × 2 组数字宽度和下拉箭头，共 240 组。汉字按 1 em，数字及箭头分别按 0.62 em 与 18 px、0.7 em 与 22 px。弹窗内宽 588 px，收紧搜索框两侧留白后，工具栏最大估算宽度从 585 降至 579 px，搜索输入区仍至少 124 px。按目标一行、汇总和底部说明各两行估算，工具栏高约 36.15 px，滚动区约 179.27 px，个人标题与带清除按钮的空态共约 124.75 px。未实测浏览器像素。

## 合并注意事项与未验收边界

- **未生成提交。** 仅对上述四个路径尝试一次暂存和提交。Git 元数据目录只读，`git add` 无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。四个文件保留在本工作树，未暂存。
- 仅合入清单中的四个文件，排除 `node_modules` 软链、`.local/` 和 `dist/`。未修改共享样式、其他片段模块、README 或 HANDOFF。主线整合时请补充命令片段库的说明筛选和清除规则，保留按完整个人库原序导出的例外。
- 本工作树未预置 Chromium 和 Puppeteer，未跑浏览器回归、全量 Node 或后端验证。仍需在浏览器和原生 WebView 复核 750×520 实际布局、五位数选项、键盘焦点、滚动和读屏提示。未验收原生桌面、系统文件选择器、下载落盘、真实主机和真实 PTY。
