import { expect, it } from "vitest";
import { filmstripZoom } from "../src/editorShortcuts.js";
import {
  filmstripCells,
  filmstripPercent,
  filmstripPoint,
  filmstripRange,
  filmstripScales,
  markFilmstrip,
  stepFilmstrip,
} from "../src/mediaFilmstrip.js";
import { keyboardKey } from "../src/timelineActions.js";

const media = {
  id: "med_ntsc",
  kind: "video",
  duration: "1001/100s",
  video: { rate: "30000/1001", width: 1920, height: 1080 },
};

it("routes both Command-plus forms through the time scales and clamps to the ends", () => {
  for (const [key, shiftKey] of [
    ["=", false],
    ["+", true],
  ] as const) {
    const command = keyboardKey({ key, code: "Equal", metaKey: true, shiftKey } as KeyboardEvent);
    expect(filmstripZoom(command)).toBe(1);
  }
  expect(filmstripZoom(keyboardKey({ key: "-", code: "Minus", metaKey: true } as KeyboardEvent))).toBe(-1);
  expect(filmstripZoom("=")).toBe(0);
  let current = 0;
  for (const seconds of [30, 10, 5, 2, 1, 1]) {
    current = stepFilmstrip(current, 1);
    expect(filmstripScales[current]).toBe(seconds);
  }
  for (const seconds of [2, 5, 10, 30, 0, 0]) {
    current = stepFilmstrip(current, -1);
    expect(filmstripScales[current]).toBe(seconds);
  }
});

it("makes a continuous rational source view and renders the short final cell at its actual scale", () => {
  const cells = filmstripCells(media, 5);
  expect(cells).toEqual([
    { start: "0s", end: "5s", width: 120 },
    { start: "5s", end: "10s", width: 120 },
    { start: "10s", end: "1001/100s", width: 1 },
  ]);
  expect(filmstripPoint(media, { start: "0s", end: "5s" }, 60, 120)).toBe("37037/15000s");
  expect(filmstripPoint(media, { start: "10s", end: "1001/100s" }, 1, 1)).toBe("299299/30000s");
  expect(filmstripPoint(media, { start: "10s", end: "1001/100s" }, 1, 1, true)).toBe("1001/100s");
  expect(filmstripPercent("5s", "10s", "15/2s")).toBe(50);
});

it("normalizes reverse ranges and clamps each handle at a source frame", () => {
  const a = "1001/300s";
  const b = "1001/150s";
  expect(filmstripRange(media, b, a)).toEqual({ in: a, out: b });
  expect(filmstripRange(media, a, b)).toEqual({ in: a, out: b });
  expect(filmstripRange(media, a, a)).toBeNull();
  expect(filmstripRange(media, a, b, "in")).toEqual({ in: "33033/10000s", out: a });
  expect(filmstripRange(media, b, a, "out")).toEqual({ in: b, out: "67067/10000s" });
});

it("sets I/O at the skim or playback time, resolves crossed marks and supports full range and clear", () => {
  const current = { id: media.id, at: "1001/300s", in: null, out: null };
  const marked = markFilmstrip(media, current, "in");
  expect(marked.in).toBe(current.at);
  expect(markFilmstrip(media, { ...marked, at: "1001/150s" }, "out")).toEqual({
    id: media.id,
    at: "1001/150s",
    in: "1001/300s",
    out: "1001/150s",
  });
  expect(markFilmstrip(media, { ...marked, at: "1001/600s" }, "out")).toMatchObject({ in: null, out: "1001/600s" });
  expect(markFilmstrip(media, current, "all")).toMatchObject({ in: "0s", out: media.duration });
  expect(markFilmstrip(media, marked, "clear")).toEqual(current);
});
