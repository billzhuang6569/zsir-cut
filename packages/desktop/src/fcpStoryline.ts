import type { ProjectView } from "./connection.js";
import {
  add,
  type ClipView,
  compare,
  mul,
  parseRational,
  printRational,
  rational,
  sourceAt,
  sub,
  type TrackView,
} from "./timeline.js";

type Time = ReturnType<typeof rational>;
export type StorylineOp = Record<string, unknown> & { op: string };
export type Connection = { parent: string; offset: string };
export type Connections = ReadonlyMap<string, Connection>;
export type StorylinePlan = {
  ops: StorylineOp[];
  clips: Map<string, ClipView[]>;
  error?: string;
};
const time = (value: string) => parseRational(value, true);
const stamp = (value: Time) => printRational(value, true);
const start = (clip: ClipView) => time(clip.timeline_in.t);
const end = (clip: ClipView) => time(clip.timeline_out.t);
const zero = rational(0n);

export function primaryStoryline(project: Pick<ProjectView, "tracks">) {
  return project.tracks.find((track) => track.kind === "video");
}

export function storylineRows(tracks: TrackView[]) {
  const rows = tracks.map((track, index) => ({ track, index }));
  return [
    ...rows.filter(({ track }) => track.kind === "video").reverse(),
    ...rows.filter(({ track }) => track.kind === "audio"),
    ...rows.filter(({ track }) => track.kind === "subtitle"),
  ];
}

export function storylineEnd(track: TrackView) {
  return stamp(track.clips.reduce((last, clip) => (compare(end(clip), last) > 0 ? end(clip) : last), zero));
}

export function storylineMode(primary: boolean, position: boolean) {
  return primary && !position ? "insert" : "overwrite";
}

const ordered = (track: TrackView) => [...track.clips].sort((a, b) => compare(start(a), start(b)));
const covers = (clip: ClipView, at: Time) => compare(start(clip), at) <= 0 && compare(at, end(clip)) < 0;

function parentAt(clips: ClipView[], at: Time) {
  let left = 0;
  let right = clips.length;
  while (left < right) {
    const middle = (left + right) >>> 1;
    const clip = clips[middle];
    if (clip && compare(start(clip), at) <= 0) left = middle + 1;
    else right = middle;
  }
  const clip = clips[left - 1];
  return clip && covers(clip, at) ? clip : undefined;
}

export function resetConnection(track: TrackView, clip: ClipView, at: string) {
  const point = time(at);
  const offset = sub(point, start(clip));
  const parent = parentAt(ordered(track), point);
  return covers(clip, point) && parent && covers(parent, point)
    ? { parent, connection: { parent: parent.id, offset: stamp(offset) } }
    : null;
}

export function connectionKey(project: string, clip: string) {
  return `zcut.connection:${project}:${clip}`;
}

export function resolveConnections(project: ProjectView, manual: Connections, primary = primaryStoryline(project)) {
  const pins = new Map<string, Connection>();
  if (!primary) return pins;
  const parents = ordered(primary);
  const byId = new Map(parents.map((clip) => [clip.id, clip]));
  for (const track of project.tracks) {
    if (track.id === primary.id || track.kind === "subtitle") continue;
    for (const clip of track.clips) {
      const saved = manual.get(clip.id);
      const offset = saved ? time(saved.offset) : zero;
      const at = add(start(clip), offset);
      const owner = saved && byId.get(saved.parent);
      const validOffset = offset.numerator >= 0n && compare(at, end(clip)) < 0;
      const point = validOffset ? at : start(clip);
      const parent = owner && validOffset && covers(owner, point) ? owner : parentAt(parents, point);
      if (parent) pins.set(clip.id, { parent: parent.id, offset: validOffset ? stamp(offset) : "0s" });
    }
  }
  return pins;
}

function shifted(clip: ClipView, delta: Time): ClipView {
  if (delta.numerator === 0n) return clip;
  return {
    ...clip,
    timeline_in: { t: stamp(add(start(clip), delta)) },
    timeline_out: { t: stamp(add(end(clip), delta)) },
    ...(clip.time_map && {
      time_map: clip.time_map.map((point) => ({
        ...point,
        at: { t: stamp(add(time(point.at.t), delta)) },
      })),
    }),
  };
}

function collectShifts(project: ProjectView, deltas: ReadonlyMap<string, Time>, ops: StorylineOp[]) {
  const groups = new Map<string, { ids: string[]; first: Time; delta: Time }>();
  const clips = new Map<string, ClipView[]>();
  for (const track of project.tracks) {
    const final = track.clips.map((clip) => {
      const delta = deltas.get(clip.id);
      if (!delta || delta.numerator === 0n) return clip;
      const next = shifted(clip, delta);
      clips.set(clip.id, [next]);
      const onVideoGrid = mul(start(clip), parseRational(project.edit_rate)).denominator === 1n;
      const key = `${stamp(delta)}:${onVideoGrid}`;
      const group = groups.get(key);
      if (group) {
        group.ids.push(clip.id);
        if (compare(start(clip), group.first) < 0) group.first = start(clip);
      } else groups.set(key, { ids: [clip.id], first: start(clip), delta });
      return next;
    });
    if (!track.clips.some((clip) => clips.has(clip.id))) continue;
    if (track.locked) return { clips, error: `请解锁轨道「${track.name}」` };
    final.sort((a, b) => compare(start(a), start(b)));
    if (
      final.some(
        (clip, i) => start(clip).numerator < 0n || (i > 0 && compare(end(final[i - 1] as ClipView), start(clip)) > 0),
      )
    )
      return { clips, error: `移动会让「${track.name}」的片段重叠或超出起点` };
  }
  for (const { ids, first, delta } of groups.values()) {
    ops.push({ op: "move", clip_ids: ids, to: stamp(add(first, delta)), mode: "place", linked: false });
  }
  return { clips };
}

function follow(
  project: ProjectView,
  primary: TrackView,
  pins: Connections,
  deltas: Map<string, Time>,
  override: boolean,
  deltaAt?: (clip: ClipView, pin: Connection) => Time | undefined,
) {
  if (override) return;
  for (const track of project.tracks) {
    if (track.id === primary.id) continue;
    for (const clip of track.clips) {
      const pin = pins.get(clip.id);
      if (!pin || deltas.has(clip.id)) continue;
      const delta = deltaAt?.(clip, pin) ?? deltas.get(pin.parent);
      if (delta) deltas.set(clip.id, delta);
    }
  }
}

export function planStorylineInsert(
  project: ProjectView,
  primary: TrackView,
  at: string,
  duration: string,
  pins: Connections,
  override: boolean,
  rightId: (clip: ClipView) => string,
): StorylinePlan {
  const cut = time(at);
  const delta = time(duration);
  const ops: StorylineOp[] = [];
  const deltas = new Map(
    primary.clips.filter((clip) => compare(start(clip), cut) >= 0).map((clip) => [clip.id, delta]),
  );
  const crossing = primary.clips.find((clip) => compare(start(clip), cut) < 0 && compare(cut, end(clip)) < 0);
  // Cut only the primary clip and its source-synchronized audio. Independent connections stay whole.
  const split = crossing
    ? [
        crossing,
        ...(!override
          ? project.tracks
              .filter((track) => track.kind === "audio")
              .flatMap((track) =>
                track.clips.filter(
                  (clip) =>
                    clip.occurrence_id &&
                    clip.occurrence_id === crossing.occurrence_id &&
                    pins.get(clip.id)?.parent === crossing.id &&
                    pins.get(clip.id)?.offset === "0s" &&
                    compare(start(clip), cut) < 0 &&
                    compare(cut, end(clip)) < 0,
                ),
              )
          : []),
      ]
    : [];
  const replacements = new Map<string, ClipView[]>();
  const tracks = project.tracks.map((track) => ({
    ...track,
    clips: track.clips.flatMap((clip) => {
      if (!split.includes(clip)) return [clip];
      const id = rightId(clip);
      ops.push({ op: "split", clip_id: clip.id, new_id: id, at, linked: false });
      // Preview slicing shares the source time mapping used by the viewer.
      const source = { t: stamp(sourceAt(clip, at)) };
      const exact = clip.time_map?.find((point) => point.at.t === at);
      const previous = clip.time_map?.findLast((point) => compare(time(point.at.t), cut) < 0);
      const boundary = exact ?? { at: { t: at }, source, interp: previous?.interp ?? "linear" };
      const left = {
        ...clip,
        timeline_out: { t: at },
        source_out: source,
        ...(clip.time_map && {
          time_map: [...clip.time_map.filter((point) => compare(time(point.at.t), cut) < 0), boundary],
        }),
      };
      const right = {
        ...clip,
        id,
        timeline_in: { t: at },
        source_in: source,
        ...(clip.time_map && {
          time_map: [boundary, ...clip.time_map.filter((point) => compare(time(point.at.t), cut) > 0)],
        }),
      };
      replacements.set(clip.id, [left, right]);
      deltas.set(id, delta);
      return [left, right];
    }),
  }));
  follow(project, primary, pins, deltas, override, (clip, pin) =>
    crossing &&
    pin.parent === crossing.id &&
    !replacements.has(clip.id) &&
    compare(add(start(clip), time(pin.offset)), cut) >= 0
      ? delta
      : undefined,
  );
  const plan = collectShifts({ ...project, tracks }, deltas, ops);
  for (const [id, [left, right]] of replacements) {
    if (left && right) {
      plan.clips.set(id, [left, ...(plan.clips.get(right.id) ?? [right])]);
      plan.clips.delete(right.id);
    }
  }
  return { ops, ...plan };
}

export function planStorylineMove(
  project: ProjectView,
  primary: TrackView,
  ids: string[],
  at: string,
  pins: Connections,
  override: boolean,
  magnetic: boolean,
  cross?: { clip: ClipView; track: TrackView },
  overwrite = false,
): StorylinePlan & { at: string } {
  const clips = ordered(primary);
  const moving = clips.filter((clip) => ids.includes(clip.id));
  const deltas = new Map<string, Time>();
  const first = moving[0] ?? cross?.clip;
  const last = moving.at(-1) ?? cross?.clip;
  if (!first || !last) return { ops: [], clips: new Map(), at };
  const requested = time(at);
  const incoming = cross?.track.id === primary.id;
  const close = magnetic && moving.length > 0;
  const length = sub(end(last), start(first));
  const removeLength = close ? length : zero;
  const atAfterClose =
    close && !cross && compare(requested, end(last)) >= 0
      ? sub(requested, length)
      : close && !cross && compare(requested, start(first)) >= 0
        ? start(first)
        : requested;
  if (
    close &&
    clips.some((clip) => !ids.includes(clip.id) && covers({ ...first, timeline_out: last.timeline_out }, start(clip)))
  )
    return { ops: [], clips: new Map(), at, error: "请选择连续的主线片段" };
  if (magnetic)
    for (const clip of clips) {
      if (ids.includes(clip.id)) continue;
      const removed = close && compare(start(clip), end(last)) >= 0 ? removeLength : zero;
      const adjusted = sub(start(clip), removed);
      const inserted = (!cross || incoming) && compare(adjusted, atAfterClose) >= 0 ? length : zero;
      deltas.set(clip.id, sub(inserted, removed));
    }
  const moved = sub(atAfterClose, start(first));
  for (const clip of moving.length ? moving : [first]) deltas.set(clip.id, moved);
  follow(project, primary, pins, deltas, override);
  const ops: StorylineOp[] = [];
  if (cross || overwrite) {
    // Move the other clips independently. The dragged clip is the only explicit destination overwrite.
    const direct = moving.length ? moving : [first];
    for (const clip of direct) deltas.delete(clip.id);
    const excluded = new Set(direct.map((clip) => clip.id));
    const plan = collectShifts(
      {
        ...project,
        tracks: project.tracks.map((track) => ({
          ...track,
          clips: track.clips.filter((clip) => !excluded.has(clip.id)),
        })),
      },
      deltas,
      ops,
    );
    if (
      cross &&
      !overwrite &&
      cross.track.clips.some(
        (other) =>
          !excluded.has(other.id) &&
          (plan.clips.get(other.id) ?? [other]).some(
            (item) =>
              compare(start(item), add(end(cross.clip), moved)) < 0 &&
              compare(add(start(cross.clip), moved), end(item)) < 0,
          ),
      )
    )
      return { ops: [], clips: plan.clips, at, error: "这里有别的片段" };
    for (const clip of direct) plan.clips.set(clip.id, [shifted(clip, moved)]);
    ops.push({
      op: "move",
      clip_ids: direct.map((clip) => clip.id),
      to: stamp(atAfterClose),
      mode: overwrite ? "overwrite" : "place",
      linked: false,
      ...(cross && { track_id: cross.track.id }),
    });
    return { ops, ...plan, at: stamp(atAfterClose) };
  }
  return { ops, ...collectShifts(project, deltas, ops), at: stamp(atAfterClose) };
}

export function planStorylineDelete(
  project: ProjectView,
  primary: TrackView,
  ids: string[],
  pins: Connections,
  override: boolean,
  magnetic = true,
): StorylinePlan {
  const removed = primary.clips.filter((clip) => ids.includes(clip.id));
  const deleted = new Set(ids);
  if (!override) for (const [id, pin] of pins) if (deleted.has(pin.parent)) deleted.add(id);
  const tracks = project.tracks.map((track) => ({
    ...track,
    clips: track.clips.filter((clip) => !deleted.has(clip.id)),
  }));
  const locked = project.tracks.find((track) => track.locked && track.clips.some((clip) => deleted.has(clip.id)));
  if (locked) return { ops: [], clips: new Map(), error: `请解锁轨道「${locked.name}」` };
  const deltas = new Map<string, Time>();
  for (const clip of magnetic ? primary.clips : []) {
    if (deleted.has(clip.id)) continue;
    deltas.set(
      clip.id,
      removed.reduce(
        (delta, item) => (compare(end(item), start(clip)) <= 0 ? sub(delta, sub(end(item), start(item))) : delta),
        zero,
      ),
    );
  }
  follow({ ...project, tracks }, primary, pins, deltas, override);
  const ops = [{ op: "remove", clip_ids: [...deleted], ripple: false, linked: false }];
  return { ops, ...collectShifts({ ...project, tracks }, deltas, ops) };
}

export function planStorylineTrim(
  project: ProjectView,
  primary: TrackView,
  clip: ClipView,
  edge: "in" | "out",
  at: string,
  pins: Connections,
  override: boolean,
  linked = true,
): StorylinePlan {
  const cut = time(at);
  const delta = edge === "in" ? sub(start(clip), cut) : sub(cut, end(clip));
  if (delta.numerator === 0n) return { ops: [], clips: new Map() };
  const newEnd = add(end(clip), delta);
  const image = project.media.find((media) => media.id === clip.media_id)?.kind === "image";
  const deltas = new Map(
    primary.clips
      .filter((item) => item.id !== clip.id && compare(start(item), end(clip)) >= 0)
      .map((item) => [item.id, delta]),
  );
  const targets = new Set([clip.id]);
  if (linked && !override && clip.occurrence_id)
    for (const track of project.tracks) {
      if (track.kind !== "audio") continue;
      for (const item of track.clips)
        if (
          item.occurrence_id === clip.occurrence_id &&
          pins.get(item.id)?.parent === clip.id &&
          pins.get(item.id)?.offset === "0s" &&
          (edge === "in" ? item.timeline_in.t === clip.timeline_in.t : item.timeline_out.t === clip.timeline_out.t)
        )
          targets.add(item.id);
    }
  const ops: StorylineOp[] = [];
  let locked: string | undefined;
  const resized = new Map<string, ClipView>();
  const tracks = project.tracks.map((track) => ({
    ...track,
    clips: track.clips.map((item) => {
      if (!targets.has(item.id)) return item;
      if (track.locked) locked = track.name;
      const nextEnd = add(end(item), delta);
      const next = {
        ...item,
        timeline_out: { t: stamp(nextEnd) },
        ...(!image &&
          (edge === "in"
            ? { source_in: { t: stamp(add(time(item.source_in.t), sub(zero, delta))) } }
            : { source_out: { t: stamp(add(time(item.source_out.t), delta)) } })),
      };
      resized.set(item.id, next);
      if (edge === "in") {
        ops.push(
          { op: "trim", clip_id: item.id, edge, to: at, ripple: false, linked: false },
          { op: "move", clip_ids: [item.id], to: item.timeline_in.t, mode: "place", linked: false },
        );
      } else ops.push({ op: "trim", clip_id: item.id, edge, to: at, ripple: false, linked: false });
      return next;
    }),
  }));
  if (locked) return { ops: [], clips: new Map(), error: `请解锁轨道「${locked}」` };
  if (compare(newEnd, start(clip)) <= 0) return { ops: [], clips: new Map(), error: "片段至少须保留一帧" };
  follow(project, primary, pins, deltas, override);
  const shifts: StorylineOp[] = [];
  const plan = collectShifts({ ...project, tracks }, deltas, shifts);
  for (const [id, next] of resized) plan.clips.set(id, [next]);
  for (const track of tracks) {
    if (!track.clips.some((item) => resized.has(item.id))) continue;
    const final = track.clips
      .map((item) => plan.clips.get(item.id)?.[0] ?? item)
      .sort((a, b) => compare(start(a), start(b)));
    if (final.some((item, i) => i > 0 && compare(end(final[i - 1] as ClipView), start(item)) > 0))
      return { ops: [], clips: plan.clips, error: `修剪会让「${track.name}」的片段重叠` };
  }
  return { ops: delta.numerator > 0n ? [...shifts, ...ops] : [...ops, ...shifts], ...plan };
}

export function storylineBoundary(track: TrackView, at: string, moving: string[]) {
  const pointer = time(at);
  let nearest = "0s";
  let distance: Time | undefined;
  for (const clip of track.clips) {
    if (moving.includes(clip.id)) continue;
    for (const edge of [clip.timeline_in.t, clip.timeline_out.t]) {
      const delta = sub(time(edge), pointer);
      const absolute = delta.numerator < 0n ? sub(zero, delta) : delta;
      if (!distance || compare(absolute, distance) < 0) {
        nearest = edge;
        distance = absolute;
      }
    }
  }
  return nearest;
}

export function planStorylineGaps(
  project: ProjectView,
  primary: TrackView,
  pins: Connections,
  override: boolean,
): StorylinePlan {
  const deltas = new Map<string, Time>();
  let cursor = zero;
  for (const clip of ordered(primary)) {
    deltas.set(clip.id, sub(cursor, start(clip)));
    cursor = add(cursor, sub(end(clip), start(clip)));
  }
  follow(project, primary, pins, deltas, override);
  const ops: StorylineOp[] = [];
  return { ops, ...collectShifts(project, deltas, ops) };
}

export function planStorylineRange(
  project: ProjectView,
  primary: TrackView,
  at: string,
  duration: string,
  pins: Connections,
  override: boolean,
  magnetic: boolean,
  newId = () => `clp_${crypto.randomUUID()}`,
): StorylinePlan {
  const cut = time(at);
  const length = time(duration);
  const stop = add(cut, length);
  const deltas = new Map<string, Time>();
  const removed = new Set<string>();
  const ops: StorylineOp[] = [];
  const tail = magnetic ? sub(zero, length) : zero;
  let splitParent: string | undefined;
  const affected = new Map<string, ClipView>();
  const remaining = primary.clips.flatMap((clip) => {
    if (compare(end(clip), cut) <= 0) return [clip];
    if (compare(start(clip), stop) >= 0) {
      deltas.set(clip.id, tail);
      return [clip];
    }
    affected.set(clip.id, clip);
    const pieces: ClipView[] = [];
    if (compare(start(clip), cut) < 0) pieces.push({ ...clip, timeline_out: { t: at } });
    if (compare(end(clip), stop) > 0) {
      const id = newId();
      splitParent = clip.id;
      ops.push({ op: "split", clip_id: clip.id, at: stamp(stop), new_id: id, linked: false });
      pieces.push({ ...clip, id, timeline_in: { t: stamp(stop) } });
      deltas.set(id, tail);
    }
    if (!pieces.length) removed.add(clip.id);
    return pieces;
  });
  if (affected.size)
    ops.push({ op: "remove_span", tracks: [primary.id], range: { start: at, duration }, ripple: false, snap: "in" });
  const deletes = new Set<string>();
  const tracks = project.tracks.map((track) => ({
    ...track,
    clips:
      track.id === primary.id
        ? remaining
        : track.clips.flatMap((clip) => {
            const pin = pins.get(clip.id);
            if (override || !pin) return [clip];
            if (removed.has(pin.parent)) {
              deletes.add(clip.id);
              return [];
            }
            const parent = affected.get(pin.parent);
            if (
              !parent ||
              track.kind !== "audio" ||
              pin.offset !== "0s" ||
              !clip.occurrence_id ||
              clip.occurrence_id !== parent.occurrence_id ||
              compare(end(clip), cut) <= 0 ||
              compare(start(clip), stop) >= 0
            )
              return [clip];
            const pieces: ClipView[] = [];
            if (compare(end(clip), stop) > 0) {
              const id = newId();
              ops.push({ op: "split", clip_id: clip.id, at: stamp(stop), new_id: id, linked: false });
              deltas.set(id, tail);
              pieces.push({ ...clip, id, timeline_in: { t: stamp(stop) } });
            }
            if (compare(start(clip), cut) < 0) {
              ops.push({ op: "trim", clip_id: clip.id, edge: "out", to: at, ripple: false, linked: false });
              pieces.unshift({ ...clip, timeline_out: { t: at } });
            } else deletes.add(clip.id);
            return pieces;
          }),
  }));
  if (deletes.size) ops.push({ op: "remove", clip_ids: [...deletes], ripple: false, linked: false });
  const locked = project.tracks.find(
    (track) => track.locked && (track.id === primary.id || track.clips.some((clip) => deletes.has(clip.id))),
  );
  if (locked) return { ops: [], clips: new Map(), error: `请解锁轨道「${locked.name}」` };
  follow({ ...project, tracks }, primary, pins, deltas, override, (clip, pin) =>
    pin.parent === splitParent && compare(add(start(clip), time(pin.offset)), stop) >= 0 ? tail : undefined,
  );
  const plan = collectShifts({ ...project, tracks }, deltas, ops);
  return { ops, ...plan };
}
