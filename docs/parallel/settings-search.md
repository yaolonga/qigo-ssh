# 应用设置项关键词筛选

第十四轮分支 `parallel/settings-search`，基线 `27bfbb7`。本路只改动以下四个文件。

| 文件 | 改动 |
| --- | --- |
| `src/settingsSearch.ts` | 对照 `AppSettings` 定义六项元数据，复用导入预览标题和内置选项。纯函数 `matchingSettings` 按面板顺序返回匹配标识集合 |
| `src/SettingsPanel.tsx` | 在终端示例旁增加筛选框，显示匹配数或空状态。清除筛选后焦点回到输入框 |
| `scripts/test-settings-search.mjs` | 新增 9 项 Node 测试，核对元数据、匹配规则和结果独立性 |
| `docs/parallel/settings-search.md` | 记录行为、专项验证和合并边界 |

## 设置范围与交互

面板原有六项依次为界面与终端主题、终端字体、终端字号、滚动回溯行数、光标样式、光标闪烁。主题占一整行，四套配色同属 `theme`。三种光标样式同属 `cursorStyle`，闪烁开关是独立的 `cursorBlink`。命中「竹青绿」仍可选全部配色，输入「光标」显示样式和闪烁两项。

- 去掉首尾空白，在标题、说明或单个关键词中查找连续子串，忽略大小写。关键词包含字段名和相关选项。保留内部空格，按字面量匹配。空白全显，零匹配时可点 **清除筛选**。筛选只查静态文本，关闭面板重开后清空。
- 隐藏设置项保留草稿和已有保存队列。无效草稿的提示仍可见，导入仍暂停。示例、导入导出、恢复默认和完成按钮均独立于结果集。导出始终取生效的六项，预览列出全部差异，确认后整份保存。预览和重置确认期间隐藏筛选框，返回编辑时保留查询。
- 深海蓝和曜石黑对应 `dark`，晴空白和竹青绿对应 `light`。导入同一深浅色时保留当前配色，跨模式时使用新模式基础配色。查询不进设置、导出文件或本地存储。

## 本工作树验证

使用 `HANDOFF.md` 的复验 shell，`HARBOR_SSH_DATA="$PWD/.local/data"`。Node.js 22.14.0、npm 10.9.2、TypeScript 5.8.3、Vite 6.4.6。离线使用项目预置依赖和假数据。

| 命令 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-settings-search.mjs` | 新增测试 9/9 通过。覆盖默认设置及预览标题一致性、各字段与选项、子串和大小写、空白、跨字段、特殊符号、长输入、零匹配及清空后恢复 |
| `node --experimental-strip-types --test --test-concurrency=1 scripts/test-settings-search.mjs scripts/test-settings-io.mjs` | 最终串行复验 24/24 通过，筛选 9 项、设置导入导出 15 项。失败、取消、跳过、待办均为 0。Node 提示类型剥离为实验性功能 |
| `npm run build` | 默认调用通过类型检查，Vite 写入共享只读 `node_modules/.vite-temp` 遇到 `EROFS`，退出码 1 |
| `node node_modules/vite/bin/vite.js build --configLoader runner` | 首轮单独复验生产构建通过，转换 134 个模块 |
| `npm run build` 配合下方临时参数 | 最终类型检查与生产构建通过，退出码 0。转换 134 个模块，`dist/` 共 6 个文件、1,023,338 字节。主 JS 包 511.93 kB，gzip 后 161.49 kB，触发 500 kB 分块提示 |

构建脚本不转发命令行参数。复验仅给 Vite 构建子进程追加 `--configLoader runner`，保留原脚本、配置和依赖软链。

```bash
NODE_OPTIONS="--import=data:text/javascript,if(process.argv[1]&&process.argv[1].endsWith('/vite/bin/vite.js')&&process.argv[2]==='build')process.argv.push('--configLoader','runner')" npm run build
```

另用 Node 标准输入、esbuild 内存构建和 React DOM 挂载实际面板，以模拟 DOM 和假后端调用事件处理函数。以下检查未新增脚本，不计入 24 项 Node 测试。

- **8/8 组交互检查通过。** 覆盖 10 种筛选输入、纯筛选零写入、清除与焦点、四套配色与导出、数字延迟保存、无效草稿、取消与确认部分导入、失败重试、重置、关闭重开和读取失败。导出核对内存 Blob。
- **6/6 项单独编辑通过。** 逐项筛选、编辑后立即切成零匹配，每次只保存一份完整设置，清除后核对六项值。另从零匹配预览六项差异，确认前零新增写入，确认后整份写入一次并切换深浅色。
- **750×520 样式核算。** 根据面板实际渲染的内联样式和现有 CSS，面板宽 570 像素，扣除边框和内边距后宽 518 像素。筛选框和示例的弹性基准宽度分别为 190 和 260 像素，含 14 像素间距共 464 像素，允许换行。面板高度上限为 97vh，即 504.4 像素。此项只核对样式声明，未测浏览器排版。

## 合并注意事项与未验收边界

- **未生成提交。** 仅对上述四个路径尝试一次提交流程。Git 元数据目录只读，`git add` 无法创建 `index.lock`，退出码 128，后续 `git commit` 未执行，未重试。改动保留在工作区，含三个未跟踪的新文件。
- 合并时纳入表中四个文件，排除 `node_modules` 软链、`.local/` 和 `dist/`。保留 `src/settings.ts` 和 `src/settingsIo.ts` 的字段、校验及 v1 协议。未改共享样式、根文档、后端、IPC 或依赖。主线负责整合 README 和 HANDOFF。
- 当前工作树缺少 `.local/browser` 的 Puppeteer 和 Chromium，未运行浏览器或全量回归。合并后仍需在 750×520 实测默认和最大字号、长查询、零匹配、错误提示下的溢出、键盘焦点和滚动。原生桌面、WebView 文件选择、下载落盘、重启持久化和真实主机均未验收。
