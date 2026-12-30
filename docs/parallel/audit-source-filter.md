# 审计日志来源筛选

本路基于 `d4e5fbf`，仅改动 `src/AuditLog.tsx`、`src/auditFilter.ts`、`scripts/test-audit-source-filter.mjs` 和本文档。

## 行为

- 在现有审计筛选行加入「全部来源」「桌面端」「MCP」下拉框。来源条件和类别、动作、结果、时间范围、关键词取交集，匹配数、排序、分页以及 JSON 和 CSV 明细导出均跟随同一匹配事件集合。
- `e.source === 'mcp'` 归为 MCP，其他值（包括当前类型之外的未知值）沿用 `auditSource` 口径归为桌面端。这样未知来源不会丢失，且与列表标签和关键词搜索保持一致。
- 汇总仍使用完整已加载快照，不受来源或其他明细筛选影响。清除筛选把来源恢复为全部，并同时恢复原有五项筛选。
- 来源筛选缺省值兼容旧的 `AuditFilters` 调用，缺省等同于全部来源。空快照和无匹配结果仍返回空数组并禁用明细导出。

## 验证

验证使用项目已有依赖和虚构事件，未连接主机、未读取凭据或配置目录。当前宿主环境缺少 `node` 可执行文件，未安装系统包。宿主自带 Bun 1.4.4，可用于限定范围测试和 Vite 的临时配置加载器复验。

| 命令 | 结果 |
| --- | --- |
| `npm run build` | 直接执行无法启动，`/usr/bin/env: ‘node’: No such file or directory`。临时把已有 Bun 映射为 `/tmp/node` 后，TypeScript 检查通过，但 Vite 默认配置加载器在共享 `node_modules/.vite-temp` 写入时遇到 `EROFS` |
| `/opt/hatch-image/bin/bun node_modules/vite/bin/vite.js --configLoader runner build` | 通过。Vite 6.4.6 转换 141 个模块并生成 `dist/`，同时报告既有单块超过 500 kB 的提示 |
| `node --experimental-strip-types --test scripts/test-audit-source-filter.mjs` | 直接执行无法启动，`node` 不在 PATH。等价的 Bun 测试运行通过 4/4，0 失败、0 跳过 |

新增测试脚本包含 4 个测试，覆盖桌面端和 MCP、未知来源归类、来源与结果/关键词/类别/动作交集，以及空数组和零匹配。使用 Bun 测试运行器实际通过 4 项，失败 0 项，跳过 0 项。为确认兼容性，既有审计筛选、排序、汇总测试另通过 13、12、15 项，共 40 项。

## 合并注意事项与未验收边界

- `auditSource` 的既有非 MCP 即桌面端口径被保留。若后续后端扩大 `AuditEvent.source` 联合类型，来源筛选仍需先决定是否继续把新值归入桌面端，或增加独立选项。
- 来源控件复用现有筛选行和样式类，没有改 `style.css` 或 `themes.css`。本路未启动原生桌面、未连接真实主机、未跑浏览器回归，也未实测 750×520 WebView 几何布局和 Blob 下载落盘。
