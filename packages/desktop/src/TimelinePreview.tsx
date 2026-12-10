/// <reference types="vite/client" />
// Gesture adaptations: OpenCut-app/opencut-classic, cf5e79e919144200294fb9fed22a222592a0aeea, MIT.
// Includes timeline/controllers/resize-controller.ts (trim preview/discard/commit).
// Copyright 2025-2026 OpenCut. See useTimelineGestures.ts and THIRD_PARTY_NOTICES.md.
// biome-ignore-all lint/suspicious/noArrayIndexKey: Film cells, waveform bars and ruler ticks are fixed geometric slots.

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ClipInspector } from "./ClipInspector.js";
import { ClipMenu, type ClipMenuAnchor } from "./ClipMenu.js";
import { type GainPreview, timelineGain } from "./clipProperties.js";
import { Clip, Icon, IconButton } from "./components.js";
import { DESKTOP_AUTHOR, type ProjectView, type useTimelinePreferences } from "./connection.js";
import { type EditorCommand, type EditorShortcutHandler, useEditorShortcut } from "./editorShortcuts.js";
import {
  planStorylineDelete,
  planStorylineGaps,
  planStorylineMove,
  planStorylineRange,
  planStorylineTrim,
  primaryStoryline,
  resetConnection,
  resolveConnections,
  type StorylinePlan,
  storylineBoundary,
  storylineRows,
} from "./fcpStoryline.js";
import { isPlacementAction, type Placement, placementLabels, storylinePlacement, threePointEdit } from "./media.js";
import { loadMediaResource, type Thumbs, thumbnailStyle, useMediaCache } from "./media-cache.js";
import { positionContextMenu } from "./positionContextMenu.js";
import { layerStyle, PreviewLayer, visibleVideoLayers } from "./preview-layers.js";
import { audioSpans, PreviewMix } from "./preview-mix.js";
import { usePreviewStream } from "./preview-stream.js";
import { previewRates, type ShuttleRate, shuttle } from "./preview-transport.js";
import { useReverseAudio } from "./reverse-audio.js";
import { StorylinePins, useStorylineConnections } from "./StorylinePins.js";
import { SubtitleCanvas } from "./SubtitleCanvas.js";
import { preventPointerSelection } from "./selection.js";
import type { UiState } from "./state.js";
import { subtitleStyleOps } from "./subtitles.js";
import { TrackHead } from "./TrackHead.js";
import {
  add,
  type ClipView,
  type CueView,
  ceil,
  compare,
  contains,
  div,
  floor,
  frameAt,
  frameTime,
  mul,
  numberOf,
  parseRational,
  pixelAt,
  pixelRational,
  pointerFrameTime,
  pointerTime,
  printRational,
  rational,
  rulerTicks,
  seekTarget,
  sourceAt,
  sourceSpeed,
  sub,
  type TrackView,
  timecode,
} from "./timeline.js";
import {
  editPoints,
  markedTimelineRange,
  splitAllAt,
  timelineEdit,
  timelineGaps,
  timelineMarks,
} from "./timelineActions.js";
import { copyClips, pasteOps, planPaste } from "./timelineClipboard.js";
import {
  moveBlockReason,
  moveClipPreview,
  moveCoverage,
  moveGroup,
  moveInsert,
  moveTarget,
  snapEdges,
} from "./timelineMove.js";
import { slideGesture } from "./timelineSlide.js";
import { cueTrimTarget, rollTarget, type TrimEdge, trimTarget } from "./timelineTrim.js";
import {
  fitTimelineScale,
  followPlayheadTarget,
  intervalIndex,
  useTimelineViewport,
  visibleIntervals,
} from "./timelineViewport.js";
import { timelineVisual } from "./timelineVisual.js";
import { useClipGain } from "./useClipGain.js";
import { DropCardPreview, DropGhost, useTimelineDrop } from "./useTimelineDrop.js";
import { useTimelineGestures } from "./useTimelineGestures.js";
import { Wave } from "./Wave.js";

export { Wave } from "./Wave.js";
import "./timeline.css";

if (import.meta.env.DEV && new URLSearchParams(window.location.search).has("timelinePerf")) {
  Object.assign(window, {
    timelinePerf: async (options?: { drops?: number }) => (await import("./timelinePerf.js")).runTimelinePerf(options),
  });
}

let prerollLead = 0.3;

const editReasons: Partial<Record<EditorCommand, string>> = {
  split_at_playhead: "请将播放头移到可切割的片段内",
  split_all_at_playhead: "请将播放头移到可切割的片段内",
  ripple_delete: "请选择片段或标记入出点",
  lift_delete: "请选择片段或标记入出点",
  trim_start_to_playhead: "请选择片段并将播放头移到片段内",
  trim_end_to_playhead: "请选择片段并将播放头移到片段内",
  extend_edit: "请选择剪点",
  nudge_edit_back: "请选择剪点或片段",
  nudge_edit_fwd: "请选择剪点或片段",
  nudge_edit_back10: "请选择剪点或片段",
  nudge_edit_fwd10: "请选择剪点或片段",
  close_all_gaps: "时间线上没有可合拢的空隙",
};

function editCursor(mode: "trim" | "ripple" | "roll" | "slip" | "slide", edge: TrimEdge = "out") {
  const bracket = edge === "in" ? "M15 5H10V19H15" : "M9 5H14V19H9";
  const path = {
    roll: "M9 5H6V19H9M15 5H18V19H15M9 12H15",
    slip: "M4 5V19M20 5V19M7 12H17M10 9L7 12L10 15M14 9L17 12L14 15",
    slide: "M8 6H16V18H8ZM1 12H6M3 10L1 12L3 14M18 12H23M21 10L23 12L21 14",
    trim: bracket,
    ripple: bracket,
  }[mode];
  const film = mode === "ripple" ? '<path d="M2 8V16M5 8V16M19 12H23M21 10L23 12L21 14"/>' : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><g fill="none" stroke="black" stroke-width="4"><path d="${path}"/></g><g fill="none" stroke="white" stroke-width="2"><path d="${path}"/>${film}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 12 12, ew-resize`;
}

const cueKey = (cue: CueView) => `${cue.track_id}:${cue.cue_id}:${cue.piece}:${cue.start}`;

type Config = { port: number; token: string };
export function mediaUrl(config: Config, endpoint: string, id: string, at?: string) {
  const query = new URLSearchParams({ token: config.token, media_id: id, ...(at ? { at } : {}) });
  return `http://127.0.0.1:${config.port}/${endpoint}?${query}`;
}
const Film = memo(function Film({
  clip,
  width,
  scale,
  config,
  first,
  end,
}: {
  clip: ClipView;
  width: number;
  scale: number;
  first: number;
  end: number;
  config: Config | undefined;
}) {
  const film = useRef<HTMLSpanElement>(null);
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const element = film.current;
    if (!element) return;
    const measure = () => setHeight(element.getBoundingClientRect().height);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, []);
  const media = useMediaCache(config, clip.media_id);
  const [thumbs, setThumbs] = useState<Thumbs>();
  const [color, setColor] = useState<string>();
  useEffect(() => {
    let live = true;
    setThumbs(undefined);
    if (config && media?.key && media.thumbs)
      void loadMediaResource(config, media.key, "thumbs.json", (response) => response.json() as Promise<Thumbs>).then(
        (value) => {
          if (live) setThumbs(value);
        },
      );
    return () => {
      live = false;
    };
  }, [config, media?.key, media?.thumbs]);
  useEffect(() => {
    if (!config) return;
    const controller = new AbortController();
    void fetch(mediaUrl(config, "palette", clip.media_id), { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : []))
      .then((colors: string[]) => {
        if (!controller.signal.aborted) setColor(colors[4]);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [config, clip.media_id]);
  const count = Math.max(1, Math.ceil(width / 96));
  const source = (index: number) => {
    const at = printRational(
      add(parseRational(clip.timeline_in.t, true), div(rational(BigInt(index * 96)), pixelRational(scale))),
      true,
    );
    return printRational(sourceAt(clip, at), true);
  };
  return (
    <span ref={film} className="zc-film" aria-hidden="true" style={{ backgroundColor: color }}>
      {Array.from({ length: Math.max(0, end - first) }, (_, offset) => {
        const index = first + offset;
        const time = source(index);
        const other = count > 1 ? source(index + 1 < count ? index + 1 : index - 1) : undefined;
        const gap = other
          ? sub(parseRational(other, true), parseRational(time, true))
          : div(rational(96n), pixelRational(scale));
        const span = gap.numerator < 0n ? mul(gap, rational(-1n)) : gap;
        const fine = Boolean(thumbs && compare(span, parseRational(thumbs.interval, true)) < 0);
        return (
          <span key={index} className="zc-film-frame" style={{ marginLeft: offset === 0 ? first * 96 : 0 }}>
            <span
              style={
                config && media?.fallback
                  ? {
                      backgroundImage: `url("${mediaUrl(config, "thumb", clip.media_id, time)}")`,
                      backgroundSize: "cover",
                      backgroundPosition: "center",
                    }
                  : config && media && thumbs
                    ? thumbnailStyle(config, media.key, thumbs, time, fine, 96, height)
                    : {}
              }
            />
          </span>
        );
      })}
    </span>
  );
});

type DragFeedback = { x: number; y: number; target: string; delta: string; details: string[]; cursor: string };

function DragFeedbackPortal({
  visual,
  reason,
  copyMessage,
}: {
  visual: ReturnType<typeof timelineVisual<DragFeedback>>;
  reason: string | undefined;
  copyMessage: string | undefined;
}) {
  const feedback = useSyncExternalStore(visual.subscribe, visual.read);
  const output = useRef<HTMLOutputElement>(null);
  useLayoutEffect(() => {
    const element = output.current;
    if (!element || !feedback) return;
    const { offsetWidth: width, offsetHeight: height } = element;
    const margin = 8;
    const maxX = window.innerWidth - width - margin;
    const maxY = window.innerHeight - height - margin;
    const x = feedback.x > maxX ? feedback.x - width - 32 : feedback.x;
    const y = feedback.y > maxY ? feedback.y - height - 32 : feedback.y;
    element.style.left = `${Math.max(margin, Math.min(x, maxX))}px`;
    element.style.top = `${Math.max(margin, Math.min(y, maxY))}px`;
  });
  if (!feedback) return null;
  return createPortal(
    <>
      <style>{`body * { cursor: ${feedback.cursor} !important; }`}</style>
      <output ref={output} className="zc-drag-feedback" aria-label="拖动反馈" aria-live="off">
        <span className="zc-drag-timing">
          <strong>{feedback.target}</strong>
          <span>{feedback.delta}</span>
        </span>
        {feedback.details.map((detail) => (
          <span key={detail}>{detail}</span>
        ))}
        {reason && <span>{reason}</span>}
        {copyMessage && <span>{copyMessage}</span>}
      </output>
    </>,
    document.body,
  );
}

type SlidePreview = ReturnType<ReturnType<typeof slideGesture>>;

function SlideClipList({
  visual,
  trackClips,
  render,
}: {
  visual: ReturnType<typeof timelineVisual<SlidePreview>>;
  trackClips: ReadonlyMap<string, ClipView> | undefined;
  render: (preview: SlidePreview | null) => React.ReactNode;
}) {
  const preview = useSyncExternalStore(visual.subscribe, () => {
    const next = visual.read();
    return next && [...next.clips.keys()].some((id) => trackClips?.has(id)) ? next : null;
  });
  return render(preview);
}

export function TimelinePreview({
  preferences,
  project,
  state,
  update,
  config,
  call,
  error,
  errorDetail,
  dragging,
  readOnly = false,
  revisionControlsTarget,
  clipInspectorTarget,
  onOpenClipInspector,
  viewerTarget,
  viewerOnly = false,
  hideTimeline = false,
  hideViewer = false,
  onOpenSettings,
  placement = "av",
  onPlacementChange,
  onEditSubtitle,
  subtitlePreview,
  onSubtitleStyle,
  aiChanges,
}: {
  preferences: ReturnType<typeof useTimelinePreferences>;
  aiChanges?: ReturnType<typeof import("./aiTimeline.js").aiTimelineChanges> | undefined;
  onEditSubtitle?: (cue: CueView) => void;
  subtitlePreview?: { fields: Partial<import("./timeline.js").StyleView>; cue_ids?: string[] | undefined } | undefined;
  onSubtitleStyle?: (
    cue: import("./timeline.js").CueView,
    patch: Partial<import("./timeline.js").StyleView>,
    commit: boolean,
  ) => void;
  readOnly?: boolean;
  revisionControlsTarget?: HTMLElement | null;
  clipInspectorTarget?: HTMLElement | null;
  onOpenClipInspector?: () => void;
  viewerTarget?: HTMLElement | null;
  viewerOnly?: boolean;
  hideTimeline?: boolean;
  hideViewer?: boolean;
  onOpenSettings?: (page?: "预览与缓存") => void;
  placement?: Placement;
  onPlacementChange?: (value: Placement) => void;
  project: ProjectView | null;
  state: UiState;
  update: (state: UiState) => void;
  config: Config | undefined;
  call: (verb: string, request: Record<string, unknown>) => Promise<unknown>;
  error: string | null;
  errorDetail?: string | undefined;
  dragging: React.MutableRefObject<boolean>;
}) {
  const [subtitleDraft, setSubtitleDraft] = useState<Partial<import("./timeline.js").StyleView> | null>(null);
  const [scale, setScale] = useState(48);
  const [fittedWidth, setFittedWidth] = useState<number | null>(null);
  const setManualScale = useCallback((next: number) => {
    setFittedWidth(null);
    setScale(next);
  }, []);
  const [abRoll, setAbRoll] = useState(() => {
    try {
      return localStorage.getItem("zcut.timelineView") === "ab-roll";
    } catch {
      return false;
    }
  });
  const changeTrackView = (ab: boolean) => {
    setAbRoll(ab);
    setBladeHover(null);
    try {
      localStorage.setItem("zcut.timelineView", ab ? "ab-roll" : "all");
    } catch {
      // The current view is still usable with browser storage disabled.
    }
  };
  const [followPlayhead, setFollowPlayhead] = useState(false);
  const followRef = useRef(followPlayhead);
  followRef.current = followPlayhead;
  const followScrollAt = useRef(-Infinity);
  const [previewGuides, setPreviewGuides] = useState(false);
  const [positionTool, setPositionTool] = useState(false);
  const [movePreview, setMovePreview] = useState<{
    ids: string[];
    anchor: string;
    reason: string | null;
    coverage: ReturnType<typeof moveCoverage>;
    y: number;
    story?: StorylinePlan | null;
    insertAt?: string | null;
    target: ReturnType<typeof moveTarget> & { insert?: NonNullable<ReturnType<typeof moveInsert>>["insert"] };
  } | null>(null);
  const clipboard = useRef<ReturnType<typeof copyClips>>([]);
  const [clipboardStatus, setClipboardStatus] = useState<string | null>(null);
  const [copyPreview, setCopyPreview] = useState<ReturnType<typeof planPaste> | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The clipboard belongs to the open project path.
  useEffect(() => {
    clipboard.current = [];
    setClipboardStatus(null);
    setCopyPreview(null);
  }, [state.project]);
  const [trimPreview, setTrimPreview] = useState<
    (ReturnType<typeof trimTarget> & { edge: TrimEdge; following?: ClipView[]; story?: StorylinePlan | null }) | null
  >(null);
  const [slideVisual] = useState(timelineVisual<SlidePreview>);
  const [metaKey, setMetaKey] = useState(false);
  const [dragFeedback] = useState(timelineVisual<DragFeedback>);
  const setDragFeedback = dragFeedback.set;
  useEffect(() => {
    const modifiers = (event: KeyboardEvent) => setMetaKey(event.metaKey);
    const reset = () => setMetaKey(false);
    window.addEventListener("keydown", modifiers);
    window.addEventListener("keyup", modifiers);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", modifiers);
      window.removeEventListener("keyup", modifiers);
      window.removeEventListener("blur", reset);
    };
  }, []);
  const [cuePreview, setCuePreview] = useState<{
    cue: CueView;
    edge: TrimEdge;
    target: NonNullable<ReturnType<typeof cueTrimTarget>>;
  } | null>(null);
  const [markerSelection, selectMarker] = useState<{ path: string | null; id: string } | null>(null);
  const [markerDraft, setMarkerDraft] = useState<{ path: string | null; id: string; text: string } | null>(null);
  const [timelineMenu, setTimelineMenu] = useState<{
    path: string | null;
    x: number;
    y: number;
    element: HTMLElement;
    gap?: NonNullable<UiState["gap"]>;
    markerId?: string;
  } | null>(null);
  const menuRef = useRef<HTMLFieldSetElement>(null);
  const [cueMenu, setCueMenu] = useState<{ cue: CueView; x: number; y: number; element: HTMLElement } | null>(null);
  const cueMenuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = cueMenu ?? timelineMenu;
    const element = cueMenu ? cueMenuRef.current : menuRef.current;
    if (!menu || !element) return;
    const place = () => positionContextMenu(element, menu);
    place();
    (element.querySelector<HTMLButtonElement>("button:not(:disabled)") ?? element).focus({ preventScroll: true });
    const dismiss = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]")) return;
        event.preventDefault();
        (menu.element.closest<HTMLElement>("button,[tabindex]") ?? menu.element).focus({ preventScroll: true });
      } else if (event.target instanceof Node && element.contains(event.target)) return;
      setTimelineMenu(null);
      setCueMenu(null);
    };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("keydown", dismiss);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("keydown", dismiss);
      window.removeEventListener("resize", place);
    };
  }, [cueMenu, timelineMenu]);
  const gestures = useTimelineGestures({
    clickPlayhead: (x) =>
      preset === "fcp" && (tool === "select" || positionTool) ? timelinePoint(x, skimming && snap)?.to : undefined,
    project,
    state,
    update,
    dragging,
    scale,
    setScale: setManualScale,
    clipDrag: (event, element) => {
      if (!project || busy || readOnly) return;
      if (tool === "slip" || tool === "slide") {
        const clip = project.tracks
          .filter((track) => track.kind !== "subtitle")
          .flatMap((track) => track.clips)
          .find((clip) => clip.id === element.dataset.selectionId);
        if (!clip) return;
        const plan = slideGesture(project, clip, tool);
        const originals =
          tool === "slide"
            ? new Map(project.tracks.flatMap((track) => track.clips.map((item) => [item.id, item] as const)))
            : undefined;
        let previousSlide: ReturnType<typeof plan> | undefined;
        const origin = event.clientX;
        const scroll = gestures.scroller.current?.scrollLeft ?? 0;
        const calculate = (x: number) =>
          plan(x - origin + (gestures.scroller.current?.scrollLeft ?? 0) - scroll, scale);
        const reset = () => {
          slideVisual.set(null);
          setDragFeedback(null);
        };
        return {
          edgeScroll: tool === "slide",
          move: (event: { clientX: number; clientY: number }) => {
            const target = calculate(event.clientX);
            if (
              !previousSlide ||
              compare(target.by, previousSlide.by) !== 0 ||
              target.blocked !== previousSlide.blocked
            ) {
              previousSlide = target;
              slideVisual.set(target);
            }
            const result = target.clips.get(clip.id) ?? clip;
            const media = project.media.find((media) => media.id === clip.media_id);
            const source = {
              ...project,
              edit_rate: media?.video?.rate ?? project.edit_rate,
              drop_frame: media?.start_timecode?.includes(";") ?? false,
              start_timecode: media?.start_timecode ?? "00:00:00:00",
            };
            const details =
              tool === "slip"
                ? [`源入点 ${timecode(result.source_in.t, source)} / 源出点 ${timecode(result.source_out.t, source)}`]
                : [...target.clips.values()].flatMap((item) => {
                    const original = originals?.get(item.id);
                    if (
                      !original ||
                      item.id === clip.id ||
                      (clip.occurrence_id && original.occurrence_id === clip.occurrence_id)
                    )
                      return [];
                    return [
                      ...(original.timeline_out.t === item.timeline_out.t
                        ? []
                        : [`左侧出点 ${timecode(item.timeline_out.t, project)}`]),
                      ...(original.timeline_in.t === item.timeline_in.t
                        ? []
                        : [`右侧入点 ${timecode(item.timeline_in.t, project)}`]),
                    ];
                  });
            feedback(
              event,
              tool === "slip" ? result.source_in.t : result.timeline_in.t,
              target.by,
              [],
              editCursor(tool),
              [...new Set(details), ...(target.reason ? [target.reason] : [])],
            );
          },
          end: (event: React.PointerEvent<HTMLElement>, moved: boolean) => {
            reset();
            if (!moved) return;
            const { by } = calculate(event.clientX);
            if (by.numerator !== 0n)
              void write("edit", tool === "slip" ? "滑动内容" : "滑动片段", [
                { op: tool, clip_id: clip.id, by: printRational(by, true) },
              ]);
          },
          cancel: reset,
        };
      }
      if (tool !== "select" && tool !== "roll") return;
      if ((event.target as Element).closest(".zc-clip-trim-disabled")) return;
      const id = element.dataset.selectionId;
      const edge = (event.target as Element).closest<HTMLElement>("[data-trim-edge]")?.dataset.trimEdge as
        | TrimEdge
        | undefined;
      if (element.dataset.cueKey) {
        const cue = project.cues.find((cue) => cueKey(cue) === element.dataset.cueKey);
        if (!cue || !edge || tool !== "select") return;
        const origin = Math.round(event.clientX);
        const scroll = gestures.scroller.current?.scrollLeft ?? 0;
        const calculate = (point: { clientX: number }) =>
          cueTrimTarget(
            project,
            cue,
            edge,
            Math.round(point.clientX) - origin + Math.round((gestures.scroller.current?.scrollLeft ?? 0) - scroll),
            scale,
            snapRef.current,
            seekTarget(project, project.cues, latest.current.state.playhead),
          );
        return {
          move: (point) => {
            const target = calculate(point);
            if (!target) return;
            setCuePreview((previous) =>
              previous?.target.to === target.to && previous.target.line === target.line
                ? previous
                : { cue, edge, target },
            );
            const cut = parseRational(target.to, true);
            feedback(
              point,
              target.to,
              sub(cut, parseRational(edge === "in" ? cue.start : cue.end, true)),
              [],
              "ew-resize",
            );
          },
          end: (point, moved) => {
            setCuePreview(null);
            setDragFeedback(null);
            if (!moved) return;
            const target = calculate(point);
            if (target && target.to !== (edge === "in" ? cue.start : cue.end))
              void write("edit", "调整字幕时间", [target.op]);
          },
          cancel: () => {
            setCuePreview(null);
            setDragFeedback(null);
          },
        };
      }
      const track = project.tracks.find(
        (track) => track.kind !== "subtitle" && track.clips.some((clip) => clip.id === id),
      );
      if (!id || !track || track.locked) return;
      if (edge && tool === "roll") {
        const anchor = track.clips.find((clip) => clip.id === id);
        const at = edge === "in" ? anchor?.timeline_in.t : anchor?.timeline_out.t;
        const point = points.find((point) => point.track_id === track.id && point.at === at);
        const left = track.clips.find((clip) => clip.id === point?.clip_id);
        if (left) return rollDrag(event, left, point);
      }
      if (edge) {
        const anchor = track.clips.find((clip) => clip.id === id);
        if (!anchor || anchor.time_map || anchor.speed === "map") return;
        const origin = Math.round(event.clientX);
        const scroll = gestures.scroller.current?.scrollLeft ?? 0;
        const calculate = (point: { clientX: number; altKey: boolean; metaKey: boolean }) => {
          const ripple = dragMagnetic(point.metaKey, track.id);
          const override = gestures.overrideConnections.current;
          const linked = !point.altKey && (preset !== "fcp" || (!override && track.id === primary?.id));
          const target = trimTarget(
            project,
            anchor,
            edge,
            linked,
            Math.round(point.clientX) - origin + Math.round((gestures.scroller.current?.scrollLeft ?? 0) - scroll),
            scale,
            snapRef.current,
            seekTarget(project, project.cues, latest.current.state.playhead),
            ripple,
          );
          const story =
            primary && ripple && !target.blocked
              ? planStorylineTrim(project, primary, anchor, edge, target.to, pins, override, !point.altKey)
              : null;
          return { ...target, ripple, story, linked, ...(story?.error && { blocked: true, reason: story.error }) };
        };
        let previewKey: string | undefined;
        return {
          move: (point) => {
            const target = calculate(point);
            const key = JSON.stringify([
              target.to,
              target.line,
              target.blocked,
              point.altKey,
              point.metaKey,
              gestures.overrideConnections.current,
            ]);
            if (previewKey !== key) {
              previewKey = key;
              setTrimPreview({ ...target, edge });
            }
            const to = parseRational(target.to, true);
            feedback(
              point,
              target.to,
              sub(to, parseRational(edge === "in" ? anchor.timeline_in.t : anchor.timeline_out.t, true)),
              [
                edge === "in"
                  ? sub(parseRational(anchor.timeline_out.t, true), to)
                  : sub(to, parseRational(anchor.timeline_in.t, true)),
              ],
              editCursor(target.ripple ? "ripple" : "trim", edge),
            );
          },
          end: (point, moved) => {
            setTrimPreview(null);
            setDragFeedback(null);
            if (!moved) return;
            const result = calculate(point);
            if (result.blocked) {
              setWriteError(result.reason);
              setWriteErrorDetail(undefined);
              return;
            }
            if (result.to === (edge === "in" ? anchor.timeline_in.t : anchor.timeline_out.t)) return;
            void write(
              "edit",
              edge === "in" ? "修剪片段入点" : "修剪片段出点",
              result.story?.ops ?? [
                {
                  op: "trim",
                  clip_id: id,
                  edge,
                  to: result.to,
                  ripple: result.ripple,
                  linked: result.linked,
                },
              ],
            );
          },
          cancel: () => {
            setTrimPreview(null);
            setDragFeedback(null);
          },
        };
      }
      if (tool !== "select") return;
      const group = moveGroup(project, state.selected, id, preset !== "fcp");
      if (project.tracks.some((track) => track.locked && track.clips.some((clip) => group.moving.includes(clip))))
        return;
      const origin = Math.round(event.clientX);
      const scroll = gestures.scroller.current?.scrollLeft ?? 0;
      const lane = element.closest<HTMLElement>(".zc-track-lane");
      const calculate = (event: { clientX: number; clientY: number; metaKey: boolean; altKey: boolean }) => {
        const targetLane = [...(gestures.scroller.current?.querySelectorAll<HTMLElement>(".zc-track-lane") ?? [])].find(
          (lane) => {
            const rect = lane.getBoundingClientRect();
            return event.clientY >= rect.top && event.clientY < rect.bottom;
          },
        );
        const target = moveTarget(
          project,
          group,
          Math.round(event.clientX) - origin + Math.round((gestures.scroller.current?.scrollLeft ?? 0) - scroll),
          scale,
          snapRef.current,
          seekTarget(project, project.cues, latest.current.state.playhead),
        );
        const trackId = targetLane?.dataset.trackId ?? track.id;
        const destination = project.tracks.find((row) => row.id === trackId);
        const primaryMove = primary && (track.id === primary.id || trackId === primary.id);
        const magnetic =
          !event.altKey &&
          (dragMagnetic(event.metaKey, trackId) || (!!primaryMove && dragMagnetic(event.metaKey, track.id)));
        const duplicate = event.altKey;
        const pointer = div(
          rational(
            BigInt(Math.max(0, Math.round(event.clientX - ((targetLane ?? lane)?.getBoundingClientRect().left ?? 0)))),
          ),
          pixelRational(scale),
        );
        const y = targetLane && lane ? targetLane.getBoundingClientRect().top - lane.getBoundingClientRect().top : 0;
        if (primary && primaryMove && !duplicate) {
          const anchor = group.requested.find((clip) => clip.id === id);
          const ids = group.requested.map((clip) => clip.id);
          const cross =
            trackId !== track.id && anchor && destination ? { clip: anchor, track: destination } : undefined;
          const boundary =
            magnetic && trackId === primary.id
              ? storylineBoundary(primary, printRational(pointer, true), ids)
              : target.to;
          const overwrite =
            !magnetic && trackId === primary.id && moveCoverage(project, group, target.delta, id, trackId).length > 0;
          const reason = cross ? moveBlockReason(project, group, target, id, trackId, "overwrite") : null;
          const story = reason
            ? null
            : planStorylineMove(
                project,
                primary,
                ids,
                boundary,
                pins,
                gestures.overrideConnections.current,
                magnetic,
                cross,
                overwrite,
              );
          const final = story?.at ?? target.to;
          return {
            target: { ...target, to: boundary, delta: sub(parseRational(final, true), group.earliest) },
            insertAt: magnetic && trackId === primary.id ? final : null,
            story,
            reason: reason ?? story?.error ?? null,
            mode: magnetic ? ("insert" as const) : overwrite ? ("overwrite" as const) : ("place" as const),
            coverage: overwrite ? moveCoverage(project, group, target.delta, id, trackId) : [],
            trackId,
            y,
            duplicate,
          };
        }
        const insertion = magnetic ? moveInsert(project, group, target, id, trackId, pointer) : null;
        const coverage =
          magnetic || duplicate || preset === "fcp" ? [] : moveCoverage(project, group, target.delta, id, trackId);
        const mode = magnetic ? "insert" : coverage.length ? "overwrite" : "place";
        const reason = duplicate ? null : moveBlockReason(project, group, insertion ?? target, id, trackId, mode);
        return {
          target: reason ? target : (insertion ?? target),
          story: null,
          insertAt: null,
          reason,
          mode,
          coverage: reason ? [] : coverage,
          trackId,
          y,
          duplicate,
        };
      };
      const movingIds = group.moving.map((clip) => clip.id);
      const anchor = group.moving.find((clip) => clip.id === id);
      let copies: ReturnType<typeof copyClips> | undefined;
      let previewKey: string | undefined;
      const duplicate = (result: ReturnType<typeof calculate>) => {
        copies ??= copyClips(
          project,
          group.moving.map((clip) => clip.id),
        );
        return planPaste(project, copies, result.target.to, magnetic, { drag: { anchor: id, track: result.trackId } });
      };
      return {
        edgeScroll: true,
        move: (event) => {
          const preview = calculate(event);
          const key = JSON.stringify([
            preview.target.to,
            preview.target.line,
            printRational(preview.target.delta, true),
            "insert" in preview.target,
            preview.trackId,
            preview.y,
            preview.mode,
            preview.reason,
            preview.duplicate,
            gestures.overrideConnections.current,
          ]);
          const copy = preview.duplicate ? duplicate(preview) : null;
          if (anchor) {
            const start = parseRational(anchor.timeline_in.t, true);
            const copied = copy?.placements
              ?.flatMap(({ items }) => items)
              .find((item) => item.clip.id === anchor.id)?.target;
            const finalStart = copied ? parseRational(copied.timeline_in.t, true) : add(start, preview.target.delta);
            feedback(
              event,
              printRational(finalStart, true),
              sub(finalStart, start),
              [sub(parseRational(anchor.timeline_out.t, true), start)],
              preview.reason || copy?.error
                ? "not-allowed"
                : preview.duplicate || preview.mode === "insert"
                  ? "copy"
                  : "grabbing",
            );
          }
          if (previewKey === key) return;
          previewKey = key;
          setCopyPreview(copy);
          setMovePreview(
            preview.duplicate
              ? null
              : {
                  ids: movingIds,
                  anchor: id,
                  reason: preview.reason,
                  coverage: preview.coverage,
                  y: preview.y,
                  target: preview.target,
                  story: preview.reason ? null : preview.story,
                  insertAt: preview.reason ? null : preview.insertAt,
                },
          );
        },
        end: (event, moved) => {
          setMovePreview(null);
          setCopyPreview(null);
          setDragFeedback(null);
          if (!moved || latest.current.state.project !== state.project) return;
          const result = calculate(event);
          if (result.duplicate) {
            paste(duplicate(result));
            return;
          }
          if (result.reason) {
            setWriteError(result.reason);
            setWriteErrorDetail(undefined);
            return;
          }
          if (result.story && !result.story.ops.length) return;
          void write(
            "edit",
            "移动片段",
            result.story?.ops ?? [
              {
                op: "move",
                clip_ids: group.requested.map((clip) => clip.id),
                to: result.target.to,
                mode: result.mode,
                ...(preset === "fcp" && { linked: false }),
                ...(result.trackId !== track.id ? { track_id: result.trackId } : {}),
              },
            ],
          );
        },
        cancel: () => {
          setCopyPreview(null);
          setMovePreview(null);
          setDragFeedback(null);
        },
      };
    },
  });
  const [tool, setTool] = useState("select");
  const temporaryTool = useRef<{ key: string; previous: string; started: number; used: boolean } | null>(null);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [bladeHover, setBladeHover] = useState<{ id: string; x: number; shift: boolean; alt: boolean } | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [writeErrorDetail, setWriteErrorDetail] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [clipMenu, setClipMenu] = useState<(ClipMenuAnchor & { path: string | null; ids: string[] }) | null>(null);
  const applyGain = useClipGain();
  const [gainPreview, setGainPreview] = useState<GainPreview | null>(null);
  const clipBlocked = readOnly ? "返回当前工程后编辑片段" : busy ? "等待当前编辑完成" : undefined;

  const { keymap, preset, snap, magnetic, skimming, trackHeight, trackHeights, setUi } = preferences;
  const [resizedTrack, setResizedTrack] = useState<{ key: string; height: number } | null>(null);
  const snapRef = useRef(snap);
  snapRef.current = snap;
  const primary = preset === "fcp" && !viewerOnly && project ? primaryStoryline(project) : undefined;
  const connections = useStorylineConnections(primary ? project : null);
  const pins = useMemo(
    () => (primary && project ? resolveConnections(project, connections.manual ?? new Map(), primary) : new Map()),
    [project, project?.tracks.length, primary, connections.manual],
  );
  const clipOwners = useMemo(
    () =>
      new Map(
        project?.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, { clip, track: track.id }] as const)),
      ),
    [project],
  );
  function dragMagnetic(meta: boolean, track?: string) {
    return preset === "fcp"
      ? magnetic && !positionTool && !gestures.positionKey.current && track === primary?.id && !!primary
      : meta
        ? !magnetic
        : magnetic;
  }
  function feedback(
    point: { clientX: number; clientY: number },
    target: string,
    delta: ReturnType<typeof rational>,
    durations: ReturnType<typeof rational>[],
    cursor: string,
    details?: string[],
  ) {
    if (!project) return;
    const elapsed = { ...project, start_timecode: "00:00:00:00" };
    const negative = delta.numerator < 0n;
    const absolute = negative ? mul(delta, rational(-1n)) : delta;
    const suffix = `${frameAt(printRational(absolute, true), project.edit_rate)} 帧`;
    setDragFeedback({
      x: point.clientX + 16,
      y: point.clientY + 20,
      cursor,
      target: timecode(target, project),
      delta: `Δ ${negative ? "−" : "+"}${timecode(printRational(absolute, true), elapsed)} · ${suffix}`,
      details:
        details ??
        (durations.length
          ? [`时长 ${durations.map((duration) => timecode(printRational(duration, true), elapsed)).join(" / ")}`]
          : []),
    });
  }
  function rollDrag(
    event: React.PointerEvent<HTMLElement>,
    left: ClipView,
    point?: ReturnType<typeof editPoints>[number],
  ) {
    if (!project) return {};
    const origin = Math.round(event.clientX);
    const scroll = gestures.scroller.current?.scrollLeft ?? 0;
    const calculate = (point: { clientX: number }) =>
      rollTarget(
        project,
        left,
        Math.round(point.clientX) - origin + Math.round((gestures.scroller.current?.scrollLeft ?? 0) - scroll),
        scale,
        snapRef.current,
        seekTarget(project, project.cues, latest.current.state.playhead),
      );
    const reset = () => {
      setTrimPreview(null);
      setDragFeedback(null);
    };
    return {
      move: (event: { clientX: number; clientY: number }) => {
        const target = calculate(event);
        setTrimPreview({ ...target, edge: "out" });
        const to = parseRational(target.to, true);
        feedback(
          event,
          target.to,
          sub(to, parseRational(left.timeline_out.t, true)),
          [
            sub(to, parseRational(left.timeline_in.t, true)),
            ...target.following.slice(0, 1).map((right) => sub(parseRational(right.timeline_out.t, true), to)),
          ],
          editCursor("roll"),
        );
      },
      end: (event: React.PointerEvent<HTMLElement>, moved: boolean) => {
        reset();
        if (!moved) return;
        const target = calculate(event);
        if (target.blocked) {
          setWriteError(target.reason);
          setWriteErrorDetail(undefined);
          return;
        }
        if (target.to !== left.timeline_out.t)
          void write("edit", "拖动剪点", [{ op: "roll", clip_id: left.id, edge: "out", to: target.to }]).then((ok) => {
            if (ok && point) updateRollSelection(point, target.to);
          });
      },
      cancel: reset,
    };
  }
  const [playbackRate, setPlaybackRate] = useState<ShuttleRate>(1);
  const [previewMuted, setPreviewMuted] = useState(false);
  const videos = useRef<(HTMLVideoElement | null)[]>([]);
  const activeVideo = useRef(0);
  const [visibleVideo, setVisibleVideo] = useState(0);
  const topPlayback = useRef({ time: 0, steady: false });
  const failedPreroll = useRef<string>();
  const preroll = useRef<{
    clip: ClipView;
    element: HTMLVideoElement;
    running: boolean;
    outgoing: ClipView;
    heldAt: number | null;
    prepare: () => void;
    cancel: () => void;
  } | null>(null);
  const discardPreroll = useCallback((reason?: string) => {
    failedPreroll.current = reason ? (preroll.current?.outgoing.id ?? lastClip.current) : undefined;
    const lower = videos.current[1 - activeVideo.current];
    if (lower) lower.dataset.prerollState = reason ? `fallback:${reason}` : "idle";
    if (reason) {
      const top = videos.current[activeVideo.current];
      if (top) top.dataset.prerollFallback = reason;
    }
    if (preroll.current) {
      preroll.current.element.pause();
      preroll.current.element.muted = true;
    }
    preroll.current?.cancel();
    preroll.current = null;
  }, []);
  const resetTopPlayback = (element: HTMLVideoElement) => {
    if (element !== videos.current[activeVideo.current]) return;
    topPlayback.current = { time: element.currentTime, steady: false };
  };
  const pauseOriginal = useCallback(() => {
    discardPreroll();
    for (const video of videos.current) {
      video?.pause();
      if (video) video.muted = true;
    }
  }, [discardPreroll]);
  const playhead = useRef<HTMLDivElement>(null);
  const clock = useRef<HTMLOutputElement>(null);
  const playbackAt = useRef<string | null>(null);
  const subtitleAt = useRef<string | null>(null);
  const lastClip = useRef<string | undefined>(undefined);
  const latest = useRef({ state, project });
  latest.current = { state, project };
  const at = project ? seekTarget(project, project.cues, state.playhead) : "0s";
  const drop = useTimelineDrop({
    enabled: !!onPlacementChange && !viewerOnly && !hideTimeline,
    readOnly,
    dragging,
    scroller: gestures.scroller,
    project,
    state,
    placement,
    scale,
    playhead: at,
    snap,
    magnetic: magnetic && !positionTool,
    preset,
    pins,
    position: gestures.positionKey,
    override: gestures.overrideConnections,
    call,
  });
  const skimTarget =
    skimming && hoverX !== null && !state.playing && !dragging.current && !viewerOnly ? timelinePoint(hoverX) : null;
  const previewAt = skimTarget?.to ?? at;
  const firstTrack = project?.tracks.find(
    (track) =>
      (track.kind === "video" || (viewerOnly && track.kind === "audio")) &&
      track.enabled &&
      track.clips.some((clip) => clip.enabled),
  );
  const layers = viewerOnly ? [] : visibleVideoLayers(project, previewAt);
  const primaryLayer = layers[0];
  const top = viewerOnly ? firstTrack : primaryLayer?.track;
  const clip = viewerOnly ? firstTrack?.clips.find((clip) => clip.enabled) : primaryLayer?.clip;
  const points = useMemo(() => (project ? editPoints(project) : []), [project]);
  const gaps = useMemo(
    () => (project ? timelineGaps(primary ? { ...project, tracks: [primary] } : project) : []),
    [project, primary],
  );
  const reviewMarkers = useMemo(
    () =>
      project?.markers
        .filter((marker) => marker.kind === "review")
        .sort((a, b) => compare(parseRational(a.at.t, true), parseRational(b.at.t, true))) ?? [],
    [project],
  );
  const selectedPoint = state.edit_point;
  const detachedClip = selectedPoint?.clip_id
    ? project?.tracks
        .find((track) => track.id === selectedPoint.track_id)
        ?.clips.find((clip) => clip.id === selectedPoint.clip_id)
    : undefined;
  const seams =
    detachedClip &&
    selectedPoint &&
    !points.some((point) => point.track_id === selectedPoint.track_id && point.at === selectedPoint.at)
      ? [...points, { ...selectedPoint, clip_id: detachedClip.id, right_id: detachedClip.id }]
      : points;
  const boundaries = useMemo(() => {
    if (!project) return [];
    return [
      ...project.tracks.flatMap((track) =>
        track.enabled && track.kind === "video"
          ? track.clips.flatMap((item) => (item.enabled ? [item.timeline_in.t, item.timeline_out.t] : []))
          : [],
      ),
      ...project.cues.flatMap((cue) => [cue.start, cue.end]),
    ].map((time) => ceil(mul(parseRational(time, true), parseRational(project.edit_rate))));
  }, [project]);
  const media = viewerOnly ? project?.media.find((item) => item.id === clip?.media_id) : primaryLayer?.media;
  const activeGainPreview = gainPreview?.ids.every((id) => state.selected.includes(id)) ? gainPreview : null;
  const gain = viewerOnly ? timelineGain(project, clip, previewAt, activeGainPreview) : 0;
  const soloAudioTrackIds = state.soloAudioTrackIds;
  const spans = useMemo(
    () => audioSpans(project?.tracks ?? [], new Set(soloAudioTrackIds)),
    [project, soloAudioTrackIds],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: Media IDs are scoped to the open project.
  const mix = useMemo(
    () =>
      config && !viewerOnly && !hideViewer
        ? new PreviewMix((id, index) => `${mediaUrl(config, "media-audio", id)}&chunk=${index}`)
        : undefined,
    [config, viewerOnly, hideViewer, state.project],
  );
  const latestGainPreview = useRef(activeGainPreview);
  latestGainPreview.current = activeGainPreview;
  const mixPlaying = state.playing && playbackRate > 0 && !previewMuted;
  const mixOptions = useRef({ spans, playing: mixPlaying });
  mixOptions.current = { spans, playing: mixPlaying };
  useEffect(() => () => mix?.dispose(), [mix]);
  useEffect(() => {
    mix?.warm(spans, parseRational(at, true));
  }, [mix, spans, at]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Cancel scheduled nodes when the set of audio spans changes.
  useEffect(() => {
    if (mixPlaying) mix?.resume();
    return () => mix?.stop();
  }, [mix, mixPlaying, spans, playbackRate]);
  const speed = clip ? sourceSpeed(clip, previewAt) : 0;
  const source = clip ? sourceAt(clip, previewAt) : rational(0n);
  const src = config && clip ? mediaUrl(config, "media", clip.media_id) : undefined;
  const {
    video: streamVideo,
    visible: streamVisible,
    preparing: streamPreparing,
    active: streamActive,
    sample: sampleStream,
    cacheStatus,
  } = usePreviewStream({
    project,
    top: firstTrack,
    path: viewerOnly || readOnly ? null : state.project,
    config,
    call,
    enabled: state.playing && playbackRate === 1 && !hideViewer && !viewerOnly && !readOnly && !dragging.current,
    at,
    playbackAt,
    prepare: pauseOriginal,
  });
  useReverseAudio(
    !viewerOnly || media?.kind === "image" ? undefined : src,
    clip?.id,
    numberOf(source),
    speed * playbackRate,
    state.playing && viewerOnly && !previewMuted && !hideViewer,
    gain,
    setWriteError,
  );
  const seek = (target: string) => {
    if (!project) return;
    const value =
      compare(parseRational(target, true), parseRational(project.duration.t, true)) > 0 ? project.duration.t : target;
    update({ ...latest.current.state, playhead: { at: value } });
  };
  useEffect(() => {
    if (!project) return;
    const target = seekTarget(project, project.cues, state.playhead);
    if (!("at" in state.playhead)) update({ ...latest.current.state, playhead: { at: target } });
    if (dragging.current || (state.playing && target === playbackAt.current)) return;
    const head = playhead.current;
    const scroller = gestures.scroller.current;
    if (head?.offsetLeft && scroller?.clientWidth) {
      const label = scroller.querySelector(".zc-ruler-corner")?.getBoundingClientRect().width ?? 0;
      const x = head.offsetLeft;
      if (x < scroller.scrollLeft + label) scroller.scrollLeft = x - label;
      else if (x > scroller.scrollLeft + scroller.clientWidth) scroller.scrollLeft = x - scroller.clientWidth;
    }
  }, [project, state.playhead, state.playing, update, dragging, gestures.scroller]);
  useEffect(() => {
    if (hideViewer || !state.playing || !project) return;
    subtitleAt.current = seekTarget(project, project.cues, latest.current.state.playhead);
    let started = performance.now();
    let previous = seekTarget(project, project.cues, latest.current.state.playhead);
    let start = parseRational(previous, true);
    const editRate = parseRational(project.edit_rate);
    const frameDuration = numberOf(div(rational(1n), editRate));
    const speed = rational(BigInt(playbackRate * 2), 2n);
    const scroller = gestures.scroller.current;
    const corner = scroller?.querySelector(".zc-ruler-corner");
    let published = performance.now();
    let animation = 0;
    const tick = (now: number) => {
      const current = latest.current;
      if (!current.project || !current.state.playing) return;
      const target = seekTarget(project, project.cues, current.state.playhead);
      if (target !== previous) {
        started = now;
        start = parseRational(target, true);
        mix?.stop();
        discardPreroll();
      }
      if (dragging.current) discardPreroll();
      const elapsed = rational(BigInt(Math.max(0, Math.round((now - started) * 1000))), 1_000_000n);
      let exact = add(start, mul(speed, elapsed));
      let mixReady = true;
      const active =
        preroll.current?.outgoing ??
        top?.clips.find((item) => item.enabled && contains(item.timeline_in.t, item.timeline_out.t, target));
      const element = videos.current[activeVideo.current];
      const playback = topPlayback.current;
      if (element) {
        if (element.paused || element.seeking || element.readyState < 2) playback.steady = false;
        else if (element.currentTime > playback.time) playback.steady = true;
        playback.time = element.currentTime;
      }
      const outgoingRate = active ? sourceSpeed(active, active.timeline_in.t) * playbackRate : 0;
      const native =
        active &&
        active.speed !== "map" &&
        playbackRate > 0 &&
        outgoingRate >= 0.0625 &&
        outgoingRate <= 16 &&
        project.media.find((item) => item.id === active.media_id)?.kind !== "image";
      // Let decoding/buffering drive forward playback instead of seeking to catch a wall clock.
      if (native && element && element.readyState >= 2 && !element.seeking && lastClip.current === active.id) {
        const decoded = rational(BigInt(Math.round(element.currentTime * 1_000_000)), 1_000_000n);
        const first = parseRational(active.timeline_in.t, true);
        exact = add(first, div(sub(decoded, parseRational(active.source_in.t, true)), parseRational(active.speed)));
        if (compare(exact, first) < 0) exact = first;
        mixReady = !element.paused && !element.ended && playback.steady;
      } else if (native) {
        exact = parseRational(target, true);
        mixReady = false;
      }
      const streamed = !dragging.current ? sampleStream(target) : null;
      if (streamed !== null) {
        exact = parseRational(streamed, true);
        const stream = streamVideo.current;
        mixReady = !!stream && !stream.paused && !stream.seeking && !stream.ended && stream.readyState >= 3;
      } else if (streamActive.current) mixReady = false;
      const frame = (playbackRate < 0 ? ceil : floor)(mul(exact, editRate));
      let next = frameTime(frame, project.edit_rate);
      if (native || streamed !== null || streamActive.current) {
        start = exact;
        started = now;
      }
      let looped = false;
      const range = current.state.range;
      const end = range
        ? printRational(add(parseRational(range.start, true), parseRational(range.duration, true)), true)
        : project.duration.t;
      if (
        (playbackRate > 0 && compare(parseRational(next, true), parseRational(end, true)) >= 0) ||
        (playbackRate < 0 && frame <= (range ? frameAt(range.start, project.edit_rate) : 0n))
      ) {
        next = current.state.loop
          ? playbackRate > 0
            ? (range?.start ?? "0s")
            : end
          : playbackRate > 0
            ? end
            : (range?.start ?? "0s");
        if (!current.state.loop) {
          mix?.stop();
          update({ ...current.state, playing: false, playhead: { at: next } });
          return;
        }
        looped = true;
        started = now;
        start = parseRational(next, true);
      }
      if (streamActive.current) {
        pauseOriginal();
      }
      if (looped) discardPreroll();
      let swapped = false;
      let fallback = false;
      if (
        !streamActive.current &&
        !streamed &&
        native &&
        element &&
        config &&
        !viewerOnly &&
        !dragging.current &&
        !looped
      ) {
        const upcoming = top?.clips.find(
          (item) => item.enabled && contains(item.timeline_in.t, item.timeline_out.t, active.timeline_out.t),
        );
        const boundary = parseRational(active.timeline_out.t, true);
        const outgoingEnd = numberOf(sourceAt(active, active.timeline_out.t));
        const remaining = (outgoingEnd - element.currentTime) / outgoingRate;
        const upcomingRate = upcoming ? sourceSpeed(upcoming, active.timeline_out.t) * playbackRate : 0;
        const unsupported =
          upcoming?.speed === "map" || upcomingRate < 0.0625 || upcomingRate > 16
            ? "unsupported-speed"
            : project.media.find((item) => item.id === upcoming?.media_id)?.kind === "image"
              ? "image"
              : upcoming && compare(sub(parseRational(upcoming.timeline_out.t, true), boundary), rational(2n)) < 0
                ? "short-clip"
                : null;
        if (
          upcoming &&
          upcoming.id !== active.id &&
          !unsupported &&
          failedPreroll.current !== active.id &&
          remaining <= 2 &&
          remaining > prerollLead + 0.3 &&
          !preroll.current
        ) {
          const lower = videos.current[1 - activeVideo.current];
          if (lower) {
            lower.pause();
            lower.muted = true;
            lower.dataset.prerollState = "loading";
            let metadataReady = false;
            let positioned = false;
            let starting = false;
            const lead = prerollLead;
            const prepared = {
              clip: upcoming,
              element: lower,
              running: false,
              outgoing: active,
              heldAt: null as number | null,
              prepare: () => {
                if (!positioned && metadataReady) position();
                else if (positioned && !starting) run();
              },
              cancel: () => {
                lower.removeEventListener("loadedmetadata", loaded);
                lower.removeEventListener("seeked", run);
                lower.removeEventListener("playing", playing);
                lower.removeEventListener("waiting", waiting);
              },
            };
            const rate = upcomingRate;
            const playing = () => {
              if (preroll.current === prepared) {
                prepared.running = true;
                lower.dataset.prerollState = "running";
              }
            };
            const waiting = () => {
              prepared.running = false;
              lower.dataset.prerollState = "loading";
            };
            const run = () => {
              if (preroll.current !== prepared || lower.seeking || starting) return;
              if (!topPlayback.current.steady || element.paused || element.seeking || element.readyState < 2) {
                if ((outgoingEnd - element.currentTime) / outgoingRate <= lead + 0.3) discardPreroll("top-not-steady");
                return;
              }
              if ((outgoingEnd - element.currentTime) / outgoingRate <= lead + 0.3) {
                discardPreroll("seek-too-late");
                return;
              }
              lower.removeEventListener("seeked", run);
              starting = true;
              void lower.play().catch(() => {
                if (preroll.current === prepared) discardPreroll("play-rejected");
              });
            };
            const position = () => {
              if (
                preroll.current !== prepared ||
                positioned ||
                !topPlayback.current.steady ||
                element.paused ||
                element.seeking ||
                element.readyState < 2
              )
                return;
              const left = (outgoingEnd - element.currentTime) / outgoingRate;
              const seconds = numberOf(sourceAt(upcoming, active.timeline_out.t)) + (lead - left) * rate;
              if (left <= lead + 0.3 || seconds < 0) {
                discardPreroll(seconds < 0 ? "no-source-handle" : "metadata-too-late");
                return;
              }
              if (lower.playbackRate !== rate) lower.playbackRate = rate;
              lower.preservesPitch = true;
              positioned = true;
              // A queued seeked from before a scrub must not consume the new seek's listener.
              lower.addEventListener("seeked", run);
              lower.currentTime = seconds;
              if (!lower.seeking) run();
            };
            const loaded = () => {
              metadataReady = true;
              position();
            };
            preroll.current = prepared;
            lower.addEventListener("playing", playing);
            lower.addEventListener("waiting", waiting);
            lower.addEventListener("loadedmetadata", loaded, { once: true });
            const url = mediaUrl(config, "media", upcoming.media_id);
            if (lower.getAttribute("src") !== url) lower.src = url;
            else if (lower.readyState >= 1) loaded();
          }
        }
        preroll.current?.prepare();
        const prepared = preroll.current;
        if (prepared) {
          const incoming = prepared.element;
          const running = prepared.running && !incoming.paused && incoming.readyState >= 2 && !incoming.seeking;
          if (running && incoming.currentTime >= numberOf(sourceAt(prepared.clip, active.timeline_out.t))) {
            if (!element.paused) element.pause();
            const earlyEnd = Math.max(0, (outgoingEnd - element.currentTime) / outgoingRate);
            const held = prepared.heldAt === null ? 0 : (performance.now() - prepared.heldAt) / 1000;
            prerollLead = Math.min(1, Math.max(0.2, prerollLead + held - earlyEnd));
            element.muted = true;
            element.style.zIndex = "0";
            element.setAttribute("data-preroll", "");
            element.dataset.prerollState = "idle";
            incoming.style.zIndex = "1";
            incoming.removeAttribute("data-preroll");
            incoming.dataset.prerollState = "swapped";
            if (element.dataset.prerollFallback) incoming.dataset.prerollFallback = element.dataset.prerollFallback;
            topPlayback.current = { time: incoming.currentTime, steady: true };
            activeVideo.current = 1 - activeVideo.current;
            setVisibleVideo(activeVideo.current);
            lastClip.current = prepared.clip.id;
            const decoded = rational(BigInt(Math.round(incoming.currentTime * 1_000_000)), 1_000_000n);
            const landed = add(
              boundary,
              div(sub(decoded, sourceAt(prepared.clip, active.timeline_out.t)), parseRational(prepared.clip.speed)),
            );
            exact = compare(landed, boundary) < 0 ? boundary : landed;
            next = frameTime(floor(mul(exact, editRate)), project.edit_rate);
            start = exact;
            mixReady = true;
            prepared.cancel();
            preroll.current = null;
            swapped = true;
          } else if (remaining <= 0) {
            if (running) {
              if (prepared.heldAt === null) {
                element.pause();
                prepared.heldAt = performance.now();
              }
              next = active.timeline_out.t;
              mixReady = false;
            } else {
              fallback = prepared.heldAt !== null;
              discardPreroll(
                incoming.seeking
                  ? "seeking"
                  : incoming.readyState < 2
                    ? "loading"
                    : incoming.paused
                      ? "paused"
                      : "not-running",
              );
            }
          }
        } else if (
          upcoming &&
          upcoming.id !== active.id &&
          remaining <= 2 &&
          failedPreroll.current !== active.id &&
          (unsupported || remaining <= prerollLead + 0.3)
        ) {
          discardPreroll(unsupported ?? (playback.steady ? "insufficient-time" : "top-not-steady"));
        }
      }
      if (mixOptions.current.playing && mixReady && !looped && !dragging.current) {
        mix?.sample(
          mixOptions.current.spans,
          exact,
          parseRational(end, true),
          frameDuration,
          latestGainPreview.current,
          speed,
        );
      } else mix?.stop();
      subtitleAt.current = next;
      const x = pixelAt(next, scale);
      if (followRef.current && scroller && !dragging.current && now >= followScrollAt.current) {
        const target = followPlayheadTarget(
          x,
          scroller.scrollLeft,
          scroller.clientWidth - (corner?.getBoundingClientRect().width ?? 0),
          scroller.scrollWidth - scroller.clientWidth,
          playbackRate > 0,
        );
        if (target !== null) {
          const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
          if (reducedMotion || !scroller.scrollTo) scroller.scrollLeft = target;
          else {
            scroller.scrollTo({ left: target, behavior: "smooth" });
            followScrollAt.current = now + 300;
          }
        }
      }
      if (playhead.current) playhead.current.style.left = `calc(var(--track-label-w) + ${x}px)`;
      if (clock.current) clock.current.textContent = timecode(next, project);
      const from = frameAt(target, project.edit_rate),
        to = frameAt(next, project.edit_rate);
      const boundary = boundaries.some((frame) => (frame > from && frame <= to) || (frame <= from && frame > to));
      if ((next !== target || fallback) && (now - published >= 100 || boundary || looped || swapped || fallback)) {
        playbackAt.current = looped ? null : next;
        previous = next;
        published = now;
        update({ ...current.state, playhead: { at: next } });
      }
      animation = requestAnimationFrame(tick);
    };
    animation = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(animation);
      mix?.stop();
      discardPreroll();
    };
  }, [
    state.playing,
    project,
    playbackRate,
    update,
    hideViewer,
    scale,
    gestures.scroller,
    top,
    boundaries,
    config,
    viewerOnly,
    dragging,
    discardPreroll,
    sampleStream,
    mix,
    streamVideo,
    streamActive,
    pauseOriginal,
  ]);
  useEffect(() => {
    if (streamVisible || streamPreparing) {
      pauseOriginal();
      return;
    }
    if (previewAt !== playbackAt.current) discardPreroll();
    // Publishing the held boundary must not load or restart the next clip on the paused top.
    if (state.playing && preroll.current?.heldAt != null) return;
    const element = videos.current[visibleVideo];
    if (!element || hideViewer) return;
    if (src && element.getAttribute("src") !== src) {
      lastClip.current = undefined;
      element.src = src;
    } else if (!src) element.removeAttribute("src");
    if (!clip) {
      if (element.readyState >= 1) element.pause();
      return;
    }
    const sync = () => {
      if (streamActive.current) return;
      const seconds = numberOf(source);
      if (
        lastClip.current !== clip.id ||
        ((!state.playing || previewAt !== playbackAt.current || clip.speed === "map" || playbackRate < 0) &&
          Math.abs(element.currentTime - seconds) > 0.001)
      ) {
        element.currentTime = seconds;
        topPlayback.current = { time: seconds, steady: false };
      }
      lastClip.current = clip.id;
      if (viewerOnly) applyGain(element, gain);
      const rate = speed * playbackRate;
      const playable = rate >= 0.0625 && rate <= 16;
      if (playable) {
        if (element.playbackRate !== rate) element.playbackRate = rate;
        element.preservesPitch = true;
      }
      if (state.playing && playable) {
        if (element.paused) {
          topPlayback.current = { time: element.currentTime, steady: false };
          void element.play().catch((cause: unknown) => {
            if (cause instanceof DOMException && cause.name === "AbortError") return;
            if (latest.current.state.playing && element.getAttribute("src") === src)
              setWriteError("预览无法播放，请检查素材格式");
          });
        }
      } else element.pause();
    };
    if (element.readyState >= 1) sync();
    element.addEventListener("loadedmetadata", sync);
    return () => element.removeEventListener("loadedmetadata", sync);
  }, [
    clip,
    gain,
    applyGain,
    viewerOnly,
    source,
    speed,
    state.playing,
    playbackRate,
    hideViewer,
    previewAt,
    src,
    visibleVideo,
    discardPreroll,
    streamVisible,
    streamPreparing,
    streamActive,
    pauseOriginal,
  ]);
  const write = async (verb: string, label: string, ops?: unknown[]) => {
    if (!project || writing.current || readOnly) return;
    writing.current = true;
    setBusy(true);
    setWriteError(null);
    setWriteErrorDetail(undefined);
    try {
      const result = (await call(verb, {
        project: state.project,
        base_revision: project.revision.id,
        idempotency_key: crypto.randomUUID(),
        author: DESKTOP_AUTHOR,
        label,
        ...(ops ? { timeline_id: project.id, ops } : {}),
      })) as { warnings?: { code: string }[] } | undefined;
      if (result?.warnings?.some(({ code }) => code === "W_RIPPLE_SKIPPED"))
        setWriteError("已删除片段。其他片段占用了这段时间，空隙已保留");
      return true;
    } catch (error) {
      setWriteError(error instanceof Error ? error.message : "操作失败，请重试");
      setWriteErrorDetail(error instanceof Error ? String(error.cause ?? error.message) : undefined);
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };
  const paste = (plan: ReturnType<typeof planPaste>) => {
    if (writing.current) return;
    if ("error" in plan) {
      setClipboardStatus(plan.error);
      return;
    }
    const ops = pasteOps(plan);
    setClipboardStatus(plan.warning);
    void write("edit", `粘贴 ${plan.placements.length} 个片段`, ops);
  };
  const editClips = (label: string, ops: unknown[]) => {
    void write("edit", label, ops);
  };
  const openClipMenu = (id: string, element: HTMLButtonElement, x: number, y: number) => {
    const current = latest.current.state;
    const ids = current.selected.includes(id) ? current.selected : [id];
    update({ ...current, selected: ids, edit_point: null, gap: null, preview: "timeline" });
    setCueMenu(null);
    setClipMenu({ path: current.project, ids, element, x, y });
  };
  const updateRollSelection = (point: { track_id: string; at: string }, to: string) => {
    const current = latest.current.state;
    if (
      current.project === state.project &&
      current.edit_point?.track_id === point.track_id &&
      current.edit_point.at === point.at
    )
      update({ ...current, edit_point: { ...current.edit_point, at: to } });
  };
  const planTimelineEdit = (action: string, gap?: NonNullable<UiState["gap"]>, cutAt?: string) => {
    if (!project) return;
    const target = ["split_at_playhead", "trim_start_to_playhead", "trim_end_to_playhead", "extend_edit"].includes(
      action,
    )
      ? previewAt
      : at;
    const override = gestures.overrideConnections.current;
    const options = gap ? { ...state, gap } : state;
    const input = primary && options.gap ? { ...project, tracks: [primary] } : project;
    const edit = timelineEdit(
      action,
      input,
      options,
      cutAt ?? target,
      preset === "fcp" ? magnetic && !positionTool : magnetic,
    );
    if (!edit || !primary) return edit;
    const ops: Record<string, unknown>[] = [];
    for (const op of edit.ops) {
      if (op.op === "remove" && "clip_ids" in op && "ripple" in op && op.ripple) {
        const ids = op.clip_ids;
        const story = planStorylineDelete(project, primary, ids, pins, override);
        if (story.error) return { ...edit, ops: [], reason: story.error };
        ops.push(...story.ops);
      } else if (op.op === "trim" && "clip_id" in op && "edge" in op && "to" in op && op.ripple) {
        const clip = primary.clips.find(({ id }) => id === op.clip_id);
        const story =
          clip && planStorylineTrim(project, primary, clip, op.edge === "in" ? "in" : "out", op.to, pins, override);
        if (story?.error) return { ...edit, ops: [], reason: story.error };
        ops.push(...(story ? story.ops : [{ ...op, ripple: false, linked: false }]));
      } else if (op.op === "remove_span" && "ripple" in op && op.ripple && "range" in op) {
        // Keep the existing range edit scoped to the primary lane.
        const range = op.range;
        const story = planStorylineRange(project, primary, range.start, range.duration, pins, override, true);
        if (story.error) return { ...edit, ops: [], reason: story.error };
        ops.push(...story.ops);
      } else if (op.op === "close_gaps") {
        const story = planStorylineGaps(project, primary, pins, override);
        if (story.error) return { ...edit, ops: [], reason: story.error };
        ops.push(...story.ops);
      } else if (op.op === "move" && "to" in op && "clip_ids" in op) {
        const ids = op.clip_ids;
        const story = ids.some((id) => primary.clips.some((clip) => clip.id === id))
          ? planStorylineMove(project, primary, ids, op.to, pins, override, false)
          : null;
        if (story?.error) return { ...edit, ops: [], reason: story.error };
        ops.push(...(story ? story.ops : [{ ...op, mode: "place", linked: false }]));
      } else ops.push(op);
    }
    return { ...edit, ops, originalOps: edit.ops };
  };
  const editAction = (action: string, gap?: NonNullable<UiState["gap"]>, cutAt?: string) => {
    const edit = planTimelineEdit(action, gap, cutAt);
    if (edit && "reason" in edit) setWriteError(edit.reason);
    if (edit?.ops.length)
      void write("edit", edit.label, edit.ops).then((ok) => {
        const op = ("originalOps" in edit ? edit.originalOps : edit.ops)?.[0];
        if (ok && state.gap && (op?.op === "remove_span" || op?.op === "close_gaps")) {
          const current = latest.current.state;
          if (current.project === state.project && current.gap === state.gap) update({ ...current, gap: null });
        }
        if (
          ok &&
          op &&
          (op.op === "roll" || (op.op === "trim" && action.startsWith("nudge_edit_"))) &&
          "to" in op &&
          typeof op.to === "string" &&
          state.edit_point
        )
          updateRollSelection(
            state.edit_point,
            op.op === "trim" && "edge" in op && op.edge === "in" && "ripple" in op && op.ripple
              ? state.edit_point.at
              : op.to,
          );
      });
    return !!edit;
  };
  const selectGap = (gap: NonNullable<UiState["gap"]>) => {
    selectMarker(null);
    update({ ...latest.current.state, gap, selected: [], edit_point: null, playing: false, preview: "timeline" });
  };
  const jumpMarker = (id: string, at: string) => {
    selectMarker({ path: state.project, id });
    update({
      ...latest.current.state,
      playhead: { at },
      gap: null,
      selected: [],
      edit_point: null,
      playing: false,
      preview: "timeline",
    });
  };
  const finishMarkerText = () => {
    if (!markerDraft || markerDraft.path !== state.project) return;
    setMarkerDraft(null);
    const original = reviewMarkers.find((marker) => marker.id === markerDraft.id);
    const text = markerDraft.text;
    if (original && text !== original.text)
      void write("edit", "编辑标记", [{ op: "update_marker", marker_id: original.id, text }]);
  };
  const marker = () =>
    project &&
    void write("edit", `在 ${timecode(previewAt, project)} 加标记`, [
      {
        op: "add_marker",
        at: frameTime(frameAt(previewAt, project.edit_rate), project.edit_rate),
        duration: "0s",
        kind: "review",
        text: "标记",
      },
    ]);
  const markedRange = project && state.timelineMarks && markedTimelineRange(state.timelineMarks, project.duration.t);
  const markInLabel = `设入点 ${keymap.mark_in ?? ""}`.trim();
  const markRange = (action: "mark_in" | "mark_out" | "clear_in_out") => {
    if (project) update(timelineMarks(action, state, at, project));
  };
  const placementPlan = (action: Parameters<typeof threePointEdit>[0]) => {
    const media = project?.media.find((item) => item.id === state.media?.id);
    if (!project || !media) return null;
    const plan = threePointEdit(action, project, media, state, at, placement, state.editTargets, preset === "fcp");
    return preset === "fcp"
      ? storylinePlacement(
          project,
          plan,
          { pins, override: gestures.overrideConnections.current },
          action === "overwrite_edit",
        )
      : plan;
  };
  const pastePlan = (project: ProjectView) =>
    planPaste(project, clipboard.current, previewAt, magnetic, { editTargets: state.editTargets });
  const reviewMarker = () =>
    project?.markers
      .filter(
        (marker) => marker.kind === "review" && compare(parseRational(marker.at.t, true), parseRational(at, true)) > 0,
      )
      .sort((a, b) => compare(parseRational(a.at.t, true), parseRational(b.at.t, true)))[0];
  const currentPlayhead = () => (state.playing ? (subtitleAt.current ?? at) : at);
  const commandAvailability = (action: EditorCommand, cutAt?: string) => {
    if (!project) return "请先打开工程";
    if (state.export?.open) return "请先关闭导出面板";
    if (action === "command_palette") return "命令面板已打开";
    if (dragging.current) return "请先完成拖动";

    if (action === "close_all_gaps" && !gaps.length) return editReasons.close_all_gaps;
    const editReason = editReasons[action];
    if (
      editReason ||
      action === "tool_slip" ||
      action === "tool_slide" ||
      isPlacementAction(action) ||
      ["cut", "paste", "undo", "redo", "add_marker"].includes(action)
    ) {
      if (readOnly) return "请先返回当前工程";
      if (writing.current) return "请等待当前编辑完成";
    }
    if (editReason) {
      const edit = planTimelineEdit(action, undefined, cutAt);
      if (edit && "reason" in edit) return edit.reason ?? editReason;
      return edit?.ops.length ? null : editReason;
    }
    if (isPlacementAction(action)) {
      const plan = placementPlan(action);
      return plan ? ("error" in plan ? plan.error : null) : "请先选择素材";
    }
    if (action === "copy" || action === "cut") return copyClips(project, state.selected).length ? null : "请选择片段";
    if (action === "paste") {
      const plan = pastePlan(project);
      return "error" in plan ? plan.error : null;
    }
    if (action === "next_review") return reviewMarker() ? null : "播放头后没有待审标记";
    if (action === "clear_in_out" && !state.timelineMarks) return "请先标记入点或出点";
    if ((action === "mark_in" || action === "mark_out") && timelineMarks(action, state, at, project) === state)
      return "请将播放头移到可标记的位置";
    return null;
  };
  const handleShortcut: EditorShortcutHandler = (key, event, region, command) => {
    if (state.export?.open) return;
    const action =
      command ??
      Object.entries(keymap).find(([, binding]) => binding === key)?.[0] ??
      (preset === "fcp" && key === "V" ? "toggle_clip" : undefined);
    if (!action) return;
    const transport = ["play_pause", "shuttle_back", "shuttle_stop", "shuttle_fwd", "step_back", "step_fwd"].includes(
      action,
    );
    if (viewerOnly && !transport) return;
    if (!viewerOnly && isPlacementAction(action)) {
      if (!project || readOnly || dragging.current || event?.repeat) return;
      const plan = placementPlan(action);
      if (!plan) return;
      if ("error" in plan) setWriteError(plan.error);
      else editClips(placementLabels[action], "ops" in plan ? plan.ops : [...plan.added, plan.op]);
      return true;
    }
    if (
      region === "media" &&
      !viewerOnly &&
      !(action === "clear_in_out" || action === "open_settings" || action === "toggle_history")
    )
      return;
    if (action === "command_palette") return;
    if (action === "open_settings") {
      onOpenSettings?.();
      return true;
    }
    if (action === "toggle_history") {
      update({
        ...state,
        history: {
          revision: null,
          label: null,
          ...state.history,
          open: !state.history?.open,
          viewing: state.history?.revision ?? null,
        },
      });
      return true;
    }
    if (action === "toggle_snap") {
      void setUi({ snap: !snap });
      return true;
    }
    if (action === "toggle_magnetic") {
      if (preset === "fcp") {
        if (!event?.repeat && !dragging.current) {
          setPositionTool((active) => !active || tool !== "select");
          setTool("select");
          setBladeHover(null);
        }
        return true;
      }
      void setUi({ magnetic: !magnetic });
      return true;
    }
    if (action === "toggle_skimming") {
      void setUi({ skimming: !skimming });
      return true;
    }
    if (action === "track_taller" || action === "track_shorter") {
      const heights = ["s", "m", "l"] as const;
      void setUi({
        track_height:
          heights[Math.max(0, Math.min(2, heights.indexOf(trackHeight) + (action === "track_taller" ? 1 : -1)))] ?? "m",
      });
      return true;
    }
    if (action === "zoom_fit") {
      fitTimeline();
      return true;
    }
    if (action === "zoom_in" || action === "zoom_out") {
      if (!project) return;
      gestures.zoom(scale + (action === "zoom_out" ? -12 : 12));
      return true;
    }
    if (!project || dragging.current) return;
    if (action === "copy" || action === "cut" || action === "paste") {
      if (event?.repeat || (action !== "copy" && (readOnly || writing.current))) return true;
      if (action === "paste") {
        paste(pastePlan(project));
      } else {
        const copied = copyClips(project, state.selected);
        if (copied.length) {
          clipboard.current = copied;
          setClipboardStatus(null);
          if (action === "cut") editAction(magnetic && !positionTool ? "ripple_delete" : "lift_delete");
        }
      }
      return true;
    }
    if (action === "select_edit_in" || action === "select_edit_out" || action === "select_edit_both") {
      const cut = frameTime(frameAt(at, project.edit_rate), project.edit_rate);
      const candidates = points.filter((point) => point.at === cut);
      const point =
        candidates.find((point) => point.track_id === state.edit_point?.track_id) ??
        candidates.find((point) => state.selected.includes(point.clip_id) || state.selected.includes(point.right_id)) ??
        candidates.find((point) => !project.tracks.find((track) => track.id === point.track_id)?.locked) ??
        candidates[0];
      if (point) {
        selectMarker(null);
        const side = action === "select_edit_in" ? "left" : action === "select_edit_out" ? "right" : "both";
        update({
          ...state,
          selected: [],
          gap: null,
          preview: "timeline",
          playing: false,
          edit_point: {
            track_id: point.track_id,
            at: point.at,
            side,
            ...(side === "both" ? {} : { clip_id: side === "left" ? point.clip_id : point.right_id }),
          },
        });
      }
      return true;
    }
    if (action.startsWith("tool_")) {
      if (event?.repeat) return true;
      setPositionTool(false);
      temporaryTool.current = event
        ? {
            key: event.code || event.key.toLowerCase(),
            previous: temporaryTool.current?.previous ?? tool,
            started: performance.now(),
            used: false,
          }
        : null;
      setBladeHover(null);
      setTool(action.slice(5));
      return true;
    }
    if (action === "toggle_clip") {
      const selected = project.tracks
        .filter((track) => !track.locked)
        .flatMap((track) => track.clips.filter((clip) => state.selected.includes(clip.id)));
      if (selected.length && !readOnly && !event?.repeat) {
        const enable = selected.every((clip) => !clip.enabled);
        editClips(
          enable ? "启用片段" : "停用片段",
          selected.map((clip) => ({ op: "set_clip", clip_id: clip.id, enabled: enable })),
        );
      }
      return true;
    }
    if (action === "undo" || action === "redo") {
      void write(action, action === "undo" ? "撤销" : "重做");
      return true;
    }
    if (action === "add_marker") {
      marker();
      return true;
    }
    if (editAction(action)) return true;
    if (action === "prev_edit" || action === "next_edit") {
      jumpCut(action === "prev_edit" ? -1 : 1);
      return true;
    }
    if (action === "next_review") {
      const next = reviewMarker();
      if (next) seek(next.at.t);
      return true;
    }
    if (action === "mark_in" || action === "mark_out" || action === "clear_in_out") {
      markRange(action);
      return true;
    }
    const fromSource = !viewerOnly && hideViewer && state.preview === "media";
    const transportState = fromSource ? { ...state, preview: "timeline" as const } : state;
    if (action === "play_pause" || action === "shuttle_back" || action === "shuttle_stop" || action === "shuttle_fwd") {
      if (event?.repeat && action !== "play_pause") return true;
      const next =
        action === "play_pause"
          ? {
              playing: transportState !== state || !state.playing,
              rate: playbackRate < 0 ? (1 as const) : playbackRate,
            }
          : shuttle(action, state.playing && !fromSource, playbackRate);
      if (next.playing) mix?.resume();
      if (next.rate !== playbackRate) {
        playbackAt.current = null;
        setPlaybackRate(next.rate);
      }
      update({
        ...transportState,
        playing: next.playing,
        playhead: fromSource ? state.playhead : { at: currentPlayhead() },
      });
    }
    if (action === "step_back" || action === "step_fwd")
      update({
        ...transportState,
        playing: false,
        playhead: {
          at: seekTarget(project, project.cues, {
            at: frameTime(
              frameAt(currentPlayhead(), project.edit_rate) + (action === "step_back" ? -1n : 1n),
              project.edit_rate,
            ),
          }),
        },
      });
    return true;
  };
  useEditorShortcut(viewerOnly ? "source" : "timeline", handleShortcut, false, (action) => commandAvailability(action));
  useEffect(() => {
    const modifiers = (event: KeyboardEvent) => {
      if (event.key === "Shift" || event.key === "Alt")
        setBladeHover((hover) => hover && { ...hover, shift: event.shiftKey, alt: event.altKey });
    };
    const keyup = (event: KeyboardEvent) => {
      modifiers(event);
      const held = temporaryTool.current;
      if (!held || held.key !== (event.code || event.key.toLowerCase())) return;
      temporaryTool.current = null;
      if (held.used || performance.now() - held.started >= 300) {
        setTool(held.previous);
        setBladeHover(null);
      }
    };
    const blur = () => {
      gestures.positionKey.current = false;
      if (temporaryTool.current) setTool(temporaryTool.current.previous);
      temporaryTool.current = null;
      setBladeHover(null);
    };
    window.addEventListener("keydown", modifiers);
    window.addEventListener("keyup", keyup);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", modifiers);
      window.removeEventListener("keyup", keyup);
      window.removeEventListener("blur", blur);
    };
  });
  function timelinePoint(x: number, snapping = snap) {
    const scroller = gestures.scroller.current;
    const ruler = scroller?.querySelector<HTMLElement>(".zc-ruler");
    if (!project || !scroller || !ruler) return null;
    const left = scroller.getBoundingClientRect().left;
    const label = ruler.getBoundingClientRect().left - left + scroller.scrollLeft;
    const cut = pointerFrameTime(x - left + scroller.scrollLeft - label, scale, project.edit_rate);
    const target = snapEdges(project, [], ["0s"], rational(0n), parseRational(cut, true), scale, snapping, at);
    return compare(parseRational(target.to, true), parseRational(project.duration.t, true)) > 0
      ? { ...target, to: project.duration.t }
      : target;
  }
  const setConnectionPoint = (clip: ClipView, x: number) => {
    if (!project || !primary) return;
    const at = timelinePoint(x, false)?.to;
    const reset = at && resetConnection(primary, clip, at);
    if (reset) {
      connections.save(clip.id, reset.connection);
      const name =
        reset.parent.label ?? project.media.find((media) => media.id === reset.parent.media_id)?.name ?? primary.name;
      setClipboardStatus(`连接点已移至 ${timecode(at, project)}，跟随「${name}」`);
    } else setClipboardStatus("请点击与主线片段重叠的位置设置连接点");
    setWriteError(null);
  };
  const hideAudioTracks = abRoll && project?.tracks.some((track) => track.kind === "video" && track.clips.length > 0);
  const displayedTracks = (
    primary ? storylineRows(project?.tracks ?? []) : (project?.tracks ?? []).map((track, index) => ({ track, index }))
  ).filter(({ track }) => !hideAudioTracks || track.kind !== "audio");
  const bladeTarget = tool === "blade" && bladeHover && !dragging.current ? timelinePoint(bladeHover.x) : null;
  const bladeLabelOnLeft =
    bladeTarget &&
    bladeHover &&
    bladeHover.x > (gestures.scroller.current?.getBoundingClientRect().right ?? window.innerWidth) - 116;
  const bladeClip = bladeHover
    ? project?.tracks.flatMap((track) => track.clips).find((clip) => clip.id === bladeHover.id)
    : undefined;
  const bladeTracks =
    (bladeHover &&
      displayedTracks
        .map(({ track }) => track)
        .filter(
          (track) =>
            track.kind !== "subtitle" &&
            !track.locked &&
            (bladeHover?.shift ||
              track.clips.some(
                (clip) =>
                  clip.id === bladeClip?.id ||
                  (!bladeHover?.alt && bladeClip?.occurrence_id && clip.occurrence_id === bladeClip.occurrence_id),
              )),
        )) ||
    [];
  const dropPoint = (x: number, element: HTMLElement) => {
    if (!project) return;
    let target = pointerTime(x - element.getBoundingClientRect().left, scale, project.edit_rate);
    if (snap) {
      const points = [
        ...project.markers.map((marker) => marker.at.t),
        ...project.tracks.flatMap((track) => track.clips.flatMap((clip) => [clip.timeline_in.t, clip.timeline_out.t])),
      ];
      const nearest = points.sort(
        (a, b) =>
          Math.abs(pixelAt(a, scale) - pixelAt(target, scale)) - Math.abs(pixelAt(b, scale) - pixelAt(target, scale)),
      )[0];
      if (nearest && Math.abs(pixelAt(nearest, scale) - pixelAt(target, scale)) <= 8) target = nearest;
    }
    return target;
  };
  const point = (x: number, element: HTMLElement) => {
    const target = dropPoint(x, element);
    if (target) {
      update({ ...latest.current.state, preview: "timeline", playing: false, playhead: { at: target } });
    }
  };
  function fitTimeline() {
    const scroller = gestures.scroller.current;
    if (!scroller || !project) return;
    const label = scroller.querySelector(".zc-ruler-corner")?.getBoundingClientRect().width ?? 0;
    const fit = fitTimelineScale(scroller.clientWidth, label, project.duration.t);
    if (fit === null) return;
    scroller.scrollLeft = 0;
    setFittedWidth(scroller.clientWidth - label);
    setScale(fit);
  }
  const storylinePreview = movePreview?.story?.clips ?? trimPreview?.story?.clips ?? drop.shifts;
  let previewWidth = 0;
  for (const clips of storylinePreview?.values() ?? []) {
    for (const clip of clips) previewWidth = Math.max(previewWidth, pixelAt(clip.timeline_out.t, scale) + 100);
  }
  const width = project
    ? Math.max(
        fittedWidth ?? 800,
        previewWidth,
        fittedWidth ?? pixelAt(project.duration.t, scale) + 100,
        ...Array.from(aiChanges?.removals.values() ?? [], ({ at }) => pixelAt(at, scale) + 100),
        ...(copyPreview && "targets" in copyPreview
          ? copyPreview.targets.map((item) => pixelAt(item.timeline_out.t, scale) + 100)
          : []),
      )
    : 800;
  const cueEndpoints = useMemo(() => {
    const endpoints = new Map<string, { in: string | undefined; out: string | undefined }>();
    for (const transcript of project?.transcripts ?? []) {
      const indexes = new Map(transcript.tokens.map((token, index) => [token.id, index]));
      for (const cue of transcript.cues) {
        const first = indexes.get(cue.first_token),
          last = indexes.get(cue.last_token);
        if (first === undefined || last === undefined) continue;
        const visible = transcript.tokens.slice(first, last + 1).filter((token) => token.text);
        endpoints.set(cue.id, { in: visible[0]?.id, out: visible.at(-1)?.id });
      }
    }
    return endpoints;
  }, [project?.transcripts]);
  const snapPreview = cuePreview?.target ?? trimPreview ?? movePreview?.target;
  const organizing = new Set([
    ...(project?.unprocessedTranscripts ?? []),
    ...(project?.subtitlePass?.progress
      ?.filter((item) => item.phase !== "proofread" && project.subtitlePass?.phase !== "proofread")
      .map((item) => item.transcript_id) ?? []),
    ...(project?.subtitlePass?.warnings
      .filter((item) => item.code === "W_SUB_PASS_FALLBACK")
      .map((item) => item.transcript_id)
      .filter((id): id is string => Boolean(id)) ?? []),
  ]);
  const visibleCues =
    project?.cues.filter(
      (cue) => contains(cue.start, cue.end, previewAt) && !organizing.has(cue.transcript_id ?? ""),
    ) ?? [];
  const captionKey = visibleCues.map((cue) => `${cue.cue_id}:${cue.piece}:${cue.text}:${cue.style_id}`).join("\0");
  // Keep the canvas unchanged between caption boundaries.
  // biome-ignore lint/correctness/useExhaustiveDependencies: captionKey includes every rendered cue field.
  const captions = useMemo(() => visibleCues, [project, captionKey]);
  const trackHeightKey = (id: string) => JSON.stringify([state.project, project?.id, id]);
  const trackHeightAt = (id: string) => {
    const key = trackHeightKey(id);
    return resizedTrack?.key === key ? resizedTrack.height : trackHeights?.[key];
  };
  const renderTrackHead = (track: TrackView, index: number) => {
    const kind = track.kind;
    const heightKey = trackHeightKey(track.id);
    const target = kind !== "subtitle" && state.editTargets?.[kind] === track.id;
    const solo = state.soloAudioTrackIds?.includes(track.id) ?? false;
    const ordinal = project?.tracks.slice(0, index + 1).filter((row) => row.kind === kind).length ?? 1;
    const badge = `${kind === "video" ? "V" : kind === "audio" ? "A" : "CC"}${ordinal}`;
    return kind === "subtitle" ? (
      <span
        className="zc-track-name zc-track-head zc-track-subtitle-head"
        role="img"
        aria-label={track.name}
        title={track.name}
      >
        <span className="zc-track-badge" aria-hidden="true">
          {badge}
        </span>
        <span>{track.name}</span>
      </span>
    ) : (
      <TrackHead
        key={heightKey}
        track={track}
        index={index}
        badge={badge}
        primary={track.id === primary?.id}
        blocked={readOnly || busy}
        carrier={project?.subtitleTracks?.some((item) => item.carrier_tracks?.includes(track.id)) ?? false}
        target={target}
        solo={solo}
        edit={editClips}
        toggleTarget={() => {
          const current = latest.current.state;
          const editTargets = { ...current.editTargets };
          if (target) delete editTargets[kind];
          else editTargets[kind] = track.id;
          update({ ...current, editTargets });
        }}
        toggleSolo={() => {
          const current = latest.current.state;
          const ids = current.soloAudioTrackIds ?? [];
          update({ ...current, soloAudioTrackIds: solo ? ids.filter((id) => id !== track.id) : [...ids, track.id] });
        }}
        resize={(height, commit) => {
          const next = height === undefined ? null : { key: heightKey, height };
          setResizedTrack(next);
          if (commit && height !== undefined)
            void setUi({ track_heights: { [heightKey]: height } }).finally(() =>
              setResizedTrack((current) => (current === next ? null : current)),
            );
        }}
      />
    );
  };
  const renderTimeline = !viewerOnly && !hideTimeline;
  const viewport = useTimelineViewport(gestures.scroller, width, scale, renderTimeline && !!project);
  const tracks = project?.tracks;

  const cues = project?.cues;
  // biome-ignore lint/correctness/useExhaustiveDependencies: A track can be appended to the existing array.
  const trackIndexes = useMemo(
    () =>
      renderTimeline
        ? tracks?.map((track) => ({
            byId: new Map(track.clips.map((clip) => [clip.id, clip])),
            clips: intervalIndex(track.clips, (clip) => [
              pixelAt(clip.timeline_in.t, 1),
              pixelAt(clip.timeline_out.t, 1),
            ]),
            cues: intervalIndex(cues?.filter((cue) => cue.track_id === track.id) ?? [], (cue) => [
              pixelAt(cue.start, 1),
              pixelAt(cue.end, 1),
            ]),
          }))
        : undefined,
    [tracks, tracks?.length, cues, renderTimeline],
  );
  const gapIndex = useMemo(
    () =>
      intervalIndex(gaps, (gap) => {
        const start = pixelAt(gap.start, 1);
        return [start, start + pixelAt(gap.duration, 1)];
      }),
    [gaps],
  );
  const seamIndexes = useMemo(
    () =>
      new Map(
        project?.tracks.map((track) => [
          track.id,
          intervalIndex(
            seams.filter((point) => point.track_id === track.id),
            (point) => {
              const at = pixelAt(point.at, 1);
              return [at, at];
            },
          ),
        ]),
      ),
    [project, seams],
  );
  const ticks = useMemo(
    () => (project ? rulerTicks(width, scale, project.edit_rate, viewport.left, viewport.right) : []),
    [project, width, scale, viewport.left, viewport.right],
  );
  const markers = project?.markers;
  const duration = project?.duration.t;
  const markerIndexes = useMemo(() => {
    const chapters = (markers ?? [])
      .filter((marker) => marker.kind === "chapter")
      .sort((a, b) => compare(parseRational(a.at.t, true), parseRational(b.at.t, true)))
      .map((marker, index, all) => ({ marker, index, end: all[index + 1]?.at.t ?? duration ?? marker.at.t }));
    return {
      points: intervalIndex(
        (markers ?? []).filter((marker) => marker.kind !== "chapter"),
        (marker) => {
          const at = pixelAt(marker.at.t, 1);
          return [at, at];
        },
      ),
      chapters: intervalIndex(chapters, ({ marker, end }) => [pixelAt(marker.at.t, 1), pixelAt(end, 1)]),
      chaptersById: new Map(chapters.map((chapter) => [chapter.marker.id, chapter])),
      byId: new Map(markers?.map((marker) => [marker.id, marker])),
    };
  }, [markers, markers?.length, duration]);
  const pointKeys = useMemo(() => new Set(points.map((point) => `${point.track_id}:${point.at}`)), [points]);
  const storylineIndex = useMemo(
    () =>
      storylinePreview
        ? intervalIndex(
            [...storylinePreview].flatMap(([id, pieces]) => pieces.map((clip) => ({ id, clip }))),
            ({ clip }) => [pixelAt(clip.timeline_in.t, 1), pixelAt(clip.timeline_out.t, 1)],
          )
        : null,
    [storylinePreview],
  );
  const leftTime = (viewport.left - 1) / scale;
  const rightTime = (viewport.right + 1) / scale;
  const shiftedInView = storylineIndex ? visibleIntervals(storylineIndex, leftTime, rightTime).map(({ id }) => id) : [];
  const inWindow = (start: string, end = start) => pixelAt(start, 1) <= rightTime && pixelAt(end, 1) >= leftTime;
  const retained = gestures.retainedElement();
  const visibleGaps = visibleIntervals(gapIndex, leftTime, rightTime);
  const pinnedGap = retained?.dataset.gap && gaps.find((gap) => gap.start === retained.dataset.gap);
  if (pinnedGap && !visibleGaps.includes(pinnedGap)) visibleGaps.push(pinnedGap);

  const visibleMarkers = visibleIntervals(markerIndexes.points, leftTime, rightTime);
  const visibleChapters = visibleIntervals(markerIndexes.chapters, leftTime, rightTime);
  const markerId = retained?.dataset.markerId;
  const retainedMarker = markerId ? markerIndexes.byId.get(markerId) : undefined;
  const editingMarker =
    markerDraft?.path === state.project && markerDraft ? markerIndexes.byId.get(markerDraft.id) : undefined;
  for (const marker of [retainedMarker, editingMarker]) {
    if (!marker) continue;
    const chapter = markerIndexes.chaptersById.get(marker.id);
    if (chapter) {
      if (!visibleChapters.includes(chapter)) visibleChapters.push(chapter);
    } else if (!visibleMarkers.includes(marker)) visibleMarkers.push(marker);
  }

  const retainedCue = retained?.dataset.cueKey;
  const extraCue =
    cuePreview?.cue ?? (retainedCue ? project?.cues.find((cue) => cueKey(cue) === retainedCue) : undefined);
  const visibleClips = (track: TrackView, index: number, slidePreview: SlidePreview | null) => {
    const retained = gestures.retainedElement();
    const indexForTrack = trackIndexes?.[index];
    if (!indexForTrack) return track.clips;
    const visible = visibleIntervals(indexForTrack.clips, leftTime, rightTime);
    const pinned =
      retained?.closest<HTMLElement>(".zc-track-lane")?.dataset.trackId === track.id
        ? retained.closest<HTMLElement>("[data-selection-id]")?.dataset.selectionId
        : undefined;
    const insert = movePreview?.target.insert;
    // Invert the possible ripple offsets to find candidates at their original positions.
    const shifted = insert ? pixelAt(printRational(insert.duration, true), 1) : 0;
    const candidates = new Set(visible);
    if (insert) {
      for (const offset of insert.close ? [-shifted, shifted] : [-shifted]) {
        for (const clip of visibleIntervals(indexForTrack.clips, leftTime + offset, rightTime + offset))
          candidates.add(clip);
      }
    }
    for (const id of [
      pinned,
      ...(movePreview?.ids ?? []),
      ...shiftedInView,
      ...(slidePreview?.clips.keys() ?? []),
      ...(trimPreview?.clips.map((clip) => clip.id) ?? []),
      ...(trimPreview?.following?.map((clip) => clip.id) ?? []),
    ]) {
      const clip = id ? indexForTrack.byId.get(id) : undefined;
      if (clip) candidates.add(clip);
    }
    if (storylinePreview)
      return [...candidates].flatMap((clip) =>
        (storylinePreview.get(clip.id) ?? [clip]).filter(
          (item) => item.id === pinned || inWindow(item.timeline_in.t, item.timeline_out.t),
        ),
      );
    return movePreview
      ? [...candidates].flatMap((clip) =>
          moveClipPreview(clip, movePreview.ids, movePreview.target.delta, insert).filter(
            (item) => item.id === pinned || inWindow(item.timeline_in.t, item.timeline_out.t),
          ),
        )
      : [...candidates].filter((original) => {
          const preview = slidePreview?.clips.get(original.id);
          return !preview || original.id === pinned || inWindow(preview.timeline_in.t, preview.timeline_out.t);
        });
  };
  const revisionControls = (
    <>
      <IconButton
        icon="undo"
        label="撤销"
        disabled={!project || busy || readOnly}
        onClick={() => void write("undo", "撤销")}
      />
      <IconButton
        icon="redo"
        label="重做"
        disabled={!project || busy || readOnly}
        onClick={() => void write("redo", "重做")}
      />
    </>
  );
  function jumpCut(direction: -1 | 1) {
    if (!project) return;
    const cuts = [
      "0s",
      project.duration.t,
      ...project.tracks.flatMap((track) => track.clips.flatMap((clip) => [clip.timeline_in.t, clip.timeline_out.t])),
    ].sort((a, b) => compare(parseRational(a, true), parseRational(b, true)));
    const candidates = cuts.filter((cut) => compare(parseRational(cut, true), parseRational(at, true)) === direction);
    seek((direction === -1 ? candidates.at(-1) : candidates[0]) ?? at);
  }
  const trimFrames = (() => {
    if (!project || !trimPreview || !config || viewerOnly) return null;
    const track = project.tracks.find(
      (track) => track.kind === "video" && track.clips.some((clip) => trimPreview.clips.includes(clip)),
    );
    const anchor = track?.clips.find((clip) => trimPreview.clips.includes(clip));
    if (!anchor) return null;
    const cut = trimPreview.edge === "in" ? anchor.timeline_in.t : anchor.timeline_out.t;
    return (["out", "in"] as const).map((edge) => {
      const boundary = edge === "out" ? "timeline_out" : "timeline_in";
      const item =
        edge === trimPreview.edge
          ? anchor
          : track?.clips.find((clip) => clip.id !== anchor.id && clip[boundary].t === cut);
      if (!item) return { edge };
      const media = project.media.find((media) => media.id === item.media_id);
      const source = parseRational(edge === "out" ? item.source_out.t : item.source_in.t, true);
      const moved = item === anchor || trimPreview.following?.some((clip) => clip.id === item.id);
      const delta = moved ? sub(parseRational(trimPreview.to, true), parseRational(cut, true)) : rational(0n);
      const frame = div(rational(1n), parseRational(media?.video?.rate ?? project.edit_rate));
      const offset = media?.kind === "image" ? rational(0n) : add(source, edge === "out" ? sub(delta, frame) : delta);
      return {
        edge,
        url: mediaUrl(
          config,
          media?.kind === "image" ? "media" : "thumb",
          item.media_id,
          printRational(offset.numerator < 0n ? rational(0n) : offset, true),
        ),
      };
    });
  })();
  const primaryStyle = viewerOnly ? { position: "absolute" as const, inset: 0 } : layerStyle(project, clip, media);
  const format = project?.format;
  const previewAspect =
    ((format?.width ?? 1920) / (format?.height ?? 1080)) * numberOf(parseRational(format?.pixel_aspect ?? "1"));
  const viewer = (
    <section aria-label="预览" className="zc-viewer zc-panel" data-editor-region={viewerOnly ? "media" : "timeline"}>
      {(error || ((viewerOnly || hideTimeline) && writeError)) && (
        <p role="alert" title={error ? errorDetail : writeErrorDetail}>
          {error || writeError}
        </p>
      )}
      <div className="zc-preview-head">
        <span className="zc-chip is-sm">
          <Icon name="media" size={12} />
          {viewerOnly ? "素材" : "时间线"}
        </span>
        <span className="zc-meta">
          {project?.format?.width ?? 1920}×{project?.format?.height ?? 1080} · {project?.edit_rate ?? "25"} fps
        </span>
        <span className="zc-grow" />
        <span className="zc-meta">适合窗口</span>
      </div>
      <div
        className="zc-picture"
        onPointerDownCapture={(event) => {
          if (event.button !== 0) return;
          preventPointerSelection(event);
          window.getSelection()?.removeAllRanges();
        }}
        style={{ aspectRatio: previewAspect }}
      >
        <div className="zc-preview-composition" style={{ "--preview-aspect": previewAspect } as React.CSSProperties}>
          {src && media?.kind === "image" ? (
            <img
              src={src}
              alt={media.name ?? "预览"}
              style={viewerOnly ? undefined : { ...primaryStyle, opacity: streamVisible ? 0 : 1 }}
            />
          ) : (
            [0, 1].map((index) => (
              <video
                key={index}
                ref={(element) => {
                  videos.current[index] = element;
                }}
                data-preview-mode="preroll"
                playsInline
                crossOrigin="anonymous"
                preload="auto"
                muted={
                  !viewerOnly ||
                  previewMuted ||
                  !!skimTarget ||
                  index !== visibleVideo ||
                  streamVisible ||
                  streamPreparing
                }
                data-preroll={streamVisible || index !== visibleVideo ? "" : undefined}
                data-preroll-lead={index === visibleVideo ? prerollLead : undefined}
                data-preroll-state="idle"
                onWaiting={(event) => {
                  resetTopPlayback(event.currentTarget);
                  if (event.currentTarget === videos.current[activeVideo.current]) mix?.stop();
                }}
                onSeeked={(event) => resetTopPlayback(event.currentTarget)}
                style={{
                  ...primaryStyle,
                  zIndex: index === visibleVideo ? 1 : 0,
                  opacity: index === visibleVideo ? 1 : 0,
                  visibility: streamVisible || !clip ? "hidden" : primaryStyle.visibility,
                }}
                aria-hidden={streamVisible || index !== visibleVideo}
                aria-label={
                  !streamVisible && index === visibleVideo ? (viewerOnly ? "素材预览" : "时间线预览") : undefined
                }
                onError={() => setWriteError("预览无法读取，请检查素材或代理")}
              />
            ))
          )}
          {!streamVisible &&
            config &&
            layers
              .slice(1)
              .map(({ clip, media }) => (
                <PreviewLayer
                  key={clip.id}
                  clip={clip}
                  media={media}
                  project={project}
                  src={mediaUrl(config, "media", media.id)}
                  at={previewAt}
                  playback={subtitleAt}
                  playing={state.playing && !streamPreparing}
                  playbackRate={playbackRate}
                />
              ))}
          <video
            ref={streamVideo}
            muted
            onWaiting={() => mix?.stop()}
            data-preview-mode="mse"
            data-preroll={!streamVisible ? "" : undefined}
            playsInline
            preload="auto"
            aria-label={streamVisible ? "时间线预览" : undefined}
            aria-hidden={!streamVisible}
            style={{
              position: "absolute",
              inset: 0,
              zIndex: streamVisible ? 1 : 0,
              opacity: streamVisible ? 1 : 0,
            }}
          />
        </div>
        {trimFrames && (
          <div className="zc-trim-frames">
            {trimFrames.map(({ edge, url }) => (
              <div key={edge}>{url && <img src={url} alt={edge === "out" ? "剪点前一帧" : "剪点后一帧"} />}</div>
            ))}
          </div>
        )}
        {clip?.speed === "map" && (
          <span
            className="zc-approx"
            title="近似：画面平滑变速按线性映射，倒放与静帧逐帧定位；声音仅支持线性变速；无转场混合"
          >
            近似
          </span>
        )}
        {previewGuides && (
          <div
            className="zc-preview-guides"
            style={{ "--preview-aspect": previewAspect } as React.CSSProperties}
            aria-hidden="true"
          >
            <div className="zc-preview-thirds" />
          </div>
        )}
        <SubtitleCanvas
          cues={captions}
          at={previewAt}
          playback={subtitleAt}
          playing={state.playing}
          styles={project?.styles ?? []}
          preview={subtitlePreview ?? (subtitleDraft ? { fields: subtitleDraft } : undefined)}
          format={project?.format}
          selected={state.selected}
          dragging={dragging}
          select={
            viewerOnly
              ? undefined
              : (cue) =>
                  update({
                    ...latest.current.state,
                    selected: [cue.cue_id],
                    subtitle_selection: { cue_ids: [cue.cue_id], editing: null },
                  })
          }
          edit={(cue) => {
            if (readOnly) return;
            update({
              ...latest.current.state,
              panel: "subtitles",
              sub: "subtitles",
              selected: [cue.cue_id],
              subtitle_selection: { cue_ids: [cue.cue_id], editing: cue.cue_id },
              subtitleBrowser: {
                ...latest.current.state.subtitleBrowser,
                search: "",
                find: latest.current.state.subtitleBrowser?.find ?? "",
                replace: latest.current.state.subtitleBrowser?.replace ?? "",
                matchCase: latest.current.state.subtitleBrowser?.matchCase ?? false,
              },
              history: { open: false, revision: null, label: null },
            });
            onEditSubtitle?.(cue);
          }}
          change={
            readOnly || viewerOnly
              ? undefined
              : (onSubtitleStyle ??
                ((cue, patch, commit) => {
                  setSubtitleDraft(patch);
                  if (commit && project)
                    void write("edit", "调整字幕样式", subtitleStyleOps(project, [cue.cue_id], patch, false));
                }))
          }
        />
      </div>
      <div className="zc-player">
        <div className="zc-player-time">
          {!viewerOnly && (
            <IconButton icon="inOut" label={markInLabel} onClick={() => markRange("mark_in")} disabled={!project} />
          )}
          <output ref={clock} aria-label="播放时码">
            {project ? timecode(previewAt, project) : "00:00:00:00"}
          </output>
          <span className="zc-meta zc-player-duration">
            / {project ? timecode(project.duration.t, project) : "00:00:00:00"}
          </span>
        </div>
        <div className="zc-player-transport">
          <IconButton icon="back" label="上一个剪点" onClick={() => jumpCut(-1)} disabled={!project} />
          <IconButton
            icon="stepBack"
            label="上一帧"
            title={`上一帧 ${keymap.step_back ?? ""}`.trim()}
            onClick={() => handleShortcut("", null, viewerOnly ? "media" : "timeline", "step_back")}
            disabled={!project}
          />
          <button
            type="button"
            className="zc-icon-btn zc-play-button"
            aria-label={state.playing ? "暂停" : "播放"}
            disabled={!project}
            onClick={() => handleShortcut("", null, viewerOnly ? "media" : "timeline", "play_pause")}
          >
            <Icon name={state.playing ? "pause" : "play"} />
          </button>
          <IconButton
            icon="stepForward"
            label="下一帧"
            title={`下一帧 ${keymap.step_fwd ?? ""}`.trim()}
            onClick={() => handleShortcut("", null, viewerOnly ? "media" : "timeline", "step_fwd")}
            disabled={!project}
          />
          <IconButton icon="fwd" label="下一个剪点" onClick={() => jumpCut(1)} disabled={!project} />
        </div>
        <div className="zc-player-options">
          <select
            className="zc-preview-rate"
            aria-label="播放倍速"
            value={playbackRate}
            disabled={!project}
            onChange={(event) => {
              const rate = previewRates.find((value) => String(value) === event.currentTarget.value);
              if (rate === undefined || rate === playbackRate) return;
              playbackAt.current = null;
              setPlaybackRate(rate);
              if (state.playing) update({ ...state, playhead: { at: currentPlayhead() } });
            }}
          >
            {playbackRate < 0 && <option value={playbackRate}>{`⟲ ${-playbackRate}×`}</option>}
            {previewRates.map((rate) => (
              <option key={rate} value={rate}>
                {rate}×
              </option>
            ))}
          </select>
          <IconButton
            icon="guides"
            label="安全框和三分线"
            pressed={previewGuides}
            onClick={() => setPreviewGuides((visible) => !visible)}
          />
          <IconButton
            icon="volume"
            label="音量"
            pressed={previewMuted}
            onClick={() => setPreviewMuted((muted) => !muted)}
          />
          <IconButton
            icon="fit"
            label="全屏"
            onClick={(event) => {
              void event.currentTarget.closest(".zc-viewer")?.requestFullscreen?.();
            }}
          />
        </div>
      </div>
      {viewerOnly && project && (
        <div className="zc-source-scrub">
          <input
            type="range"
            aria-label="素材进度"
            min={0}
            max={Number(frameAt(project.duration.t, project.edit_rate))}
            value={Number(frameAt(at, project.edit_rate))}
            onChange={(e) => seek(frameTime(BigInt(e.target.value), project.edit_rate))}
          />
          {state.media && (
            <span
              className="zc-source-range"
              style={{
                left: `${pixelAt(state.media.in ?? "0s", 100) / pixelAt(project.duration.t, 1)}%`,
                width: `${(pixelAt(state.media.out ?? project.duration.t, 100) - pixelAt(state.media.in ?? "0s", 100)) / pixelAt(project.duration.t, 1)}%`,
              }}
            />
          )}
        </div>
      )}
    </section>
  );
  return (
    <>
      {project && clipMenu?.path === state.project && clipMenu.element.isConnected && (
        <ClipMenu
          anchor={clipMenu}
          project={project}
          ids={clipMenu.ids}
          keymap={keymap}
          blocked={clipBlocked}
          edit={editClips}
          inspect={onOpenClipInspector}
          close={() => setClipMenu(null)}
          copyError={() => setWriteError("复制时码失败")}
        />
      )}
      {project &&
        clipInspectorTarget &&
        createPortal(
          <ClipInspector
            key={JSON.stringify([state.project, project.id, state.selected])}
            project={project}
            ids={state.selected}
            blocked={clipBlocked}
            gainPreview={activeGainPreview}
            previewGain={setGainPreview}
            edit={editClips}
          />,
          clipInspectorTarget,
        )}
      {cueMenu && (
        <div ref={cueMenuRef} role="menu" aria-label="字幕片段" className="zc-cue-menu" tabIndex={-1}>
          <IconButton
            icon="refresh"
            label="恢复自动时间"
            role="menuitem"
            disabled={
              busy ||
              readOnly ||
              !project?.transcripts?.some((item) => item.cues.some((cue) => cue.id === cueMenu.cue.cue_id))
            }
            onClick={() => {
              setCueMenu(null);
              cueMenu.element.focus();
              void write("edit", "恢复自动时间", [{ op: "set_cue", cue_id: cueMenu.cue.cue_id, timing: null }]);
            }}
          />
        </div>
      )}
      {timelineMenu && timelineMenu.path === state.project && (
        <fieldset
          ref={menuRef}
          className="zc-cue-menu zc-timeline-menu"
          aria-label={timelineMenu.markerId ? "标记操作" : "空隙操作"}
          tabIndex={-1}
        >
          {timelineMenu.markerId ? (
            <button
              type="button"
              disabled={busy || readOnly}
              onClick={() => {
                setTimelineMenu(null);
                timelineMenu.element.focus();
                void write("edit", "删除标记", [{ op: "remove_marker", marker_id: timelineMenu.markerId }]);
              }}
            >
              删除标记
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={busy || readOnly || !timelineMenu.gap}
                onClick={() => {
                  setTimelineMenu(null);
                  timelineMenu.element.focus();
                  editAction("ripple_delete", timelineMenu.gap);
                }}
              >
                合拢这段空隙
              </button>
              <button
                type="button"
                disabled={busy || readOnly || !gaps.length}
                onClick={() => {
                  setTimelineMenu(null);
                  timelineMenu.element.focus();
                  editAction("close_all_gaps");
                }}
              >
                合拢全部空隙
              </button>
            </>
          )}
        </fieldset>
      )}
      {!hideViewer && (viewerTarget ? createPortal(viewer, viewerTarget) : viewer)}
      {!viewerOnly && !hideTimeline && (
        <section className="zc-timeline-card zc-panel" aria-label="时间线卡片" data-editor-region="timeline">
          <section aria-label="工具栏" className="zc-toolbar">
            <fieldset className="zc-seg zc-track-view" aria-label="轨道视图">
              <button type="button" aria-pressed={!abRoll} onClick={() => changeTrackView(false)}>
                全轨
              </button>
              <button type="button" aria-pressed={abRoll} onClick={() => changeTrackView(true)}>
                A/B Roll
              </button>
            </fieldset>
            <IconButton
              icon="select"
              label={`选择 ${keymap.tool_select ?? ""}`}
              pressed={tool === "select"}
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                setBladeHover(null);
                setPositionTool(false);
                setTool("select");
              }}
            />
            <IconButton
              icon="blade"
              label={`切割 ${keymap.tool_blade ?? ""}`}
              pressed={tool === "blade"}
              disabled={!project || busy || readOnly}
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                setBladeHover(null);
                setPositionTool(false);
                setTool("blade");
              }}
            />
            <IconButton
              icon="splitAtHead"
              label="在播放头处分割"
              title={`在播放头处分割 ${keymap.split_at_playhead ?? ""}`.trim()}
              disabled={!!commandAvailability("split_at_playhead", at)}
              onClick={() => {
                const cut = currentPlayhead();
                if (!commandAvailability("split_at_playhead", cut)) editAction("split_at_playhead", undefined, cut);
              }}
            />
            <IconButton
              icon="rippleDelete"
              label="波纹删除"
              title={`波纹删除 ${keymap.ripple_delete ?? ""}`.trim()}
              disabled={!!commandAvailability("ripple_delete")}
              onClick={() => {
                if (!commandAvailability("ripple_delete")) editAction("ripple_delete");
              }}
            />
            <IconButton
              icon="follow"
              label="跟随播放头"
              pressed={followPlayhead}
              onClick={() => {
                followScrollAt.current = -Infinity;
                const scroller = gestures.scroller.current;
                if (followPlayhead && scroller) scroller.scrollTo?.({ left: scroller.scrollLeft, behavior: "instant" });
                setFollowPlayhead((follow) => !follow);
              }}
            />
            <IconButton
              icon="fit"
              label="缩放适合全片"
              title={`缩放适合全片 ${keymap.zoom_fit ?? ""}`.trim()}
              disabled={!project || project.duration.t === "0s"}
              onClick={fitTimeline}
            />
            <IconButton
              icon="marker"
              label={`加标记 ${keymap.add_marker ?? ""}`}
              disabled={!project || busy || readOnly}
              onClick={marker}
            />
            {hideViewer && (
              <IconButton icon="inOut" label={markInLabel} onClick={() => markRange("mark_in")} disabled={!project} />
            )}
            {revisionControlsTarget ? createPortal(revisionControls, revisionControlsTarget) : revisionControls}
            <IconButton
              icon="snap"
              label="吸附"
              title={`吸附 ${keymap.toggle_snap ?? ""}`.trim()}
              pressed={snap}
              onClick={() => void setUi({ snap: !snap })}
            />
            <IconButton
              icon="magnet"
              label={preset === "fcp" ? "位置工具" : "磁性"}
              title={`${preset === "fcp" ? "位置工具" : "磁性"} ${keymap.toggle_magnetic ?? ""}`.trim()}
              pressed={preset === "fcp" ? positionTool : magnetic}
              onClick={() => {
                if (preset === "fcp") {
                  setPositionTool((active) => !active);
                  setTool("select");
                } else void setUi({ magnetic: !magnetic });
              }}
            />
            <IconButton
              icon="eye"
              label="浏览条"
              title={`浏览条 ${keymap.toggle_skimming ?? ""}`.trim()}
              pressed={skimming}
              onClick={() => void setUi({ skimming: !skimming })}
            />
            <IconButton
              icon="roll"
              label={`滚动编辑 ${keymap.tool_roll ?? ""}`}
              pressed={tool === "roll"}
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                setBladeHover(null);
                setPositionTool(false);
                setTool("roll");
              }}
            />
            {(["slip", "slide"] as const).map((mode) => (
              <IconButton
                key={mode}
                icon={mode}
                label={`${mode === "slip" ? "滑动内容" : "滑动片段"} ${keymap[`tool_${mode}`] ?? ""}`.trim()}
                pressed={tool === mode}
                disabled={!project || busy || readOnly}
                onClick={() => {
                  temporaryTool.current = null;
                  setBladeHover(null);
                  setPositionTool(false);
                  setTool(mode);
                }}
              />
            ))}
            {project && (
              <select
                aria-label="标记"
                value=""
                onChange={(event) => {
                  const marker = reviewMarkers.find((marker) => marker.id === event.target.value);
                  if (marker) jumpMarker(marker.id, marker.at.t);
                }}
              >
                <option value="">标记</option>
                {reviewMarkers.map((marker) => (
                  <option key={marker.id} value={marker.id}>
                    {timecode(marker.at.t, project)} {marker.text}
                  </option>
                ))}
              </select>
            )}
            <span className="zc-grow" />
            <span className="zc-count" title="片段">
              <Icon name="clip" />
              {project?.tracks.reduce((count, track) => count + track.clips.length, 0) ?? 0}
            </span>
            <span className="zc-count" title="字幕">
              <Icon name="subtitle" />
              {project?.cues.length ?? 0}
            </span>
            {onPlacementChange && !readOnly && (
              <label className="zc-placement">
                放入
                <select value={placement} onChange={(event) => onPlacementChange(event.target.value as Placement)}>
                  <option value="av">音画</option>
                  <option value="video">仅画面</option>
                  <option value="audio">仅声音</option>
                </select>
              </label>
            )}
            <IconButton icon="search" label="缩放" onClick={() => gestures.zoom(48)} />
            <input
              aria-label="时间线缩放"
              type="range"
              min={Math.min(12, scale)}
              max={Math.max(192, scale)}
              step="any"
              value={scale}
              onChange={(event) => gestures.zoom(Number(event.target.value))}
            />
          </section>
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: Timeline keyboard actions are handled by the window listener. */}
          <section
            aria-label="时间线"
            className={`zc-timeline zc-track-height-${trackHeight}${tool === "blade" ? " is-blade" : ""}`}
            data-tool={positionTool && tool === "select" ? "position" : tool}
            ref={gestures.scroller}
            tabIndex={-1}
            {...gestures.handlers}
            {...drop.handlers}
            onScroll={(event) => {
              gestures.handlers.onScroll();
              const scroller = event.currentTarget;
              scroller.style.setProperty("--timeline-scroll-left", `${scroller.scrollLeft}px`);
            }}
            onPointerDown={(event) => {
              if ((event.target as Element).closest(".zc-track-controls,.zc-track-menu")) return;
              if (tool !== "blade" || (event.target as Element).closest(".zc-clip-video,.zc-clip-audio"))
                gestures.handlers.onPointerDown(event);
            }}
            onClick={(event) => {
              if ((event.target as Element).closest(".zc-track-controls,.zc-track-menu")) return;
              if (tool !== "blade") gestures.handlers.onClick(event);
            }}
            onContextMenu={(event) => {
              const target = event.target as HTMLElement;
              if (
                !target.closest(".zc-timeline-content") ||
                target.closest(".zc-clip,.zc-seam,.zc-track-name,.zc-ruler-row,.zc-playhead")
              )
                return;
              event.preventDefault();
              const gap = gaps.find((gap) => gap.start === target.closest<HTMLElement>(".zc-gap")?.dataset.gap);
              if (gap) selectGap(gap);
              setTimelineMenu({
                path: state.project,
                element: target,
                x: event.clientX,
                y: event.clientY,
                ...(gap ? { gap } : {}),
              });
            }}
            onPointerMove={(event) => {
              gestures.handlers.onPointerMove(event);
              setMetaKey(event.metaKey);
              const overTimeline = (event.target as Element).closest(".zc-track-lane,.zc-ruler");
              setHoverX(!dragging.current && overTimeline ? event.clientX : null);
              if (skimming && overTimeline && !dragging.current && !state.playing && state.preview === "media")
                update({ ...state, preview: "timeline" });
              if (tool !== "blade") return;
              const clip = (event.target as Element).closest<HTMLElement>(".zc-clip-video,.zc-clip-audio");
              setBladeHover(
                tool === "blade" && clip && !clip.closest(".is-track-locked") && !dragging.current
                  ? { id: clip.dataset.selectionId ?? "", x: event.clientX, shift: event.shiftKey, alt: event.altKey }
                  : null,
              );
            }}
            onPointerLeave={() => {
              setBladeHover(null);
              setHoverX(null);
            }}
            onPointerDownCapture={(event) => {
              if ((event.target as Element).closest(".zc-track-controls,.zc-track-menu")) return;
              setHoverX(null);
              if (!(event.target as Element).closest(".zc-marker,.zc-marker-text")) selectMarker(null);
              if (temporaryTool.current) temporaryTool.current.used = true;
              setBladeHover(null);
              if (
                event.button === 0 &&
                !(event.target as Element).closest(
                  'input,textarea,select,[contenteditable]:not([contenteditable="false"]),.zc-selectable,p[role="alert"]',
                )
              ) {
                const focus =
                  (event.target as Element).closest<HTMLElement>("button,[tabindex]") ?? event.currentTarget;
                focus.focus({ preventScroll: true });
                preventPointerSelection(event);
                window.getSelection()?.removeAllRanges();
              }
              if (tool !== "blade" && state.preview === "media")
                update({ ...state, preview: "timeline", playing: false });
            }}
          >
            <DropCardPreview visual={drop.cardPreview} />
            {drop.error && (
              <p role="alert" className="zc-drop-error">
                {drop.error}
              </p>
            )}
            {hideViewer && error && (
              <p role="alert" title={errorDetail}>
                {error}
              </p>
            )}
            <DragFeedbackPortal
              visual={dragFeedback}
              reason={movePreview?.reason ?? undefined}
              copyMessage={copyPreview?.error ?? copyPreview?.warning ?? undefined}
            />
            {project && (
              <div className="zc-timeline-content" style={{ width: `calc(var(--track-label-w) + ${width}px)` }}>
                <div className="zc-ruler-row">
                  <span className="zc-track-name zc-ruler-corner" aria-hidden="true" />
                  <div
                    className="zc-ruler"
                    style={{ width }}
                    role="slider"
                    tabIndex={0}
                    aria-label="时间标尺"
                    aria-valuemin={0}
                    aria-valuemax={Number(frameAt(project.duration.t, project.edit_rate))}
                    aria-valuenow={Number(frameAt(at, project.edit_rate))}
                    onPointerDown={(event) => {
                      const ruler = event.currentTarget;
                      if (gestures.start(event, { move: (event) => point(event.clientX, ruler) }))
                        point(event.clientX, ruler);
                    }}
                  >
                    {aiChanges &&
                      [...aiChanges.removals].map(([id, removal]) => (
                        <span
                          className="zc-ai-removal-tick"
                          key={id}
                          title={removal.label}
                          style={{ left: pixelAt(removal.at, scale) }}
                        />
                      ))}
                    {markedRange && (
                      <span
                        className="zc-timeline-range"
                        aria-hidden="true"
                        style={{ left: pixelAt(markedRange.start, scale), width: pixelAt(markedRange.duration, scale) }}
                      />
                    )}
                    {visibleChapters.map(({ marker, index, end }) => (
                      <span
                        key={marker.id}
                        className={`zc-chapter-bar${index % 2 ? " is-alternate" : ""}`}
                        title={`章节：${marker.text}`}
                        style={{
                          left: pixelAt(marker.at.t, scale),
                          width: Math.max(0, pixelAt(end, scale) - pixelAt(marker.at.t, scale)),
                        }}
                      >
                        <button
                          type="button"
                          className="zc-chapter-edge"
                          data-marker-id={marker.id}
                          aria-label={`移动章节「${marker.text}」起点`}
                          title={`章节：${marker.text}`}
                          onPointerDown={(event) => {
                            event.stopPropagation();
                            if (busy || readOnly) return;
                            const element = event.currentTarget.parentElement;
                            const ruler = element?.parentElement;
                            if (!element || !ruler) return;
                            const left = element.style.left;
                            const width = element.style.width;
                            const reset = () => {
                              element.style.left = left;
                              element.style.width = width;
                            };
                            gestures.start(event, {
                              move: (event) => {
                                const target = seekTarget(project, project.cues, {
                                  at: dropPoint(event.clientX, ruler) ?? marker.at.t,
                                });
                                const endPixel = pixelAt(end, scale);
                                element.style.left = `${pixelAt(target, scale)}px`;
                                element.style.width = `${Math.max(0, endPixel - pixelAt(target, scale))}px`;
                              },
                              end: (event, moved) => {
                                reset();
                                if (!moved) return;
                                const target = seekTarget(project, project.cues, {
                                  at: dropPoint(event.clientX, ruler) ?? marker.at.t,
                                });
                                if (target !== marker.at.t)
                                  void write("edit", `移动章节「${marker.text}」`, [
                                    { op: "update_marker", marker_id: marker.id, at: target },
                                  ]);
                              },
                              cancel: reset,
                            });
                          }}
                          onClick={() => seek(marker.at.t)}
                        />
                      </span>
                    ))}
                    {!readOnly &&
                      !viewerOnly &&
                      (cacheStatus?.revision === undefined || cacheStatus.revision === project.revision?.id) &&
                      cacheStatus?.segments?.flatMap((segment) => {
                        if (segment.state === "ready") return [];
                        const clip =
                          segment.start === undefined
                            ? project.tracks
                                .filter((track) => track.kind === "video" && track.enabled)
                                .flatMap((track) => track.clips)
                                .find(
                                  (clip) =>
                                    clip.id === segment.clip_id &&
                                    clip.enabled &&
                                    project.media.some((media) => media.id === clip.media_id && media.kind === "video"),
                                )
                            : undefined;
                        const start = segment.start ?? clip?.timeline_in.t;
                        const end = segment.end ?? clip?.timeline_out.t;
                        if (start === undefined || end === undefined || !inWindow(start, end)) return [];
                        const message =
                          cacheStatus.paused === "battery"
                            ? "用电池时暂停了预览准备，可在设置里关掉"
                            : "这段还没准备好，播放到这里可能卡顿";
                        return (
                          <button
                            key={`${segment.clip_id}:${start}`}
                            type="button"
                            className={`zc-render-bar${segment.state === "building" ? " is-building" : ""}`}
                            title={message}
                            aria-label={`${message}，打开预览与缓存设置`}
                            style={{
                              left: pixelAt(start, scale),
                              width: Math.max(0, pixelAt(end, scale) - pixelAt(start, scale)),
                            }}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={() => onOpenSettings?.("预览与缓存")}
                          />
                        );
                      })}
                    {ticks.map((tick) => (
                      <span
                        key={tick.at}
                        className={`zc-tick${tick.major ? " is-major" : ""}`}
                        style={{ left: tick.left }}
                      >
                        {tick.major ? tick.label : null}
                      </span>
                    ))}
                    {visibleMarkers.map((marker) => {
                      const review = marker.kind === "review";
                      if (markerDraft?.path === state.project && markerDraft.id === marker.id)
                        return (
                          <input
                            key={marker.id}
                            ref={(element) => {
                              if (element && document.activeElement !== element) element.focus();
                            }}
                            className="zc-marker-text"
                            data-marker-id={marker.id}
                            style={{ left: pixelAt(marker.at.t, scale) }}
                            aria-label="标记文字"
                            value={markerDraft.text}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => event.stopPropagation()}
                            onChange={(event) => setMarkerDraft({ ...markerDraft, text: event.target.value })}
                            onBlur={finishMarkerText}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" || event.key === "Escape") {
                                event.preventDefault();
                                event.stopPropagation();
                                if (event.key === "Enter") finishMarkerText();
                                else setMarkerDraft(null);
                              }
                            }}
                          />
                        );
                      const editText = () => {
                        if (review && !readOnly && !busy)
                          setMarkerDraft({ path: state.project, id: marker.id, text: marker.text });
                      };
                      const menu = (element: HTMLElement, x: number, y: number) => {
                        selectMarker({ path: state.project, id: marker.id });
                        setTimelineMenu({ path: state.project, element, x, y, markerId: marker.id });
                      };
                      return (
                        <button
                          type="button"
                          key={marker.id}
                          className="zc-marker"
                          data-marker-id={marker.id}
                          title={marker.text}
                          aria-label={marker.text}
                          aria-pressed={
                            review
                              ? markerSelection?.path === state.project && markerSelection.id === marker.id
                              : undefined
                          }
                          style={{ left: pixelAt(marker.at.t, scale) }}
                          onPointerDown={(event) => {
                            event.stopPropagation();
                            const element = event.currentTarget;
                            const ruler = element.parentElement;
                            if (!review || !ruler || readOnly || busy) return;
                            const origin =
                              event.clientX - (ruler.getBoundingClientRect().left + pixelAt(marker.at.t, scale));
                            const target = (x: number) =>
                              seekTarget(project, project.cues, {
                                at: dropPoint(x - origin, ruler) ?? marker.at.t,
                              });
                            const reset = () => {
                              element.style.left = `${pixelAt(marker.at.t, scale)}px`;
                            };
                            gestures.start(event, {
                              edgeScroll: true,
                              move: (event) => {
                                element.style.left = `${pixelAt(target(event.clientX), scale)}px`;
                              },
                              end: (event, moved) => {
                                reset();
                                if (!moved) return;
                                const at = target(event.clientX);
                                if (at !== marker.at.t)
                                  void write("edit", "移动标记", [{ op: "update_marker", marker_id: marker.id, at }]);
                              },
                              cancel: reset,
                            });
                          }}
                          onClick={() => (review ? jumpMarker(marker.id, marker.at.t) : seek(marker.at.t))}
                          onDoubleClick={editText}
                          onContextMenu={(event) => {
                            if (!review) return;
                            event.preventDefault();
                            event.stopPropagation();
                            menu(event.currentTarget, event.clientX, event.clientY);
                          }}
                          onKeyDown={(event) => {
                            if (!review) return;
                            if (event.key === "F2") {
                              event.preventDefault();
                              editText();
                            } else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                              event.preventDefault();
                              const bounds = event.currentTarget.getBoundingClientRect();
                              menu(event.currentTarget, bounds.left, bounds.bottom);
                            }
                          }}
                        />
                      );
                    })}
                  </div>
                </div>
                {displayedTracks.map(({ track, index }) => (
                  <div
                    key={track.id}
                    className={`zc-track zc-track-${track.kind}`}
                    style={{ height: trackHeightAt(track.id) }}
                  >
                    {renderTrackHead(track, index)}
                    {/* biome-ignore lint/a11y/useSemanticElements: A timeline drop lane is not a form fieldset. */}
                    <div
                      role="group"
                      aria-label={`${track.name} 放置区域`}
                      className={`zc-track-lane${track.id === primary?.id ? " is-primary-storyline" : ""}${track.locked ? " is-track-locked" : ""}${!track.enabled ? " is-track-disabled" : ""}`}
                      data-track-id={track.id}
                      style={{ width, cursor: track.locked ? "not-allowed" : undefined }}
                    >
                      {track.kind !== "subtitle" &&
                        (!primary || track.id === primary.id) &&
                        tool !== "blade" &&
                        visibleGaps.map((gap) => (
                          <button
                            key={gap.start}
                            type="button"
                            className="zc-gap"
                            data-gap={gap.start}
                            aria-label={`空隙 ${timecode(gap.start, project)}`}
                            aria-pressed={state.gap?.start === gap.start && state.gap.duration === gap.duration}
                            style={{ left: pixelAt(gap.start, scale), width: pixelAt(gap.duration, scale) }}
                            onClick={() => selectGap(gap)}
                            onKeyDown={(event) => {
                              if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
                              event.preventDefault();
                              const bounds = event.currentTarget.getBoundingClientRect();
                              selectGap(gap);
                              setTimelineMenu({
                                path: state.project,
                                element: event.currentTarget,
                                x: bounds.left,
                                y: bounds.bottom,
                                gap,
                              });
                            }}
                          />
                        ))}
                      {bladeTarget && bladeTracks.some((item) => item.id === track.id) && (
                        <span
                          aria-hidden="true"
                          className={`zc-blade-line${bladeTarget.line !== null ? " is-snapped" : ""}`}
                          data-label-side={bladeLabelOnLeft ? "left" : undefined}
                          style={{ left: pixelAt(bladeTarget.to, scale) }}
                        >
                          {bladeTracks[0]?.id === track.id && <output>{timecode(bladeTarget.to, project)}</output>}
                        </span>
                      )}
                      {aiChanges &&
                        [...aiChanges.removals]
                          .filter(([, removal]) => removal.track === track.id)
                          .map(([id, removal]) => (
                            <span
                              className="zc-ai-removal-line"
                              key={id}
                              title={removal.label}
                              style={{ left: pixelAt(removal.at, scale) }}
                            />
                          ))}
                      <DropGhost visual={drop.preview} project={project} scale={scale} track={track.id} />
                      {copyPreview &&
                        "targets" in copyPreview &&
                        copyPreview.targets
                          .filter((item) => item.track === track.id)
                          .map((item) => (
                            <span
                              key={item.timeline_in.t}
                              aria-hidden="true"
                              className="zc-drop-preview"
                              style={{
                                left: pixelAt(item.timeline_in.t, scale),
                                width: pixelAt(item.timeline_out.t, scale) - pixelAt(item.timeline_in.t, scale),
                              }}
                            >
                              <span>+</span>
                            </span>
                          ))}
                      {visibleIntervals(seamIndexes.get(track.id) ?? [], leftTime, rightTime)
                        .concat(
                          retained?.dataset.seam || trimPreview?.following
                            ? seams.filter(
                                (point) =>
                                  point.track_id === track.id &&
                                  !inWindow(point.at) &&
                                  (retained?.dataset.seam === `${point.track_id}:${point.at}` ||
                                    trimPreview?.clips.some((clip) => clip.id === point.clip_id)),
                              )
                            : [],
                        )
                        .map((point) => (
                          <button
                            type="button"
                            key={`seam:${point.at}`}
                            data-seam={`${point.track_id}:${point.at}`}
                            aria-label={`剪点 ${track.name} ${timecode(point.at, project)}`}
                            aria-pressed={
                              state.edit_point?.track_id === point.track_id && state.edit_point.at === point.at
                            }
                            className={`zc-seam${trimPreview?.blocked && trimPreview.following && trimPreview.clips.some((clip) => clip.id === point.clip_id) ? " is-blocked" : ""}${state.edit_point?.track_id === point.track_id && state.edit_point.at === point.at ? " is-selected" : ""}`}
                            data-side={
                              state.edit_point?.track_id === point.track_id && state.edit_point.at === point.at
                                ? state.edit_point.side
                                : undefined
                            }
                            data-edit-cursor={tool === "roll" ? "roll" : undefined}
                            style={{
                              left: pixelAt(
                                trimPreview?.following && trimPreview.clips.some((clip) => clip.id === point.clip_id)
                                  ? trimPreview.to
                                  : point.at,
                                scale,
                              ),
                              cursor: track.locked ? "not-allowed" : tool === "roll" ? editCursor("roll") : "default",
                            }}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (tool === "blade") return;
                              update({
                                ...latest.current.state,
                                selected: [],
                                gap: null,
                                preview: "timeline",
                                playing: false,
                                edit_point: { track_id: point.track_id, at: point.at },
                              });
                            }}
                            onPointerDown={(event) => {
                              event.stopPropagation();
                              if (tool === "blade") return;
                              update({
                                ...latest.current.state,
                                selected: [],
                                gap: null,
                                preview: "timeline",
                                playing: false,
                                edit_point: { track_id: point.track_id, at: point.at },
                              });
                              if (readOnly || busy || track.locked || tool !== "roll") return;
                              const left = trackIndexes?.[index]?.byId.get(point.clip_id);
                              if (left) gestures.start(event, rollDrag(event, left, point));
                            }}
                          />
                        ))}
                      <SlideClipList
                        visual={slideVisual}
                        trackClips={trackIndexes?.[index]?.byId}
                        render={(slidePreview) =>
                          visibleClips(track, index, slidePreview).map((original) => {
                            const following = trimPreview?.following?.some((clip) => clip.id === original.id);
                            const trimming = following || trimPreview?.clips.some((clip) => clip.id === original.id);
                            const previewEdge = following ? "in" : trimPreview?.edge;
                            const item =
                              trimming && trimPreview && !trimPreview.story
                                ? {
                                    ...original,
                                    ...(previewEdge === "in"
                                      ? {
                                          timeline_in: { t: trimPreview.to },
                                          source_in: {
                                            t:
                                              project.media.find((media) => media.id === original.media_id)?.kind ===
                                              "image"
                                                ? "0s"
                                                : printRational(
                                                    add(
                                                      parseRational(original.source_in.t, true),
                                                      sub(
                                                        parseRational(trimPreview.to, true),
                                                        parseRational(original.timeline_in.t, true),
                                                      ),
                                                    ),
                                                    true,
                                                  ),
                                          },
                                        }
                                      : { timeline_out: { t: trimPreview.to } }),
                                  }
                                : (slidePreview?.clips.get(original.id) ?? original);
                            const clipLeft = pixelAt(item.timeline_in.t, scale);
                            const clipWidth = Math.max(1, pixelAt(item.timeline_out.t, scale) - clipLeft);
                            return (
                              <Clip
                                key={item.id}
                                selectionId={item.id}
                                connectionHint={
                                  primary && track.id !== primary.id && !readOnly
                                    ? "按住 Control+Option 点击可重设连接点"
                                    : undefined
                                }
                                aiLabel={aiChanges?.clips.get(item.id)}
                                kind={track.kind}
                                label={
                                  item.label ??
                                  project.media.find((media) => media.id === item.media_id)?.name ??
                                  item.media_id
                                }
                                selected={state.selected.includes(item.id)}
                                dimmed={
                                  !track.enabled ||
                                  !item.enabled ||
                                  (state.selected.length > 0 && !state.selected.includes(item.id))
                                }
                                style={{
                                  cursor: track.locked
                                    ? "not-allowed"
                                    : tool === "roll"
                                      ? "default"
                                      : tool === "slip" || tool === "slide"
                                        ? editCursor(tool)
                                        : undefined,
                                  left: clipLeft,
                                  width: clipWidth,
                                  ...(slidePreview?.clips.has(item.id)
                                    ? {
                                        opacity: 0.5,
                                        outline: slidePreview.blocked ? "2px solid var(--attention)" : undefined,
                                        zIndex: 4,
                                      }
                                    : {}),
                                  ...(trimming
                                    ? {
                                        opacity: 0.5,
                                        outline: trimPreview?.blocked ? "2px solid var(--attention)" : undefined,
                                        zIndex: 4,
                                      }
                                    : {}),
                                  ...(movePreview?.ids.includes(item.id)
                                    ? {
                                        opacity: 0.5,
                                        outline: movePreview.reason ? "2px solid var(--danger)" : undefined,
                                        background: movePreview.reason ? "var(--danger)" : undefined,
                                        cursor: movePreview.reason ? "not-allowed" : undefined,
                                        zIndex: 4,
                                        transform:
                                          item.id === movePreview.anchor ? `translateY(${movePreview.y}px)` : undefined,
                                      }
                                    : {}),
                                }}
                                onContextMenu={(event) => {
                                  if (track.kind === "subtitle") return;
                                  event.preventDefault();
                                  event.stopPropagation();
                                  if (event.ctrlKey && event.altKey && primary) {
                                    if (track.id !== primary.id && !readOnly)
                                      setConnectionPoint(original, event.clientX);
                                    return;
                                  }
                                  openClipMenu(item.id, event.currentTarget, event.clientX, event.clientY);
                                }}
                                onKeyDown={(event) => {
                                  if (
                                    track.kind === "subtitle" ||
                                    !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
                                  )
                                    return;
                                  event.preventDefault();
                                  const { left, bottom } = event.currentTarget.getBoundingClientRect();
                                  openClipMenu(item.id, event.currentTarget, left, bottom);
                                }}
                                onClick={(event) => {
                                  if (
                                    primary &&
                                    track.id !== primary.id &&
                                    event.ctrlKey &&
                                    event.altKey &&
                                    !readOnly
                                  ) {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    setConnectionPoint(original, event.clientX);
                                    return;
                                  }
                                  if (tool !== "blade") {
                                    gestures.select([item.id], event);
                                    return;
                                  }
                                  if (busy || readOnly || track.locked || track.kind === "subtitle") return;
                                  const target = timelinePoint(event.clientX);
                                  if (
                                    !target ||
                                    !contains(item.timeline_in.t, item.timeline_out.t, target.to) ||
                                    compare(parseRational(target.to, true), parseRational(item.timeline_in.t, true)) <=
                                      0
                                  )
                                    return;
                                  void write(
                                    "edit",
                                    event.shiftKey ? "所有轨道在落点切开" : "切开片段",
                                    event.shiftKey
                                      ? splitAllAt(project, target.to)
                                      : [
                                          {
                                            op: "split",
                                            clip_id: item.id,
                                            at: target.to,
                                            ...(event.altKey ? { linked: false } : {}),
                                          },
                                        ],
                                  );
                                }}
                              >
                                {movePreview?.coverage
                                  .filter(({ clipId }) => clipId === item.id)
                                  .map(({ offset, duration }) => (
                                    <span
                                      key={offset}
                                      className="zc-move-overwrite"
                                      aria-hidden="true"
                                      style={{ left: pixelAt(offset, scale), width: pixelAt(duration, scale) }}
                                    />
                                  ))}
                                {!track.locked && original.time_map && (tool === "select" || tool === "roll") && (
                                  <>
                                    <span
                                      className="zc-trim-in zc-clip-trim-disabled"
                                      title="变速片段无法修剪"
                                      aria-hidden="true"
                                    />
                                    <span
                                      className="zc-trim-out zc-clip-trim-disabled"
                                      title="变速片段无法修剪"
                                      aria-hidden="true"
                                    />
                                  </>
                                )}
                                {track.kind !== "subtitle" &&
                                  !track.locked &&
                                  (tool === "select" || tool === "roll") &&
                                  !readOnly &&
                                  !busy &&
                                  !original.time_map &&
                                  original.speed !== "map" &&
                                  (["in", "out"] as const).map((edge) => {
                                    const connected = pointKeys.has(
                                      `${track.id}:${edge === "in" ? original.timeline_in.t : original.timeline_out.t}`,
                                    );
                                    const mode =
                                      tool === "roll" && connected
                                        ? "roll"
                                        : dragMagnetic(metaKey, track.id)
                                          ? "ripple"
                                          : "trim";
                                    return (
                                      <span
                                        key={edge}
                                        aria-hidden="true"
                                        data-trim-edge={edge}
                                        data-edit-cursor={mode}
                                        style={{ cursor: editCursor(mode, edge) }}
                                        className={`zc-trim-handle zc-trim-${edge}${trimming && previewEdge === edge && trimPreview?.blocked ? " is-blocked" : ""}`}
                                        title={
                                          mode === "roll"
                                            ? "拖动滚动剪点"
                                            : edge === "in"
                                              ? "拖动修剪入点；Option/Alt 只修剪单轨"
                                              : "拖动修剪出点；Option/Alt 只修剪单轨"
                                        }
                                      />
                                    );
                                  })}
                                {track.kind === "video" ? (
                                  <Film
                                    clip={item}
                                    width={clipWidth}
                                    scale={scale}
                                    config={config}
                                    first={Math.max(0, Math.floor((viewport.left - clipLeft) / 96))}
                                    end={Math.min(
                                      Math.ceil(clipWidth / 96),
                                      Math.ceil((viewport.right - clipLeft) / 96),
                                    )}
                                  />
                                ) : (
                                  <Wave
                                    clip={item}
                                    width={clipWidth}
                                    scale={scale}
                                    config={config}
                                    firstPixel={Math.max(0, Math.floor((viewport.left - clipLeft) / 768) * 768)}
                                    lastPixel={Math.min(clipWidth, Math.ceil((viewport.right - clipLeft) / 768) * 768)}
                                    hasAudio={project.media.some(
                                      (media) =>
                                        media.id === item.media_id && (media.kind === "audio" || !!media.audio),
                                    )}
                                  />
                                )}
                              </Clip>
                            );
                          })
                        }
                      />
                      {track.kind === "subtitle" &&
                        visibleIntervals(trackIndexes?.[index]?.cues ?? [], leftTime, rightTime)
                          .concat(
                            extraCue?.track_id === track.id && !inWindow(extraCue.start, extraCue.end)
                              ? [extraCue]
                              : [],
                          )
                          .map((cue) => {
                            const trimming = cuePreview?.cue === cue;
                            const endpoints = cueEndpoints.get(cue.cue_id);
                            const shown = cue.tokens?.map((token) => token.id) ?? cue.token_ids;
                            const start = trimming && cuePreview.edge === "in" ? cuePreview.target.to : cue.start;
                            const end = trimming && cuePreview.edge === "out" ? cuePreview.target.to : cue.end;
                            return (
                              <Clip
                                key={cueKey(cue)}
                                cueKey={cueKey(cue)}
                                selectionId={cue.cue_id}
                                kind="subtitle"
                                label={cue.text.replaceAll("\n", " ")}
                                selected={state.selected.includes(cue.cue_id)}
                                dimmed={
                                  !track.enabled || (state.selected.length > 0 && !state.selected.includes(cue.cue_id))
                                }
                                style={{
                                  left: pixelAt(start, scale),
                                  width: Math.max(1, pixelAt(end, scale) - pixelAt(start, scale)),
                                  cursor: "not-allowed",
                                  ...(trimming ? { opacity: 0.5, zIndex: 4 } : {}),
                                }}
                                onClick={(event) => {
                                  if (tool !== "blade") gestures.select([cue.cue_id], event);
                                }}
                                onDoubleClick={() => {
                                  if (readOnly || tool === "blade") return;
                                  update({
                                    ...latest.current.state,
                                    panel: "subtitles",
                                    sub: "subtitles",
                                    preview: "timeline",
                                    playing: false,
                                    selected: [cue.cue_id],
                                    playhead: { at: cue.start },
                                    subtitleBrowser: {
                                      ...state.subtitleBrowser,
                                      search: "",
                                      find: state.subtitleBrowser?.find ?? "",
                                      replace: state.subtitleBrowser?.replace ?? "",
                                      matchCase: state.subtitleBrowser?.matchCase ?? false,
                                    },
                                    history: { open: false, revision: null, label: null },
                                  });
                                  onEditSubtitle?.(cue);
                                }}
                                onContextMenu={(event) => {
                                  event.preventDefault();
                                  if (!readOnly)
                                    setCueMenu({
                                      cue,
                                      x: event.clientX,
                                      y: event.clientY,
                                      element: event.currentTarget,
                                    });
                                }}
                              >
                                {!readOnly &&
                                  !busy &&
                                  !track.locked &&
                                  tool === "select" &&
                                  (["in", "out"] as const).map(
                                    (edge) =>
                                      endpoints?.[edge] &&
                                      (!shown || (edge === "in" ? shown[0] : shown.at(-1)) === endpoints[edge]) && (
                                        <span
                                          key={edge}
                                          aria-hidden="true"
                                          data-trim-edge={edge}
                                          className={`zc-trim-handle zc-trim-${edge}`}
                                          title={edge === "in" ? "调整字幕开始时间" : "调整字幕结束时间"}
                                        />
                                      ),
                                  )}
                              </Clip>
                            );
                          })}
                    </div>
                  </div>
                ))}
                <div className="zc-timeline-overlay">
                  <DropGhost visual={drop.preview} project={project} scale={scale} />
                  {primary && (
                    <StorylinePins
                      scroller={gestures.scroller}
                      layoutKey={displayedTracks.map(({ track }) => track.id).join("\0")}
                      primary={primary.id}
                      pins={pins}
                      canReset={!readOnly}
                      clips={clipOwners}
                      shifts={storylinePreview}
                      scale={scale}
                      left={viewport.left}
                      right={viewport.right}
                    />
                  )}
                  {(movePreview?.target.insert || movePreview?.insertAt != null) && (
                    <div
                      role="img"
                      className="zc-insert-line"
                      aria-label="插入位置"
                      style={{
                        left: `calc(var(--track-label-w) + ${pixelAt(movePreview.insertAt ?? movePreview.target.to, scale)}px)`,
                      }}
                    />
                  )}
                  {snap && snapPreview?.line != null && (
                    <div
                      className="zc-snap-line"
                      style={{ left: `calc(var(--track-label-w) + ${Math.round(pixelAt(snapPreview.line, scale))}px)` }}
                    />
                  )}
                  {skimTarget && tool !== "blade" && (
                    <div
                      aria-hidden="true"
                      className="zc-skimmer"
                      style={{ left: `calc(var(--track-label-w) + ${pixelAt(skimTarget.to, scale)}px)` }}
                    />
                  )}
                  <div
                    ref={playhead}
                    className="zc-playhead"
                    style={{ left: `calc(var(--track-label-w) + ${pixelAt(at, scale)}px)` }}
                  >
                    <button
                      type="button"
                      aria-label="播放头"
                      onPointerDown={(event) => {
                        const ruler = event.currentTarget
                          .closest(".zc-timeline-content")
                          ?.querySelector<HTMLElement>(".zc-ruler");
                        if (ruler) gestures.start(event, { move: (event) => point(event.clientX, ruler) });
                      }}
                    >
                      ▼
                    </button>
                  </div>
                </div>
              </div>
            )}
          </section>
          <output className="zc-meta zc-move-status" role={writeError ? "alert" : undefined} title={writeErrorDetail}>
            {writeError ?? clipboardStatus}
          </output>
        </section>
      )}
    </>
  );
}
