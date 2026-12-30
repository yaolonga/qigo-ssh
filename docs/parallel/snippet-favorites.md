# 命令片段收藏与收藏优先

第十轮并行开发，分支 `parallel/snippet-favorites`，基线 `9ff4edc`。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/SnippetLibrary.tsx` | 增加个人片段星标、全库收藏数和「收藏优先」开关，读写本地 ID 集合，清理失效收藏 |
| `src/snippetFavorites.ts` | 纯函数解析、序列化、切换、稳定分组排序及清理 ID |
| `scripts/test-snippet-favorites.mjs` | 14 项假数据专项测试 |
| `docs/parallel/snippet-favorites.md` | 记录使用口径、验证结果、合并注意事项与验收边界 |

## 使用与数据范围

- **我的片段**　星标与填入、编辑、删除分别使用独立按钮。星标和「收藏优先」均以 `aria-pressed` 表示状态。无需活动终端即可收藏。内置巡检示例没有 ID，仍只读、仅供填入。
- **顺序与计数**　每次打开片段库时「收藏优先」默认关闭。开启后仅重排搜索命中的个人片段，收藏在前，两组各自保留原有相对顺序。关闭后恢复原序。「收藏共」按完整个人库的有效 ID 计数，独立于搜索匹配数和原有六项汇总。读取期间或读取失败时不显示收藏数和开关，也不清理收藏。
- **身份与清理**　已核对 `src/api.ts`、`src/preview.ts` 与 `crates/ops-ssh/src/store/snippets.rs`。个人片段含 `id`、`name`、`command`、`description`、`updatedAt`。桌面端和演示端创建时分配 UUID，编辑保留 ID。同名片段可以单独收藏。首次读取成功以及保存、删除、导入成功项更新列表后，按全部个人片段清除失效 ID。删除失败保留收藏，导入新建的同名片段不继承旧星标。
- **本机偏好**　浏览器或 WebView 的 `localStorage` 键为 `harbor-ssh.snippet-favorites.v1`，只写 ID 字符串数组。损坏 JSON 或非数组按空集合处理，忽略重复、空白和非字符串项。存储读写异常时提示本次打开期间临时生效，读取异常时不会覆盖未知旧值。演示片段本身仍仅存于页面内存，刷新后下次成功读取空库会清掉旧收藏。
- **原有边界**　汇总、导入查重、JSON 及 CSV 仍使用完整的原序 `rows`。JSON 保留名称、命令原文和说明，CSV 仅含名称、说明、命令字符数。两种文件均无 ID 和收藏信息。星标、排序、清理不发起 IPC、填入、审计或日志记录。只有原有填入按钮会把片段原文送到当前终端，不附加回车。

## 本路验证

在本 worktree 根沿用 `HANDOFF.md` 的复验 shell，设置 `HARBOR_SSH_DATA="$PWD/.local/data-snippet-favorites"`，使用预装依赖、Node.js 22.14.0、npm 10.9.2 离线验证。

| 命令 | 实际结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-snippet-favorites.mjs` | 退出码 0。最终 14/14 通过，失败、取消、跳过、待办均为 0。Node 提示类型剥离为实验性功能 |
| `npm run build` 默认加载器 | 首次退出码 1。TypeScript 检查通过，Vite 向共享只读依赖下的 `node_modules/.vite-temp` 写临时配置时遇到 `EROFS` |
| `npm run build` 使用下方加载参数 | 退出码 0。TypeScript 5.8.3 检查、Vite 6.4.6 生产构建通过。最终转换 118 个模块，生成 6 个文件，共 975,527 字节 |

`scripts/build.mjs` 未转发额外参数。复验只给 Vite 的 build 子进程附加内置的实验性 `--configLoader runner`，在内存中加载项目原配置。未修改依赖、链接、构建脚本或配置。

```bash
loader="if(process.argv[2]==='build'&&process.argv[1].endsWith('/vite/bin/vite.js'))process.argv.push('--configLoader','runner')"
NODE_OPTIONS="--import=data:text/javascript,$loader" npm run build
```

专项覆盖解析容错、ID 去重与往返、拒绝空草稿 ID 与整条对象、切换不修改输入、空库、全选与未选、稳定排序、搜索隐藏、同名与改名、失效清理、同名重建及 21,000 条合成记录中的 10,500 条交错收藏。

另用一次性 Node 内存检查，esbuild 打包组件、React 静态渲染，模拟 Hook、本地存储、请求、填入与下载链接。最终 **12/12 组通过**，未计入上述 14 项。初次检查按对象键的书写顺序比较 JSON，与模拟期望的键序不同。改按解析后的对象字段与数组行序比较后通过，CSV 按含 BOM 和 CRLF 的完整内容核对。

- 验证加载中、读取失败、空库、初始失效清理、切换与恢复、搜索零匹配、六项汇总及两份原序导出。
- 验证重开、编辑改名、删除失败与成功、导入成功 1 条、失败 1 条、跳过 1 条，以及仅点击填入按钮触发模拟填入。
- 验证存储读取拒绝、写入失败和损坏 JSON。与基线比对，组件中 4 处 `api.invoke` 及导入、导出、提交、填入、搜索、汇总和内置示例等 9 段代码保持一致。

## 合并注意事项与未验收边界

- **未生成提交。** 按指定身份尝试了一次暂存和提交流程。Git 元数据目录只读，`git add` 无法创建 `index.lock`，退出码 128，未进入 `git commit`，未重试。HEAD 仍为 `9ff4edc`。工作区保留 1 个已跟踪文件的修改和 3 个未跟踪的新文件，均未暂存。`git diff --check` 及四个文件的空白检查通过。
- 只纳入清单中的四个文件，排除预置的 `node_modules` 链接。未修改共享样式、片段类型、后端存储、`snippet.ts`、`snippetStats.ts`、README 或 HANDOFF。合并阶段统一补充命令片段库的收藏范围、本地键、开关默认值与导出原序说明，执行全量验证。
- 本路只用假数据，未安装系统包，未跑全量 Node、浏览器回归、Rust 或 Tauri 检查。内存检查未覆盖实际浏览器和原生 WebView 排版、窄窗换行、焦点、深浅主题、跨重启存储和下载落盘。原生桌面、真实主机和真实 PTY 均未验收。
