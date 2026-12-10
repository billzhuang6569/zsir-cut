import { mapClipTimeToSource } from "../../core/src/project/time-map.ts";
import {
  add,
  ceil,
  compare,
  div,
  floor,
  mul,
  parseRational,
  printRational,
  type Rational,
  rational,
  sub,
} from "../../core/src/rational.ts";
import { frameToTimecode } from "../../core/src/timecode.ts";
import type { RenderStyle } from "../../exporters/src/subtitle-render.ts";
export { add, ceil, compare, div, floor, mul, parseRational, printRational, rational, sub };
export const zero = rational(0n);
export type Time = { t: string; tc?: string };
export interface ClipView {
  occurrence_id?: string;
  id: string;
  media_id: string;
  label: string | null;
  enabled: boolean;
  timeline_in: Time;
  timeline_out: Time;
  source_in: Time;
  source_out: Time;
  speed: string;
  time_map?: { at: Time; source: Time; interp: string }[];
  gain_db?: number | null;
  transform?: import("../../core/src/project/types.js").Transform;
  source_channels?: number[];
  sync_broken?: boolean;
}
export interface TrackView {
  id: string;
  name: string;
  kind: "video" | "audio" | "subtitle";
  enabled: boolean;
  locked?: boolean;
  clips: ClipView[];
  transitions?: unknown[];
}
export interface TimelineView {
  id: string;
  edit_rate: string;
  start_timecode: string;
  drop_frame: boolean;
  duration: Time;
  tracks: TrackView[];
  markers: { id: string; at: Time; text: string; kind: string; level?: 1 | 2 }[];
}
export interface CueView {
  occurrence_id?: string | null;
  clip_id?: string | null;
  clip_ids?: string[];
  text_override?: boolean;
  words?: { text: string; start: string; end: string }[];
  transcript_id?: string;
  tokens?: { id: string; text: string; heard?: string; state?: string }[];
  locked?: boolean;
  breaks?: string[];
  next_cue_id?: string | null;
  token_ids?: string[];
  cue_id: string;
  track_id: string;
  start: string;
  end: string;
  text: string;
  style_id: string;
  piece: number;
}
export interface TranscriptView {
  ext?: Record<string, unknown>;
  id: string;
  media_id: string;
  tokens: { id: string; text: string; heard?: string; align: { start: string; end: string } }[];
  cues: {
    id: string;
    first_token: string;
    last_token: string;
    timing?: { start?: string; end?: string; locked?: boolean };
  }[];
}
export interface StyleView extends RenderStyle {
  id: string;
  name?: string;
  version?: number;
}
export interface MediaView {
  uses?: number;
  id: string;
  name?: string;
  kind: string;
  path?: string;
  duration?: string;
  start_timecode?: string;
  reel?: string;
  video?: { rate: string; width: number; height: number; pixel_aspect?: string };
  audio?: { sample_rate: string; channels: number };
  organize?: { note?: string; link?: string; tags?: string[]; folders?: string[]; rating?: number };
}
export interface Recognition {
  language?: string;
  reference_text?: string;
  terms?: string[];
  remove_fillers?: boolean;
  filler_words?: string[];
}
export interface OverlayView {
  id: string;
  name: string;
  timeline_id: string;
  subtitle_track_id: string;
  output_path: string;
  tail: string;
  last_export: { created_at: string; revision_id: string; size_bytes: number } | null;
}
export interface PreviewData {
  clipProperties?: Record<
    string,
    { transform?: import("../../core/src/project/types.js").Transform; sync_broken?: boolean }
  >;
  transcripts?: TranscriptView[];
  subtitle_pass?: import("../../app-host/src/subtitle-pass.js").SubtitlePassState | null;
  unprocessedTranscripts?: string[];
  subtitlePass?: {
    running: boolean;
    phase?: "breaking" | "proofread";
    warnings: { code: string; reason: string; transcript_id?: string }[];
    progress?: { transcript_id: string; done: number; total: number; phase?: "breaking" | "proofread" }[];
  };
  subtitleOverlays?: OverlayView[];
  subtitleTracks?: { id: string; name: string; default_style_id: string; carrier_tracks?: string[] }[];
  recognition?: Recognition;
  recognized?: boolean;
  recognitionRevision?: number;
  format?: { width: number; height: number; pixel_aspect?: string };
  subtitleWarnings?: { code: string; ids: string[] }[];
  media: MediaView[];
  cues: CueView[];
  styles: StyleView[];
}
// Numbers are used only at browser pixel/media API boundaries; timeline state remains rational.
export const numberOf = (value: Rational) => Number(value.numerator) / Number(value.denominator);
export function scrollTimelineEdge(element: HTMLElement, x: number, y: number) {
  const viewport = element.getBoundingClientRect();
  if (x < viewport.left || x >= viewport.right || y < viewport.top || y >= viewport.bottom) return false;
  const label = element.querySelector(".zc-ruler-row > .zc-track-name")?.getBoundingClientRect().width ?? 0;
  const left = x - viewport.left - label;
  const right = viewport.right - x;
  const delta = right < 36 ? (36 - right) / 3 : left < 36 ? -(36 - left) / 3 : 0;
  if (!delta) return false;
  const previous = element.scrollLeft;
  element.scrollLeft += delta;
  return previous !== element.scrollLeft;
}

export const pixelAt = (at: string, scale: number) => numberOf(mul(parseRational(at, true), pixelRational(scale)));
export const frameTime = (frame: bigint, rate: string) =>
  printRational(div(rational(frame < 0n ? 0n : frame), parseRational(rate)), true);
export const frameAt = (at: string, rate: string) => floor(mul(parseRational(at, true), parseRational(rate)));
// Browser geometry can be fractional at a fitted zoom. Convert once at the geometry boundary.
export function pixelRational(pixels: number): Rational {
  if (Number.isInteger(pixels)) return rational(BigInt(pixels));
  const [decimal = "0", exponent = "0"] = pixels.toString().split("e");
  const [whole = "0", fraction = ""] = decimal.split(".");
  const power = Number(exponent) - fraction.length;
  return rational(BigInt(whole + fraction) * 10n ** BigInt(Math.max(0, power)), 10n ** BigInt(Math.max(0, -power)));
}
export function pointerFrameTime(pixels: number, scale: number, rate: string): string {
  const time = div(pixelRational(Math.max(0, pixels)), pixelRational(scale));
  return frameTime(floor(mul(time, parseRational(rate))), rate);
}
export function pointerTime(pixels: number, scale: number, rate: string): string {
  const time = div(
    rational(BigInt(Math.max(0, Math.round(pixels * 1000)))),
    mul(pixelRational(scale), rational(1000n)),
  );
  return frameTime(floor(add(mul(time, parseRational(rate)), rational(1n, 2n))), rate);
}
export function timecode(at: string, timeline: Pick<TimelineView, "edit_rate" | "start_timecode" | "drop_frame">) {
  return frameToTimecode(
    frameAt(at, timeline.edit_rate),
    timeline.edit_rate,
    timeline.drop_frame,
    timeline.start_timecode,
  );
}
export function rulerTicks(width: number, scale: number, rate: string, left = 0, right = width) {
  const fps = parseRational(rate);
  const pixelsPerSecond = pixelRational(scale);
  const seconds = [1n, 2n, 5n, 10n].find((step) => Number(step) * scale >= 96);
  const frames =
    seconds !== undefined && scale <= 96
      ? ceil(mul(rational(seconds), fps))
      : ceil(div(mul(rational(96n), fps), mul(pixelsPerSecond, rational(5n)))) * 5n;
  const spacing = numberOf(div(mul(rational(frames), pixelsPerSecond), fps));
  const first = Math.max(0, Math.floor(left / spacing)) * 5;
  const end = Math.min(Math.ceil(width / spacing), Math.ceil(right / spacing)) * 5;
  return Array.from({ length: Math.max(0, end - first) }, (_, offset) => {
    const index = first + offset;
    const frame = (BigInt(index) * frames) / 5n;
    const at = frameTime(frame, rate);
    const seconds = floor(parseRational(at, true));
    const label = `${String(seconds / 60n).padStart(2, "0")}:${String(seconds % 60n).padStart(2, "0")}`;
    return {
      at,
      left: pixelAt(at, scale),
      major: index % 5 === 0,
      label: scale > 96 ? frameToTimecode(frame, rate, false, "00:00:00:00").slice(3) : label,
    };
  });
}
export const contains = (start: string, end: string, at: string) =>
  compare(parseRational(at, true), parseRational(start, true)) >= 0 &&
  compare(parseRational(at, true), parseRational(end, true)) < 0;
export function sourceAt(clip: ClipView, at: string): Rational {
  const start = parseRational(clip.timeline_in.t, true);
  return mapClipTimeToSource(
    {
      id: clip.id,
      occurrence_id: clip.id,
      media_id: clip.media_id,
      timeline_start: start,
      duration: sub(parseRational(clip.timeline_out.t, true), start),
      source_start: parseRational(clip.source_in.t, true),
      ...(clip.time_map
        ? {
            time_map: clip.time_map.map((point) => ({
              at: sub(parseRational(point.at.t, true), start),
              source: parseRational(point.source.t, true),
              interp: point.interp as "linear" | "smooth" | "hold",
            })),
          }
        : {}),
    },
    sub(parseRational(at, true), start),
  );
}
export function sourceSpeed(clip: ClipView, at: string): number {
  if (!clip.time_map) return 1;
  const points = clip.time_map;
  const index = points.findIndex(
    (point, i) => i > 0 && compare(parseRational(at, true), parseRational(point.at.t, true)) < 0,
  );
  const first = points[index - 1],
    last = points[index];
  if (!first || !last || first.interp === "hold") return 0;
  return numberOf(
    div(
      sub(parseRational(last.source.t, true), parseRational(first.source.t, true)),
      sub(parseRational(last.at.t, true), parseRational(first.at.t, true)),
    ),
  );
}
export function seekTarget(timeline: TimelineView, cues: CueView[], target: { at: string } | { id: string }): string {
  if ("at" in target)
    return compare(parseRational(target.at, true), parseRational(timeline.duration.t, true)) > 0
      ? timeline.duration.t
      : target.at;
  return (
    timeline.tracks.flatMap((track) => track.clips).find((clip) => clip.id === target.id)?.timeline_in.t ??
    timeline.markers.find((marker) => marker.id === target.id)?.at.t ??
    cues.find((cue) => cue.cue_id === target.id)?.start ??
    "0s"
  );
}
