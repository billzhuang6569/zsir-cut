export const previewRates = [1, 1.5, 2] as const;
type PreviewRate = (typeof previewRates)[number];
export type ShuttleRate = PreviewRate | -1 | -1.5 | -2;

export function shuttle(
  action: "shuttle_back" | "shuttle_stop" | "shuttle_fwd",
  playing: boolean,
  rate: ShuttleRate,
): { playing: boolean; rate: ShuttleRate } {
  if (action === "shuttle_stop") return { playing: false, rate: 1 };
  if (action === "shuttle_fwd") {
    const next = !playing || rate < 0 ? 1 : rate === 1 ? 1.5 : 2;
    return { playing: true, rate: next };
  }
  if (!playing) return { playing: true, rate: -1 };
  if (rate === 1) return { playing: false, rate: 1 };
  if (rate < 0) return { playing: true, rate: rate === -1 ? -1.5 : -2 };
  return { playing: true, rate: rate === 2 ? 1.5 : 1 };
}
