// @vitest-environment jsdom

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { actions, mergeKeymap } from "../../app-host/src/keymap.js";
import type { ProjectChanged } from "../../app-host/src/revision-events.js";
import type { UiState } from "../../app-host/src/ui.js";
import { App } from "../src/App.js";
import { Icon } from "../src/components.js";
import type { ProjectView } from "../src/connection.js";
import { connectHost } from "../src/connection.js";
import { applyUi, initialState } from "../src/state.js";
import { caretOffset } from "../src/subtitles.js";
import { tokenCss } from "../src/tokens.js";
import { recordingCanvas } from "./canvas.js";
import { TimelinePreview } from "./timeline-preview.js";

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => recordingCanvas().context);
});
afterEach(() => vi.restoreAllMocks());

describe("desktop shell", () => {
  it("renders the start page and hides the timeline without a project", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(() => root.render(<App />));
      expect(container.querySelector('[aria-label="开始页"]')).not.toBeNull();
      expect(container.querySelector('[aria-label="时间线"]')).toBeNull();
      expect(container.textContent).toContain("新建工程");
      expect(container.textContent).toContain("打开工程");
    } finally {
      await act(() => root.unmount());
      container.remove();
    }
  });

  it("generates every design color and size without renaming", () => {
    const tokens = JSON.parse(readFileSync(new NodeURL("../../../design/tokens.json", import.meta.url), "utf8"));
    const css = tokenCss();
    for (const token of tokens.color.tokens) expect(css).toContain(`--${token.name}: ${token.value.dark};`);
    for (const group of [tokens.spacing, tokens.radius, tokens.shadow])
      for (const token of group.tokens) expect(css).toContain(`--${token.name}: ${token.value};`);
  });

  it("keeps selected subtitle clips on their track color with the shared selection outline", () => {
    const style = document.createElement("style");
    style.textContent = readFileSync(new NodeURL("../src/timeline.css", import.meta.url), "utf8");
    document.head.append(style);
    try {
      const rules = Array.from(style.sheet?.cssRules ?? []).filter(
        (rule): rule is CSSStyleRule => rule instanceof CSSStyleRule,
      );
      const subtitle = rules.find((rule) => rule.selectorText === ".zc-clip-subtitle");
      const selected = rules.find((rule) => rule.selectorText === ".zc-clip.is-selected");
      const lane = rules.find((rule) => rule.selectorText === ".zc-track-lane .zc-clip");
      expect(subtitle?.style.background).toBe("var(--track-subtitle)");
      expect(selected?.style.getPropertyValue("border-color")).toBe("var(--accent)");
      expect(selected?.style.getPropertyValue("box-shadow")).toContain("inset 0 0 0 1px var(--text)");
      for (const kind of ["video", "audio", "subtitle"]) {
        const rule = rules.find((candidate) => candidate.selectorText === `.zc-clip-${kind}`);
        expect(rule?.style.border).toBe(`1px solid var(--track-${kind}-line)`);
      }
      expect(lane?.style.getPropertyValue("border")).toBe("");
      expect(lane?.style.getPropertyValue("background")).toBe("");
      expect(lane?.style.getPropertyValue("box-shadow")).toBe("");
      expect(rules.some((rule) => rule.selectorText === ".zc-clip-subtitle.is-selected")).toBe(false);
    } finally {
      style.remove();
    }
  });

  it("renders v3 icons on a 24 grid without text or HTML injection", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(() => root.render(<Icon name="media" size={20} />));
      const svg = container.querySelector("svg");
      expect(svg?.getAttribute("viewBox")).toBe("0 0 24 24");
      expect(svg?.getAttribute("stroke-width")).toBe("1.5");
      expect(svg?.getAttribute("aria-hidden")).toBe("true");
      expect(svg?.querySelector("rect")).not.toBeNull();
      expect(svg?.querySelector("path")).not.toBeNull();
      expect(svg?.textContent).toBe("");
    } finally {
      await act(() => root.unmount());
    }
  });

  it("records all six UI verbs without changing the project", () => {
    let state: UiState = { ...initialState(), project: "/example.zcut.json" };
    state = applyUi(state, "ui_show_panel", { panel: "subtitles", sub: "style" });
    state = applyUi(state, "ui_seek", { at: "1001/100s" });
    state = applyUi(state, "ui_select", { ids: ["clp_1"] });
    state = applyUi(state, "ui_play", { range: { start: "0s", duration: "2s" }, loop: true });
    expect(applyUi(state, "ui_state", {})).toMatchObject({
      project: "/example.zcut.json",
      panel: "subtitles",
      sub: "style",
      playhead: { at: "1001/100s" },
      selected: ["clp_1"],
      playing: true,
      loop: true,
    });
    state = applyUi(state, "ui_pause", {});
    state = applyUi(state, "ui_select", { ids: [] });
    state = applyUi(state, "ui_seek", { id: "cue_1" });
    state = applyUi(state, "ui_show_panel", { panel: "media" });
    expect(state).toMatchObject({ playing: false, selected: [], playhead: { id: "cue_1" }, panel: "media", sub: null });
  });
});

it("opens the project through inspect and receives UI commands", async () => {
  const run = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import {readFileSync} from 'node:fs';
    import {dispatch, parseProject, projectSubtitles, printRational} from './packages/core/src/index.ts';
    const path = './examples/interview.zcut.json';
    const parsed = parseProject(readFileSync(path, 'utf8'));
    const envelope = await dispatch('inspect', {project:path,view:'timeline'});
    const cues = projectSubtitles(parsed.project, parsed.project.timelines[0].id).cues.map(cue => ({...cue,start:printRational(cue.start,true),end:printRational(cue.end,true),words:cue.words?.map(word=>({...word,start:printRational(word.start,true),end:printRational(word.end,true)}))}));
    console.log(JSON.stringify({timeline:envelope.result,cues}));
  `,
    ],
    { encoding: "utf8" },
  );
  expect(run.status, run.stderr).toBe(0);
  const data = JSON.parse(run.stdout);
  const cues = data.cues;
  let scheduled: FrameRequestCallback | undefined;
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn((callback: FrameRequestCallback) => {
      scheduled = callback;
      return 1;
    }),
  );
  vi.stubGlobal(
    "cancelAnimationFrame",
    vi.fn(() => {
      scheduled = undefined;
    }),
  );
  vi.spyOn(performance, "now").mockReturnValue(0);
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(2);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [0.1, 0.5] }));
  const fixture = JSON.parse(
    readFileSync(new NodeURL("../../../examples/interview.zcut.json", import.meta.url), "utf8"),
  );
  for (const cue of cues) {
    cue.transcript_id = fixture.transcripts.find((item: { cues: { id: string }[] }) =>
      item.cues.some((row) => row.id === cue.cue_id),
    )?.id;
  }
  const inspectedTranscripts: string[] = [];
  const writes: Record<string, unknown>[] = [];
  const replies: { id: string; result: unknown }[] = [];
  let socket: FakeSocket | undefined;
  const prefsUi = {
    snap: true,
    magnetic: true,
    track_height: "m",
    layout: { left_width: 420, right_width: 400, timeline_height: 0.43 },
  };
  class FakeSocket {
    onopen: (() => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    constructor(readonly url: string) {
      socket = this;
      queueMicrotask(() => this.onopen?.());
    }
    receive(message: unknown) {
      this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(message) }));
    }
    send(raw: string) {
      const message = JSON.parse(raw);
      if (message.type === "ui_ready") {
        this.receive({ type: "bootstrap", project: "/interview.zcut.json", fcpIcon: null });
      } else if (message.type === "ui_result") replies.push(message);
      else if (message.verb === "prefs_get" || message.verb === "prefs_set") {
        Object.assign(prefsUi.layout, message.request?.patch?.ui?.layout);
        queueMicrotask(() =>
          this.receive({
            id: message.id,
            envelope: {
              ok: true,
              error: null,
              result: { prefs: { ui: prefsUi }, ...mergeKeymap("fcp", {}) },
            },
          }),
        );
      } else if (message.verb === "inspect") {
        expect(message.request.project).toBe("/interview.zcut.json");
        if (message.request.view === "entity") inspectedTranscripts.push(message.request.id);
        queueMicrotask(() =>
          this.receive({
            id: message.id,
            envelope: {
              ok: true,
              error: null,
              result:
                message.request.view === "history"
                  ? { entries: [] }
                  : message.request.view === "brief"
                    ? { project: { name: fixture.name, revision: fixture.revision }, transcripts: fixture.transcripts }
                    : message.request.view === "entity"
                      ? {
                          parent_id: fixture.id,
                          entity: fixture.transcripts.find((item: { id: string }) => item.id === message.request.id),
                        }
                      : data.timeline,
            },
          }),
        );
      } else if (message.type === "preview_data") {
        queueMicrotask(() =>
          this.receive({
            id: message.id,
            envelope: { ok: true, result: { media: fixture.media, cues, styles: fixture.subtitle_styles } },
          }),
        );
      } else if (message.verb === "chat_agents") {
        queueMicrotask(() =>
          this.receive({
            id: message.id,
            envelope: { ok: true, result: [{ agent: "claude", available: true, version: "1" }] },
          }),
        );
      } else if (message.verb === "voice_list") {
        queueMicrotask(() => this.receive({ id: message.id, envelope: { ok: true, result: { voices: [] } } }));
      } else {
        writes.push(message);
        queueMicrotask(() => this.receive({ id: message.id, envelope: { ok: true, result: {} } }));
      }
    }
    close() {}
  }
  vi.stubGlobal("WebSocket", FakeSocket);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App config={{ port: 1234, token: "test token" }} />));
    expect(socket?.url).toBe("ws://127.0.0.1:1234/?token=test%20token");
    const shell = container.querySelector<HTMLElement>(".zc-shell");
    expect(shell?.style.getPropertyValue("--layout-left-request")).toBe("420px");
    expect(shell?.style.getPropertyValue("--layout-right-request")).toBe("400px");
    expect(shell?.style.getPropertyValue("--layout-timeline")).toBe("0.43");
    expect(container.querySelector('[aria-label="菜单栏"]')?.textContent).toContain(fixture.name);
    expect(container.querySelector('[aria-label="菜单栏"]')?.textContent).toContain(`r${fixture.revision.seq}`);
    expect(
      [...container.querySelectorAll(".zc-track .zc-track-name")].map((node) => node.getAttribute("aria-label")),
    ).toEqual(
      [
        ...fixture.timelines[0].tracks.filter((track: { kind: string }) => track.kind === "video").reverse(),
        ...fixture.timelines[0].tracks.filter((track: { kind: string }) => track.kind !== "video"),
      ].map((track: { name: string }) => track.name),
    );
    const rail = container.querySelector('[aria-label="图标栏"]');
    expect([...(rail?.querySelectorAll('[role="tab"]') ?? [])].map((node) => node.textContent)).toEqual([
      "AI",
      "素材",
      "章节",
      "字幕",
      "语音",
    ]);
    expect(rail?.textContent).not.toContain("历史");
    expect(rail?.querySelector('[aria-label="设置"]')).not.toBeNull();
    const historyButton = container.querySelector<HTMLButtonElement>('[aria-label="历史 ⌥⌘H"]');
    expect(historyButton?.parentElement?.nextElementSibling?.textContent).toBe("导出");
    expect(
      [...container.querySelectorAll(".zc-menubar .zc-ibtn")].map((node) => node.getAttribute("aria-label")),
    ).toEqual(["撤销", "重做", "命令面板 ⇧⌘P", "历史 ⌥⌘H"]);
    expect(container.querySelector('[aria-label="工具栏"] [aria-label^="历史"]')).toBeNull();
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.open = true;
        },
      },
      close: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.open = false;
        },
      },
    });
    const paletteButton = container.querySelector<HTMLButtonElement>('[aria-label="命令面板 ⇧⌘P"]');
    const search = () => container.querySelector<HTMLInputElement>('[aria-label="搜索动作"]');
    const rows = () => [...container.querySelectorAll<HTMLButtonElement>('.zc-command-palette [role="option"]')];
    const press = async (key: string, options: KeyboardEventInit = {}) =>
      act(() => {
        (search() ?? paletteButton)?.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            bubbles: true,
            cancelable: true,
            ...options,
          }),
        );
      });
    const searchFor = async (value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search(), value);
        search()?.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await press("P", { shiftKey: true, metaKey: true });
    expect(document.activeElement).toBe(search());
    expect(rows()).toHaveLength(actions.length + 5);
    expect(rows().find((row) => row.textContent?.startsWith("删除留空隙"))).toMatchObject({
      ariaDisabled: "true",
      textContent: expect.stringContaining("请选择片段或标记入出点"),
    });
    await searchFor("删除留空隙");
    await press("Enter");
    expect(search()).not.toBeNull();
    expect(writes.some((message) => message.verb === "edit")).toBe(false);
    await searchFor("step");
    expect(rows().map((row) => row.textContent)).toEqual(["前一帧←", "后一帧→"]);
    await press("ArrowDown");
    expect(rows()[1]?.getAttribute("aria-selected")).toBe("true");
    await press("ArrowUp");
    expect(rows()[0]?.getAttribute("aria-selected")).toBe("true");
    await press("Escape", { isComposing: true });
    expect(search()).not.toBeNull();
    await press("Escape");
    expect(search()).toBeNull();
    await act(() => paletteButton?.click());
    await searchFor("章节");
    await press("Enter");
    expect(search()).toBeNull();
    expect(rail?.querySelector('[aria-selected="true"]')?.textContent).toBe("章节");
    await act(() => paletteButton?.click());
    expect(rows()[0]?.textContent).toBe("切换到章节");
    await searchFor("panel_ai");
    await act(() => rows()[0]?.click());
    expect(rail?.querySelector('[aria-selected="true"]')?.textContent).toBe("AI");
    for (const [command, tool] of [
      ["tool_slip", "slip"],
      ["tool_slide", "slide"],
    ] as const) {
      await act(() => paletteButton?.click());
      await searchFor(command);
      expect(rows()).toHaveLength(1);
      expect(rows()[0]?.getAttribute("aria-disabled")).not.toBe("true");
      await press("Enter");
      expect(search()).toBeNull();
      expect(container.querySelector(".zc-timeline")?.getAttribute("data-tool")).toBe(tool);
    }
    const parametersBefore = container.querySelector('[aria-label="参数区"]')?.innerHTML;
    await act(async () => historyButton?.click());
    expect(document.body.querySelector('[role="dialog"][aria-label="历史"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="参数区"]')?.innerHTML).toBe(parametersBefore);
    await act(async () => historyButton?.click());
    await act(async () =>
      socket?.receive({ type: "ui_request", id: "history", verb: "ui_show_panel", request: { panel: "history" } }),
    );
    expect(document.body.querySelector('[role="dialog"][aria-label="历史"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="参数区"]')?.innerHTML).toBe(parametersBefore);
    expect(replies.at(-1)).toMatchObject({ id: "history", result: { history: { open: true } } });
    await act(() =>
      document.body
        .querySelector('[role="dialog"][aria-label="历史"] button')
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "˙", code: "KeyH", metaKey: true, altKey: true, bubbles: true }),
        ),
    );
    expect(document.body.querySelector('[role="dialog"][aria-label="历史"]')).toBeNull();
    await act(() =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "˙", code: "KeyH", metaKey: true, altKey: true })),
    );
    expect(document.body.querySelector('[role="dialog"][aria-label="历史"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="参数区"]')?.innerHTML).toBe(parametersBefore);
    await act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(document.body.querySelector('[role="dialog"][aria-label="历史"]')).toBeNull();
    const divider = container.querySelector<HTMLElement>('[aria-label="预览与时间线分界"]');
    const editor = container.querySelector<HTMLElement>(".zc-editor");
    if (!editor) throw new Error("Missing editor");
    vi.spyOn(editor, "getBoundingClientRect").mockReturnValue({ height: 800 } as DOMRect);
    await act(async () => divider?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })));
    expect(divider?.getAttribute("aria-valuenow")).toBe("0.45");
    expect(prefsUi.layout.timeline_height).toBe(0.45);
    expect(container.querySelectorAll(".zc-layout-divider")).toHaveLength(3);
    expect(container.querySelector(".zc-editor .zc-viewer")).not.toBeNull();
    expect(container.querySelector(".zc-editor .zc-timeline")).not.toBeNull();
    const timecodeAtStart = container.querySelector('[aria-label="播放时码"]')?.textContent;
    const upper = container.querySelector(".zc-upper-row");
    const timelineCard = container.querySelector(".zc-timeline-card");
    expect(upper?.parentElement).toBe(timelineCard?.parentElement);
    expect(upper?.contains(container.querySelector('[aria-label="预览"]'))).toBe(true);
    expect(upper?.contains(container.querySelector('[aria-label="参数区"]'))).toBe(true);
    expect(timelineCard?.contains(container.querySelector('[aria-label="工具栏"]'))).toBe(true);
    expect(timelineCard?.contains(container.querySelector(".zc-timeline"))).toBe(true);
    expect(timelineCard?.querySelector(".zc-viewer")).toBeNull();
    expect(container.querySelector(".zc-clip-subtitle")?.textContent).toBe(cues[0].text.replaceAll("\n", " "));
    expect(container.querySelector(".zc-logo")?.nextElementSibling?.textContent).toBe("庄Sir剪辑助手");
    const saved = container.querySelector(".zc-save-status");
    expect(saved?.querySelector(".zc-dot.is-approved")).not.toBeNull();
    expect(saved?.nextElementSibling?.className).toBe("zc-revision-controls");
    expect(historyButton?.parentElement?.nextElementSibling?.querySelector("svg")).not.toBeNull();
    expect([...container.querySelectorAll(".zc-player button")].map((node) => node.getAttribute("aria-label"))).toEqual(
      ["设入点 I", "上一个剪点", "上一帧", "播放", "下一帧", "下一个剪点", "安全框和三分线", "音量", "全屏"],
    );
    await act(() => container.querySelector<HTMLButtonElement>('[aria-label="下一个剪点"]')?.click());
    expect(container.querySelector('[aria-label="播放时码"]')?.textContent).not.toBe(timecodeAtStart);
    await act(() => container.querySelector<HTMLButtonElement>('[aria-label="上一个剪点"]')?.click());
    expect(container.querySelector('[aria-label="播放时码"]')?.textContent).toBe(timecodeAtStart);
    const style = document.createElement("style");
    style.textContent = ["shell.css", "ai.css"]
      .map((name) => readFileSync(new NodeURL(`../src/${name}`, import.meta.url), "utf8"))
      .join("\n");
    document.head.append(style);
    try {
      const functions = container.querySelector<HTMLElement>(".zc-functions");
      const panel = container.querySelector<HTMLElement>(".zc-function-panel");
      const body = container.querySelector<HTMLElement>(".zc-ai-body");
      const chat = container.querySelector<HTMLElement>(".zc-ai-chat");
      if (!functions || !panel || !body || !chat) throw new Error("Missing AI layout");
      expect(getComputedStyle(functions).overflow).toBe("hidden");
      for (const node of [functions, panel, body, chat]) {
        expect(getComputedStyle(node).display).toBe("flex");
        expect(getComputedStyle(node).flexDirection).toBe("column");
        expect(getComputedStyle(node).minHeight).toBe("0");
      }
      expect(container.querySelector('.zc-rail [role="tablist"]')).not.toBeNull();
      expect(panel.firstElementChild?.classList.contains("zc-panel-head")).toBe(true);
      expect(panel.firstElementChild?.querySelector("h2")?.textContent).toBe("AI");
      expect(panel.firstElementChild?.querySelector('[aria-label="Agent"]')).not.toBeNull();
      expect(panel.firstElementChild?.querySelector('[aria-label="新对话"]')).not.toBeNull();
      expect(chat.querySelector('.zc-chat-input [aria-label="Agent"]')).toBeNull();
      expect(getComputedStyle(panel.firstElementChild as HTMLElement).flexShrink).toBe("0");
    } finally {
      style.remove();
    }
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[role="tab"][id$="-voice"]')?.click();
    });
    expect(container.querySelector('[aria-label="参数区"] .zc-voice-results .zc-hint')?.textContent).toBe(
      "还没有配音，生成后可在这里试听并加到时间线。",
    );
    await act(async () =>
      socket?.receive({
        type: "ui_request",
        id: "subtitle-prompt",
        verb: "ui_show_panel",
        request: { panel: "subtitles" },
      }),
    );
    const beforePrompt = writes.length;
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="AI 重新分行"]')?.click());
    expect(container.querySelector('.zc-rail-item[title="AI"]')?.getAttribute("aria-selected")).toBe("true");
    const promptInput = container.querySelector<HTMLTextAreaElement>('[aria-label="发给 AI"]');
    expect(promptInput?.value).toBe("把全部字幕按意思重新分行。");
    expect(document.activeElement).toBe(promptInput);
    expect(promptInput?.selectionStart).toBe(promptInput?.value.length);
    expect(writes).toHaveLength(beforePrompt);
    await act(async () => {
      socket?.receive({
        type: "ui_request",
        id: "panel",
        verb: "ui_show_panel",
        request: { panel: "subtitles", sub: "style" },
      });
      socket?.receive({ type: "ui_request", id: "seek", verb: "ui_seek", request: { at: "2s" } });
      socket?.receive({ type: "ui_request", id: "state", verb: "ui_state", request: {} });
    });
    for (const name of ["菜单栏", "功能区", "预览", "参数区", "工具栏", "时间线"])
      expect(container.querySelector(`[aria-label="${name}"]`)).not.toBeNull();
    expect(container.querySelectorAll('[aria-label="参数区"] .zc-sub-preset-cell').length).toBeGreaterThanOrEqual(12);
    expect(container.querySelectorAll(".zc-clip-video")).toHaveLength(
      fixture.timelines[0].tracks
        .filter((t: { kind: string }) => t.kind === "video")
        .reduce((n: number, t: { clips: unknown[] }) => n + t.clips.length, 0),
    );
    expect(container.querySelectorAll(".zc-clip-audio")).toHaveLength(
      fixture.timelines[0].tracks
        .filter((t: { kind: string }) => t.kind === "audio")
        .reduce((n: number, t: { clips: unknown[] }) => n + t.clips.length, 0),
    );
    expect(container.querySelectorAll(".zc-clip-subtitle")).toHaveLength(cues.length);
    expect(container.querySelector(".zc-subtitle-canvas")).not.toBeNull();
    expect(container.querySelector('[aria-label="Final Cut Pro"]')).toBeNull();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="切割 B"]')?.click();
    });
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", metaKey: true })));
    expect(writes.at(-1)).toMatchObject({
      verb: "edit",
      request: {
        author: { kind: "human" },
        label: expect.any(String),
        ops: expect.arrayContaining([expect.objectContaining({ op: "split", at: "59059/30000s" })]),
      },
    });
    expect(replies.at(-1)).toMatchObject({
      id: "state",
      result: { project: "/interview.zcut.json", panel: "subtitles", sub: "style", playhead: { at: "2s" } },
    });
    for (const [label, verb, op] of [
      ["加标记 M", "edit", "add_marker"],
      ["撤销", "undo", null],
      ["重做", "redo", null],
    ] as const) {
      await act(async () => {
        container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.click();
      });
      expect(writes.at(-1)).toMatchObject({ verb, request: { label: expect.any(String), author: { kind: "human" } } });
      if (op) expect(writes.at(-1)).toMatchObject({ request: { ops: [expect.objectContaining({ op })] } });
    }
    await act(async () => {
      socket?.receive({
        type: "ui_request",
        id: "play",
        verb: "ui_play",
        request: { range: { start: "0s", duration: "1s" }, loop: true },
      });
    });
    expect(container.querySelector('[aria-label="播放时码"]')?.textContent).toBe("01:00:00;00");
    const player = container.querySelector("video");
    if (!player) throw new Error("Missing player");
    const sourceStart = player.currentTime;
    player.currentTime = sourceStart + 0.4;
    await act(() => scheduled?.(400));
    expect(container.querySelector('[aria-label="播放时码"]')?.textContent).toBe("01:00:00;11");
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    player.currentTime = sourceStart + 1.2;
    await act(() => scheduled?.(1200));
    expect(container.querySelector('[aria-label="播放时码"]')?.textContent).toBe("01:00:00;00");
    await act(async () => {
      socket?.receive({ type: "ui_request", id: "pause", verb: "ui_pause", request: {} });
    });
    expect(scheduled).toBeUndefined();
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    await act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    expect(container.querySelector('[aria-label="播放时码"]')?.textContent).toBe("01:00:00;01");
    const ruler = container.querySelector<HTMLElement>('[aria-label="时间标尺"]');
    if (!ruler) throw new Error("Missing ruler");
    await act(() => ruler.dispatchEvent(new MouseEvent("pointerdown", { clientX: 48, bubbles: true })));
    await act(async () => {
      socket?.receive({ type: "ui_request", id: "deferred", verb: "ui_seek", request: { at: "3s" } });
    });
    expect(replies.some((reply) => reply.id === "deferred")).toBe(false);
    await act(async () => {
      ruler.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    expect(replies.at(-1)).toMatchObject({ id: "deferred", result: { playhead: { at: "3s" } } });
    expect(inspectedTranscripts).toEqual([
      ...new Set(cues.map((cue: { transcript_id?: string }) => cue.transcript_id).filter(Boolean)),
    ]);
    await act(() => container.querySelector<HTMLButtonElement>('[aria-label="选择 A"]')?.click());
    expect(container.querySelector(".zc-clip-subtitle [data-trim-edge]")).not.toBeNull();
    const scroll = vi.fn();
    const previousScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
    try {
      const clip = container.querySelector<HTMLButtonElement>(".zc-clip-subtitle");
      if (!clip) throw new Error("Missing subtitle clip");
      await act(() => clip.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
      const editor = container.querySelector<HTMLElement>('[aria-label="编辑字幕"]');
      if (!editor) throw new Error("Missing subtitle editor");
      expect(editor.getAttribute("contenteditable")).toBe("true");
      expect(editor.textContent).toBe(cues[0].text);
      expect(document.activeElement).toBe(editor);
      expect(caretOffset(editor)).toBe(cues[0].text.length);
      expect(window.getSelection()?.isCollapsed).toBe(true);
      expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
      expect(container.querySelector('[role="tab"][id$="-subtitles"]')?.getAttribute("aria-selected")).toBe("true");
    } finally {
      if (previousScroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", previousScroll);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
    const track = (data.timeline as ProjectView).tracks.find(({ kind }) => kind === "video");
    const edited = track?.clips.at(1) ?? track?.clips[0];
    if (!track || !edited) throw new Error("Missing edited clip");
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[role="tab"][id$="-ai"]')?.click();
      socket?.receive({ type: "chat_event", chat: "chat_activity", event: { type: "turn", id: "turn_test" } });
      socket?.receive({
        type: "project_changed",
        target: "main",
        session_id: null,
        revision: fixture.revision,
        verb: "edit",
        label: "AI 调整片段",
        reason: "缩短开头",
        author: { kind: "agent", name: "claude" },
        batch: null,
        turn: "turn_test",
        summary: {},
        truncated: false,
        changes: [
          {
            key: edited.id,
            entity: "clip",
            before: null,
            after: { track_id: track.id, start: edited.timeline_in.t, end: edited.timeline_out.t },
          },
        ],
      } satisfies ProjectChanged);
    });
    const activity = container.querySelector('[aria-label="本轮改动"]');
    const step = [...(activity?.querySelectorAll("button") ?? [])].find((item) => item.textContent === "AI 调整片段");
    expect(step).toBeDefined();
    await act(async () => step?.click());
    expect(container.querySelector('[aria-label="参数区"] h2')?.textContent).toBe("AI 动态");
    expect(container.querySelector('[aria-label="本轮改动"]')).toBe(activity);
    await act(async () => socket?.receive({ type: "ui_request", id: "activity", verb: "ui_state", request: {} }));
    expect(replies.at(-1)).toMatchObject({
      id: "activity",
      result: { playhead: { at: edited.timeline_in.t }, selected: [edited.id] },
    });
  } finally {
    await act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

it("composites overlapping cues on the shared full-frame canvas", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const project: ProjectView = {
    id: "timeline",
    name: "测试",
    revision: { id: "r1", seq: 1 },
    edit_rate: "25",
    start_timecode: "00:00:00:00",
    drop_frame: false,
    duration: { t: "10s" },
    markers: [],
    media: [],
    styles: [],
    tracks: [{ id: "sub", name: "字幕", kind: "subtitle", enabled: true, clips: [] }],
    cues: [
      { cue_id: "later", track_id: "sub", start: "1s", end: "4s", text: "后来的一句", style_id: "s", piece: 0 },
      {
        cue_id: "first",
        track_id: "sub",
        start: "0s",
        end: "3s",
        text: "先出现的标题\n第二行",
        style_id: "s",
        piece: 0,
      },
    ],
  };
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(
        <TimelinePreview
          project={project}
          state={{ ...initialState(), playhead: { at: "2s" } }}
          update={() => {}}
          config={undefined}
          call={async () => ({})}
          error={null}
          dragging={{ current: false }}
        />,
      ),
    );
    const canvas = container.querySelector(".zc-subtitle-canvas");
    expect(canvas?.getAttribute("aria-label")).toBe("后来的一句\n先出现的标题\n第二行");
    const css = readFileSync(new NodeURL("../src/timeline.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.zc-subtitle-canvas\s*\{[^}]*object-fit: contain/s);
    expect(css).toMatch(/\.zc-ruler-row\s*\{[^}]*position: sticky;[^}]*top: 0/s);
    const shell = readFileSync(new NodeURL("../src/shell.css", import.meta.url), "utf8");
    expect(shell).toMatch(/\.zc-timeline\s*\{[^}]*min-height: 0;[^}]*overflow: auto/s);
    expect(container.querySelector(".zc-track .zc-track-name")?.parentElement).toBe(
      container.querySelector(".zc-track-lane")?.parentElement,
    );
  } finally {
    await act(() => root.unmount());
  }
});

it("shows Chinese open errors and preserves the kernel code in the tooltip", async () => {
  let socket: FakeSocket | undefined;
  class FakeSocket {
    onopen: (() => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onclose = null;
    constructor() {
      socket = this;
    }
    send(raw: string) {
      const request = JSON.parse(raw);
      queueMicrotask(() =>
        this.onmessage?.(
          new MessageEvent("message", {
            data: JSON.stringify({
              id: request.id,
              envelope: { ok: false, error: { code: "E_VALIDATION", message: "Project file is invalid" } },
            }),
          }),
        ),
      );
    }
    close() {}
  }
  vi.stubGlobal("WebSocket", FakeSocket);
  const error = vi.fn();
  const disconnect = connectHost(
    { port: 1, token: "test" },
    {
      ui: () => initialState(),
      project: vi.fn(),
      icon: vi.fn(),
      error,
    },
  );
  try {
    socket?.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "bootstrap", project: "bad" }) }));
    await vi.waitFor(() =>
      expect(error).toHaveBeenCalledWith("工程文件打不开：工程文件无效", "E_VALIDATION Project file is invalid"),
    );
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(() =>
        root.render(
          <TimelinePreview
            project={null}
            state={initialState()}
            update={() => {}}
            config={undefined}
            call={async () => ({})}
            error={error.mock.calls[0]?.[0]}
            errorDetail={error.mock.calls[0]?.[1]}
            dragging={{ current: false }}
          />,
        ),
      );
      expect(container.querySelector('[role="alert"]')?.getAttribute("title")).toContain("E_VALIDATION");
      expect(container.querySelector('[role="alert"]')?.textContent).not.toContain("Project file is invalid");
    } finally {
      await act(() => root.unmount());
    }
  } finally {
    disconnect();
    vi.unstubAllGlobals();
  }
});

it("preserves create and open rejection reasons instead of blaming the project file", async () => {
  class FakeSocket {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onclose = null;
    constructor() {
      queueMicrotask(() =>
        this.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "bootstrap", project: null }) })),
      );
    }
    send(raw: string) {
      const request = JSON.parse(raw);
      queueMicrotask(() =>
        this.onmessage?.(
          new MessageEvent("message", {
            data: JSON.stringify({
              id: request.id,
              envelope: {
                ok: false,
                error: { code: "E_VALIDATION", message: "/author: must have required property 'name'" },
              },
            }),
          }),
        ),
      );
    }
    close() {}
  }
  vi.stubGlobal("WebSocket", FakeSocket);
  const disconnect = connectHost(
    { port: 1, token: "test" },
    {
      ui: () => initialState(),
      project: vi.fn(),
      icon: vi.fn(),
      error: vi.fn(),
    },
  );
  try {
    for (const verb of ["create_project", "project_open"]) {
      await expect(disconnect.call(verb, {})).rejects.toMatchObject({
        message: "操作发起人的姓名缺失，无法继续，请重试",
        cause: "E_VALIDATION /author: must have required property 'name'",
      });
    }
  } finally {
    disconnect();
    vi.unstubAllGlobals();
  }
});

it.each([
  ["E_OVERLAP", "Clips overlap on one track", undefined, "会和其他片段重叠"],
  [
    "E_VALIDATION",
    "Project failed L1 validation",
    { issues: [{ code: "E_OVERLAP", severity: "error" }] },
    "会和其他片段重叠",
  ],
  ["E_VALIDATION", "Destination track kind differs", undefined, "只能移到同类轨道"],
  ["E_VALIDATION", "Track change requires a single requested clip", undefined, "跨轨移动时只能选择一个片段"],
  [
    "E_VALIDATION",
    "Linked group has multiple clips of this track kind",
    undefined,
    "联动组中有多个同类片段，不能跨轨移动",
  ],
  ["E_CONFLICT", "Base revision differs from current revision", undefined, "工程刚被别处改过，已刷新，请重试"],
  ["E_VALIDATION", "Unknown validation reason", undefined, "没能完成这次修改"],
  ["E_FUTURE", "Technical details", undefined, "没能完成这次修改"],
  [undefined, "Error: technical details", undefined, "没能完成这次修改"],
])("translates host rejection %s / %s for every panel", async (code, message, verification, expected) => {
  class FakeSocket {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onclose = null;
    constructor() {
      queueMicrotask(() =>
        this.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "bootstrap", project: null }) })),
      );
    }
    send(raw: string) {
      const request = JSON.parse(raw);
      queueMicrotask(() =>
        this.onmessage?.(
          new MessageEvent("message", {
            data: JSON.stringify({ id: request.id, envelope: { ok: false, error: { code, message }, verification } }),
          }),
        ),
      );
    }
    close() {}
  }
  vi.stubGlobal("WebSocket", FakeSocket);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const disconnect = connectHost(
    { port: 1, token: "test" },
    {
      ui: () => initialState(),
      project: vi.fn(),
      icon: vi.fn(),
      error: vi.fn(),
    },
  );
  try {
    await expect(disconnect.call("edit", {})).rejects.toMatchObject({
      message: expected,
      cause: `${code ?? ""} ${message}`.trim(),
    });
    expect(log).toHaveBeenCalledWith("宿主请求失败", expect.stringContaining(message));
  } finally {
    disconnect();
    vi.unstubAllGlobals();
    log.mockRestore();
  }
});

it.each([false, true])("refreshes a conflicting edit before reporting it (refresh fails: %s)", async (fails) => {
  let socket: FakeSocket | undefined;
  let conflict = false;
  const requests: string[] = [];
  const transcript = {
    id: "trs_unprojected",
    media_id: "med_1",
    tokens: [],
    cues: [],
    ext: { zsir: { id_tag: "stored" } },
  };
  class FakeSocket {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onclose = null;
    constructor() {
      socket = this;
    }
    receive(message: unknown) {
      this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(message) }));
    }
    send(raw: string) {
      const { id, verb, type, request } = JSON.parse(raw);
      requests.push(verb ?? type);
      const envelope =
        verb === "edit"
          ? { ok: false, error: { code: "E_CONFLICT", message: "Base revision differs from current revision" } }
          : conflict && fails
            ? { ok: false, error: { code: "E_IO", message: "Read failed" } }
            : {
                ok: true,
                result:
                  request?.view === "brief"
                    ? {
                        project: { name: "工程", revision: { id: conflict ? "r2" : "r1", seq: conflict ? 2 : 1 } },
                        transcripts: [{ id: transcript.id }],
                      }
                    : request?.view === "entity"
                      ? { entity: transcript }
                      : {},
              };
      queueMicrotask(() => this.receive({ id, envelope }));
    }
    close() {}
  }
  vi.stubGlobal("WebSocket", FakeSocket);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const project = vi.fn();
  const disconnect = connectHost(
    { port: 1, token: "test" },
    {
      ui: () => initialState(),
      project,
      icon: vi.fn(),
      error: vi.fn(),
    },
  );
  try {
    socket?.receive({ type: "bootstrap", project: "/project" });
    await vi.waitFor(() =>
      expect(project).toHaveBeenLastCalledWith(
        "/project",
        expect.objectContaining({ revision: { id: "r1", seq: 1 }, transcripts: [transcript] }),
      ),
    );
    conflict = true;
    requests.length = 0;
    await expect(disconnect.call("edit", {})).rejects.toMatchObject({
      message: fails ? "工程刚被别处改过，刷新失败，请重新打开工程" : "工程刚被别处改过，已刷新，请重试",
    });
    expect(requests).toEqual(fails ? ["edit", "inspect"] : ["edit", "inspect", "inspect", "preview_data", "inspect"]);
    if (!fails)
      expect(project).toHaveBeenLastCalledWith("/project", expect.objectContaining({ revision: { id: "r2", seq: 2 } }));
  } finally {
    disconnect();
    vi.unstubAllGlobals();
    log.mockRestore();
  }
});
