// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import dropFixture from "../../../fixtures/regressions/timeline-drop-anchor.zcut.json";
import { mergeKeymap } from "../../app-host/src/keymap.js";
import { DESKTOP_AUTHOR, type ProjectView } from "../src/connection.js";
import { applyUi, initialState } from "../src/state.js";
import { frameTime, pixelAt } from "../src/timeline.js";
import { TimelinePreview } from "./timeline-preview.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: Root;
let state = initialState();
let project: ProjectView;
let readOnly = false;
const dragging = { current: false };
const call = vi.fn(async (_verb: string, _request: Record<string, unknown>) => ({}));
let preset: "fcp" | "premiere" = "fcp";
let prefsUi = { snap: true, magnetic: false, track_height: "m" };
const hostCall = async (verb: string, request: Record<string, unknown>) => {
  if (verb === "prefs_set") prefsUi = { ...prefsUi, ...(request.patch as { ui: Partial<typeof prefsUi> }).ui };
  if (verb === "prefs_get" || verb === "prefs_set")
    return { prefs: { ui: prefsUi, keymap: { preset } }, ...mergeKeymap(preset, {}) };
  return call(verb, request);
};
async function magneticOn() {
  prefsUi.magnetic = true;
  await act(async () => window.dispatchEvent(new Event("desktop-prefs-changed")));
}
const captures = new Map<number, HTMLElement>();
const get = (selector: string) => host.querySelector<HTMLElement>(selector) as HTMLElement;
const timeline = () => get(".zc-timeline");
const scale = () => Number((get('[aria-label="时间线缩放"]') as HTMLInputElement).value);
const render = () =>
  root.render(
    <TimelinePreview
      project={project}
      state={state}
      update={(next) => {
        state = next;
        render();
      }}
      config={undefined}
      call={hostCall}
      error={null}
      dragging={dragging}
      hideViewer
      onPlacementChange={() => {}}
      readOnly={readOnly}
    />,
  );
async function pointer(
  target: HTMLElement,
  type: string,
  x: number,
  y: number,
  extra: MouseEventInit & { pointerId?: number } = {},
) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...extra });
  Object.defineProperty(event, "pointerId", { value: extra.pointerId ?? 1 });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event;
}
const click = (target: HTMLElement, extra: MouseEventInit = {}) =>
  act(async () => {
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1, ...extra }));
  });
async function box(x1: number, y1: number, x2: number, y2: number, keys: MouseEventInit = {}) {
  await pointer(timeline(), "pointerdown", x1, y1, keys);
  await pointer(timeline(), "pointermove", x2, y2);
  await pointer(timeline(), "pointerup", x2, y2);
  await click(timeline());
}
async function slider(value: number) {
  const input = get('[aria-label="时间线缩放"]') as HTMLInputElement;
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, String(value));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
beforeEach(async () => {
  preset = "fcp";
  prefsUi = { snap: true, magnetic: false, track_height: "m" };
  state = initialState();
  readOnly = false;
  captures.clear();
  dragging.current = false;
  call.mockClear();
  project = {
    id: "timeline",
    name: "手势测试",
    revision: { id: "revision", seq: 0 },
    edit_rate: "25",
    start_timecode: "00:00:00:00",
    drop_frame: false,
    duration: { t: "120s" },
    tracks: [
      {
        id: "v",
        name: "视频 A",
        kind: "video",
        enabled: true,
        clips: [2, 8].map((start, i) => ({
          id: `c${i + 1}`,
          media_id: "media",
          label: `片段 ${i + 1}`,
          enabled: true,
          speed: "1",
          timeline_in: { t: `${start}s` },
          timeline_out: { t: `${start + 2}s` },
          source_in: { t: "0s" },
          source_out: { t: "2s" },
        })),
      },
      { id: "s", name: "字幕 A", kind: "subtitle", enabled: true, clips: [] },
    ],
    cues: [3, 6].map((start, i) => ({
      cue_id: "q",
      track_id: "s",
      start: `${start}s`,
      end: `${start + 1}s`,
      text: "字幕",
      style_id: "style",
      piece: i,
    })),
    media: [],
    styles: [],
    markers: [{ id: "chapter", at: { t: "12s" }, text: "章节", kind: "chapter" }],
  };
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const scroller = host?.querySelector<HTMLElement>(".zc-timeline");
    let left = 0,
      top = 50,
      width = 500,
      height = 200;
    if (this.classList.contains("zc-ruler")) {
      left = 80 - (scroller?.scrollLeft ?? 0);
      height = 28;
    }
    if (this.classList.contains("zc-track-lane")) {
      left = 80 - (scroller?.scrollLeft ?? 0);
      const lanes = [...(host?.querySelectorAll(".zc-track-lane") ?? [])];
      top = 78 + lanes.indexOf(this) * 40 - (scroller?.scrollTop ?? 0);
      height = 40;
    }
    if (this.dataset.selectionId) {
      left = 80 + Number.parseFloat(this.style.left) - (scroller?.scrollLeft ?? 0);
      top += (this.classList.contains("zc-clip-subtitle") ? 68 : 28) - (scroller?.scrollTop ?? 0);
      width = Number.parseFloat(this.style.width);
      height = 40;
    }
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) };
  });
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", {
    configurable: true,
    value: vi.fn(function (this: HTMLElement, id: number) {
      captures.set(id, this);
    }),
  });
  Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", {
    configurable: true,
    value: function (this: HTMLElement, id: number) {
      return captures.get(id) === this;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", {
    configurable: true,
    value: vi.fn(function (this: HTMLElement, id: number) {
      captures.delete(id);
      const event = new Event("lostpointercapture", { bubbles: true });
      Object.defineProperty(event, "pointerId", { value: id });
      this.dispatchEvent(event);
    }),
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => render());
  Object.defineProperty(timeline(), "clientWidth", { configurable: true, value: 500 });
  Object.defineProperty(timeline(), "clientHeight", { configurable: true, value: 200 });
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

it("distinguishes a click from a 4px drag and captures the clip, suppressing only the drag click", async () => {
  const clip = get('[data-selection-id="c1"]');
  await pointer(clip, "pointerdown", 180, 85);
  expect(captures.get(1)).toBe(clip);
  expect(dragging.current).toBe(true);
  await pointer(clip, "pointermove", 183, 85);
  await pointer(clip, "pointerup", 183, 85);
  await click(clip);
  expect(state.selected).toEqual(["c1"]);
  expect(call).not.toHaveBeenCalled();
  expect(dragging.current).toBe(false);
  expect(captures.size).toBe(0);
  await pointer(clip, "pointerdown", 180, 85);
  await pointer(clip, "pointermove", 184, 85);
  await pointer(clip, "pointerup", 184, 85);
  await click(clip, { ctrlKey: true });
  expect(state.selected).toEqual(["c1"]);
  await click(clip, { ctrlKey: true });
  expect(state.selected).toEqual([]);
  expect(call).toHaveBeenCalledTimes(1);
});
it.each(["pointercancel", "lostpointercapture"])("recovers from %s and ignores other pointers", async (cancel) => {
  state = { ...state, selected: ["c2"] };
  await act(render);
  await pointer(timeline(), "pointerdown", 100, 80);
  await pointer(timeline(), "pointermove", 300, 150, { pointerId: 2 });
  expect(get(".zc-selection-box")).toBeNull();
  await pointer(timeline(), "pointermove", 300, 150);
  expect(get(".zc-selection-box")).not.toBeNull();
  await pointer(timeline(), cancel, 300, 150);
  expect(get(".zc-selection-box")).toBeNull();
  expect(dragging.current).toBe(false);
  expect(state.selected).toEqual(["c2"]);
  await box(100, 80, 300, 150);
  expect(state.selected).toEqual(["c1", "q"]);
});
it("selects intersecting clips and cue IDs once, adds with Shift and toggles with Cmd/Ctrl", async () => {
  await box(100, 77, 420, 150);
  expect(state.selected).toEqual(["c1", "q"]);
  await box(440, 77, 580, 110, { shiftKey: true });
  expect(state.selected).toEqual(["c1", "q", "c2"]);
  await box(100, 77, 300, 150, { metaKey: true });
  expect(state.selected).toEqual(["c2"]);
  await box(100, 77, 300, 150, { ctrlKey: true });
  expect(state.selected).toEqual(["c2", "c1", "q"]);
  await box(700, 77, 750, 150);
  expect(state.selected).toEqual([]);
  expect(call).not.toHaveBeenCalled();
});
it("keeps the start in content coordinates through horizontal and vertical scroll, with reverse drags", async () => {
  timeline().scrollLeft = 100;
  timeline().scrollTop = 20;
  await pointer(timeline(), "pointerdown", 320, 140);
  await pointer(timeline(), "pointermove", 200, 100);
  timeline().scrollLeft = 150;
  timeline().scrollTop = 30;
  await act(() => timeline().dispatchEvent(new Event("scroll")));
  expect(get(".zc-selection-box").style.left).toBe("350px");
  await pointer(timeline(), "pointerup", 30, 50);
  await click(timeline());
  expect(state.selected).toEqual(["c1", "q"]);
  await pointer(timeline(), "pointerdown", 400, 140);
  await pointer(timeline(), "pointerup", 400, 140);
  await click(timeline());
  expect(state.selected).toEqual([]);
});
it("scrubs through the shared seek state at 30000/1001, with threshold and cancel cleanup", async () => {
  project = { ...project, edit_rate: "30000/1001" };
  await act(render);
  await click(get('[aria-label="吸附"]'));
  const ruler = get(".zc-ruler"),
    head = get('[aria-label="播放头"]');
  await pointer(ruler, "pointerdown", 128.048, 55);
  expect(state.playhead).toEqual({ at: frameTime(30n, "30000/1001") });
  await pointer(ruler, "pointercancel", 128, 55);
  await pointer(head, "pointerdown", 128, 55);
  await pointer(head, "pointermove", 130, 55);
  expect(state.playhead).toEqual({ at: "1001/1000s" });
  await pointer(head, "pointermove", 176.096, 55);
  expect(state.playhead).toEqual({ at: frameTime(60n, "30000/1001") });
  await pointer(head, "lostpointercapture", 176, 55);
  expect(dragging.current).toBe(false);
  expect(prefsUi.snap).toBe(false);
  expect(state.snap).toBe(false);
  expect(call).not.toHaveBeenCalled();
});
it("keeps the visible playhead fixed for slider, reset, keyboard, wheel and trackpad pinch", async () => {
  state = applyUi(state, "ui_seek", { at: frameTime(300n, "30000/1001") });
  project = { ...project, edit_rate: "30000/1001" };
  await act(render);
  timeline().scrollLeft = 200;
  const screen = () => 80 + pixelAt("1001/100s", scale()) - timeline().scrollLeft;
  const before = screen();
  await slider(96);
  expect(scale()).toBe(96);
  expect(screen()).toBeCloseTo(before, 8);
  await act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "+", metaKey: true })));
  expect(scale()).toBe(108);
  expect(screen()).toBeCloseTo(before, 8);
  await click(get('[aria-label="缩放"]'));
  expect(scale()).toBe(48);
  expect(screen()).toBeCloseTo(before, 8);
  for (const keys of [{ ctrlKey: true }, { metaKey: true }]) {
    const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: 400, deltaY: -30, ...keys });
    await act(() => timeline().dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(screen()).toBeCloseTo(before, 8);
  }
  expect(state.playhead).toEqual({ at: "1001/100s" });
  expect(call).not.toHaveBeenCalled();
});
it("anchors to the pointer when the playhead is offscreen, leaving ordinary scrolling alone", async () => {
  timeline().scrollLeft = 1000;
  await pointer(timeline(), "pointermove", 250, 150);
  const anchor = (1000 + 250 - 80) / 48;
  await slider(96);
  expect(80 + anchor * scale() - timeline().scrollLeft).toBeCloseTo(250);
  const event = new WheelEvent("wheel", {
    bubbles: true,
    cancelable: true,
    clientX: 350,
    deltaY: 30,
    ctrlKey: true,
    deltaMode: 1,
  });
  const pixels = Math.round(timeline().scrollLeft + 350 - 80);
  const old = scale();
  await act(() => timeline().dispatchEvent(event));
  expect(80 + (pixels * scale()) / old - timeline().scrollLeft).toBeCloseTo(350);
  const plain = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 30 });
  const value = scale();
  await act(() => timeline().dispatchEvent(plain));
  expect(plain.defaultPrevented).toBe(false);
  expect(scale()).toBe(value);
});
it("restores chapter preview on cancel, commits only an existing chapter drag, and clears on unmount", async () => {
  const edge = get(".zc-chapter-edge");
  const marker = edge.parentElement as HTMLElement;
  await pointer(edge, "pointerdown", 656, 60);
  await pointer(edge, "pointermove", 700, 60);
  expect(marker.style.left).not.toBe("576px");
  await pointer(edge, "pointercancel", 700, 60);
  expect(marker.style.left).toBe("576px");
  expect(call).not.toHaveBeenCalled();
  await pointer(edge, "pointerdown", 656, 60);
  await pointer(edge, "pointermove", 704, 60);
  await pointer(edge, "pointerup", 704, 60);
  await click(edge);
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith(
    "edit",
    expect.objectContaining({ ops: [{ op: "update_marker", marker_id: "chapter", at: "13s" }] }),
  );
  expect(state.playhead).toEqual({ at: "0s" });
  await pointer(timeline(), "pointerdown", 100, 150);
  await act(() => root.render(<div />));
  expect(dragging.current).toBe(false);
  expect(captures.size).toBe(0);
});

it("supports WebKit pinch events across renders and removes native listeners on unmount", async () => {
  state = applyUi(state, "ui_seek", { at: "10s" });
  await act(render);
  timeline().scrollLeft = 200;
  const before = 80 + pixelAt("10s", scale()) - timeline().scrollLeft;
  const pinch = async (type: string, factor = 1) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { scale: factor, clientX: 400 });
    await act(() => timeline().dispatchEvent(event));
    return event;
  };
  expect((await pinch("gesturestart")).defaultPrevented).toBe(true);
  expect((await pinch("gesturechange", 1.5)).defaultPrevented).toBe(true);
  expect(scale()).toBe(72);
  expect(80 + pixelAt("10s", scale()) - timeline().scrollLeft).toBeCloseTo(before);
  await pinch("gesturechange", 2);
  expect(scale()).toBe(96);
  expect(80 + pixelAt("10s", scale()) - timeline().scrollLeft).toBeCloseTo(before);
  await pinch("gestureend");
  await pinch("gesturechange", 3);
  expect(scale()).toBe(96);
  const old = timeline();
  await act(() => root.render(<div />));
  const wheel = new WheelEvent("wheel", { cancelable: true, ctrlKey: true, deltaY: 30 });
  old.dispatchEvent(wheel);
  expect(wheel.defaultPrevented).toBe(false);
});

it("supports modified clip/cue clicks and keeps keyboard clicks available after a cancelled gesture", async () => {
  await click(get('[data-selection-id="c1"]'));
  await click(get('[data-selection-id="q"]'), { shiftKey: true });
  expect(state.selected).toEqual(["c1", "q"]);
  await click(get('[data-selection-id="q"]'), { metaKey: true });
  expect(state.selected).toEqual(["c1"]);
  await pointer(timeline(), "pointerdown", 100, 140);
  await pointer(timeline(), "pointercancel", 100, 140);
  await click(get('[data-selection-id="c2"]'), { detail: 0 });
  expect(state.selected).toEqual(["c2"]);
  expect(applyUi(state, "ui_state", {}).selected).toEqual(["c2"]);
  expect(call).not.toHaveBeenCalled();
});

it("cancels an active marquee when switching timelines and ignores non-primary starts", async () => {
  await pointer(timeline(), "pointerdown", 100, 100, { button: 2 });
  expect(dragging.current).toBe(false);
  await pointer(timeline(), "pointerdown", 100, 100);
  await pointer(timeline(), "pointermove", 300, 150);
  await pointer(timeline(), "pointerup", 300, 150, { pointerId: 2 });
  expect(dragging.current).toBe(true);
  project = { ...project, id: "another-timeline" };
  await act(render);
  expect(dragging.current).toBe(false);
  expect(get(".zc-selection-box")).toBeNull();
  expect(captures.size).toBe(0);
  expect(call).not.toHaveBeenCalled();
});

it("drops a long media card grabbed at its center with the ghost and place op at 40 seconds", async () => {
  const sequence = dropFixture.timelines[0];
  const track = sequence?.tracks[0];
  const clip = track?.clips[0];
  if (!sequence || !track || !clip) throw new Error("drop fixture");
  project = {
    ...project,
    ...sequence,
    media: dropFixture.media,
    revision: dropFixture.revision,
    duration: { t: clip.duration },
    cues: [],
    markers: [],
    tracks: [
      {
        ...track,
        kind: "video",
        clips: [
          {
            ...clip,
            label: null,
            enabled: true,
            speed: "1",
            timeline_in: { t: clip.timeline_start },
            timeline_out: { t: clip.duration },
            source_in: { t: clip.source_start },
            source_out: { t: clip.duration },
          },
        ],
      },
    ],
  };
  state = { ...state, project: "fixtures/regressions/timeline-drop-anchor.zcut.json" };
  await magneticOn();
  await act(render);

  vi.spyOn(get(".zc-ruler-row"), "getBoundingClientRect").mockImplementation(() =>
    get(".zc-ruler").getBoundingClientRect(),
  );
  const card = document.createElement("button");
  card.dataset.mediaId = "med_a";
  host.append(card);
  const rect = card.getBoundingClientRect();
  await pointer(card, "pointerdown", rect.left + rect.width / 2, rect.top + rect.height / 2);
  const at40 = pixelAt("40s", scale());
  timeline().scrollLeft = at40 - 200;
  // Four pixels beyond the 40s clip end, so the leading edge snaps back to the cut.
  await pointer(card, "pointermove", 284, 90, { buttons: 1 });
  expect.soft(get(".zc-drop-preview").style.left).toBe(`${at40}px`);
  expect.soft(get(".zc-drop-preview").textContent).toBe("00:00:40:00 · 插入");
  await pointer(card, "pointerup", 284, 90);
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith(
    "edit",
    expect.objectContaining({
      ops: [
        expect.objectContaining({
          op: "place",
          media_id: "med_a",
          video_track: "trk_v1",
          mode: "overwrite",
          at: "40s",
          duration: "177s",
        }),
      ],
    }),
  );
});

it("drags the selected media group from a later clip with grab offset and one labeled edit", async () => {
  state = { ...state, selected: ["c1", "c2", "q"] };
  await act(render);
  const clip = get('[data-selection-id="c2"]');
  await pointer(clip, "pointerdown", 489, 85); // c2 starts at 464; grab 25px inside.
  await pointer(clip, "pointermove", 537, 85);
  expect(get('[data-selection-id="c1"]').style.left).toBe("144px");
  expect(clip.style.left).toBe("432px");
  expect(clip.style.opacity).toBe("0.5");
  expect(project.tracks[0]?.clips[0]?.timeline_in.t).toBe("2s");
  expect(call).not.toHaveBeenCalled();
  await pointer(clip, "pointerup", 585, 85); // Final release position must be used.
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith(
    "edit",
    expect.objectContaining({
      author: DESKTOP_AUTHOR,
      label: "移动片段",
      base_revision: "revision",
      timeline_id: "timeline",
      ops: [{ op: "move", mode: "place", linked: false, clip_ids: ["c1", "c2"], to: "4s" }],
    }),
  );
  expect(clip.style.opacity).toBe("");
  expect(clip.style.left).toBe("384px");
});

it("previews linked audio at its relative offset and bases to on the earliest linked clip", async () => {
  preset = "premiere";
  await act(async () => window.dispatchEvent(new Event("desktop-prefs-changed")));
  const video = project.tracks[0]?.clips[0];
  if (!video) throw new Error("fixture");
  video.occurrence_id = "linked";
  project.tracks.push({
    id: "a",
    name: "音频",
    kind: "audio",
    enabled: true,
    clips: [{ ...video, id: "audio", timeline_in: { t: "1s" }, timeline_out: { t: "3s" } }],
  });
  await act(render);
  const clip = get('[data-selection-id="c1"]');
  await pointer(clip, "pointerdown", 192, 85);
  await pointer(clip, "pointermove", 240, 85);
  expect(get('[data-selection-id="audio"]').style.left).toBe("96px");
  expect(clip.style.left).toBe("144px");
  await pointer(clip, "pointerup", 240, 85);
  expect(call).toHaveBeenCalledWith(
    "edit",
    expect.objectContaining({
      ops: [{ op: "move", mode: "place", clip_ids: ["c1"], to: "2s" }],
    }),
  );
});

it.each(["Escape", "pointercancel", "lostpointercapture"])(
  "restores a leftward drag on %s without writing",
  async (cancel) => {
    const clip = get('[data-selection-id="c1"]');
    await pointer(clip, "pointerdown", 192, 85);
    await pointer(clip, "pointermove", 144, 85);
    expect(clip.style.left).toBe("48px");
    if (cancel === "Escape") await act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: cancel })));
    else await pointer(clip, cancel, 144, 85);
    expect(clip.style.left).toBe("96px");
    expect(clip.style.opacity).toBe("");
    expect(get(".zc-snap-line")).toBeNull();
    expect(dragging.current).toBe(false);
    await pointer(clip, "pointerup", 144, 85);
    expect(call).not.toHaveBeenCalled();
  },
);

it.each(["重叠 E_VALIDATION", "修订冲突 E_CONFLICT"])(
  "restores rejected moves and shows the existing prompt: %s",
  async (message) => {
    call.mockRejectedValueOnce(new Error(message));
    const clip = get('[data-selection-id="c1"]');
    await pointer(clip, "pointerdown", 192, 85);
    await pointer(clip, "pointermove", 240, 85);
    await pointer(clip, "pointerup", 240, 85);
    expect(clip.style.left).toBe("96px");
    expect(clip.style.opacity).toBe("");
    expect(get(".zc-move-status").textContent).toContain(message);
    expect(call).toHaveBeenCalledTimes(1);
  },
);

it("submits a valid cross-track move and blocks disallowed groups", async () => {
  preset = "premiere";
  await act(async () => window.dispatchEvent(new Event("desktop-prefs-changed")));
  project.tracks.push({ id: "v2", name: "视频 B", kind: "video", enabled: true, clips: [] });
  await act(render);
  const clip = get('[data-selection-id="c1"]');
  await pointer(clip, "pointerdown", 192, 85);
  await pointer(clip, "pointermove", 240, 165);
  expect(clip.style.transform).toBe("translateY(80px)");
  await pointer(clip, "pointerup", 240, 165);
  expect(call).toHaveBeenLastCalledWith(
    "edit",
    expect.objectContaining({
      ops: [{ op: "move", mode: "place", clip_ids: ["c1"], to: "3s", track_id: "v2" }],
    }),
  );
  state = { ...state, selected: ["c1", "c2"] };
  await act(render);
  call.mockClear();
  await pointer(clip, "pointerdown", 192, 85);
  await pointer(clip, "pointermove", 240, 165);
  expect(clip.style.cursor).toBe("not-allowed");
  expect(feedbackOutput()?.textContent).toContain("一次只能跨轨移动一个选中的片段");
  await pointer(clip, "pointerup", 240, 165);
  expect(call).not.toHaveBeenCalled();
  expect(clip.style.transform).toBe("");
});

it("shows nearest edge snap distance/line and obeys the toggle during a drag", async () => {
  project.markers = [
    { id: "near", at: { t: "6s" }, text: "near", kind: "review" },
    { id: "far", at: { t: "152/25s" }, text: "far", kind: "review" },
  ];
  await act(render);
  const clip = get('[data-selection-id="c1"]');
  await pointer(clip, "pointerdown", 192, 85);
  await pointer(clip, "pointermove", 286, 85); // out edge ~5.96s; 6s wins over later 6.08s.
  expect(get('[aria-label="吸附距离"]')).toBeNull();
  expect(get(".zc-snap-line").textContent).toBe("");
  expect(get(".zc-snap-line").style.left).toContain("288px");
  expect(clip.style.left).toBe("192px");
  await click(get('[aria-label="吸附"]'), { detail: 0 });
  await pointer(clip, "pointermove", 286, 85);
  expect(get(".zc-snap-line")).toBeNull();
  await pointer(clip, "pointerup", 286, 85);
  expect(call).toHaveBeenCalledWith(
    "edit",
    expect.objectContaining({ ops: [{ op: "move", mode: "place", linked: false, clip_ids: ["c1"], to: "99/25s" }] }),
  );
});

it("never moves subtitle bars and blocks writes in read-only or blade mode", async () => {
  const cue = get('[data-selection-id="q"]');
  await pointer(cue, "pointerdown", 240, 125);
  await pointer(cue, "pointermove", 288, 125);
  await pointer(cue, "pointerup", 288, 125);
  expect(call).not.toHaveBeenCalled();
  expect(cue.style.opacity).toBe("");
  readOnly = true;
  await act(render);
  const clip = get('[data-selection-id="c1"]');
  await pointer(clip, "pointerdown", 192, 85);
  await pointer(clip, "pointerup", 240, 85);
  expect(call).not.toHaveBeenCalled();
  readOnly = false;
  await act(render);
  await click(get('[aria-label="切割 B"]'), { detail: 0 });
  await pointer(clip, "pointerdown", 192, 85);
  await pointer(clip, "pointerup", 240, 85);
  expect(call).not.toHaveBeenCalled();
});

it("includes scroll displacement, freezes the gesture revision, and cancels on timeline switch", async () => {
  const clip = get('[data-selection-id="c1"]');
  await pointer(clip, "pointerdown", 192, 85);
  await pointer(clip, "pointermove", 240, 85);
  timeline().scrollLeft = 48;
  await act(() => timeline().dispatchEvent(new Event("scroll")));
  expect(clip.style.left).toBe("192px");
  project = { ...project, revision: { id: "new-revision", seq: 1 } };
  await act(render);
  call.mockRejectedValueOnce(new Error("E_CONFLICT"));
  await pointer(clip, "pointerup", 240, 85);
  expect(call).toHaveBeenCalledWith(
    "edit",
    expect.objectContaining({
      base_revision: "revision",
      ops: [{ op: "move", mode: "place", linked: false, clip_ids: ["c1"], to: "4s" }],
    }),
  );
  expect(clip.style.left).toBe("96px");
  call.mockClear();
  await pointer(clip, "pointerdown", 192, 85);
  await pointer(clip, "pointermove", 240, 85);
  project = { ...project, id: "new-timeline" };
  await act(render);
  expect(clip.style.left).toBe("96px");
  expect(dragging.current).toBe(false);
  expect(call).not.toHaveBeenCalled();
});

it.each([
  { x: 480, to: "6s", line: "288px", moved: "384px" },
  { x: 544, to: "8s", line: "384px", moved: "288px" },
])("inserts at the nearest hovered edge and previews gap closure and pushing: $to", async ({ x, to, line, moved }) => {
  await magneticOn();
  const clip = get('[data-selection-id="c1"]');
  await pointer(clip, "pointerdown", 192, 85);
  await pointer(clip, "pointermove", x, 85);
  expect(clip.style.outline).toBe("");
  expect(get('[aria-label="插入位置"]').style.left).toBe(`calc(var(--track-label-w) + ${line})`);
  expect(get('[data-selection-id="c2"]').style.left).toBe(moved);
  expect(call).not.toHaveBeenCalled();
  await pointer(clip, "pointerup", x, 85);
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith(
    "edit",
    expect.objectContaining({
      ops: [
        ...(to === "8s" ? [{ op: "move", clip_ids: ["c2"], to: "6s", mode: "place", linked: false }] : []),
        { op: "move", clip_ids: ["c1"], to, mode: "place", linked: false },
      ].sort((a, b) => a.clip_ids[0]?.localeCompare(b.clip_ids[0] ?? "") ?? 0),
    }),
  );
  expect(clip.style.left).toBe("96px");
  expect(host.querySelector('[aria-label="插入位置"]')).toBeNull();
});

it("checks the final release position even without a preceding insert preview", async () => {
  await magneticOn();
  const clip = get('[data-selection-id="c1"]');
  await pointer(clip, "pointerdown", 192, 85);
  await pointer(clip, "pointermove", 240, 85);
  await pointer(clip, "pointerup", 480, 85);
  expect(call).toHaveBeenCalledWith(
    "edit",
    expect.objectContaining({
      ops: [{ op: "move", clip_ids: ["c1"], to: "6s", mode: "place", linked: false }],
    }),
  );
});

it("blocks multiple occurrence groups with the insertion prompt", async () => {
  preset = "premiere";
  await act(async () => window.dispatchEvent(new Event("desktop-prefs-changed")));
  await magneticOn();
  const first = project.tracks[0]?.clips[0];
  if (!first) throw new Error("fixture");
  project.tracks[0]?.clips.push({ ...first, id: "c3", timeline_in: { t: "14s" }, timeline_out: { t: "16s" } });
  state.selected = ["c1", "c2"];
  await act(render);
  const clip = get('[data-selection-id="c1"]');
  await pointer(clip, "pointerdown", 192, 85);
  await pointer(clip, "pointermove", 480, 85);
  expect(clip.style.cursor).toBe("not-allowed");
  expect(host.querySelector('[aria-label="插入位置"]')).toBeNull();
  await pointer(clip, "pointerup", 480, 85);
  expect(call).not.toHaveBeenCalled();
  expect(host.textContent).toContain("一次只能插入一组片段");
});

it("cancels an insertion preview on Escape and restores it after rejection", async () => {
  await magneticOn();
  const clip = get('[data-selection-id="c1"]');
  await pointer(clip, "pointerdown", 192, 85);
  await pointer(clip, "pointermove", 480, 85);
  await act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(get('[data-selection-id="c2"]').style.left).toBe("384px");
  expect(host.querySelector('[aria-label="插入位置"]')).toBeNull();
  expect(call).not.toHaveBeenCalled();
  call.mockRejectedValueOnce(new Error("工程刚被别处改过，已刷新，请重试"));
  await pointer(clip, "pointerdown", 192, 85);
  await pointer(clip, "pointermove", 480, 85);
  await pointer(clip, "pointerup", 480, 85);
  expect(clip.style.left).toBe("96px");
  expect(get('[data-selection-id="c2"]').style.left).toBe("384px");
  expect(host.textContent).toContain("工程刚被别处改过，已刷新，请重试");
});

async function prepareTrim(linked = false) {
  project.media = [{ id: "media", kind: "video", duration: "20s" }];
  const anchor = project.tracks[0]?.clips[0];
  if (!anchor) throw new Error("trim fixture");
  anchor.occurrence_id = "occ_trim";
  anchor.source_in.t = "1s";
  anchor.source_out.t = "3s";
  if (linked)
    project.tracks.push({
      id: "a",
      name: "声音 A",
      kind: "audio",
      enabled: true,
      clips: [{ ...anchor, id: "linked-audio", source_in: { t: "1s" } }],
    });
  await act(render);
  return get('[data-selection-id="c1"]');
}
const handle = (edge: string) => get(`[data-selection-id="c1"] [data-trim-edge="${edge}"]`);

it.each(["in", "out"])("previews %s trim and sends exactly one labeled desktop edit on release", async (edge) => {
  const clip = await prepareTrim(true);
  await pointer(handle(edge), "pointerdown", 200, 85);
  await pointer(clip, "pointermove", 248, 85);
  expect(clip.style.width).toBe(edge === "in" ? "48px" : "144px");
  expect(get('[data-selection-id="linked-audio"]').style.width).toBe(clip.style.width);
  expect(call).not.toHaveBeenCalled();
  expect(project.tracks[0]?.clips[0]?.timeline_in.t).toBe("2s");
  await pointer(clip, "pointerup", 248, 85);
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith(
    "edit",
    expect.objectContaining({
      author: DESKTOP_AUTHOR,
      base_revision: "revision",
      timeline_id: "timeline",
      label: edge === "in" ? "修剪片段入点" : "修剪片段出点",
      ops: [{ op: "trim", clip_id: "c1", edge, to: edge === "in" ? "3s" : "5s", ripple: false, linked: true }],
    }),
  );
  expect(clip.style.width).toBe("96px");
});

it("uses Alt during preview and release for a single-track J/L cut", async () => {
  const clip = await prepareTrim(true);
  await pointer(handle("out"), "pointerdown", 200, 85);
  await pointer(clip, "pointermove", 248, 85);
  expect(get('[data-selection-id="linked-audio"]').style.width).toBe("144px");
  await pointer(clip, "pointermove", 248, 85, { altKey: true });
  expect(get('[data-selection-id="linked-audio"]').style.width).toBe("96px");
  await pointer(clip, "pointerup", 248, 85, { altKey: true });
  expect(call).toHaveBeenCalledWith(
    "edit",
    expect.objectContaining({
      ops: [{ op: "trim", clip_id: "c1", edge: "out", to: "5s", ripple: false, linked: false }],
    }),
  );
});

it.each(["Escape", "pointercancel", "lostpointercapture"])("discards trim preview on %s", async (cancel) => {
  const clip = await prepareTrim();
  await pointer(handle("out"), "pointerdown", 200, 85);
  await pointer(clip, "pointermove", 248, 85);
  if (cancel === "Escape") await act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: cancel })));
  else await pointer(clip, cancel, 248, 85);
  expect(clip.style.width).toBe("96px");
  expect(dragging.current).toBe(false);
  expect(captures.size).toBe(0);
  await pointer(clip, "pointerup", 248, 85);
  expect(call).not.toHaveBeenCalled();
});

it.each(["in", "out"])(
  "stops %s preview at a legal boundary and does not send an out-of-range release",
  async (edge) => {
    const clip = await prepareTrim();
    await pointer(handle(edge), "pointerdown", 200, 85);
    await pointer(clip, "pointermove", 500, 85);
    expect(clip.style.outline).toBe("2px solid var(--attention)");
    expect(Number.parseFloat(clip.style.width)).toBeCloseTo(edge === "in" ? 1.92 : 288);
    expect(call).not.toHaveBeenCalled();
    await pointer(clip, "pointerup", 500, 85);
    expect(call).not.toHaveBeenCalled();
    expect(clip.style.width).toBe("96px");
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
  },
);

it("clamps the source start, accepts returning to range and checks the final source end at release", async () => {
  const clip = await prepareTrim();
  const media = project.media[0];
  if (!media) throw new Error("media fixture");
  media.duration = "4s";
  await act(render);
  await pointer(handle("in"), "pointerdown", 200, 85);
  await pointer(clip, "pointermove", 56, 85);
  expect(clip.style.left).toBe("48px");
  expect(clip.style.outline).toBe("2px solid var(--attention)");
  await pointer(clip, "pointermove", 248, 85);
  expect(clip.style.outline).toBe("");
  await pointer(clip, "pointerup", 248, 85);
  expect(call).toHaveBeenCalledTimes(1);
  call.mockClear();
  await pointer(handle("out"), "pointerdown", 200, 85);
  await pointer(clip, "pointermove", 248, 85);
  await pointer(clip, "pointerup", 344, 85);
  expect(call).not.toHaveBeenCalled();
  expect(clip.style.width).toBe("96px");
});

it.each(["没能完成这次修改", "工程刚被别处改过，已刷新，请重试"])("restores rejected trim: %s", async (message) => {
  const clip = await prepareTrim();
  call.mockRejectedValueOnce(new Error(message));
  await pointer(handle("out"), "pointerdown", 200, 85);
  await pointer(clip, "pointermove", 248, 85);
  await pointer(clip, "pointerup", 248, 85);
  expect(clip.style.width).toBe("96px");
  expect(clip.style.opacity).toBe("");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(message);
});

it("shows trim snap feedback and respects its switch, including release without another move", async () => {
  const clip = await prepareTrim();
  project.markers = [{ id: "m", at: { t: "6s" }, text: "目标", kind: "review" }];
  await act(render);
  await pointer(handle("out"), "pointerdown", 200, 85);
  await pointer(clip, "pointermove", 294, 85);
  expect(get(".zc-snap-line").style.left).toContain("288px");
  expect(clip.style.width).toBe("192px");
  await click(get('[aria-label="吸附"]'), { detail: 0 });
  await pointer(clip, "pointerup", 294, 85);
  expect(call).toHaveBeenCalledWith(
    "edit",
    expect.objectContaining({
      ops: [{ op: "trim", clip_id: "c1", edge: "out", to: "149/25s", ripple: false, linked: true }],
    }),
  );
});

it("has no trim handles for time maps, subtitles, read-only views or blade mode", async () => {
  await prepareTrim();
  const clip = project.tracks[0]?.clips[0];
  if (!clip) throw new Error("clip fixture");
  clip.time_map = [];
  await act(render);
  expect(handle("in")).toBeNull();
  expect(get('[data-selection-id="q"] [data-trim-edge]')).toBeNull();
  readOnly = true;
  await act(render);
  expect(host.querySelectorAll("[data-trim-edge]")).toHaveLength(0);
  readOnly = false;
  await act(render);
  await click(get('[aria-label="切割 B"]'), { detail: 0 });
  expect(host.querySelectorAll("[data-trim-edge]")).toHaveLength(0);
});

it("uses scroll displacement, freezes the starting revision and cancels trim on a timeline switch", async () => {
  const clip = await prepareTrim();
  await pointer(handle("out"), "pointerdown", 200, 85);
  await pointer(clip, "pointermove", 248, 85);
  timeline().scrollLeft = 48;
  await act(() => timeline().dispatchEvent(new Event("scroll")));
  expect(clip.style.width).toBe("192px");
  project = { ...project, revision: { id: "later", seq: 1 } };
  await act(render);
  await pointer(clip, "pointerup", 248, 85);
  expect(call).toHaveBeenCalledWith("edit", expect.objectContaining({ base_revision: "revision" }));
  call.mockClear();
  await pointer(handle("out"), "pointerdown", 200, 85);
  await pointer(clip, "pointermove", 248, 85);
  project = { ...project, id: "different" };
  await act(render);
  expect(clip.style.width).toBe("96px");
  expect(dragging.current).toBe(false);
  expect(call).not.toHaveBeenCalled();
});

async function subtitleSetup() {
  project.tracks.push({
    id: "a",
    name: "声音 A",
    kind: "audio",
    enabled: true,
    clips: [
      {
        id: "carrier",
        occurrence_id: "occ",
        media_id: "media",
        label: null,
        enabled: true,
        speed: "1",
        timeline_in: { t: "0s" },
        timeline_out: { t: "10s" },
        source_in: { t: "20s" },
        source_out: { t: "30s" },
      },
    ],
  });
  const sample = project.cues[0];
  if (!sample) throw new Error("subtitle fixture");
  project.cues = [
    { ...sample, cue_id: "before", start: "1s", end: "2s" },
    { ...sample, cue_id: "q", transcript_id: "tr", clip_ids: ["carrier"], start: "3s", end: "4s" },
    { ...sample, cue_id: "next", start: "6s", end: "7s" },
  ];
  project.transcripts = [
    {
      id: "tr",
      media_id: "media",
      tokens: [
        { id: "p", text: "前", align: { start: "21s", end: "22s" } },
        { id: "t1", text: "字", align: { start: "23s", end: "47/2s" } },
        { id: "t2", text: "幕", align: { start: "47/2s", end: "24s" } },
        { id: "n", text: "后", align: { start: "26s", end: "27s" } },
      ],
      cues: [{ id: "q", first_token: "t1", last_token: "t2", timing: { start: "23s", end: "24s" } }],
    },
  ];
  await act(render);
  return get('[data-selection-id="q"]');
}

it("previews subtitle word snapping then submits just one source-time edit on release", async () => {
  const cue = await subtitleSetup();
  const handle = get('[data-selection-id="q"] [data-trim-edge="out"]');
  await pointer(handle, "pointerdown", 192, 125);
  await pointer(handle, "pointermove", 180, 125);
  await pointer(handle, "pointermove", 169, 125);
  expect(cue.style.width).toBe("24px");
  expect(get(".zc-snap-line").style.left).toContain("168px");
  expect(call).not.toHaveBeenCalled();
  await pointer(handle, "pointerup", 169, 125);
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith(
    "edit",
    expect.objectContaining({
      label: "调整字幕时间",
      author: DESKTOP_AUTHOR,
      base_revision: "revision",
      timeline_id: "timeline",
      ops: [{ op: "set_cue", cue_id: "q", timing: { start: "23s", end: "47/2s" } }],
    }),
  );
  expect(cue.style.width).toBe("48px");
  expect(get(".zc-snap-line")).toBeNull();
});

it.each(["in", "out"])("stops subtitle %s at the neighbor and commits the clamped edge", async (edge) => {
  const cue = await subtitleSetup();
  const handle = get(`[data-selection-id="q"] [data-trim-edge="${edge}"]`);
  await pointer(handle, "pointerdown", 192, 125);
  await pointer(handle, "pointermove", edge === "in" ? -900 : 1500, 125);
  expect(cue.style.left).toBe(edge === "in" ? "96px" : "144px");
  expect(cue.style.width).toBe(edge === "in" ? "96px" : "144px");
  await pointer(handle, "pointerup", edge === "in" ? -900 : 1500, 125);
  expect(call).toHaveBeenCalledWith(
    "edit",
    expect.objectContaining({
      ops: [
        {
          op: "set_cue",
          cue_id: "q",
          timing: edge === "in" ? { start: "22s", end: "24s" } : { start: "23s", end: "26s" },
        },
      ],
    }),
  );
});

it.each(["Escape", "pointercancel", "lostpointercapture"])(
  "cancels subtitle timing on %s without writing",
  async (cancel) => {
    const cue = await subtitleSetup();
    const handle = get('[data-selection-id="q"] [data-trim-edge="out"]');
    await pointer(handle, "pointerdown", 192, 125);
    await pointer(handle, "pointermove", 169, 125);
    if (cancel === "Escape") await act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: cancel })));
    else await pointer(handle, cancel, 169, 125);
    expect(cue.style.width).toBe("48px");
    expect(call).not.toHaveBeenCalled();
  },
);

it("keeps subtitle bodies immovable, restores automatic timing by menu, and respects history read-only", async () => {
  const cue = await subtitleSetup();
  expect(cue.style.cursor).toBe("not-allowed");
  await pointer(cue, "pointerdown", 165, 125);
  await pointer(cue, "pointerup", 250, 125);
  expect(call).not.toHaveBeenCalled();
  await act(() => cue.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 165, clientY: 125 })));
  await click(get('[aria-label="恢复自动时间"]'));
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith(
    "edit",
    expect.objectContaining({
      label: "恢复自动时间",
      ops: [{ op: "set_cue", cue_id: "q", timing: null }],
    }),
  );
  call.mockClear();
  readOnly = true;
  await act(render);
  expect(cue.querySelector("[data-trim-edge]")).toBeNull();
  await act(() => cue.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })));
  expect(get('[aria-label="恢复自动时间"]')).toBeNull();
  expect(call).not.toHaveBeenCalled();
});

it("opens the subtitle tab and reveals the exact cue on double click", async () => {
  const cue = await subtitleSetup();
  state = {
    ...state,
    panel: "media",
    sub: "style",
    subtitleBrowser: { search: "不存在", find: "", replace: "", matchCase: false },
  };
  await act(render);
  await act(() => cue.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  expect(state).toMatchObject({
    panel: "subtitles",
    sub: "subtitles",
    selected: ["q"],
    playhead: { at: "3s" },
    preview: "timeline",
    playing: false,
    subtitleBrowser: { search: "" },
  });
  expect(call).not.toHaveBeenCalled();
});

it("has no trim handle on an internal cue edge created by cutting the carrier", async () => {
  await subtitleSetup();
  const cue = project.cues.find((cue) => cue.cue_id === "q");
  if (!cue) throw new Error("subtitle fixture");
  cue.tokens = [{ id: "t2", text: "幕" }];
  await act(render);
  expect(get('[data-selection-id="q"] [data-trim-edge="in"]')).toBeNull();
  expect(get('[data-selection-id="q"] [data-trim-edge="out"]')).not.toBeNull();
});

it("renders every chapter as a bar edge, shows only non-chapter diamonds and seeks without editing", async () => {
  project.markers.push(
    { id: "section", kind: "chapter", level: 2, at: { t: "14s" }, text: "小节" },
    ...(["note", "todo", "review"] as const).map((kind, index) => ({
      id: kind,
      kind,
      at: { t: `${15 + index}s` },
      text: `${kind} 文字`,
    })),
  );
  await act(render);
  expect(host.querySelectorAll(".zc-chapter-bar")).toHaveLength(2);
  expect(host.querySelectorAll(".zc-chapter-edge")).toHaveLength(2);
  expect(host.querySelector(".zc-cut-tick")).toBeNull();
  const markers = [...host.querySelectorAll<HTMLElement>(".zc-marker")];
  expect(markers).toHaveLength(3);
  expect(markers.map((node) => node.title)).toEqual(["note 文字", "todo 文字", "review 文字"]);
  expect(markers.every((node) => node.textContent === "")).toBe(true);
  for (const [index, marker] of markers.entries()) {
    await pointer(marker, "pointerdown", 100, 60);
    expect(dragging.current).toBe(index === 2);
    await pointer(marker, "pointerup", 100, 60);
    expect(dragging.current).toBe(false);
    await click(marker);
    expect(state.playhead).toEqual({ at: `${15 + index}s` });
  }
  expect(call).not.toHaveBeenCalled();
});
it("snaps a chapter edge to an existing cut and blocks chapter writes in history", async () => {
  const edge = get(".zc-chapter-edge");
  await pointer(edge, "pointerdown", 656, 50);
  await pointer(edge, "pointermove", 558, 50);
  await pointer(edge, "pointerup", 558, 50);
  expect(call).toHaveBeenLastCalledWith(
    "edit",
    expect.objectContaining({ ops: [{ op: "update_marker", marker_id: "chapter", at: "10s" }] }),
  );
  call.mockClear();
  readOnly = true;
  await act(render);
  await pointer(edge, "pointerdown", 656, 50);
  await pointer(edge, "pointermove", 704, 50);
  await pointer(edge, "pointerup", 704, 50);
  expect(call).not.toHaveBeenCalled();
  expect(dragging.current).toBe(false);
});

it.each([".zc-timeline", ".zc-track-lane", ".zc-ruler", ".zc-clip", ".zc-chapter-edge"])(
  "prevents native text selection from %s without interrupting gestures",
  async (selector) => {
    const textarea = document.createElement("textarea");
    host.append(textarea);
    textarea.focus();
    expect(document.activeElement).toBe(textarea);
    const range = document.createRange();
    range.selectNodeContents(get(".zc-track-name"));
    window.getSelection()?.addRange(range);
    const event = await pointer(get(selector), "pointerdown", 100, 100);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).not.toBe(textarea);
    expect(window.getSelection()?.rangeCount).toBe(0);
    expect(dragging.current).toBe(true);
    await pointer(captures.get(1) as HTMLElement, "pointercancel", 100, 100);
  },
);

it("keeps text editors and secondary clicks available inside the timeline", async () => {
  const input = document.createElement("input");
  timeline().append(input);
  input.focus();
  expect((await pointer(input, "pointerdown", 100, 100)).defaultPrevented).toBe(false);
  expect(document.activeElement).toBe(input);
  expect((await pointer(timeline(), "pointerdown", 100, 100, { button: 2 })).defaultPrevented).toBe(false);
  expect(document.activeElement).toBe(input);
  expect(dragging.current).toBe(false);
});

async function prepareRoll() {
  const clip = await prepareTrim();
  const right = project.tracks[0]?.clips[1];
  if (!right) throw new Error("roll fixture");
  right.timeline_in.t = "4s";
  right.timeline_out.t = "8s";
  right.source_in.t = "1s";
  right.source_out.t = "5s";
  prefsUi.snap = false;
  project = { ...project };
  await act(async () => window.dispatchEvent(new Event("desktop-prefs-changed")));
  await act(render);
  return clip;
}
const feedbackOutput = () => document.querySelector('[aria-label="拖动反馈"]');
const modifier = (type: string, metaKey: boolean) =>
  act(async () => {
    window.dispatchEvent(new KeyboardEvent(type, { key: "Meta", metaKey, bubbles: true }));
  });

it("marks plain, ripple and roll hover cursors with inline SVG and keeps roll interiors as arrows", async () => {
  const clip = await prepareRoll();
  expect(handle("in").dataset.editCursor).toBe("trim");
  expect(handle("out").dataset.editCursor).toBe("trim");
  expect(handle("in").style.cursor).toContain("data:image/svg+xml,");
  expect(handle("in").style.cursor).toContain("ew-resize");
  expect(get(".zc-seam").dataset.editCursor).toBeUndefined();
  expect(get(".zc-seam").style.cursor).toBe("default");
  await magneticOn();
  expect(handle("in").dataset.editCursor).toBe("ripple");
  await click(get('[aria-label^="滚动编辑 "]'));
  expect(get(".zc-seam").dataset.editCursor).toBe("roll");
  expect(handle("out").dataset.editCursor).toBe("roll");
  expect(get('[data-selection-id="c2"] [data-trim-edge="in"]').dataset.editCursor).toBe("roll");
  expect(handle("in").dataset.editCursor).toBe("ripple");
  expect(clip.style.cursor).toBe("default");
});

it.each([
  ["fcp", true, false, "select", true],
  ["premiere", false, false, "select", false],
  ["premiere", false, true, "select", true],
  ["fcp", true, false, "roll", true],
  ["premiere", false, false, "roll", false],
  ["premiere", false, true, "roll", true],
] as const)(
  "drags an adjoining out-handle in %s magnetic=%s cmd=%s tool=%s",
  async (habit, magnetic, meta, tool, ripple) => {
    const clip = await prepareRoll();
    preset = habit;
    prefsUi.magnetic = magnetic;
    await act(async () => window.dispatchEvent(new Event("desktop-prefs-changed")));
    if (tool === "roll") await click(get('[aria-label^="滚动编辑 "]'));
    await modifier(meta ? "keydown" : "keyup", meta);
    const cursor = tool === "roll" ? "roll" : ripple ? "ripple" : "trim";
    expect(handle("out").dataset.editCursor).toBe(cursor);
    const x = clip.getBoundingClientRect().right - 3.5;
    await pointer(handle("out"), "pointerdown", x, 85, { metaKey: meta });
    await pointer(clip, "pointermove", x - 14, 85, { metaKey: meta });
    expect(document.querySelector("body > style")?.textContent).toContain(handle("out").style.cursor);
    await pointer(clip, "pointerup", x - 14, 85, { metaKey: meta });
    expect(call).toHaveBeenCalledExactlyOnceWith(
      "edit",
      expect.objectContaining({
        ops: [
          {
            op: tool === "roll" ? "roll" : "trim",
            clip_id: "c1",
            edge: "out",
            to: "93/25s",
            ...(tool === "select" ? { ripple: habit === "fcp" ? false : ripple, linked: habit !== "fcp" } : {}),
          },
          ...(habit === "fcp" && tool === "select" && ripple
            ? [{ op: "move", clip_ids: ["c2"], to: "93/25s", mode: "place", linked: false }]
            : []),
        ],
      }),
    );
  },
);

it.each(["fcp", "premiere"] as const)("only selects a seam when dragged with the %s select tool", async (habit) => {
  await prepareRoll();
  preset = habit;
  await act(async () => window.dispatchEvent(new Event("desktop-prefs-changed")));
  const seam = get(".zc-seam");
  await pointer(seam, "pointerdown", 272, 85);
  await pointer(seam, "pointermove", 258, 85);
  await pointer(seam, "pointerup", 258, 85);
  expect(state.edit_point).toEqual({ track_id: "v", at: "4s" });
  expect(call).not.toHaveBeenCalled();
  expect(feedbackOutput()).toBeNull();
  expect(seam.style.left).toBe("192px");
});

it.each(["left", "right", "seam"])("rolls from the %s in roll mode and previews both durations", async (side) => {
  const clip = await prepareRoll();
  await click(get('[aria-label^="滚动编辑 "]'));
  const target =
    side === "left"
      ? handle("out")
      : side === "right"
        ? get('[data-selection-id="c2"] [data-trim-edge="in"]')
        : get(".zc-seam");
  await pointer(target, "pointerdown", 272, 85);
  await pointer(clip, "pointermove", 320, 85);
  expect(clip.style.width).toBe("144px");
  expect(get('[data-selection-id="c2"]').style.left).toBe("240px");
  expect(get('[data-selection-id="c2"]').style.width).toBe("144px");
  expect(feedbackOutput()?.textContent).toBe("00:00:05:00Δ +00:00:01:00 · 25 帧时长 00:00:03:00 / 00:00:03:00");
  expect(call).not.toHaveBeenCalled();
  await pointer(clip, "pointerup", 320, 85);
  expect(call).toHaveBeenCalledExactlyOnceWith(
    "edit",
    expect.objectContaining({ ops: [{ op: "roll", clip_id: "c1", edge: "out", to: "5s" }] }),
  );
  expect(feedbackOutput()).toBeNull();
});

it("prevents moving a clip with the roll tool and trims a gap edge normally", async () => {
  const clip = await prepareRoll();
  await click(get('[aria-label^="滚动编辑 "]'));
  await pointer(clip, "pointerdown", 200, 85);
  await pointer(clip, "pointermove", 248, 85);
  await pointer(clip, "pointerup", 248, 85);
  expect(call).not.toHaveBeenCalled();
  expect(feedbackOutput()).toBeNull();
  await pointer(handle("in"), "pointerdown", 176, 85);
  await pointer(clip, "pointerup", 200, 85);
  expect(call).toHaveBeenCalledExactlyOnceWith(
    "edit",
    expect.objectContaining({
      ops: [{ op: "trim", clip_id: "c1", edge: "in", to: "63/25s", ripple: false, linked: true }],
    }),
  );
});

it.each([false, true])("bounds rolling at the %s source limit and colors only the cut edges", async (out) => {
  await prepareRoll();
  await click(get('[aria-label^="滚动编辑 "]'));
  if (out && project.media[0]) project.media[0].duration = "4s";
  await act(render);
  const seam = get(".zc-seam");
  await pointer(seam, "pointerdown", 272, 85);
  await pointer(seam, "pointermove", out ? 416 : 128, 85);
  expect(get(".zc-seam").classList.contains("is-blocked")).toBe(true);
  expect(handle("out").classList.contains("is-blocked")).toBe(true);
  expect(handle("in").classList.contains("is-blocked")).toBe(false);
  expect(get('[data-selection-id="c2"] [data-trim-edge="in"]').classList.contains("is-blocked")).toBe(true);
  await pointer(seam, "pointerup", out ? 416 : 128, 85);
  expect(call).not.toHaveBeenCalled();
  expect(feedbackOutput()).toBeNull();
});

it.each([
  ["premiere", false, false, false],
  ["premiere", false, true, true],
  ["premiere", true, true, false],
  ["fcp", false, true, false],
  ["fcp", true, true, true],
] as const)("uses %s magnetic=%s cmd=%s for trim ripple=%s", async (habit, magnetic, meta, ripple) => {
  const clip = await prepareTrim();
  preset = habit;
  prefsUi.magnetic = magnetic;
  prefsUi.snap = false;
  await act(async () => window.dispatchEvent(new Event("desktop-prefs-changed")));
  await pointer(handle("out"), "pointerdown", 272, 85, { metaKey: meta });
  await pointer(clip, "pointerup", 296, 85, { metaKey: meta });
  expect(call).toHaveBeenCalledExactlyOnceWith(
    "edit",
    expect.objectContaining({
      ops:
        habit === "fcp" && ripple
          ? [
              { op: "move", clip_ids: ["c2"], to: "213/25s", mode: "place", linked: false },
              { op: "trim", clip_id: "c1", edge: "out", to: "113/25s", ripple: false, linked: false },
            ]
          : [{ op: "trim", clip_id: "c1", edge: "out", to: "113/25s", ripple, linked: true }],
    }),
  );
  expect(prefsUi.magnetic).toBe(magnetic);
});

it("immediately updates Premiere hover and trim preview when Cmd changes without a pointer move", async () => {
  const clip = await prepareRoll();
  preset = "premiere";
  await act(async () => window.dispatchEvent(new Event("desktop-prefs-changed")));
  await modifier("keydown", true);
  expect(handle("out").dataset.editCursor).toBe("ripple");
  await modifier("keyup", false);
  expect(handle("out").dataset.editCursor).toBe("trim");
  await pointer(handle("out"), "pointerdown", 272, 85);
  await pointer(clip, "pointermove", 296, 85);
  expect(handle("out").classList.contains("is-blocked")).toBe(true);
  const plainCursor = document.querySelector("body > style")?.textContent;
  await modifier("keydown", true);
  expect(Number.parseFloat(clip.style.width)).toBeCloseTo(120.96);
  expect(handle("out").classList.contains("is-blocked")).toBe(false);
  expect(document.querySelector("body > style")?.textContent).not.toBe(plainCursor);
  await modifier("keyup", false);
  expect(clip.style.width).toBe("96px");
  await modifier("keydown", true);
  await pointer(clip, "pointerup", 296, 85, { metaKey: true });
  expect(call).toHaveBeenCalledExactlyOnceWith(
    "edit",
    expect.objectContaining({
      ops: [{ op: "trim", clip_id: "c1", edge: "out", to: "113/25s", ripple: true, linked: true }],
    }),
  );
  expect(document.querySelector("body > style")).toBeNull();
});

it.each(["fcp", "premiere"] as const)("updates %s move mode and preview on Cmd key transitions", async (habit) => {
  const clip = await prepareTrim();
  preset = habit;
  prefsUi.snap = false;
  await act(async () => window.dispatchEvent(new Event("desktop-prefs-changed")));
  await pointer(clip, "pointerdown", 200, 85);
  await pointer(clip, "pointermove", 488, 85);
  expect(get(".zc-insert-line")).toBeNull();
  await modifier("keydown", true);
  expect(!!get(".zc-insert-line")).toBe(habit === "premiere");
  expect(feedbackOutput()?.textContent).toContain("时长 00:00:02:00");
  await modifier("keyup", false);
  expect(get(".zc-insert-line")).toBeNull();
  await modifier("keydown", true);
  await pointer(clip, "pointerup", 488, 85, { metaKey: true });
  expect(call).toHaveBeenCalledExactlyOnceWith(
    "edit",
    expect.objectContaining({
      ops: [expect.objectContaining({ op: "move", mode: habit === "premiere" ? "insert" : "overwrite" })],
    }),
  );
});

it.each([
  [23, "01:00:04:12", "+00:00:00:12", 12, "00:00:02:12"],
  [54, "01:00:05:03", "+00:00:01:03", 28, "00:00:03:03"],
  [-54, "01:00:02:22", "−00:00:01:03", 28, "00:00:00:22"],
])(
  "shows a signed rational delta and duration for %spx independent of the start timecode",
  async (pixels, target, delta, frames, duration) => {
    const clip = await prepareTrim();
    project.start_timecode = "01:00:00:00";
    prefsUi.snap = false;
    await act(async () => window.dispatchEvent(new Event("desktop-prefs-changed")));
    await act(render);
    await pointer(handle("out"), "pointerdown", 272, 85);
    await pointer(clip, "pointermove", 272 + Number(pixels), 85);
    expect(feedbackOutput()?.textContent).toBe(`${target}Δ ${delta} · ${frames} 帧时长 ${duration}`);
    await pointer(clip, "pointercancel", 272 + Number(pixels), 85);
    expect(feedbackOutput()).toBeNull();
    expect(call).not.toHaveBeenCalled();
  },
);

it.each([
  ["fcp", false, "overwrite"],
  ["fcp", true, "insert"],
  ["premiere", false, "overwrite"],
  ["premiere", true, "insert"],
] as const)("previews and submits %s with magnetic %s as %s", async (habit, magnetic, mode) => {
  preset = habit;
  prefsUi = { ...prefsUi, magnetic, snap: false };
  await act(async () => window.dispatchEvent(new Event("desktop-prefs-changed")));
  const clip = get('[data-selection-id="c1"]');
  await pointer(clip, "pointerdown", 192, 85);
  await pointer(clip, "pointermove", 456, 85);
  const stripe = get(".zc-move-overwrite");
  if (mode === "overwrite") {
    expect(stripe.style.left).toBe(`${pixelAt("12/25s", 48)}px`);
    expect(stripe.style.width).toBe(`${pixelAt("38/25s", 48)}px`);
  } else expect(stripe).toBeNull();
  await pointer(clip, "pointerup", 456, 85);
  expect(call).toHaveBeenCalledExactlyOnceWith(
    "edit",
    expect.objectContaining({
      ops: expect.arrayContaining([
        expect.objectContaining({ op: "move", mode: habit === "fcp" && magnetic ? "place" : mode }),
      ]),
    }),
  );
});

it("uses P as a temporary FCP position tool during an active drag", async () => {
  await magneticOn();
  const clip = get('[data-selection-id="c1"]');
  await pointer(clip, "pointerdown", 192, 85);
  await pointer(clip, "pointermove", 480, 85);
  expect(get(".zc-insert-line")).not.toBeNull();
  await act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "p" })));
  expect(get(".zc-move-overwrite")).not.toBeNull();
  await act(() => window.dispatchEvent(new KeyboardEvent("keyup", { key: "p" })));
  expect(get(".zc-insert-line")).not.toBeNull();
  await act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "p" })));
  await pointer(clip, "pointerup", 480, 85);
  expect(call).toHaveBeenCalledExactlyOnceWith(
    "edit",
    expect.objectContaining({
      ops: [expect.objectContaining({ op: "move", mode: "overwrite" })],
    }),
  );
});

it("scrolls at the right edge with a stationary pointer and Escape stops the gesture", async () => {
  const frames = new Map<number, FrameRequestCallback>();
  let frameId = 0;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id);
  });
  Object.defineProperty(timeline(), "scrollWidth", { value: 1000 });
  const clip = get('[data-selection-id="c1"]');
  await pointer(clip, "pointerdown", 192, 85);
  await pointer(clip, "pointermove", 496, 85);
  const before = Number.parseInt(clip.style.left, 10);
  const pending = [...frames.values()];
  frames.clear();
  await act(() => {
    for (const callback of pending) callback(0);
  });
  expect(timeline().scrollLeft).toBeCloseTo(32 / 3);
  expect(Number.parseInt(clip.style.left, 10)).toBeGreaterThan(before);
  await act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(frames.size).toBe(0);
  expect(clip.style.left).toBe("96px");
  await pointer(clip, "pointerup", 496, 85);
  expect(call).not.toHaveBeenCalled();
});

it.each([
  ["audio", false, "目标轨道类型与片段不匹配"],
  ["video", true, "请解锁目标轨道后再移动片段"],
] as const)("shows a blocked destination before dropping on a %s track, locked %s", async (kind, locked, reason) => {
  preset = "premiere";
  await act(async () => window.dispatchEvent(new Event("desktop-prefs-changed")));
  project.tracks.push({ id: "target", name: "目标", kind, enabled: true, locked, clips: [] });
  await act(render);
  const clip = get('[data-selection-id="c1"]');
  await pointer(clip, "pointerdown", 192, 85);
  await pointer(clip, "pointermove", 240, 165);
  expect(clip.style.cursor).toBe("not-allowed");
  expect(clip.style.outline).toContain("var(--danger)");
  expect(feedbackOutput()?.textContent).toContain(reason);
  await pointer(clip, "pointerup", 240, 165);
  expect(call).not.toHaveBeenCalled();
});

it.each([false, true])(
  "reassigns a pin by Control–Option click and respects Override Connections (%s)",
  async (override) => {
    const main = project.tracks[0];
    const first = main?.clips[0];
    const second = main?.clips[1];
    if (!main || !first || !second) throw new Error("Missing primary clips");
    const attached = { ...first, id: "manual-pin", timeline_in: { t: "3s" }, timeline_out: { t: "5s" } };
    project = {
      ...project,
      project_id: `pin-test-${override}`,
      tracks: [
        { ...main, clips: [first, { ...second, timeline_in: { t: "4s" }, timeline_out: { t: "6s" } }] },
        { id: "connected", name: "附属声音", kind: "audio", enabled: true, clips: [attached] },
      ],
    };
    await act(render);
    await magneticOn();
    const connection = get('[data-selection-id="manual-pin"]');
    const pin = get('[data-connected-clip="manual-pin"]');
    expect(pin.dataset.connectionParent).toBe("c1");
    expect(pin.hasAttribute("data-highlighted")).toBe(false);
    await pointer(connection, "pointerover", 220, 135);
    expect(pin.hasAttribute("data-highlighted")).toBe(true);
    await pointer(timeline(), "pointerleave", 0, 0);
    expect(pin.hasAttribute("data-highlighted")).toBe(false);
    await act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", ctrlKey: true, altKey: true })));
    expect(pin.hasAttribute("data-highlighted")).toBe(true);
    await act(() => window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt", ctrlKey: true })));
    expect(pin.hasAttribute("data-highlighted")).toBe(false);
    const clickX = 80 + 216;
    await pointer(connection, "pointerdown", clickX, 135, { ctrlKey: true, altKey: true });
    await click(connection, { clientX: clickX, ctrlKey: true, altKey: true });
    expect(get('[data-connected-clip="manual-pin"]').dataset.connectionParent).toBe("c2");
    expect(localStorage.getItem(`zcut.connection:${project.project_id}:manual-pin`)).toBe(
      JSON.stringify({ parent: "c2", offset: "37/25s" }),
    );
    expect(host.textContent).toContain("连接点已移至 00:00:04:12");
    const clip = get('[data-selection-id="c2"]');
    await pointer(clip, "pointerdown", 80 + 210, 85);
    if (override) await act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "`", code: "Backquote" })));
    await pointer(clip, "pointermove", 80 + 100, 85);
    expect(connection.style.left).toBe(override ? "144px" : "48px");
    await pointer(clip, "pointerup", 80 + 100, 85);
    const ops = call.mock.lastCall?.[1].ops;
    expect(ops).toEqual([
      { op: "move", clip_ids: ["c1"], to: "4s", mode: "place", linked: false },
      {
        op: "move",
        clip_ids: override ? ["c2"] : ["c2", "manual-pin"],
        to: override ? "2s" : "1s",
        mode: "place",
        linked: false,
      },
    ]);
    await act(() => window.dispatchEvent(new KeyboardEvent("keyup", { key: "`", code: "Backquote" })));
    localStorage.removeItem(`zcut.connection:${project.project_id}:manual-pin`);
  },
);
