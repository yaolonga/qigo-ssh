# 应用设置「只看已修改」

第十七轮，分支 `parallel/settings-changed-filter`，基线 `b7cc97a`。

| 文件 | 改动 |
| --- | --- |
| `src/settingsChanged.ts` | 复用原草稿转换，逐项比较并返回已修改集合 `changed` 和可见集合 `matches`，两者各用 `.size` 计数 |
| `src/SettingsPanel.tsx` | 增加「只看已修改」切换按钮、计数、空状态和清除操作。文件错误与草稿错误共用一个警告区，分行显示 |
| `scripts/test-settings-changed.mjs` | 新增 14 项 Node 测试 |
| `docs/parallel/settings-changed-filter.md` | 记录本路行为、复验结果和合并边界 |

## 判定与显示

比较基准为 `useAppSettings` 当前已生效的 `settings` 和 `palette`。初始读取来自 `get_settings`，配色取面板实际使用的标识。保存、导入或重置成功后 `apply` 更新基准。排队、写入中或保存失败时仍与此前生效值比较。若写入期间又有编辑，先完成的写入只会消除已经与草稿相同的差异。

| 设置项 | 判定 |
| --- | --- |
| `theme` | 比较四套配色标识。深海蓝与曜石黑、晴空白与竹青绿各自切换也算修改。IPC 和 v1 JSON 仍只传 `dark` 或 `light` |
| `fontFamily`、`cursorStyle` | 严格比较枚举标识 |
| `fontSize`、`scrollback` | 与保存流程同用 `Number`，例如 `018.0` 与 18 等价。空串、空白转成 0，非数、非有限数、小数或越界值均无法等于合法生效值，逐项计为已修改 |
| `cursorBlink` | 严格比较布尔值，保留 `false` 的含义 |

- **无效草稿也计入已修改。** 保留原有整份校验和提示，方便找回并修正。任一项无效时都暂停导入，不写入该草稿。已在途的保存仍按原队列处理。
- 默认关闭开关。关键词继续由 `matchingSettings` 匹配固定文本，开启后与已修改项取交集，顺序沿用六项元数据。总数始终来自整份草稿。无修改与关键词无匹配均有提示，**清除筛选** 同时清空查询、关闭开关并聚焦搜索框。单独切换开关保留关键词。
- 筛选只控制编辑控件显示。数字延迟 400 毫秒，其他项仍走原串行队列。有效修改保存生效后自动退出已修改集合。预览或重置确认返回保留两个筛选条件，关闭面板再打开恢复初始状态。
- 零匹配仍显示示例和底部操作。导出取生效六项，导入预览检查全部差异，缺项沿用生效值，确认写入完整六项。重置覆盖全部设置和本地配色。筛选不触发 IPC，也不进入保存、导出或本地存储。

## 本工作树验证

沿用 `HANDOFF.md` 复验 shell，`HARBOR_SSH_DATA="$PWD/.local/data"`，离线复用依赖。Node.js 22.14.0、npm 10.9.2、TypeScript 5.8.3、Vite 6.4.6。

| 命令 | 实测结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-settings-changed.mjs` | 14/14 通过。覆盖六项单独编辑、撤销与生效、全部未改和全改、16 对配色、数值等价与上下限、无效值、交集和结果独立性 |
| `node --experimental-strip-types --test --test-concurrency=1 scripts/test-settings-changed.mjs scripts/test-settings-search.mjs scripts/test-settings-io.mjs` | 38/38 通过，含新增 14 项、关键词 9 项、导入导出 15 项。失败、取消、跳过、待办均为 0。Node 提示类型剥离为实验性功能 |
| `npm run build` | 默认调用通过类型检查，Vite 写入共享只读 `node_modules/.vite-temp` 时遇到 `EROFS`，退出码 1 |
| 下方临时参数配合 `npm run build` | 最终类型检查与生产构建通过，退出码 0。转换 144 个模块，`dist/` 共 6 个文件、1,040,261 字节。主 JS 包 528.85 kB，gzip 后 167.22 kB，触发 500 kB 分块提示 |

构建脚本不转发额外参数。只为 Vite 构建子进程追加 `--configLoader runner`，未改依赖、软链或构建配置。

```bash
NODE_OPTIONS="--import=data:text/javascript,if(process.argv[1]&&process.argv[1].endsWith('/vite/bin/vite.js')&&process.argv[2]==='build')process.argv.push('--configLoader','runner')" npm run build
```

### 面板专项检查

另用 `node --input-type=commonjs` 从标准输入运行临时检查。esbuild 内存打包，React DOM 在模拟 DOM 中挂载实际面板和 `useAppSettings`，调用控件事件处理函数。仅使用假后端、内存文件、Blob 和模拟存储。以下结果单列，不计入 38 项测试。

- **筛选与保存 6/6 组通过。** 覆盖 10,000 字符查询、零匹配、清除与焦点。隐藏无效草稿后错误仍可见，导入暂停，导出仍取六项生效值。数字编辑后 200 毫秒切换开关，再等 270 毫秒已保存一次。连续编辑时最大并发写入 1，计数从 3 到 2 再到 0。验证了失败重试、关闭提交和重开清空条件。
- **导入与重置 6/6 组通过。** 从零匹配预览六项差异，取消无写入。覆盖失败保留预览并重试、部分导入保留同模式配色、无差异和非法文件、隐藏无效草稿时取消与确认重置、读取失败后重新读取。
- **逐项隐藏 6/6 项通过。** 各项编辑后切到零匹配，每次写入一份完整六项，生效后清除筛选核对值。另验最大字号、六项同时修改且两项无效，修正一项后另一项仍有提示。
- **750×520 样式核算。** 用现有 CSS 和挂载后的控件文本估算。内容宽 518 像素，搜索框与示例含间距的弹性基准共 464 像素。按每字符 12 像素计，所查筛选行最多约 366 像素。模拟六项同时修改、回溯无效且导出失败，确认两条提示在一个警告区分别显示，切到零匹配仍保留。按示例一行、操作说明两行、每条错误一行估算，面板单条错误约 479.5 像素、双错误约 498.1 像素，高度上限 504.4 像素。

## 合并注意事项与未验收边界

- **未生成提交。** 仅对上述四个路径尝试一次提交流程。沙箱内 Git 元数据目录只读，`git add` 无法创建 `index.lock`，退出码 128，后续 `git commit` 未执行。未重试，工作区保留一个已修改文件和三个未跟踪的新文件。
- 仅纳入上表四个文件，排除 `node_modules` 软链、`.local/` 和 `dist/`。保留 `settings.ts`、`settingsIo.ts`、`settingsSearch.ts` 原口径。未改共享样式、后端、IPC、README 或 HANDOFF。主线整合时可在「筛选设置项」补充生效后自动移出、无效草稿计入和清除两项条件的行为。
- 当前工作树没有可用的 Puppeteer 和 Chromium。样式核算未实测浏览器排版，未跑全量浏览器回归。合并后需在 750×520 核对实际字体与最大字号、长查询、双错误、按钮命中、焦点及滚动。原生桌面、WebView 文件选择和下载落盘、重启持久化及真实主机均未验收。
