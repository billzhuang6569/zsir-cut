# Zsircut v2.0 架构重塑进度追踪

> 对应开发基线：[docs/rebuild/plan.md](./plan.md)  
> 重构集成分支：`v2-rebuild`（基线分叉点：`main` @ `5e86f9b`）

---

## 1. 阶段总览

| 阶段 | 状态 | 门禁结论 | 关键 Commit / PR | 备注 / 阻塞项 |
|---|---|---|---|---|
| **R0 审计、Spike 与 UI 定稿** | 准备启动 | 待完成 | 基线文档 PR（当前） | 等基线文档 PR 合入 `v2-rebuild` 后并行派发 R0.1–R0.8 |
| **R1 统一内核与 Electron 宿主** | 未开始 | — | — | 依赖 R0 门禁与 Bill 批准 ADR + UI Artifact |
| **R2 剪辑底座与主界面按稿落地** | 未开始 | — | — | 依赖 R1 + 定稿 HTML Artifact |
| **R3 AgentRuntime 升级** | 未开始 | — | — | R1 完成后可与 R2 并行 |
| **R4 内容、字幕与配音** | 未开始 | — | — | R1 完成后可与 R2 并行 |
| **R5 Lossless NLE 双向互导** | 未开始 | — | — | R0.7 起可在 `core`/`exporters` 并行推进 |
| **R6 全链路集成、双平台打包与验收** | 未开始 | — | — | 依赖 R2–R5 |

---

## 2. R0 任务卡追踪

| 卡号 | 负责方 | 状态 | PR / Commit | 验证证据 | 阻塞 / 备注 |
|---|---|---|---|---|---|
| **R0.1** WeftCut 迁移矩阵与双平台构建审计 | Codex | 待启动 | — | — | — |
| **R0.2** Core → 投影 → WeftCut 读写闭环 Spike | Codex | 待启动 | — | — | — |
| **R0.3** Reference-in-place 全链路路径审计 | Codex | 待启动 | — | — | — |
| **R0.4** 豆包 API 说话人实测 + TransNetV2 ONNX 验证 | Codex | 待启动 | — | — | 需验证豆包 Key 权限与接口能力 |
| **R0.5** ADR-0028~0032 与验收 Fixture 规格 | 统筹与设计侧 | 待启动 | — | — | — |
| **R0.6** 高保真可交互 HTML Artifact 与 Design System | 统筹与设计侧 | 待启动 | — | — | 需结合 R0.1 槽位盘点，交 Bill 定稿 |
| **R0.7** FCPXML 反向导入器与模糊重匹配 | Codex | 待启动 | — | — | 纯内核/导出层，可立即启动 |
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

---

## 4. 阻塞项与未验证清单

- 暂无阻塞项（待 R0 卡片启动后持续登记）。
