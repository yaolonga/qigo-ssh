# 指标历史汇总与 JSON 导出

本路基于 `c9408a1`，只在 `parallel/history-stats` worktree 内实现指标历史对话框的纯前端汇总。现有趋势图、区间统计、逐点 CSV、清空历史和告警阈值行为保持不变。

## 改动清单

- `src/historyStats.ts` 新增无 DOM、IPC 和存储副作用的汇总与序列化函数。它只读取 `metricReport.rows` 中已经加载的趋势点，按 CPU、内存和根磁盘使用率分别计算最小、最大、算术平均和峰值最早出现时间。
- 汇总过滤 `NaN`、正负无穷、负数和大于 100 的使用率，保留 0 和 100。平均值、最小值和最大值沿用现有 `Number.toFixed(2)` 显示口径后再写入 JSON。并列峰值按时间戳取最早点。
- `src/Metrics.tsx` 在现有历史导出工具下增加常驻汇总区和「导出汇总 JSON」按钮。汇总明确显示已加载的趋势点数，并在 `metricReport.reduced` 为真时标明使用缩减后的趋势点和原始采样数。读取中、无有效使用率点时显示原因并禁用 JSON 导出。JSON 隐私提示说明不含连接名、主机地址和逐点数据。
- `scripts/test-history-stats.mjs` 覆盖空数据、单点、并列峰值最早时间、算术平均两位小数口径、非法数值过滤、部分指标缺失、时间校验、版本化 JSON 字段白名单和本机日期文件名。

## 汇总与 JSON 口径

`metricReport` 的 `rows` 是前端当前实际持有的趋势点并集。长时段可能经过后端缩减，所以新汇总不会把 `report.stats` 中的全量均值或峰值复制成前端趋势点统计。汇总区会显示「已加载的缩减后趋势点」或「已加载的趋势点（全量采样）」；区间统计原有的全量采样口径不变。`sampleCount` 使用 `trend.count`，汇总数值仍明确以已加载点为计算来源。

JSON 使用以下固定白名单，缺少某项有效点时该项的四个值为 `null`。`peakAt` 是带毫秒的 UTC ISO 时间字符串。

```json
{
  "format": "harbor-metric-history-summary",
  "version": 1,
  "exportedAt": "2026-12-30T02:03:04.567Z",
  "hours": 24,
  "sampleCount": 3,
  "metrics": {
    "cpu": { "min": 12.35, "max": 80, "avg": 46.18, "peakAt": "2026-12-30T00:02:00.123Z" },
    "memory": { "min": null, "max": null, "avg": null, "peakAt": null },
    "disk": { "min": 0, "max": 100, "avg": 50, "peakAt": "2026-12-30T00:01:00.123Z" }
  }
}
```

导出只使用浏览器 `Blob` 和临时链接，不新增 IPC。文件名形如 `harbor-metric-history-summary-24h-2026-12-29.json`，日期取点击时的本机日历日期。

## 本路验证

沿用 `HANDOFF.md` 中的项目内 Node/npm 缓存和 `HARBOR_SSH_DATA="$PWD/.local/data-history-stats"` shell，只使用假数据，未连接主机或安装系统包。

| 命令或检查 | 实际结果 |
| --- | --- |
| `node --experimental-strip-types --test scripts/test-history-stats.mjs` | **9/9 通过**，失败、取消、跳过和待办均为 0。Node 仅提示类型剥离仍为实验性功能 |
| `npm run build` | **通过**。TypeScript 5.8.3 检查及 Vite 6.4.6 构建完成，转换 110 个模块，产物生成成功 |
| `git diff --check` | **通过** |

未运行全量 Node、Rust、Tauri 或浏览器回归，因为本路只验证新增纯函数、面板编译和指定构建。

## 合并注意事项与未验收边界

- 合并时收录 `src/Metrics.tsx`、`src/historyStats.ts`、`scripts/test-history-stats.mjs` 和本记录。不要改动 `src/metricsExport.ts`、`src/thresholdSummary.ts`、`style.css`、API、后端或其他并行 worktree。
- 新汇总与原有区间统计有意采用不同口径。原有区间统计仍可展示缩减趋势下由 `metricReport` 保留的全量采样均值和峰值，新汇总只对前端已加载点计算并在界面标注来源。合并后 README/HANDOFF 应同时保留这两个说明，避免把 CSV 趋势点数称为原始采样数。
- 只用假数据验证了函数结果、JSON 字段和编译。未验收原生桌面窗口、窄窗实际换行、主题、键盘焦点、浏览器或 WebView 的 Blob 文件落盘、表格软件打开结果、真实主机和打包安装。
- 已按指定身份尝试一次提交，Git 无法创建 `/home/hatch/workspace/ssh-ops-client/.git/worktrees/history-stats/index.lock`（只读文件系统，退出码 128），因此改动仍保留在工作区，未重复尝试。
