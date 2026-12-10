# Zsircut v2.0 架构重塑开发基线（Development Baseline）

> 状态：已定基线 · 2026-12-10（修订：保持现有 `packages/desktop` 前端线，壳迁 Electron，外科手术式整合 WeftCut 剪辑与素材底座）  
> 基线起点：`main` @ `5e86f9b`  
> 重构集成分支：`v2-rebuild`（全部重构任务以单卡单 PR 合入本分支，验收达标后整体合回 `main`）

---

## 1. 产品定位与北极星

**Zsircut 是一个 Agent Native 的 Pre-NLE（预剪辑工作站）：帮助剪辑师剪辑，但不代替剪辑师进行创作。**

它**不是**：
- 第四个 Final Cut Pro、DaVinci Resolve 或 Premiere Pro；
- 一键生成短视频的流水线工具；
- 以特效、调色、混音为核心的完整 NLE；
- 通用三家 NLE 格式转换器；
- 简单套壳的 WeftCut。

我们的研发资源集中在五个差异化产品方向，而传统剪辑基础设施（时间线交互、实时播放与合成、解码缓存）通过直接吸收开源成熟源码解决：

1. **AI 剪辑 AgentRuntime**
2. **AI 配音**（一期聚焦 Fish Audio，开放 Provider 接口）
3. **内容思维导图（Content Graph）**
4. **Final Cut Pro / DaVinci Resolve / Premiere Pro 的 Lossless 双向互导**
5. **智能字幕**（源时间投影、语义断句、专有名词库、透明叠层与可编辑交接）

---

## 2. 已拍板的架构基线决策

本节为 v2.0 重塑期间的最高架构合同，除经 Bill 批准并新增 ADR 外不得偏离。

### 2.1 源码吸收，零上游依赖
- 吸收 [WeftCut](https://github.com/WeftCut/WeftCut)（MIT）的 Electron 壳、PixiJS + WebCodecs 播放引擎、多轨时间线（含 A/B Roll / All Tracks）及 Rust `napi-rs` 原生媒体能力，并**内化为 Zsircut 自身代码**。
- **不保留**独立的 WeftCut 子系统，**不使用** Git Submodule，**不建立**面向未来 WeftCut 版本的兼容适配层，**不承诺**同步上游更新。
- 保留源文件的 MIT 版权头，在 `THIRD_PARTY_NOTICES.md` 记录来源仓库与锁定 commit SHA。
- **本轮不吸收**：WeftCut 的 `.wcpr` 数据模型与 mutator、Go CLI、Motif 动效（后续按需另行评估）、复杂特效/嵌套；**不引入** HyperFrames。

### 2.2 Electron 跨平台壳 + 原生媒体层（取代 Tauri，承载现有前端）
- 站在 **macOS + Windows 易开发、易用、体验一致** 的角度，采用 Electron 替代 Tauri（待发 ADR 取代 ADR-0016），并将**现有 `packages/desktop` 前端直接迁入 Electron 渲染进程运行**。
- 统一 Chromium 渲染与 WebCodecs，使用 Electron 内置 Node 与 `safeStorage` 跨平台密钥存储，消除 WKWebView / WebView2 差异与独立宿主进程管理负担，让 WeftCut 的播放引擎、时间线与原生媒体能力可直接整合进现有前端。
- 保留 WeftCut 的 Rust `napi-rs` 解码/波形/缩略图能力，**严格隔离许可证边界**：
  - 应用自有代码与 TS/Rust 依赖仅允许 MIT / Apache-2.0 / BSD / ISC（延续 `AGENTS.md` 硬规则 6）；
  - LGPL FFmpeg 仅以**可替换动态库**形式供 `napi-rs` 进程内解码使用，严禁静态链接；
  - GPL FFmpeg/ffprobe 仅作为独立子进程工具打包并附许可证与源码（延续 ADR-0025），不得与 LGPL 动态库混包。

### 2.3 单一权威工程内核与单向投影边界
- **Single Source of Truth**：`packages/core` 是整个应用**唯一的权威写入真源**，保留 Zsircut 已有核心语义：有理数时间（`bigint`）、`time_map`、`media_id / occurrence_id / clip_id` 三层身份、源时码、源时间锚定转写与字幕投影、修订与回执、Handoff Manifest、Loss Report。
- **无头独立红线**：`packages/core` 与 `packages/exporters` **严禁引入任何 Electron 依赖**。Electron 主进程中的 Single-Writer Actor 只是 `packages/core` 的进程内宿主壳；`packages/cli`、`packages/mcp`、`vitest` 与 `tools/acceptance` 必须持续支持纯 Node 无头运行。
- **单向只读投影（One-Way Projection）**：
  ```text
  zsir-cut Project（唯一真源，主进程 Single-Writer Actor）
      │  单向纯函数投影（唯一 Rational → 整数 µs 转换边界）
      ▼
  Render / Timeline ViewModel（WeftCut 播放引擎与时间线消费的只读快照）
      ▲
      │  所有编辑动作（GUI / Agent / 思维导图 / 字幕 / NLE 导入）→ 翻译为 zcut edit 动词提交回 Actor
  ```
  - 工程文件永远存精确有理数时间；播放边界按帧号单向转为微秒，**严禁将微秒反算回工程时间**。
- **60fps 交互两阶段边界**：
  - **交互中（Ephemeral UI State）**：拖拽、修剪、吸附等 60fps 高频反馈仅在渲染进程局部瞬时态完成，不触发主进程 IPC 与落盘；
  - **松手提交（Commit）**：手势结束时翻译为一次原子 `edit` 动词提交给 Core Actor；若拖拽期间 Agent 推进了 `revision`，收到 `conflict` 后立即回滚临时态并按最新修订重算/提示。

### 2.4 三个底层硬约束
1. **精确时间与专业时码**：支持 23.976 / 24 / 25 / 29.97 / 30 / 50 / 59.94 / 60、DF/NDF、非零序列起始时码、源时码、混合帧率、`time_map`（变速/定格/倒放）与音频采样级精度。若播放引擎暂不支持某类非线性 `time_map`，须在投影层显式线性近似并标注提示，绝不篡改工程原始数据。
2. **Reference-in-place 非复制式素材管理**：默认原地引用原始媒体路径，**不移动、不修改、不默认复制原素材**；支持外置硬盘/NAS、离线状态与指纹重链接；代理、波形、缩略图统一存独立缓存目录。WeftCut 原有的复制入工程行为仅降级为可选的「打包工程（Pack Project）」功能。
3. **字幕源时间投影与渲染一致性**：保留 `Source Media → Source Transcript → Token → Cue → Timeline Projection` 链路，严禁让 WeftCut 的 Text Layer 成为字幕语义真源。Text Layer 仅负责显示渲染，且需保证**预览字幕样式/动效与导出 ProRes 4444 透明叠层视觉一致**；严格区分「改字幕文字」与「剪音视频片段」。

### 2.5 统一 MCP 工具表面（取消「Agent 三模式状态机」）
- **不建立**需要用户手动切换的「Execute / Consult / Proposal」三模式状态机或三套工具视图。
- 保留**一套统一的 MCP 工具表面**（只读查询、直接编辑 `edit`、可选草稿会话 `session_*`、工程级决策 `ask/answer`、感知与产品工具），由 Agent 根据用户自然语言意图自主决定调用（问建议只读、让剪辑直接剪、要两版开会话）。
- 安全与质量保障路径：
  - 共享剪辑规则（`skills/zsir-cut/rules.md`）+ Agent 评测集（`tools/acceptance/agent-evals/`）持续校准模型判断；
  - **按轮撤回（Turn Undo）**、不可变修订历史、**锁定轨道与已批准字幕保护（`E_LOCKED`）** 作为运行时安全网；
  - 融合 WeftCut 的 Timeline Diff / Changes / Checkpoint 视图到 Zsircut 统一的修订历史与 AI 动态模型中，不维护两套历史或两套审批系统。

### 2.6 全系统开放接口（Provider）架构与「零 Python 运行时」
为最大化 Windows/macOS 双平台开发效率、安装包精简度与长期可扩展性，所有外部能力全部抽象为开放接口（Provider / Adapter），**核心与业务层绝不直接耦合具体供应商**，同时**彻底移除客户端本地 Python 运行时依赖**（待发 ADR 取代 ADR-0005、修订 ADR-0025/0026）：

| 抽象接口 | 一期默认实现 | 关键约束与扩展策略 |
|---|---|---|
| `SpeechProvider`（语音转写 + 说话人分离） | **豆包语音大模型 API**（外部 API） | 全部走外部 API，零本地大模型与 Python 环境。先用 FFmpeg 抽 16kHz 单声道低码率纯音频，**绝不上传原视频**，保留上传前用户许可。R0 实测极速版说话人分离能力；若极速版不支持则实测标准版或备选 API，统一映射到 `Transcript`（含 `speaker` 与逐字时间）。 |
| `VoiceProvider`（AI 配音与音色克隆） | **Fish Audio** | 一期**只接入 Fish Audio**；通过 `VoiceProvider` 接口解耦音色管理、按句生成、局部重生成、情绪/语速控制与任务状态，方便未来无缝扩展豆包 TTS / MiniMax / ElevenLabs 等。配音落轨后与字幕 Cue 双向绑定。 |
| `ShotDetectionProvider`（镜头切点检测） | **TransNetV2（MIT，ONNX 版）** + FFmpeg `scdet` 轻量兜底 | 使用 TransNetV2 导出的 ONNX 模型（~25MB），通过 `onnxruntime-node`（MIT）或 Rust `ort` 在原生层直跑（macOS CoreML / Windows DirectML 加速），兼顾 SOTA 效果与**零 Python 运行时**。 |
| `AgentProvider`（Agent 宿主运行时） | **BYO 本地 Claude Code / Codex CLI**（默认）+ 可选 SDK | 保持用户自有 CLI 订阅零额外成本，同时抽象 `AgentProvider` 支持接入 Codex TypeScript SDK / Claude Agent SDK（用于内置运行时与批量评测）。 |
| `InterchangeAdapter`（NLE 双向互导） | **FCPXML / OTIO / xmeml** | 一期聚焦 **「Zsircut 导出 → NLE 精修 → 导回 Zsircut + 导入外部粗剪进 Zsircut」**，不做通用三家 NLE 互转器。建立四态能力矩阵（`Preserved / Approximated / Baked / Unsupported`）、导入/导出双向 Loss Report、无自定义 ID 时的模糊重匹配与冲突处理。 |

### 2.7 内容思维导图（Content Graph）
- 数据模型优先：`Project → Theme → Topic → Argument → Evidence / Source Quote / Media Reference`，节点强制绑定稳定的 **`media_id` + `occurrence_id` + `source_range`**，而非时间线秒数。
- 独立层级：在导图里调整节点/章节顺序**不隐式篡改时间线**，必须通过显式「应用到时间线」操作提交为一次可撤回的事务。
- 现有 `chapters`（章节标记）统一收敛为 **Content Graph 的顶层节点投影**，不并存两套内容结构数据。
- 前端渲染采用 **React Flow（MIT）+ dagre / d3-hierarchy（MIT/ISC）**；禁止引入 `elkjs`（EPL-2.0，不符合许可证规则）。

### 2.8 保持现有前端线 + 外科手术式整合 WeftCut 剪辑模块与团队分工（方案 A）
- **保持现有 `packages/desktop` 前端主线**：保留现有 Zsircut 的整体布局、Design System v3（`design/tokens.json`）及已磨合好的外围工作区（Agent 对话、AI 动态、字幕、配音、导出/交接弹窗等），**不做全套前端推倒重画**。
- **聚焦外科手术式替换**：仅将现有最弱的传统剪辑基础设施——手写 `TimelinePreview.tsx`（3473 行）、MSE 代理预览播放、素材库/缩略图/波形缓存——替换为从 WeftCut 吸收的成熟模块（多轨时间线 A/B Roll & All Tracks、PixiJS + WebCodecs 实时播放、Reference-in-place 素材管理），并套用现有 Design System v3 配色变量保持视觉统一。
- **增量面板按需出交互稿**：仅对新增功能区（内容思维导图、镜头切点面板、AI Diff/Changes、NLE 导回冲突处理）在开发前产出轻量 HTML Artifact 或交互规格，严格沿用现有 v3 设计变量；大范围视觉重设计留待后续单独规划。
- **团队分工（延续 ADR-0009 / ADR-0012）**：

| 角色 | 职责范围 | 交付物 |
|---|---|---|
| **Bill** | 产品决策、增量交互稿确认、真机剪辑手感与 NLE 实机验收 | 关键决策签字、增量界面确认、真实测试素材与实机反馈 |
| **统筹与设计侧（Claude / Antigravity）** | 架构设计、Spec 与 ADR、`docs/rebuild/` 维护、增量面板交互稿与嵌入规格、单卡拆分、PR 审查、独立验收与回归 Fixture | Spec/ADR、增量交互规格、单 PR 任务卡、验收记录 |
| **实现侧（Codex）** | **全部生产代码实现**：Electron 壳迁移、Core Actor、WeftCut 时间线/预览/素材模块整合、Providers、Exporters、前端增量面板接入、单元测试、Golden 与 E2E | 一卡一 PR（合入 `v2-rebuild`），附完整测试与 PR 五要素 |

---

## 3. 当前仓库（`main @ 5e86f9b`）已有资产盘点（严禁重复建设）

重构前必须认清当前仓库已经落地的成熟能力，**直接继承并做增量升级，不要推倒重写**：

| 模块 | 当前状态（`main @ 5e86f9b`） | 重塑处置 |
|---|---|---|
| `packages/core`（~12.5k 行） | 有理数时间、三层身份、字幕投影、**33 个动词**、4 个宏操作（`tighten_pauses` / `remove_fillers` / `keep_tokens` / `close_gaps`）、`tool-docs.ts` 工具说明与摘要、工程级 `ask/answer`、`turn` 标记与按轮撤回、会话草稿、名词库 | **核心保留**；补齐 Content Graph、说话人字段、`ShotDetection` 索引及 Provider 接口适配 |
| `packages/exporters`（~3.2k 行） | FCPXML / OTIO / xmeml 导出器、Loss Report、ProRes 4444 透明字幕叠层（`@napi-rs/canvas`）、Golden 测试 | **保留并扩展**；新增三格式反向导入器、模糊重匹配与双向 Loss Report |
| `packages/cli` & `packages/mcp` | 无头 CLI 与 Stdio MCP，已接入 `TOOL_DOCS` 与对等测试 | **保留**；维持零 Electron 依赖的无头运行与 CLI/MCP 对等红线 |
| `tools/acceptance/` | 含 `agent-evals/run.mjs`（10 条用例，支持 Claude Code / Codex）、`otio_readback.py`、`xmeml_readback.py`、`fcpxml_dtd.sh`、`edit_fuzz.py` 等 | **保留并扩充**；扩展 Agent 评测集到 20+ 条，吸收 WeftCut 媒体 Conformance / Playwright E2E |
| `packages/app-host` | WebSocket 宿主 + 桌面 MCP，包含大量已踩坑的工程防坑资产（系统代理透传、Finder 启动 PATH、权限审批门禁、Agent 安装管理、电池策略、Windows 路径容错） | **逻辑拆解迁入 Electron 主进程服务层**；保留全部非 UI 回归测试，禁止老坑回归 |
| `packages/desktop` | 现有 React 前端、Design System v3（`design/tokens.json`）、Agent 对话/AI 动态/字幕/配音/导出等工作区，以及手写时间线（`TimelinePreview.tsx` 3473 行）与 MSE 代理播放 | **前端主线保留并迁入 Electron 渲染进程**；仅内部外科手术式替换 `TimelinePreview.tsx`、MSE 预览与素材库为 WeftCut 模块，再增量接入导图/镜头/Diff 面板 |
| `apps/desktop-tauri` | Tauri 2 桌面窗口壳 | **待替代淘汰**；由 Electron 壳替代，仅在 Electron 壳覆盖并通过回归测试后移除 |
| `workers/asr` | Python 3.13 + MLX 本地 Qwen3-ASR worker | **淘汰**；替换为 TypeScript `SpeechProvider`（外部 API），彻底移除 Python 打包链 |

---

## 4. 模块迁移矩阵（初版）

> R0.1 锁定 WeftCut commit SHA 后，由 Codex 补全精确文件路径、代码规模、许可证与改造工作量。

| 职责模块 | Zsircut 现有实现 | WeftCut 实现 | 决策 | 迁移方式 |
|---|---|---|---|---|
| 桌面壳与跨平台打包 | Tauri 2（`apps/desktop-tauri`） | Electron + `electron-vite` | **采用 WeftCut** | 吸收 Electron 壳并承载现有 `packages/desktop` 渲染进程；同步打通 macOS + Windows 构建打包 |
| 主进程宿主与 IPC | `packages/app-host`（WS + MCP） | Electron Main + Project Actor + IPC | **融合** | 以 Electron Main Single-Writer Actor 托管 `packages/core`，迁入 `app-host` 已有服务与防坑逻辑 |
| 工程模型与写路径 | `packages/core`（有理数、稳定 ID、33 动词） | `.wcpr` 模型与 µs mutator | **保留 Zsircut** | 移除 WeftCut 模型与持久化，建立 Core → 引擎单向纯函数投影 |
| 历史、撤销与检查点 | Revisions / Turn Undo / 工程级决定 | Snapshot History / Checkpoints / Diff / Tacks | **融合** | 统一走 Zsircut 修订日志模型，吸收 WeftCut 的 Diff/Checkpoint 展示能力 |
| 多轨时间线交互 | `TimelinePreview.tsx`（3.5k 行） | A/B Roll + All Tracks + 吸附/裁剪/波形/缩略图 | **采用 WeftCut** | 嵌入现有 `packages/desktop` 替换 `TimelinePreview.tsx`；消费 Core 投影快照，高频拖拽走 Ephemeral 临时态，松手提交 `edit`；套用现有 v3 配色 |
| 实时预览与音频混音 | MSE 分段代理缓存 | PixiJS（WebGPU/WebGL）+ WebCodecs + 音频主时钟 | **采用 WeftCut** | 嵌入现有 `packages/desktop` 替换 MSE 预览；消费单向投影；验证字幕叠层一致性与 `time_map` 降级表现 |
| 素材管理与缓存 | 基础素材列表 + FFmpeg 子进程 | 完整素材池 + Rust `napi-rs` + LGPL FFmpeg 动态库 | **采用 WeftCut（改造）** | 吸收 WeftCut 素材管理、缩略图、波形与原生解码，改造为 Reference-in-place 与独立缓存目录后整合进现有 `packages/desktop` |
| 语音识别与说话人 | `workers/asr`（Python MLX）+ 火山极速版桩 | whisper.cpp / FunASR | **新建 Provider** | 纯 TypeScript `SpeechProvider`，一期接豆包语音 API，移除本地模型与 Python |
| 字幕语义与渲染 | 源时间投影 + 语义断句 + 名词库 + `@napi-rs/canvas` 叠层 | Text Layer 渲染 | **融合** | Zsircut 管语义与源时间投影，WeftCut Text Layer 负责实时预览渲染并对齐导出视觉 |
| AI 配音 | Fish Audio（`core/src/fish-audio.ts`） | 内置语音工具 | **保留 Zsircut** | 抽象 `VoiceProvider` 接口，一期只接 Fish Audio，落轨绑定字幕 Cue |
| 镜头切点感知 | `view_timeline` 缩略图条 | 镜头检测能力 | **新建 Provider** | `ShotDetectionProvider`：TransNetV2 ONNX（零 Python）+ FFmpeg `scdet` 兜底 |
| 内容思维导图 | 章节标记（`ChapterPanel.tsx`） | 无 | **新建** | Content Graph 数据模型 + React Flow（dagre 布局），`chapters` 收敛为顶层投影 |
| Agent 工具与宿主 | 33 动词 + `TOOL_DOCS` + BYO CLI + `agent-evals` | MCP Server + Agent Activity / Diff | **融合** | 保留 Zsircut 统一 MCP 工具表面与规则，抽象 `AgentProvider`，融入 Diff/Activity 交互 |
| NLE 双向互导 | FCPXML / OTIO / xmeml 导出器 + Loss Report | 无 | **保留并扩展** | 新增三格式导入器、模糊重匹配、冲突处理与四态能力矩阵 |
| CLI | `packages/cli`（`zcut`） | Go CLI | **保留 Zsircut** | 丢弃 WeftCut Go CLI |
| 前端界面与外围工作区 | `packages/desktop` + Design System v3 | WeftCut 默认界面 | **保留 Zsircut** | 保持现有 `packages/desktop` 布局、v3 视觉变量与外围工作区；只替换内部时间线/预览/素材模块，增量面板沿用 v3 视觉接入 |

---

## 5. 目标逻辑架构

```text
┌───────────────────────────────────────────────────────────────────────────┐
│  Desktop Renderer (Electron 承载现有 packages/desktop + Design System v3)  │
│  保留现有工作区壳 · Agent 对话 · 字幕 · 配音 · 导出弹窗                    │
│  内部整合 WeftCut 模块：Media Pool · Preview (PixiJS/WebCodecs) · Timeline │
│  增量面板：Content Mindmap (React Flow) · Shot Detection · AI Diff         │
│  [Ephemeral 60fps UI State] ──松手提交──► IPC Verbs                       │
└───────────────────────────────▲─────────────────────────┬─────────────────┘
                                │ 只读投影快照 + 事件推送  │ 统一 Verbs / Edit
┌───────────────────────────────┴─────────────────────────▼─────────────────┐
│  Electron Main Process (宿主层)                                            │
│  ┌──────────────────────────────────────────────────────────────────────┐ │
│  │ Single-Writer Project Actor ──► packages/core (无头唯一真源)          │ │
│  │   · Rational Time / TimeMap / Media Identity / Revision / Turn Undo  │ │
│  │   · Projection Boundary (唯一 Rational → µs 单向纯函数)               │ │
│  └──────────────────────────────────────────────────────────────────────┘ │
│  Product Services (全接口化 Provider):                                     │
│   · AgentRuntime (AgentProvider + 统一 MCP Server)                        │
│   · SpeechService (SpeechProvider: 豆包语音 API)                           │
│   · VoiceService (VoiceProvider: Fish Audio)                              │
│   · PerceptionService (ShotDetectionProvider: TransNetV2 ONNX / scdet)    │
│   · ContentGraphService · HandoffService (packages/exporters + importers) │
│  Native Media & Infra:                                                    │
│   · Rust napi-rs (LGPL FFmpeg 动态库解码 / 波形 / 缩略图 / 缓存)           │
│   · FFmpeg CLI 子进程 (GPL 隔离) · Jobs · safeStorage · Proxy · 权限门禁   │
└───────────────────────────────────────────────────────────────────────────┘
  ▲ 无头复用（零 Electron 依赖）：packages/cli (zcut) · packages/mcp · vitest
```

---

## 6. 分支策略、工程纪律与待补 ADR

### 6.1 分支与合并流程
- `main`（当前 `5e86f9b`）保持冻结不动，仅接受 0.2 紧急修复；
- 全部 v2.0 重构在 **`v2-rebuild`** 集成分支推进；
- 每个任务卡开独立短分支（如 `codex/r0.1-audit-matrix`、`docs/r0.4-adrs`），**一卡一 PR 提向 `v2-rebuild`**，经 CI 与独立验收后合入 `v2-rebuild`；
- 等 R6 整体验收通过后，将 `v2-rebuild` 正式合回 `main` 发布 v2.0。

### 6.2 零退步红线与防坑迁移
- `packages/core`、`packages/exporters`、`packages/mcp`、`packages/cli` 现有全部单元测试与 Golden 测试必须持续全绿，不因重构删减有效测试；
- 迁移 `packages/app-host` 到 Electron 主进程时，必须带走并保留以下已踩坑模块的回归测试：系统代理透传、Finder 启动 `PATH` 补全、危险/花钱操作权限门禁、Agent CLI 检测与启动、Windows 路径与容错。
- 只有确认新模块完全覆盖旧模块职责并通过迁移与回归测试后，才删除旧的 Tauri / `TimelinePreview.tsx` / MSE / `workers/asr` 代码。

### 6.3 R0 阶段必须补齐的 ADR 清单（由统筹侧起草，Bill 签字）
1. **ADR-0028**：桌面架构迁移至 Electron + WeftCut 源码吸收政策（取代 ADR-0016、修订 ADR-0003/0011）；
2. **ADR-0029**：统一工程内核与播放引擎的单向投影边界（Rational → µs、Ephemeral 60fps 临时态、`time_map` 降级策略）；
3. **ADR-0030**：Rust `napi-rs` 与 LGPL FFmpeg 动态库 / GPL FFmpeg 子进程双轨合规与跨平台打包（修订 ADR-0025）；
4. **ADR-0031**：全外部 API 语音体系与零 Python 运行时（`SpeechProvider` / `VoiceProvider` / `ShotDetectionProvider` ONNX，取代 ADR-0005、修订 ADR-0026）；
5. **ADR-0032**：Content Graph 内容图谱模型与 `chapters` 顶层投影关系。

---

## 7. 分阶段路线图（R0–R6）

> Durations 为工程估算，每个阶段以门禁（Gate）是否实测通过为准，不以日期强行过关。

| 阶段 | 预估周期 | 后端 / 引擎与前端整合主线（Codex） | 架构规格与增量界面轨（统筹与设计侧） | 阶段门禁（Gate） |
|---|---|---|---|---|
| **R0 审计、Spike 与架构定稿** | 1.5–2 周 | 锁定 WeftCut commit 填迁移矩阵 + 双平台构建审计；**读写闭环 Spike**；Reference-in-place 全链路审计；豆包 API 说话人实测；TransNetV2 ONNX 验证；FCPXML importer 先行 | 产出 ADR-0028~0032；明确 WeftCut 时间线/预览/素材模块嵌入现有 `packages/desktop` 的槽位与边界；产出增量面板（导图/镜头/Diff/导入冲突）交互规格；验收清单转为 `tools/acceptance/` fixture 规格 | 读写闭环 0 帧漂移；豆包/TransNetV2/双平台构建路线实测可行；Bill 批准 ADR 与嵌入边界 |
| **R1 统一内核、Electron 宿主与现有前端迁移** | 2.5–3.5 周 | Electron 壳（Mac+Win 可启动）+ Single-Writer Actor 托管 `packages/core`；将**现有 `packages/desktop` 原样迁入 Electron 渲染进程跑通**；单向投影模块；Reference-in-place 与独立缓存目录；`.zcut` 兼容与迁移；迁入 `app-host` 防坑服务 | 定义现有 `packages/desktop` 内的时间线/预览/素材替换接口契约；评审迁移 PR | 现有 Zsircut 前端在 Electron 壳内完整可跑；旧 `.zcut.json` 无损打开；无第二个工程文件；`core/cli/mcp` 零 Electron 依赖且单测全绿 |
| **R2 WeftCut 剪辑底座整合（时间线、预览与素材管理）** | 3.5–4.5 周 | 在现有 `packages/desktop` 内外科手术式接入 WeftCut 多轨时间线（A/B + All Tracks）、PixiJS/WebCodecs 预览、音频混音、素材管理与 `napi-rs`；实现 Ephemeral 拖拽 + 松手原子 `edit`；套用现有 `design/tokens.json` 配色；退役 `TimelinePreview.tsx` 与 MSE | 逐 PR 做嵌入体验、配色一致性与剪辑手感验收；补充回归 Fixture | 媒体与剪辑验收项通过（4K 10-bit、1h 采访、1000 片段、0 帧剪点、B-roll 留 A-roll 原声）；现有外围面板零退步；Mac/Win 均可运行 |
| **R3 AgentRuntime 升级** | 2–3 周（R1 后可并行） | 抽象 `AgentProvider`（BYO CLI + Codex SDK / Claude Agent SDK）；统一 MCP 工具表面补齐新动词；融合 WeftCut Timeline Diff / Changes / Checkpoint 到现有 AI 动态/历史面板；接入 `ShotDetectionProvider`（TransNetV2 ONNX）供 Agent 感知镜头 | 扩充 `tools/acceptance/agent-evals/` 至 20+ 条（含镜头感知、并发冲突、锁定保护、整轮撤回）；记录评测基线 | Eval 基线达标；并发编辑不丢改动；Turn Undo 与 `E_LOCKED` 全过 |
| **R4 内容、字幕与配音** | 2–3 周（R1 后可并行） | `SpeechProvider`（豆包 API 转写 + 说话人）；字幕接入新渲染层并校验与 ProRes 4444 叠层视觉一致；`VoiceProvider`（Fish Audio 重构与字幕 Cue 绑定）；Content Graph 模型、Agent 工具与 React Flow 导图面板接入现有 `packages/desktop` | 字幕与导图交互验收；Bill 实测真实采访项目的粗剪、字幕、配音质量 | 字幕随剪辑重投影且改字不删音视频；配音落轨对齐；导图与素材/时间线双向定位；Bill 签字质量达标 |
| **R5 Lossless NLE 双向互导** | 2–3 周（R0 起即可并行） | 完善 FCPXML / OTIO / xmeml 导出器；完成三格式反向导入器、无自定义 ID 模糊重匹配、冲突处理、四态能力矩阵与双向 Loss Report；在现有导出/交接弹窗接入导回与冲突处理 UI；建立 CI 往返矩阵 | 完善 OTIO/xmeml 读回检查脚本；整理 Bill 三家 NLE 实机导入/导回检查单 | 三格式往返 0 帧剪点偏差；外部修改导回不丢 `approved` 字幕；每项损失有报告无静默丢失 |
| **R6 全链路集成、双平台打包与验收** | 1.5–2 周 | 全工作流联调与性能优化；清理退役模块（`apps/desktop-tauri`、`workers/asr`、`TimelinePreview.tsx`、MSE 代理）；完成 macOS arm64 + Windows x64 安装包构建与冒烟测试；补全架构文档与许可证文件 | 执行完整验收清单；输出验收报告与已知问题清单；Bill 里程碑终验 | 全套验收达标，Mac/Win 双端安装包实机可用，准备将 `v2-rebuild` 合回 `main` |

---

## 8. R0 第一批可执行任务卡

> 说明：旧计划中的 R0.8（生成 `TOOL_DOCS`）已在 `main` 完成，本次移除；新增读写闭环、豆包 API 说话人实测、TransNetV2 ONNX 验证，以及 WeftCut 嵌入现有 `packages/desktop` 的槽位与增量面板规格卡。

| 卡号 | 负责方 | 任务内容 | 完成标准（Done When） |
|---|---|---|---|
| **R0.1** | Codex | 锁定 WeftCut commit SHA，审计双仓库并补全模块迁移矩阵；专项评估 Electron + React 19 + Node ABI（含 `@napi-rs/canvas`）+ Rust `napi-rs` 在 **macOS 与 Windows 双平台** 的构建与 LGPL/GPL 打包可行性 | 提交完整迁移矩阵（含文件路径、许可证、工作量）与双平台构建风险报告 |
| **R0.2** | Codex | **读写闭环 Spike**：用 `packages/core` Actor → 单向纯函数投影 → WeftCut 引擎播放 zsir-cut fixture（含 23.976 / 29.97 DF、非零起始时码、变速、字幕），并打通 `split` / `move` / `trim` 经 Core 往返更新；核对字幕预览渲染与导出叠层一致性 | 输出实测数据报告（剪点掉帧、微秒边界 0 帧误差、写往返延迟、字幕渲染差距）与 Go/No-Go 结论 |
| **R0.3** | Codex | 全链路追踪 WeftCut 对「素材在工程目录内」的假设（导入、代理、波形、缩略图、预览、导出、打包） | 输出逐调用点清单与 Reference-in-place 改造方案 |
| **R0.4** | Codex | **外部 API 与零 Python 感知 Spike**：① 用真实 Key 实测豆包语音 API 极速版/标准版的说话人分离 + 逐字时间与分段上限；② 验证 TransNetV2 ONNX 通过 `onnxruntime-node` / `ort` 在 macOS/Windows 的推理速度与准确率 | 输出两个 Provider 的接口契约草案与实测报告（明确豆包接口选型与 TransNetV2 ONNX 方案） |
| **R0.5** | 统筹与设计侧 | 起草并提交核心 ADR（ADR-0028 ~ ADR-0032）及 `tools/acceptance/` 验收 Fixture 规格 | ADR 与规格 PR 合并进 `v2-rebuild`（核心架构 ADR 经 Bill 确认） |
| **R0.6** | 统筹与设计侧 | **WeftCut 嵌入槽位规格与增量面板交互稿**：结合 R0.1 槽位盘点，明确 WeftCut 时间线/预览/素材模块嵌入现有 `packages/desktop` 的边界与 v3 配色适配规则；仅对新增面板（内容思维导图、镜头切点、AI Diff、NLE 导回冲突）补齐交互规格（参考已出赛马原型，不重画整套前端） | Bill 确认嵌入边界与增量面板交互，作为 R1/R2/R3/R4 整合合同 |
| **R0.7** | Codex | FCPXML 反向导入器 + 模糊重匹配 + 导入 Loss Report（纯 `core`/`exporters`，不依赖桌面壳，可立即并行） | 全部 Fixture 走 `导出 → 导入 → 再导出` 0 帧偏差且结构一致；含外部删改场景回归测试 |
| **R0.8** | Bill | 实机将现有 zsir-cut 导出的 OTIO 导入 Premiere Pro 与 DaVinci Resolve，记录留存与丢失项 | 通过 `record_handoff_check` 回填实测结果 |

---

## 9. 验收标准总览

任何在当前环境无法实测的条目必须明确标记为**未验证**，严禁降标或隐藏失败。

- **剪辑与媒体**：4K H.264 / HEVC / 10-bit；1 小时采访；混合帧率；1000 片段时间线；多轨播放与快速 Scrubbing；切割/移动/修剪/波纹删除；B-roll 覆盖保留 A-roll 原声；音画同步；60fps 交互流畅度与内存占用可控。
- **Agent**：连续执行剪辑命令；人与 Agent 并发编辑冲突处理（`base_revision`）；按轮撤回；问建议不乱写、要方案开草稿、让剪辑直接剪；`E_LOCKED` 锁定保护；任务取消与异常恢复；镜头切点感知可用。
- **产品功能**：字幕随剪辑重投影；改字幕不删音视频；预览字幕与 ProRes 4444 透明叠层视觉一致；豆包 API 转写+说话人分离可用；Fish Audio 配音生成落轨并与字幕对齐；内容导图与素材/时间线双向定位、显式应用到时间线。
- **工程与互导**：原素材零默认复制/移动/修改；离线素材指纹重链接；FCPXML / OTIO / xmeml 往返 0 帧剪点偏差；起始时码与 DF/NDF 准确；外部精修导回保真已批准字幕；旧版 0.1/0.2 `.zcut.json` 工程兼容；异常断电可恢复。
- **双平台与合规**：macOS Apple Silicon 与 Windows x64 安装包均可独立启动并跑通核心链路；零 Python 运行时依赖；`THIRD_PARTY_NOTICES.md` 与 LGPL/GPL 边界校验通过。
