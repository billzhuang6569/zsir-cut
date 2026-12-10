import { mediaDuration } from "./media.js";
import type { UiState } from "./state.js";
import {
  add,
  ceil,
  compare,
  floor,
  frameTime,
  type MediaView,
  mul,
  parseRational,
  printRational,
  rational,
  sub,
} from "./timeline.js";

export const filmstripScales = [0, 30, 10, 5, 2, 1] as const;
export const filmstripWidth = 120;
export const filmstripHeight = 62;
type Mark = "in" | "out" | "all" | "clear";

const time = (value: string) => parseRational(value, true);
const stamp = (value: ReturnType<typeof rational>) => printRational(value, true);
export const sourceRate = (media: MediaView) => media.video?.rate ?? "25";

export function stepFilmstrip(index: number, direction: -1 | 1) {
  return Math.max(0, Math.min(filmstripScales.length - 1, index + direction));
}

export function filmstripCells(media: MediaView, seconds: number) {
  const duration = time(mediaDuration(media));
  if (seconds <= 0 || duration.numerator <= 0n) return [];
  const step = rational(BigInt(seconds));
  const count = ceil(rational(duration.numerator, duration.denominator * step.numerator));
  return Array.from({ length: Number(count) }, (_, i) => {
    const start = mul(rational(BigInt(i)), step);
    const boundary = add(start, step);
    const end = compare(boundary, duration) > 0 ? duration : boundary;
    return {
      start: stamp(start),
      end: stamp(end),
      width: Math.max(1, Number(floor(mul(sub(end, start), rational(BigInt(filmstripWidth), BigInt(seconds)))))),
    };
  });
}

export function filmstripPoint(
  media: MediaView,
  cell: { start: string; end: string },
  x: number,
  width: number,
  boundary = false,
) {
  const units = Math.max(1, Math.round(width * 1000));
  const pixel = Math.max(0, Math.min(units, Math.round(x * 1000)));
  const at = add(time(cell.start), mul(sub(time(cell.end), time(cell.start)), rational(BigInt(pixel), BigInt(units))));
  const rate = parseRational(sourceRate(media));
  const duration = time(mediaDuration(media));
  if (boundary && compare(at, duration) >= 0) return stamp(duration);
  const last = ceil(mul(duration, rate)) - 1n;
  if (last < 0n) return "0s";
  const frame = floor(add(mul(at, rate), boundary ? rational(1n, 2n) : rational(0n)));
  return frameTime(frame > last ? last : frame, sourceRate(media));
}

export function filmstripRange(media: MediaView, origin: string, at: string, edge?: "in" | "out") {
  const forward = compare(time(origin), time(at)) <= 0;
  if (origin === at || (edge === "in" && forward) || (edge === "out" && !forward)) {
    if (edge === "in") {
      const prior = ceil(mul(time(origin), parseRational(sourceRate(media)))) - 1n;
      return { in: frameTime(prior >= 0n ? prior : 0n, sourceRate(media)), out: origin };
    }
    if (edge === "out") {
      const next = time(frameTime(floor(mul(time(origin), parseRational(sourceRate(media)))) + 1n, sourceRate(media)));
      return { in: origin, out: compare(next, time(mediaDuration(media))) > 0 ? mediaDuration(media) : stamp(next) };
    }
    return null;
  }
  return forward ? { in: origin, out: at } : { in: at, out: origin };
}

export function markFilmstrip(media: MediaView, selection: NonNullable<UiState["media"]>, mark: Mark) {
  const at = time(selection.at);
  const duration = mediaDuration(media);
  if (mark === "clear") return { ...selection, in: null, out: null };
  if (mark === "all") return { ...selection, in: "0s", out: duration };
  if (mark === "in" && compare(at, time(duration)) < 0)
    return {
      ...selection,
      in: selection.at,
      out: selection.out && compare(at, time(selection.out)) < 0 ? selection.out : null,
    };
  if (mark === "out" && at.numerator > 0n)
    return {
      ...selection,
      out: selection.at,
      in: selection.in && compare(time(selection.in), at) < 0 ? selection.in : null,
    };
  return selection;
}

export function filmstripPercent(start: string, end: string, at: string) {
  const span = sub(time(end), time(start));
  if (!span.numerator) return 0;
  const amount = sub(time(at), time(start));
  if (amount.numerator <= 0n) return 0;
  if (compare(amount, span) >= 0) return 100;
  return (
    Number(floor(rational(amount.numerator * span.denominator * 10000n, amount.denominator * span.numerator))) / 100
  );
}
