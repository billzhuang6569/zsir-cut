import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { dispatch } from "../../core/src/index.js";
import type { ProjectView } from "../src/connection.js";
import {
  connectionKey,
  planStorylineDelete,
  planStorylineMove,
  planStorylineTrim,
  primaryStoryline,
  resetConnection,
  resolveConnections,
  storylineRows,
} from "../src/fcpStoryline.js";
import { placeMedia, storylinePlacement, threePointEdit } from "../src/media.js";
import { initialState } from "../src/state.js";
import type { ClipView, TrackView } from "../src/timeline.js";
import { dropMode } from "../src/timelineDrop.js";

const video = {
  id: "med_v",
  kind: "video",
  duration: "40s",
  video: { width: 1920, height: 1080, rate: "25" },
};
const clip = (id: string, start: string, end: string, duration: string): ClipView => ({
  id,
  occurrence_id: `occ_${id}`,
  media_id: video.id,
  label: id,
  enabled: true,
  speed: "1",
  timeline_in: { t: start },
  timeline_out: { t: end },
  source_in: { t: "0s" },
  source_out: { t: duration },
});
const lane = (id: string, kind: TrackView["kind"], clips: ClipView[] = []): TrackView => ({
  id,
  kind,
  name: id,
  enabled: true,
  clips,
});
const first = clip("clp_first", "0s", "4s", "4s");
const second = clip("clp_second", "4s", "8s", "4s");
const third = clip("clp_third", "8s", "12s", "4s");
const crossing = clip("clp_cutaway", "3s", "6s", "3s");
const voice = clip("clp_voice", "5s", "6s", "1s");
const v1 = lane("trk_v1", "video", [first, second, third]);
const v2 = lane("trk_v2", "video", [crossing]);
const a1 = lane("trk_a1", "audio", [voice]);
const captions = lane("trk_cc", "subtitle");
const project: ProjectView = {
  id: "tl_fcp",
  name: "主线",
  revision: { id: "rev_fcp", seq: 1 },
  duration: { t: "12s" },
  edit_rate: "25",
  start_timecode: "00:00:00:00",
  drop_frame: false,
  tracks: [v1, a1, captions, v2],
  media: [video],
  cues: [],
  styles: [],
  markers: [],
};
const selection = { ...initialState(), media: { id: video.id, at: "1s", in: "1s", out: "3s" } };
const normal = { altKey: false, metaKey: false };

it("uses the first video track and retains Core indices under the FCP visual order", () => {
  expect(primaryStoryline(project)).toBe(v1);
  expect(storylineRows(project.tracks).map(({ track, index }) => [track.id, index])).toEqual([
    [v2.id, 3],
    [v1.id, 0],
    [a1.id, 1],
    [captions.id, 2],
  ]);
  expect(dropMode(true, "fcp", normal, true)).toBe("insert");
  expect(dropMode(true, "fcp", normal, false)).toBe("overwrite");
  expect(dropMode(true, "fcp", { ...normal, altKey: true }, true)).toBe("overwrite");
  expect(dropMode(false, "fcp", normal, true)).toBe("overwrite");
});

it("inserts a selected range at a seam, pushing its downstream main clips and connections only", () => {
  const result = storylinePlacement(
    project,
    placeMedia(project, video, selection, "4s", { target: { track: v1.id }, mode: "insert" }),
    { pins: resolveConnections(project, new Map()), override: false },
  );
  expect(result).toMatchObject({
    ops: [
      { op: "move", clip_ids: [second.id, third.id, voice.id], to: "6s", mode: "place", linked: false },
      { op: "place", video_track: v1.id, at: "4s", duration: "2s", source_start: "1s", mode: "overwrite" },
    ],
  });
  if (!("shifts" in result)) throw new Error("Missing shift preview");
  expect(result.shifts.has(crossing.id)).toBe(false);
  expect(result.shifts.get(voice.id)?.[0]?.timeline_in.t).toBe("7s");
});

it("splits an interior primary clip, including its right-side pins, without splitting an independent connection", () => {
  const result = storylinePlacement(
    project,
    placeMedia(project, video, selection, "5s", { target: { track: v1.id }, mode: "insert" }),
    { pins: resolveConnections(project, new Map()), override: false, preview: true },
  );
  if (!("shifts" in result)) throw new Error("Missing shift preview");
  expect(result.ops.filter(({ op }) => op === "split")).toEqual([
    { op: "split", clip_id: second.id, at: "5s", linked: false, new_id: `${second.id}-insert-preview` },
  ]);
  expect(
    result.shifts.get(second.id)?.map((item) => [item.timeline_in.t, item.timeline_out.t, item.source_in.t]),
  ).toEqual([
    ["4s", "5s", "0s"],
    ["7s", "10s", "1s"],
  ]);
  expect(result.shifts.get(voice.id)?.[0]?.timeline_in.t).toBe("7s");
  expect(result.shifts.has(crossing.id)).toBe(false);
});

it("uses free positions on attached tracks and never clears another connected clip", () => {
  const free = storylinePlacement(
    project,
    placeMedia(project, video, selection, "7s", {
      target: { track: v2.id },
      mode: "overwrite",
    }),
    { pins: new Map(), override: false },
  );
  expect(free).toMatchObject({ ops: [{ op: "place", video_track: v2.id, at: "7s", mode: "overwrite" }] });
  expect(
    storylinePlacement(
      project,
      placeMedia(project, video, selection, "5s", {
        target: { track: v2.id },
        mode: "overwrite",
      }),
      { pins: new Map(), override: false },
    ),
  ).toHaveProperty("error");
});

it("keeps the selected source range across all four three-point edits and appends at the primary end", () => {
  const long = { ...project, duration: { t: "20s" } };
  for (const action of ["connect_edit", "insert_edit", "append_edit", "overwrite_edit"] as const) {
    const plan = threePointEdit(action, long, video, selection, "7s", "video", {}, true);
    expect(plan).toMatchObject({
      op: {
        source_start: "1s",
        duration: "2s",
        at: action === "append_edit" ? "12s" : "7s",
      },
    });
    if ("error" in plan) throw new Error(plan.error);
    expect(plan.op.video_track === v1.id).toBe(action !== "connect_edit");
  }
});

it("rebinds a pin with a rational offset and follows the new parent on reorder", () => {
  expect(resetConnection(v1, crossing, "6s")).toBeNull();
  const reset = resetConnection(v1, crossing, "9/2s");
  expect(reset?.connection).toEqual({ parent: second.id, offset: "3/2s" });
  if (!reset) throw new Error("Missing pin");
  const pins = resolveConnections(project, new Map([[crossing.id, reset.connection]]));
  const moved = planStorylineMove(project, v1, [second.id], "12s", pins, false, true);
  expect(moved.error).toBeUndefined();
  expect(moved.at).toBe("8s");
  expect(moved.clips.get(crossing.id)?.[0]?.timeline_in.t).toBe("7s");
  expect(moved.clips.get(voice.id)?.[0]?.timeline_in.t).toBe("9s");
  expect(moved.clips.get(third.id)?.[0]?.timeline_in.t).toBe("4s");
  expect(connectionKey("prj_one", crossing.id)).not.toBe(connectionKey("prj_two", crossing.id));
});

it("overrides connections for one edit and moves freely with Position", () => {
  const pins = resolveConnections(project, new Map());
  const overridden = planStorylineMove(project, v1, [second.id], "12s", pins, true, true);
  expect(overridden.clips.has(voice.id)).toBe(false);
  expect(overridden.clips.get(third.id)?.[0]?.timeline_in.t).toBe("4s");
  const position = planStorylineMove(project, v1, [second.id], "13s", pins, false, false);
  expect(position.error).toBeUndefined();
  expect(position.clips.has(third.id)).toBe(false);
  expect(position.clips.get(voice.id)?.[0]?.timeline_in.t).toBe("14s");
});

it("moves downstream connections on trim and delete; deleting an attached clip never closes the primary", () => {
  const pins = resolveConnections(project, new Map());
  const trimmed = planStorylineTrim(project, v1, first, "out", "7/2s", pins, false);
  expect(trimmed.error).toBeUndefined();
  expect(trimmed.clips.get(voice.id)?.[0]?.timeline_in.t).toBe("9/2s");
  const deleted = planStorylineDelete(project, v1, [first.id], pins, false);
  expect(deleted.ops[0]).toMatchObject({ op: "remove", clip_ids: [first.id, crossing.id] });
  expect(deleted.clips.get(voice.id)?.[0]?.timeline_in.t).toBe("1s");
  expect(planStorylineDelete(project, v1, [voice.id], pins, false).ops).toEqual([
    { op: "remove", clip_ids: [voice.id], ripple: false, linked: false },
  ]);
});

it("commits an interior insert through the real atomic Core edit and reverts it with one undo", async () => {
  const folder = await mkdtemp(join(tmpdir(), "zcut-fcp-storyline-"));
  try {
    const path = join(folder, "project.zcut.json");
    const fixture = JSON.parse(
      await readFile(new URL("../../../fixtures/regressions/timeline-drop-anchor.zcut.json", import.meta.url), "utf8"),
    );
    const timeline = fixture.timelines[0];
    const main = timeline.tracks.find((item: { kind: string }) => item.kind === "video");
    const extra = {
      ...main,
      id: "trk_connection",
      name: "连接画面",
      clips: [{ ...main.clips[0], id: "clp_broll", occurrence_id: "occ_broll", timeline_start: "10s", duration: "3s" }],
    };
    timeline.tracks.push(extra);
    await writeFile(path, JSON.stringify(fixture));
    const view = (await dispatch("inspect", { project: path, view: "timeline" })).result as ProjectView;
    const material = { ...video, id: fixture.media[0].id };
    const state = { ...selection, media: { ...selection.media, id: material.id } };
    const planned = storylinePlacement(
      view,
      placeMedia(view, material, state, "5s", {
        target: { track: main.id },
        mode: "insert",
      }),
      { pins: resolveConnections(view, new Map()), override: false },
    );
    if (!("ops" in planned)) throw new Error(planned.error);
    const author = { kind: "human", name: "test" };
    const result = await dispatch("edit", {
      project: path,
      timeline_id: timeline.id,
      base_revision: fixture.revision.id,
      author,
      idempotency_key: "story-insert",
      ops: planned.ops,
    });
    expect(result.status, JSON.stringify(result.error)).toBe("applied");
    const applied = (await dispatch("inspect", { project: path, view: "timeline" })).result as ProjectView;
    expect(applied.tracks.find(({ id }) => id === extra.id)?.clips[0]?.timeline_in.t).toBe("12s");
    const undone = await dispatch("undo", {
      project: path,
      base_revision: result.receipt?.after,
      idempotency_key: "story-undo",
      author,
    });
    expect(undone.status, JSON.stringify(undone.error)).toBe("applied");
    const restored = (await dispatch("inspect", { project: path, view: "timeline" })).result as ProjectView;
    expect(restored.tracks).toEqual(view.tracks);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
