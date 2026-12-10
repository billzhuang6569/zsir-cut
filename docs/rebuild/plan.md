# Zsircut v2.0 架构整合最终计划（经 GPT-6.2-Astra 互审修订）

> 状态：已完成源码核对与 GPT-6.2-Astra 独立互审，待 Bill 拍板后合入 `docs/rebuild/plan.md`  
> 配套原型：http://127.0.0.1:3425/a/cwpemmunmjgwramscm3oydr2ye/ （`① 当前 main UI 还原` / `② 整合 WeftCut 剪辑底座`）

---

## 一、核心原则（互审后达成共识）

1. **零破坏保留 `main` 精修 UI**：保留现有 `packages/desktop` 的黑底浮卡布局（`shell.css` + `design/tokens.json`）以及已多轮打磨的 **Agent 对话（`AiPanel.tsx`）、AI 动态（`AiActivity.tsx`）、字幕、配音、章节、导出、历史、命令面板**。**不采用** WeftCut 的 `DockWorkspace`。
2. **外科手术式补强薄弱区**：只替换传统剪辑基础设施（`TimelinePreview.tsx` 3,473 行、MSE 分段代理预览、素材解码/缩略图/波形底层），桌面壳由 Tauri 迁至 Electron 44 以原生承载 PixiJS/WebCodecs 与 `napi-rs`。
3. **不丢弃 Zsircut 已有性能优势**：源码核对证实 Zsircut 已有可视区间虚拟化（`timeline-perf.test.tsx` 要求视口挂载 < 32 片段），而 WeftCut `TrackLane.tsx` 会全量挂载 `track.layers`——因此**保留 Zsircut 的区间索引与拖动节点保护**，只吸收 WeftCut 的几何、吸附、瓦片、PixiJS/WebCodecs 播放与原生媒体解码。

---

## 二、UI 改造方案（修正替换边界，保护外围面板）

### 2.1 先解耦 `TimelinePreview.tsx` 的外围耦合（R1/R2 前置，避免拆坏现有面板）
GPT-6.2-Astra 核对源码发现：`TimelinePreview.tsx` 不只是时间线，它还持有 `ClipInspector` 的 Portal 挂载、增益试听、编辑回调，且 `MediaPanel`/`VoicePanel`/`ExportPanel` 均从它导入 `mediaUrl` 或 `Wave`。
- **动作**：在替换前先将 `mediaUrl`、`Wave`、编辑命令分发、增益试听与播放器控制抽离为独立模块，由 `App.tsx` 显式持有槽位和当前选择；
- **验收**：`选片段 → 右栏自动切出「片段 | AI动态」→ 拖增益实时试听 → 松手提交一次 revision → 撤销` 整条链零退步。

### 2.2 统一「四种观看上下文」（禁止单一全局 `projectStore.summary`）
`main` 中存在四种观看上下文，必须作为显式参数传入新预览器与时间线，确保**全程只有一个发声源**、切换不串画面/播放头：
1. **正常时间线**：当前工程、可写；
2. **源素材预览**：`sourceProject` 独立视图，播放头独立写入 `state.media.at`；
3. **历史修订**：指定 `at_revision`，严格只读；
4. **草稿审阅（`ReviewView`）**：同时持有 `base` 与 `draft` 双快照，可切回原版画面。

### 2.3 三块薄弱区域的精确整合方式
- **预览器（替换 MSE 分段代理）**：接入 WeftCut `PixiPreview`（PixiJS 8 + WebCodecs + 音频主时钟），保留 `main` 底部 `.zc-player` 播放条，顶部增量轻量条（`1/1` / `1/2` / `1/4` 代理、掉帧指示、主电平表）；字幕消费 Core 源时间投影 cue，并与 `@napi-rs/canvas` ProRes 4444 透明叠层做同帧像素对照。
- **时间线（替换手写交互）**：
  - 保留 Zsircut 视口虚拟化索引 + 现有工具栏与 `TrackHead.tsx` 习惯；
  - 吸收 WeftCut 的高精度几何、磁性吸附线（`TimelineSnapGuide`）、胶片条与波形瓦片、60fps Ephemeral 拖影；
  - R2 先把 Zsircut 现有 `ai.timelineChanges`（片段高亮 + 删除标记）画对并保留 `ReviewView`；**A/B Roll 显示过滤**先补齐旧工程轨道映射规则（映射不明确时回退全轨，隐藏行绝不静音或修改 Core）。
- **素材库（保留 `MediaPanel.tsx` 视觉，升级底座）**：保留三联胶片卡、调色盘、星标与标签 UI，底层切入 WeftCut 原生解码/缩略图/波形缓存，彻底剥离“复制进工程目录”逻辑（按 R0.3 76 文件 97 处清单改造成 Reference-in-place）。

---

## 三、后端与宿主改造方案（补齐四条故障闭环）

### 3.1 Electron 44 宿主与通信（不急着重写全套 IPC）
- **R1 短期复用现有认证 WS/HTTP**：`connection.ts` 承载启动握手、请求排队、宿主反向 `ui_*`、`App` 拖动期挂起 Agent 请求、媒体 Range HTTP 与外部 MCP 入口；R1 先把 `app-host`（含 `proxy.ts` / `runtime.ts` / `permissions.ts` / `agent-management.ts`）迁入 Electron Main 并保留外部 MCP，**不给即将退役的旧媒体端点写临时 IPC**。
- **修掉 `refresh()` 并发读撕裂**：统一用 `at_revision` 固定同一次刷新的 brief / timeline / preview / transcripts 读取，并用刷新序号丢弃晚到的旧结果。
- **解决 `process.execPath` 陷阱**：`jobs.ts`、`voice-jobs.ts`、`agent-management.ts` 原来直接 `spawn(process.execPath, ...)`，在 Electron 下会误重启桌面端。R1 必须明确 worker 运行时（如 `utilityProcess` 或 `ELECTRON_RUN_AS_NODE`）与包内路径，**从安装后的成品 App 实测导出与配音**。
- **跨进程一致性**：Electron Main 串行化桌面请求，但独立 CLI 与后台作业仍可写工程，跨进程一致性继续由 Core 磁盘锁、修订校验和幂等日志兜底；重型解码/代理作业放独立可重启子进程，崩溃不带走工程宿主。

### 3.2 单向投影与时间/编辑/冲突合同
- **时间精度**：序列帧号 + `bigint` 有理帧率独立计算每个边界的整数 µs（不累加舍入）。手势在命中与吸附时即保留**整数目标帧 + 原始 Rational + clip/occurrence 身份**，绝不从 WeftCut 的 µs 反算回写 Core。
- **变速（`time_map`）与音频**：WeftCut `timeMapping.ts` 仅支持正速率 Affine；对分段/倒放/定格，展示层按 Z 映射逐帧取样或走明确代理路径，带 `time_map` 的 trim 保持 Core `E_UNSUPPORTED` 原样反馈；补齐变速音频预渲染输入。
- **冲突与断线恢复（保留完整回执）**：按下冻结 `base_revision` 与目标 ID，松手按 occurrence 联动构造单次 `zcut edit`；区分三态：`E_CONFLICT`（清拖影重读）、回执丢失（先核实，必要时用原 `idempotency_key` 重发）、`committed_unverified`（按协议检查 `receipt.after`）。

### 3.3 许可证拆分决定与双平台降级兜底（前移至 R0 拍板）
| 依赖项 | 许可证 | 处置与合规边界 |
|---|---|---|
| `mediabunny@1.65.2` | MPL-2.0 | 申请锁定版本例外，**仅用于媒体输入解封装**（裁掉上游 MP4 导出封装路径），保留版权并向收包者提供对应源码获取方式 |
| `ffmpeg-next` / `ffmpeg-sys-next` | WTFPL | 申请锁定版本例外（无源码披露义务，仅解除白名单阻断） |
| 进程内 LGPL `libav` vs 独立 GPL `ffmpeg/ffprobe` | LGPL / GPL | 严格分目录、分 SHA/configure/补丁/源码包分发；安装后实测 LGPL 动态库可替换、Windows 不误载另一套 DLL |

- **比「自研解封装」更稳的降级兜底**：保留现有 FFmpeg 子进程 + 代理播放作为可发行兜底路径，`native-decode` 作为可选硬件/原生加速；R0 在干净的 Mac arm64 与 Win x64 实机验证「正常加载」与「故意缺失 `.node`/DLL 时自动降级代理并提示原因」。

### 3.4 外部 Provider 与零 Python 路线
- `SpeechProvider`（豆包语音 API，纯音频 + 说话人分离）、`VoiceProvider`（一期 Fish Audio）、`ShotDetectionProvider`（TransNetV2 ONNX 零 Python + `scdet` 兜底）、`InterchangeAdapter`（FCPXML / OTIO / xmeml 往返）。
- **零退步注意**：在 R4 豆包 `SpeechProvider` 正式接替前，R1 暂保留原 ASR 能力，不人为制造功能空窗。

---

## 四、修订后的分阶段路线（R1/R2 工期在 R0 门禁通过后重估）

| 阶段 | 核心目标 | 关键退出门禁（Gate） |
|---|---|---|
| **R0 审计、Spike、契约与双平台冒烟** | 合并基线/R0.1/R0.3/R0.7 PR；完成 **R0.2 读写闭环 Spike**；完成 **R0.4 豆包/TransNetV2 Spike**；补齐 **R0.5 ADR（含三项许可决策）** 与 **R0.6 嵌入契约（四种观看上下文 + 状态归属表）**；双平台最小安装包 + 缺库降级冒烟 | 烧录源帧/音频脉冲/同帧字幕 0 帧偏差；CLI 抢写与断线恢复闭环通过；Mac/Win 最小包启动与缺库降级验证通过；**通过后再重估 R1/R2 精确工期** |
| **R1 Electron 壳 + 现有 `packages/desktop` 零退步迁移** | 抽离宿主能力（对话框/拖入/worker 运行时/媒体读取），短期复用认证 WS/HTTP；`packages/desktop` **独立 PR 升级 React 18→19**；原样在 Electron 跑通旧前端作为行为基准（暂保留旧时间线与 ASR） | 安装后的 App 可正常导出与配音；React 19 下 Portal/焦点/卸载重挂全绿；现有外围面板零退步；`core/cli/mcp` 零 Electron 依赖 |
| **R2 外科手术式逐块替换（每块可独立切回旧实现）** | 顺序：① **原件解析与 Reference-in-place 缓存**（覆盖 R0.3 全部 76 文件场景）→ ② **PixiJS/WebCodecs 新播放器**（过齐四种观看上下文 + 变速 + 字幕）→ ③ **WeftCut 时间线几何/吸附/瓦片**（保留 Z 视口虚拟化） | 1000 片段视口挂载数与真机拖拽帧时间不劣于旧版；四种观看上下文单发声源无串台；0 帧剪点与双平台降级通过后，方退役 `TimelinePreview.tsx` 与旧 MSE |
| **R3–R5 差异化功能并行接入** | R3：AgentRuntime（`AgentProvider` + `ShotDetectionProvider` + 20+ Eval）；R4：豆包 `SpeechProvider` + Fish Audio `VoiceProvider` + Content Graph 视图；R5：OTIO/xmeml 反向导入 + 导出弹窗导回 UI | 各模块功能与回归测试全绿 |
| **R6 清理退役与双平台终验** | 清理 `apps/desktop-tauri`、`workers/asr`、旧 MSE；Mac arm64 + Win x64 完整安装包终验与 SBOM 核对 | 全部验收项通过，将 `v2-rebuild` 合回 `main` |
