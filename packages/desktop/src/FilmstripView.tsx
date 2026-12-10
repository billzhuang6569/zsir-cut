import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./components.js";
import { loadMediaResource, type Thumbs, thumbnailStyle, useMediaCache } from "./media-cache.js";
import {
  filmstripCells,
  filmstripHeight,
  filmstripPercent,
  filmstripPoint,
  filmstripRange,
  sourceRate,
} from "./mediaFilmstrip.js";
import type { UiState } from "./state.js";
import { mediaUrl } from "./TimelinePreview.js";
import {
  add,
  type ClipView,
  compare,
  div,
  type MediaView,
  parseRational,
  printRational,
  rational,
  sub,
  timecode,
} from "./timeline.js";
import { Wave } from "./Wave.js";

type Config = { port: number; token: string };
type Selection = NonNullable<UiState["media"]>;
type Cell = ReturnType<typeof filmstripCells>[number];
type RangeDrag = { pointer: number; x: number; y: number; origin: string; edge?: "in" | "out"; moved: boolean };

export function MediaFilmstrip({
  media,
  seconds,
  config,
  selection,
  selected,
  select,
  hover,
  used,
}: {
  media: MediaView;
  seconds: number;
  config?: Config | undefined;
  selection?: Selection | undefined;
  selected: boolean;
  select: (patch: Partial<Selection>, skim?: boolean) => void;
  hover: (active: boolean) => void;
  used: number;
}) {
  const cells = useMemo(() => filmstripCells(media, seconds), [media, seconds]);
  const cache = useMediaCache(config, media.id);
  const [thumbs, setThumbs] = useState<Thumbs>();
  useEffect(() => {
    let active = true;
    setThumbs(undefined);
    if (config && cache?.key && cache.thumbs && media.kind === "video")
      void loadMediaResource(config, cache.key, "thumbs.json", (response) => response.json() as Promise<Thumbs>).then(
        (value) => {
          if (active) setThumbs(value);
        },
      );
    return () => {
      active = false;
    };
  }, [config, cache?.key, cache?.thumbs, media.kind]);
  const [skim, setSkim] = useState<{ cell: string; at: string } | null>(null);
  const drag = useRef<RangeDrag | null>(null);
  const read = (event: PointerEvent<HTMLDivElement>, capture = false) => {
    const root = event.currentTarget;
    const hit = capture ? (document.elementFromPoint?.(event.clientX, event.clientY) ?? event.target) : event.target;
    let element = (hit as Element | null)?.closest<HTMLElement>("[data-film-start]");
    if (!element || !root.contains(element)) {
      if (!capture) return null;
      const all = root.querySelectorAll<HTMLElement>("[data-film-start]");
      // Clamp outside the strip to the closest row and then to the nearest cell in that row.
      let nearest = Number.POSITIVE_INFINITY;
      for (const cell of all) {
        const bounds = cell.getBoundingClientRect();
        const y = Math.max(bounds.top - event.clientY, 0, event.clientY - bounds.bottom);
        const x = Math.max(bounds.left - event.clientX, 0, event.clientX - bounds.right);
        const distance = y * 10000 + x;
        if (distance < nearest) {
          nearest = distance;
          element = cell;
        }
      }
    }
    const start = element?.dataset.filmStart;
    const end = element?.dataset.filmEnd;
    if (!element || !start || !end) return null;
    const bounds = element.getBoundingClientRect();
    return {
      cell: start,
      at: filmstripPoint(media, { start, end }, event.clientX - bounds.left, bounds.width, capture),
    };
  };
  const duration = cells.at(-1)?.end ?? "0s";
  const leftMark = selection?.in ?? "0s";
  const rightMark = selection?.out ?? duration;
  const marked = !!(selection?.in || selection?.out);
  const mediaTimecode = (at: string) =>
    timecode(at, {
      edit_rate: sourceRate(media),
      start_timecode: media.start_timecode ?? "00:00:00:00",
      drop_frame: media.start_timecode?.includes(";") ?? false,
    });
  const choose = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current) return;
    const target = event.target as Element;
    const point = read(event);
    if (!point || target.closest("[data-media-drag-range]")) return;
    const edge = target.closest<HTMLElement>("[data-range-edge]")?.dataset.rangeEdge as "in" | "out" | undefined;
    drag.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      origin: edge === "in" ? rightMark : edge === "out" ? leftMark : point.at,
      ...(edge && { edge }),
    };
    if (event.isTrusted) event.currentTarget.setPointerCapture?.(event.pointerId);
    select({ at: point.at });
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (active ? active.pointer !== event.pointerId : event.buttons || event.pointerType === "touch") return;
    const point = read(event, !!active);
    if (!point) return;
    setSkim(point);
    if (active) {
      if (Math.hypot(active.x - event.clientX, active.y - event.clientY) < 4 && !active.moved) return;
      active.moved = true;
      const range = filmstripRange(media, active.origin, point.at, active.edge);
      if (range) select({ at: point.at, ...range });
    } else select({ at: point.at }, true);
  };
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer !== event.pointerId) return;
    move(event);
    drag.current = null;
  };
  const cancel = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    setSkim(null);
    hover(false);
  };
  return (
    <section className="zc-filmstrip" aria-label={media.name ?? "素材"}>
      <header>
        <button type="button" aria-pressed={selected} onClick={() => select({})}>
          {media.name ?? "未命名素材"}
        </button>
        <span className="zc-filmstrip-usage">{used ? `已用 ${used} 段` : "未用"}</span>
      </header>
      <div
        className="zc-filmstrip-cells"
        data-media-filmstrip
        data-media-id={media.id}
        data-media-name={media.name}
        onPointerDown={(event) => {
          if (event.button === 0)
            event.currentTarget.parentElement?.querySelector("button")?.focus({ preventScroll: true });
          choose(event);
        }}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onPointerEnter={() => hover(true)}
        onPointerLeave={() => {
          setSkim(null);
          hover(false);
        }}
      >
        {cells.map((cell) => {
          const left = filmstripPercent(cell.start, cell.end, leftMark);
          const right = filmstripPercent(cell.start, cell.end, rightMark);
          const exact = (at: string, leftClosed: boolean) => {
            const value = parseRational(at, true);
            const a = compare(parseRational(cell.start, true), value);
            const b = compare(value, parseRational(cell.end, true));
            return leftClosed ? a <= 0 && b < 0 : a < 0 && b <= 0;
          };
          return (
            <div
              className="zc-filmstrip-cell"
              key={cell.start}
              data-film-start={cell.start}
              data-film-end={cell.end}
              style={{ width: cell.width }}
            >
              <FilmstripCell cell={cell} media={media} config={config} cache={cache} thumbs={thumbs} />
              {marked && left < right && (
                <>
                  <span
                    className="zc-filmstrip-range"
                    style={{ left: `${left}%`, width: `${right - left}%` }}
                    data-media-drag-range
                  />
                  {exact(leftMark, true) && (
                    <span
                      className="zc-filmstrip-handle"
                      data-range-edge="in"
                      style={{ left: `${left}%` }}
                      title="调整入点"
                    />
                  )}
                  {exact(rightMark, false) && (
                    <span
                      className="zc-filmstrip-handle"
                      data-range-edge="out"
                      style={{ left: `${right}%` }}
                      title="调整出点"
                    />
                  )}
                </>
              )}
              {skim?.cell === cell.start && (
                <span
                  className="zc-media-skim-line"
                  style={{ left: `${filmstripPercent(cell.start, cell.end, skim.at)}%` }}
                >
                  <output>{mediaTimecode(skim.at)}</output>
                </span>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function FilmstripCell({
  cell,
  media,
  config,
  cache,
  thumbs,
}: {
  cell: Cell;
  media: MediaView;
  config?: Config | undefined;
  cache: ReturnType<typeof useMediaCache>;
  thumbs: Thumbs | undefined;
}) {
  const duration = sub(parseRational(cell.end, true), parseRational(cell.start, true));
  if (media.kind === "audio") {
    const clip: ClipView = {
      id: media.id,
      media_id: media.id,
      label: null,
      enabled: true,
      speed: "1",
      source_in: { t: cell.start },
      source_out: { t: cell.end },
      timeline_in: { t: "0s" },
      timeline_out: { t: printRational(duration, true) },
    };
    return <Wave clip={clip} width={cell.width} scale={div(rational(BigInt(cell.width)), duration)} config={config} />;
  }
  if (!config) return <Icon name="clip" />;
  const at = printRational(add(parseRational(cell.start, true), div(duration, rational(2n))), true);
  return cache && thumbs && !cache.fallback ? (
    <span
      className="zc-filmstrip-image"
      style={thumbnailStyle(
        config,
        cache.key,
        thumbs,
        at,
        compare(duration, parseRational(thumbs.interval, true)) < 0,
        cell.width,
        filmstripHeight,
      )}
    />
  ) : (
    <img loading="lazy" src={mediaUrl(config, "thumb", media.id, at)} alt="" draggable={false} />
  );
}
