// biome-ignore-all lint/style/noNonNullAssertion: Required FCPXML resources and references are checked on lookup.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { basename, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  Clip,
  LossItem,
  Media,
  MediaTrack,
  Project,
  Rational,
  SubtitleTrack,
  Timeline,
} from "../../core/dist/index.js";

const {
  add,
  sub,
  mul,
  div,
  compare,
  floor,
  rational,
  parseSignedSeconds,
  printRational,
  frameToTimecode,
  subtitleFiles,
  clipTimeMap,
  timelineEnd,
  validateProjectSemantics,
}: typeof import("../../core/dist/index.js") = await import(
  new URL(import.meta.url.endsWith(".ts") ? "../../core/src/index.ts" : "../../core/dist/index.js", import.meta.url)
    .href
);

interface Element {
  tag: string;
  attrs: Record<string, string>;
  children: Element[];
  text: string;
  content: (string | Element)[];
}
function parse(source: string) {
  const stack: Element[] = [];
  let root: Element | undefined;
  const { SaxesParser } = createRequire(import.meta.url)("saxes") as typeof import("saxes");
  const parser = new SaxesParser();
  parser.on("doctype", (value) => {
    if (value.trim() !== "fcpxml") throw new Error("Unsupported FCPXML DOCTYPE");
  });
  parser.on("opentag", (tag) => {
    const element: Element = { tag: tag.name, attrs: tag.attributes, children: [], text: "", content: [] };
    if (stack.length) {
      stack.at(-1)!.children.push(element);
      stack.at(-1)!.content.push(element);
    } else root = element;
    stack.push(element);
  });
  const append = (value: string) => {
    if (stack.length) {
      stack.at(-1)!.text += value;
      stack.at(-1)!.content.push(value);
    }
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", () => {
    stack.pop();
  });
  parser.write(source).close();
  if (root?.tag !== "fcpxml" || !["1.11", "1.12", "1.13"].includes(root.attrs.version ?? ""))
    throw new Error("Expected FCPXML 1.11–1.13");
  return root;
}
const children = (n: Element, tag: string) => n.children.filter((c) => c.tag === tag);
const child = (n: Element, tag: string) => children(n, tag)[0];
const time = (v: string | undefined) => parseSignedSeconds(v ?? "0s");
const zero = rational(0n),
  one = rational(1n),
  half = rational(1n, 2n);
const min = (a: Rational, b: Rational) => (compare(a, b) < 0 ? a : b);
const max = (a: Rational, b: Rational) => (compare(a, b) > 0 ? a : b);
const snap = (v: Rational, rate: Rational) => div(rational(floor(add(mul(v, rate), half))), rate);
const equal = (a: Rational, b: Rational) => compare(a, b) === 0;
function tc(v: Rational, rate: Rational, df: boolean) {
  const frames = mul(v, rate);
  if (frames.denominator !== 1n) throw new Error("Timecode origin is off the source frame grid");
  return frameToTimecode(frames.numerator, printRational(rate), df);
}
type Status = "preserved" | "approximated" | "baked" | "unsupported";
export interface ImportLossReport {
  direction: "import";
  version: string;
  summary: Record<Status, number> & { preserved_by_feature: Record<string, number> };
  items: LossItem[];
}
export interface FcpxmlImportOptions {
  baseProject?: Project;
  /** Directory against which the returned Project's relative media paths are resolved. */
  projectDir?: string;
  timelineId?: string;
}
type Caption = {
  track: SubtitleTrack;
  id: string | undefined;
  occ: string | undefined;
  text: string;
  at: Rational;
  duration: Rational;
  parentAt: Rational;
  parentRate: Rational;
};
function bounds(clip: Clip) {
  const sources = clipTimeMap(clip).map((p) => p.source);
  return [sources.reduce(min), sources.reduce(max)] as const;
}
function pickClip(candidates: Clip[], incoming: Clip) {
  const [start, end] = bounds(incoming);
  const scores = candidates
    .map((clip) => {
      const [a, b] = bounds(clip);
      const overlap = sub(min(end, b), max(start, a));
      const span = sub(max(end, b), min(start, a));
      return {
        clip,
        score: equal(start, a) && equal(end, b) ? one : compare(overlap, zero) > 0 ? div(overlap, span) : zero,
      };
    })
    .filter((item) => compare(item.score, zero) > 0)
    .sort((a, b) => compare(b.score, a.score));
  const best = scores[0];
  if (!best) return {};
  if (scores[1] && equal(best.score, scores[1].score)) return { conflict: true };
  return { match: best.clip };
}
export function importFcpxml(
  data: string | Uint8Array,
  options: FcpxmlImportOptions = {},
): { project: Project; lossReport: ImportLossReport } {
  const source = typeof data === "string" ? data : new TextDecoder("utf-8", { fatal: true }).decode(data);
  const root = parse(source);
  const hash = createHash("sha256").update(source).digest("hex").slice(0, 16);
  const report: ImportLossReport = {
    direction: "import",
    version: root.attrs.version!,
    summary: { preserved: 0, approximated: 0, baked: 0, unsupported: 0, preserved_by_feature: {} },
    items: [],
  };
  function loss(
    id: string,
    kind: LossItem["entity_kind"],
    feature: string,
    message: string,
    status: LossItem["status"] = "unsupported",
    reason = "R_FORMAT_NO_FIELD",
  ) {
    report.summary[status]++;
    report.items.push({
      entity_id: id,
      entity_kind: kind,
      feature,
      status,
      severity: status === "unsupported" ? "error" : "warning",
      timeline_range: null,
      reason_code: reason,
      consequence: message,
      fallback_asset: null,
      recoverable_from_source_project: false,
    });
  }
  function preserve(feature: string, count = 1) {
    report.summary.preserved += count;
    const counts = report.summary.preserved_by_feature;
    counts[feature] = (counts[feature] ?? 0) + count;
  }
  const visited = new Set<Element>();
  function use(n: Element, attrs = "", id = n.attrs.id ?? n.tag) {
    visited.add(n);
    const allowed = attrs.split(" ");
    for (const key of Object.keys(n.attrs))
      if (!allowed.includes(key)) loss(id, "timeline", "ext_data", `未导入 <${n.tag}> 的 ${key} 属性`);
    return n;
  }
  function metadata(n: Element, keys: string[]) {
    const values: Record<string, string> = {};
    for (const m of children(n, "metadata")) {
      use(m);
      for (const e of children(m, "md")) {
        const key = e.attrs.key?.replace(/^com\.zsir-cut\./, "");
        if (key && keys.includes(key) && e.attrs.key === `com.zsir-cut.${key}` && e.attrs.value) {
          use(e, "key value");
          values[key] = e.attrs.value;
        }
      }
    }
    return values;
  }
  use(root, "version");
  const res = child(root, "resources");
  if (!res) throw new Error("Missing FCPXML resources");
  use(res);
  const resources = new Map<string, Element>();
  for (const n of res.children)
    if (n.attrs.id) {
      if (resources.has(n.attrs.id)) throw new Error(`Duplicate resource ${n.attrs.id}`);
      resources.set(n.attrs.id, n);
    }
  const projects: Element[] = [];
  function containers(n: Element) {
    for (const c of n.children)
      if (c.tag === "project") projects.push(c);
      else if (c.tag === "event" || c.tag === "library") {
        use(c, "name");
        containers(c);
      }
  }
  containers(root);
  if (projects.length !== 1) throw new Error("Expected exactly one FCPXML project");
  const p = use(projects[0]!, "name"),
    seq = child(p, "sequence");
  if (!seq) throw new Error("Missing sequence");
  use(seq, "format tcStart tcFormat duration audioLayout audioRate");
  if (seq.attrs.audioLayout && seq.attrs.audioLayout !== "stereo")
    loss(p.attrs.name ?? "sequence", "timeline", "ext_data", `时间线无法表示声道布局 ${seq.attrs.audioLayout}`);
  const fmt = resources.get(seq.attrs.format!);
  if (fmt?.tag !== "format" || !fmt.attrs.frameDuration) throw new Error("Missing sequence frameDuration");
  function format(n: Element) {
    if (!visited.has(n)) {
      use(n, "id name frameDuration width height colorSpace");
      if (n.attrs.colorSpace && n.attrs.colorSpace !== "1-1-1 (Rec. 709)")
        loss(n.attrs.id!, "media", "media", `未还原色彩空间 ${n.attrs.colorSpace}`);
    }
    const width = Number(n.attrs.width),
      height = Number(n.attrs.height);
    if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0)
      throw new Error(`Missing or invalid dimensions in format ${n.attrs.id}`);
    return { width, height };
  }
  const rate = div(one, time(fmt.attrs.frameDuration)),
    origin = time(seq.attrs.tcStart),
    df = seq.attrs.tcFormat === "DF";
  const title = p.attrs.name ?? "FCPXML",
    split = title.lastIndexOf(" · ");
  const project: Project = options.baseProject
    ? structuredClone(options.baseProject)
    : {
        schema: "zsir-cut/timeline",
        schema_version: "0.3",
        id: `prj_${hash}`,
        name: split < 0 ? title : title.slice(0, split),
        revision: {
          id: `rev_${hash}`,
          seq: 1,
          parent: null,
          created_at: "1970-01-01T00:00:00Z",
          author: { kind: "system", name: "FCPXML" },
        },
        media: [],
        timelines: [],
        transcripts: [],
        subtitle_styles: [],
      };
  preserve("timecode");
  const name = split < 0 ? title : title.slice(split + 3);
  const base =
    project.timelines.find((t) => (options.timelineId ? t.id === options.timelineId : t.name === name)) ??
    (!options.timelineId && project.timelines.length === 1 ? project.timelines[0] : undefined);
  if (options.baseProject && !base) throw new Error("Select a base timeline using timelineId");
  const audioRate = seq.attrs.audioRate ?? "48k";
  const audioHz = /^(\d+)(?:\.(\d+))?k$/.exec(audioRate);
  if (!audioHz) throw new Error(`Unsupported sequence audioRate ${audioRate}`);
  const timeline: Timeline = {
    ...base,
    id: base?.id ?? `tl_${hash}`,
    name,
    edit_rate: rate,
    format: { ...base?.format, ...format(fmt) },
    audio_rate: mul(
      rational(BigInt(audioHz[1] + (audioHz[2] ?? "")), 10n ** BigInt(audioHz[2]?.length ?? 0)),
      rational(1000n),
    ),
    drop_frame: df,
    start_timecode: tc(origin, rate, df),
    markers: [],
    tracks:
      base?.tracks.map((t) => (t.kind === "subtitle" ? structuredClone(t) : { ...t, clips: [], transitions: [] })) ??
      [],
  };
  if (base) project.timelines[project.timelines.indexOf(base)] = timeline;
  else project.timelines.push(timeline);
  const reserved = new Set<string>();
  function reserve(obj: unknown) {
    if (typeof obj === "object" && obj !== null)
      for (const [key, value] of Object.entries(obj)) {
        if ((key === "id" || key === "occurrence_id") && typeof value === "string") reserved.add(value);
        else reserve(value);
      }
  }
  reserve(options.baseProject);
  const claimed = new Set<string>();
  let serial = 0;
  function fresh(prefix: string) {
    let id: string;
    do {
      id = `${prefix}_fcp_${++serial}`;
    } while (reserved.has(id) || claimed.has(id));
    claimed.add(id);
    return id;
  }
  function identity(prefix: string, value: string | undefined) {
    if (value && new RegExp(`^${prefix}_[A-Za-z0-9_-]{1,64}$`).test(value) && !claimed.has(value)) {
      claimed.add(value);
      return value;
    }
    if (value) loss(value, "timeline", "ext_data", "重复或无效的标识，已分配新 ID");
    return fresh(prefix);
  }
  const oldClips =
    base?.tracks.flatMap((t) => (t.kind === "subtitle" ? [] : t.clips.map((clip) => ({ kind: t.kind, clip })))) ?? [];
  const explicitIds = new Set<string>();
  function collectIds(n: Element) {
    if (n.tag === "md" && n.attrs.value) {
      reserved.add(n.attrs.value);
      if (["com.zsir-cut.clip-id", "com.zsir-cut.audio-clip-id"].includes(n.attrs.key ?? ""))
        explicitIds.add(n.attrs.value);
    }
    n.children.forEach(collectIds);
  }
  collectIds(root);
  const dir = options.projectDir ?? ".";
  const uses = new Map<string, Element[]>();
  function collectUses(n: Element) {
    if (n.attrs.ref && ["asset-clip", "video", "audio"].includes(n.tag)) {
      const list = uses.get(n.attrs.ref) ?? [];
      list.push(n);
      uses.set(n.attrs.ref, list);
    }
    for (const child of n.children) collectUses(child);
  }
  collectUses(seq);
  const assets = new Map<string, { media: Media; origin: Rational }>();
  for (const n of children(res, "asset")) {
    use(n, "id name start duration hasVideo hasAudio format audioSources audioChannels audioRate videoSources src");
    const rep = children(n, "media-rep").find((r) => r.attrs.kind === "original-media") ?? child(n, "media-rep");
    if (rep) {
      use(rep, "kind src");
      if (rep.attrs.kind !== "original-media")
        loss(n.attrs.id!, "media", "media", `使用 ${rep.attrs.kind} 作为素材`, "approximated");
    }
    for (const key of ["videoSources", "audioSources"])
      if (n.attrs[key] && Number(n.attrs[key]) > 1)
        loss(n.attrs.id!, "media", "media", `未保留独立素材流 ${key}=${n.attrs[key]}`);

    const uri = rep?.attrs.src ?? n.attrs.src;
    const path = uri?.startsWith("file:") ? fileURLToPath(uri) : (uri ?? n.attrs.name ?? n.attrs.id!);
    const key = metadata(n, ["media-id"])["media-id"];
    const candidates = options.baseProject?.media ?? [];
    const exact = candidates.filter((m) => resolve(dir, m.path) === path || m.original_path === path);
    const names = candidates.filter((m) => basename(m.path) === basename(path));
    const references = uses.get(n.attrs.id!) ?? [];
    const start = time(n.attrs.start);
    const plausible = names.filter((m) =>
      references.some((ref) => {
        const from = sub(time(ref.attrs.start), start);
        const to = add(from, time(ref.attrs.duration));
        return oldClips.some(({ clip }) => {
          if (clip.media_id !== m.id) return false;
          const [lo, hi] = bounds(clip);
          return compare(min(hi, to), max(lo, from)) > 0 || (equal(lo, from) && equal(hi, to));
        });
      }),
    );
    const matches = key ? candidates.filter((m) => m.id === key) : exact.length ? exact : plausible;
    const old = matches.length === 1 ? matches[0] : undefined;
    const id = identity("med", old?.id ?? key);
    if (base && !old && matches.length <= 1)
      loss(id, "media", "media", "未匹配原工程素材，已使用独立素材条目", "approximated");
    if (matches.length > 1) loss(id, "media", "media", "多个原素材路径或文件名相符，未复用指纹");
    const f = resources.get(n.attrs.format!),
      dimensions = f && format(f);
    const kind =
      n.attrs.hasVideo === "1" || f
        ? f?.attrs.name === "FFVideoFormatRateUndefined" || n.attrs.duration === "0s"
          ? "image"
          : "video"
        : "audio";
    const mediaRate = f?.attrs.frameDuration
      ? div(one, time(f.attrs.frameDuration))
      : kind === "audio"
        ? rational(25n)
        : rate;
    const matched = old?.id === id ? old : undefined;
    const media: Media = {
      ...matched,
      id,
      kind,
      name: n.attrs.name ?? basename(path),
      path: matched?.path ?? (uri?.startsWith("file:") ? relative(resolve(dir), path) : basename(path)),
      size_bytes: matched?.size_bytes ?? 0,
      fingerprint: matched?.fingerprint ?? { algo: "sampled-sha256-v1", value: "0".repeat(64) },
      duration: kind === "image" ? (matched?.duration ?? rational(3600n)) : time(n.attrs.duration),
    };
    if (matched && uri?.startsWith("file:") && options.projectDir && resolve(dir, matched.path) !== path) {
      media.path = relative(resolve(dir), path);
      media.original_path = path;
    }
    if (matched) preserve("media");
    if (!matched) {
      if (uri?.startsWith("file:")) media.original_path = path;
      loss(id, "media", "media", "FCPXML 无内容指纹，使用离线占位值，需核实素材", "approximated", "R_MEDIA_OFFLINE");
    }
    if (kind !== "audio") media.video = { ...matched?.video, ...(dimensions ?? timeline.format), rate: mediaRate };
    else delete media.video;
    if (n.attrs.hasAudio === "1")
      media.audio = {
        channels: Number(n.attrs.audioChannels ?? 2),
        sample_rate: rational(BigInt(n.attrs.audioRate ?? 48000)),
      };
    else delete media.audio;
    media.start_timecode = tc(start, mediaRate, matched?.start_timecode?.includes(";") ?? false);
    const idx = project.media.findIndex((m) => m.id === id);
    if (idx < 0) project.media.push(media);
    else project.media[idx] = media;
    assets.set(n.attrs.id!, { media, origin: start });
  }
  const tracks = new Map<number, MediaTrack>();
  let v = 0,
    a = 0;
  for (const t of timeline.tracks) if (t.kind !== "subtitle") tracks.set(t.kind === "video" ? v++ : --a, t);
  function track(lane: number) {
    let t = tracks.get(lane);
    if (!t) {
      t = {
        id: fresh("trk"),
        kind: lane < 0 ? "audio" : "video",
        name: lane < 0 ? `A${-lane}` : `V${lane + 1}`,
        enabled: true,
        clips: [],
        transitions: [],
      };
      tracks.set(lane, t);
    }
    return t;
  }

  const captionNodes: { item: Element; at: Rational; parentAt: Rational; parentRate: Rational }[] = [];
  const primary = new Map<Element, Clip>();
  const transitions: Element[] = [];
  const occurMedia = new Map<string, string>();
  const owners = new Map<Element, string>();
  const eqAttr = "ref lane offset start duration name enabled srcEnable format audioStart audioDuration";
  function readClip(n: Element, at: Rational, parentAt: Rational, parentRate: Rational) {
    const inside =
      n.tag === "clip"
        ? n.children.find((c) => ["asset-clip", "video", "audio"].includes(c.tag) && c.attrs.lane === undefined)
        : n;
    const asset = inside && assets.get(inside.attrs.ref!);
    if (!inside || !asset) return;
    use(n, eqAttr);
    if (n !== inside) use(inside, eqAttr);
    const { media } = asset;
    const lane = Number(n.attrs.lane ?? 0);
    if (!Number.isSafeInteger(lane)) throw new Error("Invalid FCPXML lane");
    const ids = metadata(n, ["clip-id", "occurrence-id", "audio-clip-id"]);
    const type =
      inside.attrs.srcEnable ??
      (inside.tag === "audio" || media.kind === "audio" ? "audio" : inside.tag === "video" ? "video" : "all");
    if (!["all", "audio", "video"].includes(type))
      loss(ids["clip-id"] ?? n.tag, "clip", "av_sync", `无法还原 srcEnable=${type}`);
    const map = child(n, "timeMap"),
      local = time(inside.attrs.start),
      duration = time(n.attrs.duration);
    const low = sub(local, asset.origin);
    const points = map
      ? children(use(map), "timept").map((p) => {
          use(p, "time value interp");
          if (p.attrs.interp && !["smooth2", "smooth", "linear"].includes(p.attrs.interp))
            loss(ids["clip-id"] ?? n.tag, "clip", "speed_segmented", `不能还原插值 ${p.attrs.interp}`);
          return {
            at: n === inside ? sub(time(p.attrs.time), local) : time(p.attrs.time),
            source: n === inside ? sub(time(p.attrs.value), asset.origin) : add(low, time(p.attrs.value)),
            interp: p.attrs.interp?.startsWith("smooth") ? ("smooth" as const) : ("linear" as const),
          };
        })
      : undefined;
    const source = points?.[0]?.source ?? low;
    const proto: Clip = {
      id: "",
      occurrence_id: "",
      media_id: media.id,
      timeline_start: at,
      source_start: source,
      duration,
      ...(n.attrs.name ? { label: n.attrs.name } : {}),
      ...(n.attrs.enabled === "0" ? { enabled: false } : {}),
    };
    if (points)
      proto.time_map = points.map((p, i) => ({
        ...p,
        interp: points[i + 1] && equal(p.source, points[i + 1]!.source) ? "hold" : p.interp,
      }));
    const transform = child(inside, "adjust-transform"),
      crop = child(inside, "adjust-crop");
    if (transform || crop) {
      const t: NonNullable<Clip["transform"]> = {};
      proto.transform = t;
      if (transform) {
        const vals = use(transform, "scale rotation position").attrs;
        if (vals.scale) {
          const [x, y] = vals.scale.split(/\s+/).map(Number);
          t.scale = x!;
          if (y !== undefined && x !== y) loss(n.tag, "clip", "transform", "非等比缩放按水平缩放还原", "approximated");
        }
        if (vals.rotation) t.rotation_deg = Number(vals.rotation);
        if (vals.position) {
          const [x, y] = vals.position.split(/\s+/).map(Number);
          t.position = [(x! * timeline.format.height) / timeline.format.width / 100, y! / 100];
        }
      }
      if (crop?.attrs.mode === "trim") {
        use(crop, "mode");
        const rect = child(crop, "trim-rect");
        if (rect) {
          use(rect, "left top right bottom");
          t.crop = {};
          for (const k of ["left", "right", "top", "bottom"] as const)
            if (rect.attrs[k])
              t.crop[k] =
                (Number(rect.attrs[k]) / 100) *
                (k === "left" || k === "right"
                  ? (media.video?.height ?? timeline.format.height) / (media.video?.width ?? timeline.format.width)
                  : 1);
        }
      }
    }
    let occurrence = ids["occurrence-id"];
    function put(clip: Clip, key: string | undefined, lane: number, sound: boolean) {
      const t = track(lane);
      if (sound) {
        const volume = child(inside!, "adjust-volume"),
          channels = child(inside!, "audio-channel-source");
        if (volume?.attrs.amount?.endsWith("dB")) {
          use(volume, "amount");
          clip.gain_db = Number(volume.attrs.amount.slice(0, -2));
        }
        if (channels?.attrs.srcCh) {
          use(channels, "srcCh");
          clip.source_channels = channels.attrs.srcCh.split(",").map((v) => Number(v) - 1);
        }
      }
      const candidates = oldClips
        .filter((e) => e.kind === t.kind && e.clip.media_id === media.id && !claimed.has(e.clip.id))
        .map((e) => e.clip);
      const { match, conflict } = key
        ? { match: candidates.find((c) => c.id === key), conflict: false }
        : pickClip(
            candidates.filter((c) => !explicitIds.has(c.id) && (!occurrence || c.occurrence_id === occurrence)),
            clip,
          );
      if (base && !match)
        loss(
          key ?? n.tag,
          "clip",
          "clip_cut",
          conflict ? "源区间匹配冲突，已创建独立片段" : "未匹配原工程片段，按外部剪辑导入",
          "approximated",
        );
      clip.id = identity("clp", match?.id ?? (key && oldClips.some((c) => c.clip.id === key) ? undefined : key));
      if (!owners.has(n)) owners.set(n, clip.id);
      occurrence ??= match?.occurrence_id;
      if (
        occurrence &&
        (!/^occ_[A-Za-z0-9_-]{1,64}$/.test(occurrence) ||
          (occurMedia.has(occurrence) && occurMedia.get(occurrence) !== media.id))
      ) {
        loss(clip.id, "clip", "av_sync", "使用标识冲突，已拆分");
        occurrence = undefined;
      }
      occurrence ??= fresh("occ");
      clip.occurrence_id = occurrence;
      occurMedia.set(occurrence, media.id);
      if (match?.ext) clip.ext = match.ext;
      if (match?.sync_broken) clip.sync_broken = true;
      if (!equal(parentRate, rate) && n.attrs.lane !== undefined) {
        if (match && equal(add(parentAt, snap(sub(match.timeline_start, parentAt), parentRate)), clip.timeline_start))
          clip.timeline_start = match.timeline_start;
        else if (t.kind === "video" && !equal(snap(clip.timeline_start, rate), clip.timeline_start)) {
          clip.timeline_start = snap(clip.timeline_start, rate);
          loss(clip.id, "clip", "clip_cut", "连接片段已吸附至序列帧网格", "approximated", "R_GRID_ROUNDED");
        }
      }
      t.clips.push(clip);
      if (!report.items.some((i) => i.entity_id === clip.id && i.feature === "clip_cut")) preserve("clip_cut");
      if (clip.time_map) preserve(clip.time_map.length > 2 ? "speed_segmented" : "speed_constant");
      return clip;
    }
    if (type === "audio") put(proto, ids["clip-id"], lane < 0 ? lane : -1, true);
    else {
      const pair = type === "all" && Boolean(media.audio);
      const clip = put(proto, ids["clip-id"], Math.max(0, lane), !pair);
      if (!lane) primary.set(n, clip);
      if (pair) {
        const audio = { ...proto };
        delete audio.transform;
        delete audio.ext;
        delete audio.sync_broken;
        if (n.attrs.audioStart) {
          audio.source_start = sub(time(n.attrs.audioStart), asset.origin);
          audio.timeline_start = add(at, sub(audio.source_start, source));
        }
        if (n.attrs.audioDuration) audio.duration = time(n.attrs.audioDuration);
        let audioLane = lane < 0 ? lane : -1;
        if (lane !== 0) {
          while (
            tracks
              .get(audioLane)
              ?.clips.some(
                (c) =>
                  compare(c.timeline_start, add(audio.timeline_start, audio.duration)) < 0 &&
                  compare(audio.timeline_start, add(c.timeline_start, c.duration)) < 0,
              )
          )
            audioLane--;
        }
        put(audio, ids["audio-clip-id"], audioLane, true);
      }
    }
  }
  function walk(n: Element, at: Rational, parentAt: Rational, parentRate: Rational) {
    if (n.tag === "gap") use(n, "name lane start offset duration");
    else if (["asset-clip", "clip", "video", "audio"].includes(n.tag)) readClip(n, at, parentAt, parentRate);
    if (!visited.has(n)) return;
    const local = time(n.attrs.start),
      f = resources.get(n.attrs.format!);
    const localRate = f?.attrs.frameDuration ? div(one, time(f.attrs.frameDuration)) : rate;
    for (const c of n.children) {
      const pos = add(at, sub(time(c.attrs[c.tag.includes("marker") ? "start" : "offset"]), local));
      if (c.tag === "caption") captionNodes.push({ item: c, at: pos, parentAt: at, parentRate: localRate });
      else if (c.tag === "marker" || c.tag === "chapter-marker") {
        use(c, "value start duration completed note");
        const previous = base?.markers.find(
          (m) =>
            !claimed.has(m.id) &&
            m.text === c.attrs.value &&
            (equal(m.at, pos) || equal(add(at, snap(sub(m.at, at), localRate)), pos)),
        );
        const chapter = c.tag === "chapter-marker";
        timeline.markers.push({
          ...previous,
          id: identity("mrk", previous?.id),
          at: previous?.at ?? pos,
          duration: time(c.attrs.duration),
          text: c.attrs.value ?? "",
          kind: chapter
            ? "chapter"
            : c.attrs.completed === "0"
              ? "todo"
              : previous?.kind === "review"
                ? "review"
                : "note",
          ...(c.attrs.note ? { description: c.attrs.note } : {}),
        });
        if (c.attrs.completed === "1")
          loss(c.attrs.value ?? "marker", "marker", "marker", "已完成的待办标记导入为普通标记", "approximated");
        preserve("marker");
      } else if (c.attrs.lane !== undefined) walk(c, pos, at, localRate);
    }
  }
  const spine = child(seq, "spine");
  if (!spine) throw new Error("Missing spine");
  use(spine);
  let cursor = origin;
  for (const n of spine.children) {
    if (n.tag === "transition") {
      transitions.push(n);
      continue;
    }
    const offset = n.attrs.offset ? time(n.attrs.offset) : cursor;
    walk(n, sub(offset, origin), zero, rate);
    if (n.attrs.duration) cursor = add(offset, time(n.attrs.duration));
  }
  for (const n of transitions) {
    const i = spine.children.indexOf(n);
    const left = primary.get(spine.children[i - 1]!),
      right = primary.get(spine.children[i + 1]!);
    const filter = child(n, "filter-video"),
      effect = resources.get(filter?.attrs.ref ?? "");
    if (!left || !right || effect?.attrs.uid !== "FxPlug:4731E73A-8DAC-4113-9A30-AE85B1761265") continue;
    const delta = sub(add(origin, right.timeline_start), time(n.attrs.offset)),
      duration = time(n.attrs.duration);
    const alignment = equal(delta, zero)
      ? "start"
      : equal(delta, duration)
        ? "end"
        : equal(delta, mul(duration, half))
          ? "center"
          : undefined;
    if (!alignment) continue;
    use(n, "name offset duration");
    use(filter!, "ref name");
    use(effect, "id uid name");
    const old = base?.tracks
      .flatMap((t) => (t.kind === "subtitle" ? [] : t.transitions))
      .find((t) => t.from_clip === left.id && t.to_clip === right.id);
    track(0).transitions.push({
      id: identity("trn", old?.id),
      from_clip: left.id,
      to_clip: right.id,
      type: "cross_dissolve",
      duration,
      alignment,
    });
    preserve("cross_dissolve");
  }
  for (const { clip } of oldClips)
    if (!claimed.has(clip.id)) loss(clip.id, "clip", "clip_cut", "原片段未出现在导回时间线（已删除或无法匹配）");
  for (const marker of base?.markers ?? [])
    if (!claimed.has(marker.id)) loss(marker.id, "marker", "marker", "原标记未匹配，时间线采用导回的标记");
  for (const media of options.baseProject?.media ?? [])
    if (!claimed.has(media.id))
      loss(media.id, "media", "media", "FCPXML 未引用该原素材，已保留原素材及转写", "approximated");
  const subs = timeline.tracks.filter((t) => t.kind === "subtitle");
  const ordered = [...tracks.entries()]
    .sort(([x], [y]) => (x < 0 ? 1 : 0) - (y < 0 ? 1 : 0) || (x < 0 ? y - x : x - y))
    .map((e) => e[1]);
  timeline.tracks = [...ordered, ...subs];
  const subByLane = new Map<string, SubtitleTrack>();
  const videoCount = ordered.filter((t) => t.kind === "video").length;
  const captions: Caption[] = [];
  captionNodes.sort((a, b) => Number(a.item.attrs.lane ?? 1) - Number(b.item.attrs.lane ?? 1));
  for (const { item, at, parentAt, parentRate } of captionNodes) {
    use(item, "lane start offset duration role");
    const language = item.attrs.role?.split("captionFormat=SRT.")[1];
    const lang = language ?? "und";
    if (item.attrs.role && !language)
      loss(item.tag, "cue", "subtitle_text_timing", `字幕角色 ${item.attrs.role} 已映射为 und`, "approximated");
    const lane = Number(item.attrs.lane ?? 1),
      key = `${lane}:${lang}`;
    let track = subByLane.get(key);
    if (!track) {
      const original = subs[lane - videoCount];
      track = original?.language === lang ? original : undefined;
      if (!track) {
        if (!project.subtitle_styles.length)
          project.subtitle_styles.push({
            id: "sty_default",
            name: "默认",
            version: 1,
            font_family: "PingFang SC",
            font_size: 0.05,
            color: "#FFFFFF",
          });
        let carrier = timeline.tracks.find(
          (t) => t.kind === "audio" && (!project.transcripts.length || !t.clips.length),
        );
        if (!carrier) {
          carrier = { id: fresh("trk"), name: "字幕载体", kind: "audio", enabled: true, clips: [], transitions: [] };
          timeline.tracks.push(carrier);
        }
        track = {
          kind: "subtitle",
          id: fresh("trk"),
          enabled: true,
          name: lang,
          language: lang,
          default_style_id: project.subtitle_styles[0]!.id,
          carrier_tracks: [carrier.id],
          free_cues: [],
          overrides: [],
        };
        timeline.tracks.push(track);
      }
      subByLane.set(key, track);
    }
    const note = child(item, "note"),
      ids = /^zsir-cut cue=(\S+)(?: occ=(\S+))?$/.exec(note?.text ?? "");
    if (note && ids) use(note);
    const def = child(item, "text-style-def");
    if (def) {
      use(def, "id");
      const s = child(def, "text-style");
      if (s) use(s);
    }
    const txt = child(item, "text");
    let content = "";
    if (txt) {
      use(txt);
      const mixed = txt.text.trim().length > 0;
      content = txt.content
        .map((part) =>
          typeof part === "string"
            ? !txt.children.length || mixed || !part.includes("\n")
              ? part
              : ""
            : part.tag === "text-style"
              ? use(part, "ref").text
              : "",
        )
        .join("");
    }
    captions.push({
      track,
      id: ids?.[1],
      occ: ids?.[2],
      text: content,
      at,
      duration: time(item.attrs.duration),
      parentAt,
      parentRate,
    });
  }
  reconcileCaptions(project, timeline, captions, identity, loss);
  preserve("subtitle_text_timing", captions.length);
  function audit(n: Element, path: string, owner?: string) {
    owner = owners.get(n) ?? owner;
    if (!visited.has(n)) {
      loss(
        owner ?? n.attrs.id ?? n.attrs.ref ?? path,
        owner ? "clip" : "timeline",
        "ext_data",
        `未导入 ${path} 子树${n.attrs.key ? ` (${n.attrs.key})` : ""}`,
      );
      return;
    }
    for (const [i, c] of n.children.entries()) audit(c, `${path}/${c.tag}[${i + 1}]`, owner);
  }
  audit(root, "/fcpxml");
  if (!timeline.tracks.length) timeline.tracks.push(track(0));
  const modelEnd = timelineEnd(timeline);
  if (
    (seq.attrs.duration && !equal(time(seq.attrs.duration), modelEnd)) ||
    compare(sub(cursor, origin), modelEnd) > 0
  ) {
    loss(timeline.id, "timeline", "clip_cut", "导入内容的末尾与 FCPXML 序列时长不一致，空白尾段或未支持的内容无法重建");
  }
  for (const issue of validateProjectSemantics(project).filter((i) => i.severity === "error")) {
    loss(issue.ids[0] ?? timeline.id, "timeline", "clip_cut", `导回工程需复核 ${issue.code} ${issue.message}`);
  }
  return { project, lossReport: report };
}

// Keep source tokens and approval in the transcript. Only the timeline presentation changes
// when FCP edits, moves or removes one of the projected (possibly split) caption pieces.
function reconcileCaptions(
  project: Project,
  timeline: Timeline,
  incoming: Caption[],
  identity: (prefix: string, value?: string) => string,
  loss: (
    id: string,
    kind: LossItem["entity_kind"],
    feature: string,
    message: string,
    status?: LossItem["status"],
  ) => void,
) {
  type WordCue = { cue_id: string; clip_ids: string[]; start: string; end: string; text: string };
  const clips = new Map(
    timeline.tracks.flatMap((t) => (t.kind === "subtitle" ? [] : t.clips.map((c) => [c.id, c] as const))),
  );
  const remaining = new Set(incoming);
  for (const file of subtitleFiles(project, timeline).filter((f) => f.role === "subtitle_words")) {
    const track = timeline.tracks.find((t) => t.id === file.track_id);
    if (track?.kind !== "subtitle") continue;
    const groups = new Map<string, { occ: string | undefined; rows: WordCue[] }>();
    const projected = JSON.parse(file.data) as WordCue[];
    for (const row of projected) {
      const occ = clips.get(row.clip_ids[0] ?? "")?.occurrence_id;
      const key = JSON.stringify([row.cue_id, occ]);
      const group = groups.get(key) ?? { occ, rows: [] as WordCue[] };
      group.rows.push(row);
      groups.set(key, group);
    }
    for (const { occ, rows } of groups.values()) {
      const id = rows[0]!.cue_id;
      const matches: Caption[] = [];
      for (const row of rows) {
        const start = time(row.start),
          duration = sub(time(row.end), start);
        const possible = [...remaining].filter(
          (c) =>
            !matches.includes(c) &&
            c.track === track &&
            (!c.id || c.id === id) &&
            (!c.occ || c.occ === occ) &&
            equal(c.duration, duration) &&
            (equal(c.at, start) ||
              (!equal(c.parentRate, timeline.edit_rate) &&
                equal(c.at, add(c.parentAt, snap(sub(start, c.parentAt), c.parentRate))))) &&
            (c.id ||
              c.text === row.text ||
              projected.filter((other) => other.start === row.start && other.end === row.end).length === 1),
        );
        if (possible.length === 1) matches.push(possible[0]!);
        else break;
      }
      if (matches.length === rows.length) {
        if (matches.every((c, i) => c.text === rows[i]!.text)) {
          for (const c of matches) remaining.delete(c);
          continue;
        }
        if (rows.length === 1) {
          const text = matches[0]!.text;
          if (occ) {
            const override = track.overrides.find((o) => o.occurrence_id === occ && o.cue_id === id);
            if (override) override.text = text;
            else track.overrides.push({ occurrence_id: occ, cue_id: id, text });
          } else {
            const free = track.free_cues.find((c) => c.id === id);
            if (free) free.text = text;
          }
          remaining.delete(matches[0]!);
          continue;
        }
      }
      if (occ) {
        const override = track.overrides.find((o) => o.cue_id === id && o.occurrence_id === occ);
        if (override) override.hidden = true;
        else track.overrides.push({ occurrence_id: occ, cue_id: id, hidden: true });
      } else track.free_cues = track.free_cues.filter((c) => c.id !== id);
      loss(id, "cue", "subtitle_override", "原字幕位置未匹配，按导回字幕显示，源转写保留", "approximated");
    }
  }
  const existing = new Set(project.transcripts.flatMap((t) => t.cues.map((c) => c.id)));
  for (const t of timeline.tracks) if (t.kind === "subtitle") for (const c of t.free_cues) existing.add(c.id);
  for (const c of remaining) {
    const id = identity("cue", c.id && !existing.has(c.id) ? c.id : undefined);
    existing.add(id);
    const frameStart = snap(c.at, timeline.edit_rate);
    const roundTrip = add(c.parentAt, snap(sub(frameStart, c.parentAt), c.parentRate));
    const at = !equal(c.parentRate, timeline.edit_rate) && equal(roundTrip, c.at) ? frameStart : c.at;
    c.track.free_cues.push({ id, text: c.text, timeline_start: at, duration: c.duration });
    if (c.occ) loss(id, "cue", "subtitle_text_timing", "没有匹配的源字幕片段，保留为独立字幕", "approximated");
  }
}
