import { type RefObject, useEffect, useLayoutEffect, useState } from "react";
import type { ProjectView } from "./connection.js";
import { type Connection, type Connections, connectionKey } from "./fcpStoryline.js";
import { add, type ClipView, parseRational, pixelAt, printRational } from "./timeline.js";

export function useStorylineConnections(project: ProjectView | null) {
  const projectId = project?.project_id ?? project?.id;
  const [saved, setSaved] = useState<{ projectId: string; pins: Map<string, Connection> }>();
  useLayoutEffect(() => {
    if (!projectId) return;
    const pins = new Map<string, Connection>();
    try {
      const prefix = connectionKey(projectId, "");
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key?.startsWith(prefix)) continue;
        const value = JSON.parse(localStorage.getItem(key) ?? "null") as Partial<Connection> | null;
        if (typeof value?.offset !== "string" || typeof value.parent !== "string") continue;
        try {
          parseRational(value.offset, true);
          pins.set(key.slice(prefix.length), { offset: value.offset, parent: value.parent });
        } catch {
          // Older or malformed saved values can use their default connection.
        }
      }
    } catch {
      // Keep the editor usable if local storage is unavailable.
    }
    setSaved({ projectId, pins });
  }, [projectId]);
  const pins = saved?.projectId === projectId ? saved?.pins : undefined;
  return {
    manual: pins,
    save(clip: string, connection: Connection) {
      if (!projectId) return;
      const next = new Map(pins);
      next.set(clip, connection);
      setSaved({ projectId, pins: next });
      try {
        localStorage.setItem(connectionKey(projectId, clip), JSON.stringify(connection));
      } catch {
        // The in-memory pin remains active.
      }
    },
  };
}

export function StorylinePins({
  scroller,
  layoutKey,
  primary,
  pins,
  canReset,
  clips,
  shifts,
  scale,
  left,
  right,
}: {
  scroller: RefObject<HTMLElement | null>;
  layoutKey: string;
  primary: string;
  pins: Connections;
  canReset: boolean;
  clips: ReadonlyMap<string, { track: string; clip: ClipView }>;
  shifts: ReadonlyMap<string, ClipView[]> | null;
  scale: number;
  left: number;
  right: number;
}) {
  const [rows, setRows] = useState<Map<string, { top: number; bottom: number }>>(new Map());
  // biome-ignore lint/correctness/useExhaustiveDependencies: Layout changes replace the measured track rows.
  useEffect(() => {
    const content = scroller.current?.querySelector(".zc-timeline-content");
    if (!content) return;
    const measure = () => {
      const top = content.getBoundingClientRect().top;
      const next = new Map<string, { top: number; bottom: number }>();
      for (const lane of content.querySelectorAll<HTMLElement>(".zc-track-lane[data-track-id]")) {
        const bounds = lane.getBoundingClientRect();
        const id = lane.dataset.trackId;
        if (id) next.set(id, { top: bounds.top - top, bottom: bounds.bottom - top });
      }
      setRows((old) =>
        old.size === next.size &&
        [...next].every(([id, row]) => old.get(id)?.top === row.top && old.get(id)?.bottom === row.bottom)
          ? old
          : next,
      );
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(content);
    for (const row of content.querySelectorAll(".zc-track-lane")) observer?.observe(row);
    return () => observer?.disconnect();
  }, [scroller, layoutKey]);
  const [hovered, setHovered] = useState<string>();
  const [resetHeld, setResetHeld] = useState(false);
  useEffect(() => {
    const timeline = scroller.current;
    if (!timeline) return;
    const reset = (held: boolean) => {
      timeline.toggleAttribute("data-reset-connection", canReset && held);
      setResetHeld(canReset && held);
    };
    const modifiers = (event: KeyboardEvent | PointerEvent) => reset(event.ctrlKey && event.altKey);
    const hover = (event: PointerEvent) => {
      if (event.pointerType && event.pointerType !== "mouse") return;
      modifiers(event);
      setHovered(
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("[data-selection-id]")?.dataset.selectionId
          : undefined,
      );
    };
    const leave = () => setHovered(undefined);
    const blur = () => {
      leave();
      reset(false);
    };
    timeline.addEventListener("pointerover", hover);
    timeline.addEventListener("pointerleave", leave);
    window.addEventListener("keydown", modifiers);
    window.addEventListener("keyup", modifiers);
    window.addEventListener("blur", blur);
    return () => {
      timeline.removeEventListener("pointerover", hover);
      timeline.removeEventListener("pointerleave", leave);
      window.removeEventListener("keydown", modifiers);
      window.removeEventListener("keyup", modifiers);
      window.removeEventListener("blur", blur);
      timeline.removeAttribute("data-reset-connection");
    };
  }, [scroller, canReset]);
  const main = rows.get(primary);
  if (!main) return null;
  return [...pins].map(([id, pin]) => {
    const item = clips.get(id);
    const row = item && rows.get(item.track);
    if (!item || !row) return null;
    const clip = shifts?.get(id)?.[0] ?? item.clip;
    const at = printRational(add(parseRational(clip.timeline_in.t, true), parseRational(pin.offset, true)), true);
    const x = pixelAt(at, scale);
    if (x < left || x > right) return null;
    const above = row.top < main.top;
    const anchor = above ? main.top : main.bottom;
    const from = above ? row.bottom : row.top;
    return (
      <span
        key={id}
        aria-hidden="true"
        data-connected-clip={id}
        data-connection-parent={pin.parent}
        data-highlighted={hovered === id || (resetHeld && (!hovered || !pins.has(hovered))) || undefined}
        className={`zc-connection-pin${above ? " is-above" : ""}`}
        style={{
          left: `calc(var(--track-label-w) + ${x}px)`,
          top: Math.min(anchor, from),
          height: Math.abs(anchor - from),
        }}
      />
    );
  });
}
