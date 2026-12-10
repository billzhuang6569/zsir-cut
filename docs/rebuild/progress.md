# Zsircut v2.0 架构重塑进度追踪

> 对应开发基线：[docs/rebuild/plan.md](./plan.md)  
> 重构集成分支：`v2-rebuild`（基线分叉点：`main` @ `5e86f9b`）

---

## 1. 阶段总览

| 阶段 | 状态 | 门禁结论 | 关键 Commit / PR | 备注 / 阻塞项 |
|---|---|---|---|---|
| **R0 审计、Spike 与架构定稿** | 进行中 | 待完成 | PR #306（基线文档） | R0.1/R0.3 与 R0.7 已出分支，待 PR #306 合入 `v2-rebuild` 后提 PR |
| **R1 统一内核、Electron 宿主与现有前端迁移** | 未开始 | — | — | 依赖 R0 门禁与 Bill 批准 ADR；先将现有 `packages/desktop` 迁入 Electron 跑通 |
| **R2 WeftCut 剪辑底座整合（时间线、预览与素材管理）** | 未开始 | — | — | 依赖 R1；在现有 `packages/desktop` 内替换 `TimelinePreview.tsx`、MSE 预览与素材库 |
| **R3 AgentRuntime 升级** | 未开始 | — | — | R1 完成后可与 R2 并行 |
| **R4 内容、字幕与配音** | 未开始 | — | — | R1 完成后可与 R2 并行 |
| **R5 Lossless NLE 双向互导** | 未开始 | — | — | R0.7 起可在 `core`/`exporters` 并行推进 |
| **R6 全链路集成、双平台打包与验收** | 未开始 | — | — | 依赖 R2–R5 |

---

## 2. R0 任务卡追踪

| 卡号 | 负责方 | 状态 | PR / Commit | 验证证据 | 阻塞 / 备注 |
|---|---|---|---|---|---|
| **R0.1** WeftCut 迁移矩阵与双平台构建审计 | Codex | 已推分支待提 PR | `codex/r0.1-audit-matrix` (`1cf9b09`) | 16 项迁移矩阵 + Node 24 `@napi-rs/canvas` 验证 | 发现 `mediabunny` (MPL-2.0) 与 `ffmpeg-next` (WTFPL) 许可证边界需在 R0.5 ADR 拍板 |
| **R0.2** Core → 投影 → WeftCut 读写闭环 Spike | Codex | 待启动 | — | — | — |
| **R0.3** Reference-in-place 全链路路径审计 | Codex | 已推分支待提 PR | `codex/r0.1-audit-matrix` (`1cf9b09`) | 核对 76 文件 97 组路径与行号 | 需同步改造重开补排复制、缓存根、自动重链与 Pack |
| **R0.4** 豆包 API 说话人实测 + TransNetV2 ONNX 验证 | Codex | 待启动 | — | — | 需验证豆包 Key 权限与接口能力 |
| **R0.5** ADR-0028~0032 与验收 Fixture 规格 | 统筹与设计侧 | 待启动 | — | — | 含 R0.1 挖出的 MPL-2.0 / WTFPL 许可证处置 |
| **R0.6** WeftCut 嵌入槽位规格与增量面板交互稿 | 统筹与设计侧 | 待启动 | — | 已完成两版赛马 HTML 原型供增量面板参考 | 2026-12-10 调整：保持现有 `packages/desktop` 前端，不再重画整套前端 |
| **R0.7** FCPXML 反向导入器与模糊重匹配 | Codex | 已推分支待提 PR | `codex/r0.7-fcpxml-importer` (`3058c29`) | `exporters` 290/290、`core` 787/787、46 fixture 0 帧往返 | 待 PR #306 合入后提 PR 进 `v2-rebuild` |
| **R0.8** OTIO 实机导入 Premiere / Resolve | Bill | 待启动 | — | — | 结果回填 `record_handoff_check` |

---

## 3. 已锁定关键决策记录

| 日期 | 决策 | 决策人 | 说明 |
|---|---|---|---|
| 2026-12-09 | 采用 Electron（吸收 WeftCut 源码，零上游依赖）替代 Tauri，兼顾 macOS + Windows | Bill | 待补 ADR-0028 |
| 2026-12-09 | `packages/core` 为唯一写入真源，绝不依赖 Electron；通过单向纯函数投影驱动 WeftCut 引擎 | Bill | 待补 ADR-0029 |
| 2026-12-09 | 取消 Agent「三模式状态机」，保持统一 MCP 工具表面，靠规则/Eval/Turn Undo/`E_LOCKED` 保障 | Bill | 写进基线 2.5 |
| 2026-12-09 | 语音转写、说话人分离全走外部 API（一期首选豆包）；AI 配音一期只接 Fish Audio；全系统开放 Provider 接口 | Bill | 待补 ADR-0031 |
| 2026-12-09 | 镜头切点检测采用 TransNetV2 ONNX（零 Python）+ FFmpeg `scdet` 兜底，客户端彻底移除 Python 运行时 | Bill | 待补 ADR-0031 |
| 2026-12-09 | Content Graph 数据模型 + React Flow（dagre/d3-hierarchy），`chapters` 收敛为顶层投影 | Bill | 待补 ADR-0032 |
| 2026-12-09 | NLE 互导一期收口为「Zsircut 往返 + 导入外部粗剪」，不做通用三家互转器 | Bill | 写进基线 2.6 |
| 2026-12-09 | UI 高保真 HTML Artifact 在 R0 提前并行出稿并由 Bill 定稿；分工按方案 A（统筹侧出 Artifact/Spec/验收，Codex 写全量生产代码） | Bill | 写进基线 2.8 |
| 2026-12-09 | 新建 `v2-rebuild` 重构分支，全部任务以单卡单 PR 合入 `v2-rebuild`，不污染 `main` | Bill | 已建分支 `v2-rebuild` |
| 2026-12-10 | **保持现有 Zsircut 前端线（`packages/desktop` + Design System v3），桌面壳迁 Electron，仅内部外科手术式整合 WeftCut 素材管理、多轨时间线与 PixiJS/WebCodecs 播放引擎** | Bill | 修订基线 2.2、2.8、3、4、5、7、R0.6，取代全套 UI 重画方案 |

---

## 4. 阻塞项与未验证清单

- 暂无阻塞项（待 R0 卡片启动后持续登记）。
