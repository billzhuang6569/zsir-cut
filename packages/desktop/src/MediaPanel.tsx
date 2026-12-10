import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { type Action, fcp } from "../../app-host/src/keymap.js";
import type { UiState } from "../../app-host/src/ui.js";
import { Icon, IconButton } from "./components.js";
import type { ProjectView } from "./connection.js";
import { DESKTOP_AUTHOR } from "./connection.js";
import { filmstripZoom, useEditorShortcut } from "./editorShortcuts.js";
import { MediaFilmstrip } from "./FilmstripView.js";
import {
  mediaDuration,
  mediaRange,
  middle,
  type Placement,
  sourceProject,
  storylinePlacement,
  threePointEdit,
} from "./media.js";
import { filmstripScales, markFilmstrip, stepFilmstrip } from "./mediaFilmstrip.js";
import { isDesktop, listenFileDrop, openDialog, revealItemInDir } from "./platform.js";
import { displayKey } from "./settings-keymap.js";
import { mediaUrl, Wave } from "./TimelinePreview.js";
import { ceil, compare, floor, frameTime, type MediaView, parseRational, seekTarget, timecode } from "./timeline.js";
import { dropPosition } from "./timelineDrop.js";
import "./media.css";

type Config = { port: number; token: string };
function Field({
  label,
  value,
  placeholder = label,
  commit,
  clear = false,
  disabled = false,
  options,
}: {
  label: string;
  value: string;
  placeholder?: string;
  commit: (value: string) => void;
  clear?: boolean;
  disabled?: boolean;
  options?: string[] | undefined;
}) {
  const listId = useId();
  const [draft, setDraft] = useState(value);
  const submitted = useRef(value);
  useEffect(() => {
    setDraft(value);
    submitted.current = value;
  }, [value]);
  const save = () => {
    if (draft !== submitted.current) {
      submitted.current = draft;
      commit(draft);
      if (clear) {
        setDraft("");
        submitted.current = "";
      }
    }
  };
  return (
    <label className="zc-field zc-media-field">
      <span className="zc-label">{label}</span>
      <input
        className="zc-input"
        list={options ? listId : undefined}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={label}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
      {options && (
        <datalist id={listId}>
          {options.map((option) => (
            <option key={option} value={option} />
          ))}
        </datalist>
      )}
    </label>
  );
}
function AddValue({
  label,
  disabled,
  commit,
  options,
}: {
  label: string;
  disabled: boolean;
  commit: (value: string) => void;
  options?: string[] | undefined;
}) {
  const [adding, setAdding] = useState(false);
  return adding ? (
    <Field
      label={label}
      options={options}
      value=""
      disabled={disabled}
      commit={(value) => {
        if (value.trim()) commit(value);
        setAdding(false);
      }}
    />
  ) : (
    <IconButton icon="plus" label={label} disabled={disabled} onClick={() => setAdding(true)} />
  );
}
function shortDuration(media: MediaView) {
  const seconds = floor(parseRational(mediaDuration(media), true));
  const minutes = seconds / 60n;
  const tail = `${minutes % 60n}:${String(seconds % 60n).padStart(2, "0")}`;
  return seconds >= 3600n
    ? `${seconds / 3600n}:${tail.padStart(5, "0")}`
    : `${minutes}:${String(seconds % 60n).padStart(2, "0")}`;
}
function AudioThumbnail({
  media,
  config,
  width,
  project,
}: {
  project: ProjectView;
  media: MediaView;
  config?: Config | undefined;
  width: number;
}) {
  const clip = sourceProject(project, media).tracks[0]?.clips[0];
  return (
    clip &&
    compare(parseRational(mediaDuration(media), true), rational(0n)) > 0 && (
      <Wave
        clip={clip}
        width={width}
        scale={div(rational(BigInt(width)), parseRational(mediaDuration(media), true))}
        config={config}
      />
    )
  );
}
function MediaFilm({ media, config, children }: { media: MediaView; config: Config | undefined; children: ReactNode }) {
  const [position, setPosition] = useState<number | null>(null);
  const [frame, setFrame] = useState<string | null>(null);
  const pending = useRef<{ at: string; url: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const image = useRef<HTMLImageElement | null>(null);
  const latest = useRef<string | null>(null);
  const cancel = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = undefined;
    pending.current = null;
    latest.current = null;
    if (image.current) {
      image.current.onload = image.current.onerror = null;
      image.current.removeAttribute("src");
      image.current = null;
    }
  }, []);
  useEffect(() => cancel, [cancel]);
  const reset = () => {
    cancel();
    setFrame(null);
    setPosition(null);
  };
  const request = () => {
    const next = pending.current;
    if (!next) return;
    pending.current = null;
    if (image.current) image.current.removeAttribute("src");
    const img = new Image();
    image.current = img;
    img.onload = () => {
      if (image.current === img && latest.current === next.at) setFrame(next.url);
    };
    img.onerror = () => {
      if (image.current === img && latest.current === next.at) setFrame(null);
    };
    img.src = next.url;
    timer.current = setTimeout(() => {
      timer.current = undefined;
      request();
    }, 80);
  };
  return (
    <span
      className="zc-media-film"
      role="img"
      aria-label="素材缩略图"
      onPointerMove={(event) => {
        if (!config || media.kind !== "video" || !media.video || event.buttons) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const width = Math.round(rect.width * 1000);
        if (width <= 0) return;
        const x = Math.max(0, Math.min(width, Math.round((event.clientX - rect.left) * 1000)));
        const duration = parseRational(mediaDuration(media), true);
        if (duration.numerator <= 0n) return;
        const rate = parseRational(media.video.rate);
        const last = ceil(mul(duration, rate)) - 1n;
        const target = floor(mul(mul(duration, rational(BigInt(x), BigInt(width))), rate));
        const at = frameTime(target > last ? last : target, media.video.rate);
        setPosition((x / width) * 100);
        if (latest.current === at) return;
        latest.current = at;
        pending.current = { at, url: mediaUrl(config, "thumb", media.id, at) };
        if (!timer.current) request();
      }}
      onPointerLeave={reset}
      onPointerCancel={reset}
      onGotPointerCapture={reset}
    >
      {children}
      {frame && <img className="zc-media-skim-frame" alt="" src={frame} draggable={false} />}
      {position !== null && <span className="zc-media-skim-line" style={{ left: `${position}%` }} />}
    </span>
  );
}
export function useMediaPanel({
  project,
  state,
  update,
  call,
  config,
  placement = "av",
  keymap = fcp,
  preset = "fcp",
  canPlace = true,
}: {
  project: ProjectView | null;
  state: UiState;
  update: (state: UiState) => void;
  call: (verb: string, request: Record<string, unknown>) => Promise<unknown>;
  config?: Config | undefined;
  placement?: Placement;
  keymap?: Record<Action, string | null>;
  preset?: "fcp" | "premiere";
  canPlace?: boolean;
}) {
  const browser = state.mediaBrowser ?? { scope: "all", search: "", size: 150 };
  const { scope, search, size } = browser;
  const [filmScale, setFilmScale] = useState(0);
  const seconds = filmstripScales[filmScale] ?? 0;
  const filmHover = useRef(false);
  const changeFilmScale = (direction: -1 | 1) => {
    setFilmScale((scale) => stepFilmstrip(scale, direction));
    if (direction > 0 && state.sub === "list") update({ ...state, sub: "grid" });
  };
  const setSearch = (search: string) => update({ ...state, mediaBrowser: { ...browser, search } });
  const setScope = (scope: string) => update({ ...state, mediaBrowser: { ...browser, scope } });
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [colors, setColors] = useState<string[]>([]);
  const area = useRef<HTMLDivElement>(null);
  const [folderEdits, setFolderEdits] = useState<{ project: ProjectView; values: Record<string, string[]> } | null>(
    null,
  );
  const media = useMemo(
    () =>
      (project?.media ?? []).map((item) => {
        const folders = folderEdits?.project === project ? folderEdits?.values[item.id] : undefined;
        return folders ? { ...item, organize: { ...item.organize, folders } } : item;
      }),
    [project, folderEdits],
  );
  const selectedMedia = media.filter((item) => state.selected.includes(item.id));
  const selected = media.find((item) => item.id === state.media?.id) ?? selectedMedia[0];
  const folderTargets = selectedMedia.length ? selectedMedia : selected ? [selected] : [];
  const joinedFolders = [...new Set(folderTargets.flatMap((item) => item.organize?.folders ?? []))];
  const write = async (verb: string, label: string, data: Record<string, unknown>) => {
    if (!project || locked.current) return;
    locked.current = true;
    setBusy(true);
    setError(null);
    try {
      let result = (await call(verb, {
        project: state.project,
        base_revision: project.revision.id,
        idempotency_key: crypto.randomUUID(),
        author: DESKTOP_AUTHOR,
        label,
        ...data,
      })) as { job_id?: string };
      while (result?.job_id) {
        const jobId = result.job_id;
        const job = (await call("job_status", { project: state.project, job_id: jobId })) as {
          state: string;
          progress: number;
          message: string;
          envelope?: { ok: boolean };
        };
        setProgress(job.progress);
        if (job.state === "failed" || job.envelope?.ok === false) throw new Error("导入失败，请检查素材");
        if (job.state === "succeeded") break;
        await new Promise((resolve) => setTimeout(resolve, 500));
        result = { job_id: jobId };
      }
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
      return false;
    } finally {
      locked.current = false;
      setBusy(false);
      setProgress(null);
    }
  };
  const importPaths = (paths: string[]) => paths.length && void write("import_media", "导入素材", { paths });
  const choose = (media: MediaView, multiple: boolean) => {
    const ids = multiple
      ? state.selected.includes(media.id)
        ? state.selected.filter((id) => id !== media.id)
        : [...state.selected, media.id]
      : [media.id];
    update({
      ...state,
      selected: ids,
      preview: "media",
      playing: false,
      media: ids.includes(media.id)
        ? state.media?.id === media.id
          ? state.media
          : { id: media.id, at: "0s", in: null, out: null }
        : ids[0]
          ? { id: ids[0], at: "0s", in: null, out: null }
          : undefined,
    });
  };
  const placementAction = preset === "fcp" ? "connect_edit" : "insert_edit";
  const place = () => {
    if (!selected || !project || !canPlace) return;
    const at = seekTarget(project, project.cues, state.playhead);
    const raw = threePointEdit(
      placementAction,
      project,
      selected,
      state,
      at,
      placement,
      state.editTargets,
      preset === "fcp",
    );
    const plan = preset === "fcp" ? storylinePlacement(project, raw, { pins: new Map(), override: false }) : raw;
    if ("error" in plan) {
      setError(plan.error);
      return;
    }
    void write("edit", `把 ${selected.name ?? "素材"} 加到时间线`, {
      timeline_id: project.id,
      ops: "ops" in plan ? plan.ops : [...plan.added, plan.op],
    });
  };
  const organize = (field: string, value: unknown) =>
    selected &&
    void write(
      "edit",
      `修改 ${selected.name ?? "素材"} 的${({ note: "注释", link: "来源链接", tags: "标签", folders: "文件夹", rating: "评分" } as Record<string, string>)[field]}`,
      { ops: [{ op: "update_media", media_id: selected.id, [field]: value }] },
    );
  const changeFolders = async (folder: string, remove = false) => {
    if (!project || locked.current || !folder.trim()) return;
    const values = Object.fromEntries(
      folderTargets.map((item) => [
        item.id,
        remove
          ? (item.organize?.folders ?? []).filter((value) => value !== folder)
          : [...new Set([...(item.organize?.folders ?? []), folder.trim()])],
      ]),
    );
    const applied = await write(
      "edit",
      `修改 ${folderTargets.length > 1 ? `${folderTargets.length} 个素材` : (selected?.name ?? "素材")} 的文件夹`,
      {
        ops: Object.entries(values).map(([media_id, folders]) => ({ op: "update_media", media_id, folders })),
      },
    );
    if (applied)
      setFolderEdits({
        project,
        values: { ...(folderEdits?.project === project ? folderEdits.values : {}), ...values },
      });
  };
  useEffect(() => {
    setColors([]);
    if (!selected || !config || selected.kind === "audio") return;
    const controller = new AbortController();
    void fetch(mediaUrl(config, "palette", selected.id, middle(selected)), { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw new Error();
        return r.json() as Promise<string[]>;
      })
      .then(setColors)
      .catch(() => {});
    return () => controller.abort();
  }, [selected, config]);
  const importRef = useRef(importPaths);
  importRef.current = importPaths;
  useEffect(() => {
    if (state.panel !== "media") return;
    return listenFileDrop(
      ({ payload }) => {
        if (payload.type !== "drop") return;
        const rect = area.current?.getBoundingClientRect();
        const { x, y } = dropPosition(payload.position, window.devicePixelRatio);
        if (rect && x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom)
          importRef.current(payload.paths);
      },
      () => setError("无法接收拖入的文件"),
    );
  }, [state.panel]);
  useEditorShortcut(
    "media",
    (key, event) => {
      if (!event || state.panel !== "media" || state.export?.open) return;
      const action = Object.entries(keymap).find(([, binding]) => binding === key)?.[0];
      const zoom = filmstripZoom(key);
      if (zoom && (!action || ["zoom_in", "zoom_out", "track_taller", "track_shorter"].includes(action))) {
        changeFilmScale(zoom);
        return true;
      }
      const mark =
        key === keymap.mark_in
          ? "in"
          : key === keymap.mark_out
            ? "out"
            : key === keymap.clear_in_out
              ? "clear"
              : preset === "fcp" && key === "X"
                ? "all"
                : null;
      if (!selected || !state.media || selected.kind === "image" || !mark) return;
      const media = markFilmstrip(selected, state.media, mark);
      if (media !== state.media) update({ ...state, media });
      return true;
    },
    state.panel === "media" && state.preview === "media",
    undefined,
    () => state.panel === "media" && filmHover.current,
  );
  const folders = [
    ...new Set(
      media.flatMap(
        (m) =>
          m.organize?.folders?.flatMap((f) => f.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"))) ?? [],
      ),
    ),
  ].sort((a, b) => {
    const left = a.split("/");
    const right = b.split("/");
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      const order = (left[i] ?? "").localeCompare(right[i] ?? "");
      if (order) return order;
    }
    return left.length - right.length;
  });
  const tags = [...new Set(media.flatMap((m) => m.organize?.tags ?? []))].sort();
  const visible = media.filter(
    (m) =>
      (scope === "all" ||
        (scope.startsWith("tag:") && m.organize?.tags?.includes(scope.slice(4))) ||
        (scope.startsWith("folder:") &&
          m.organize?.folders?.some((f) => f === scope.slice(7) || f.startsWith(`${scope.slice(7)}/`)))) &&
      [m.name, m.organize?.note, ...(m.organize?.tags ?? [])]
        .join(" ")
        .toLocaleLowerCase()
        .includes(search.toLocaleLowerCase()),
  );
  const used = (m: MediaView) =>
    m.uses ??
    new Set(
      project?.tracks.flatMap((t) => t.clips.filter((c) => c.media_id === m.id).map((c) => c.occurrence_id ?? c.id)) ??
        [],
    ).size;
  const durationText = shortDuration;
  const list = state.sub === "list";
  const range = selected ? mediaRange(selected, state) : null;
  const splitValues = (value: string) => [
    ...new Set(
      value
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  const header = (
    <IconButton
      icon="plus"
      label="导入素材"
      disabled={busy || !project}
      onClick={() => {
        if (!isDesktop()) {
          setImporting(!importing);
          return;
        }
        void openDialog({ multiple: true, directory: false })
          .then((paths) => {
            if (paths) importPaths(Array.isArray(paths) ? paths : [paths]);
          })
          .catch(() => setError("文件选择失败"));
      }}
    />
  );
  const library = (
    <div ref={area} className="zc-panel-body zc-media-library" data-editor-region="media">
      <header className="zc-media-head">
        <label className="zc-search">
          <Icon name="search" />
          <input
            className="zc-input"
            aria-label="搜索素材内容"
            placeholder="搜索素材"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <fieldset className="zc-seg" aria-label="素材显示">
          {["grid", "list"].map((v) => (
            <IconButton
              key={v}
              icon={v}
              label={v === "grid" ? "网格" : "列表"}
              pressed={list === (v === "list")}
              className={list === (v === "list") ? "zc-icon-btn is-active" : "zc-icon-btn"}
              onClick={() => {
                filmHover.current = false;
                update({ ...state, sub: v });
              }}
            />
          ))}
        </fieldset>
      </header>
      <div className="zc-media-filters">
        <fieldset className="zc-filmstrip-zoom" aria-label="素材胶片比例">
          <button
            type="button"
            className="zc-btn"
            aria-label="收起素材胶片"
            title="⌘−"
            disabled={filmScale === 0}
            onClick={() => changeFilmScale(-1)}
          >
            −
          </button>
          <output aria-label="当前胶片比例">{!list && seconds ? `${seconds} 秒/格` : "整条素材"}</output>
          <button
            type="button"
            className="zc-btn"
            aria-label="展开素材胶片"
            title="⌘+"
            disabled={!list && filmScale === filmstripScales.length - 1}
            onClick={() => changeFilmScale(1)}
          >
            +
          </button>
        </fieldset>
        <span className="zc-media-scope">
          <select className="zc-select" aria-label="素材范围" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="all">全部</option>
            {scope.startsWith("folder:") && !folders.includes(scope.slice(7)) && (
              <option value={scope}>{scope.slice(7)}（空）</option>
            )}
            {folders.map((f) => (
              <option
                key={f}
                value={`folder:${f}`}
              >{`${"　".repeat(f.split("/").length - 1)}${f.split("/").at(-1)}`}</option>
            ))}
            {tags.map((t) => (
              <option key={t} value={`tag:${t}`}>
                标签：{t}
              </option>
            ))}
          </select>
          <output aria-label="筛选数量">{visible.length}</output>
          <Icon name="down" />
        </span>
        {folders.slice(0, 2).map((folder) => (
          <button
            type="button"
            className="zc-chip is-sm"
            aria-pressed={scope === `folder:${folder}`}
            key={folder}
            onClick={() => setScope(scope === `folder:${folder}` ? "all" : `folder:${folder}`)}
          >
            <Icon name="folder" size={12} />
            {folder.split("/").at(-1)}
          </button>
        ))}
      </div>
      {!isDesktop() && importing && (
        <Field
          clear
          disabled={busy}
          label="导入文件路径（逗号分隔）"
          value=""
          commit={(value) => {
            importPaths(splitValues(value));
          }}
        />
      )}
      {busy && <output>正在处理…{progress !== null && <progress value={progress} max={1} />}</output>}
      {error && <p role="alert">{error}</p>}
      <div
        className={list ? "zc-media-list" : seconds ? "zc-filmstrip-list" : "zc-media-grid"}
        style={
          !list && !seconds
            ? { gridTemplateColumns: `repeat(auto-fill,minmax(min(100%,${Math.max(100, size - 40)}px),1fr))` }
            : undefined
        }
      >
        {visible.map((m) =>
          !list && seconds && m.kind !== "image" && m.duration && m.duration !== "0s" ? (
            <MediaFilmstrip
              key={m.id}
              media={m}
              seconds={seconds}
              config={config}
              selection={state.media?.id === m.id ? state.media : undefined}
              selected={state.selected.includes(m.id)}
              hover={(value) => {
                filmHover.current = value;
              }}
              select={(patch, skim) => {
                const selection = state.media?.id === m.id ? state.media : { id: m.id, at: "0s", in: null, out: null };
                if (
                  skim &&
                  (state.playing ||
                    (state.preview === "media" && selection === state.media && patch.at === selection.at))
                )
                  return;
                update({
                  ...state,
                  ...(skim ? {} : { selected: [m.id], playing: false }),
                  preview: "media",
                  media: { ...selection, ...patch },
                });
              }}
              used={used(m)}
            />
          ) : (
            <button
              type="button"
              key={m.id}
              data-media-id={m.id}
              aria-pressed={selectedMedia.some((item) => item.id === m.id)}
              className="zc-media-card"
              onClick={(e) => {
                e.currentTarget.focus({ preventScroll: true });
                choose(m, e.metaKey || e.ctrlKey);
              }}
            >
              {list ? (
                <>
                  <Icon name={m.kind === "audio" ? "audio" : m.kind === "image" ? "image" : "clip"} />
                  <strong title={m.name}>{m.name ?? "未命名素材"}</strong>
                  <span>{m.kind !== "image" && durationText(m)}</span>
                  <span className="zc-media-spec">
                    {m.video
                      ? `${m.video.width} × ${m.video.height}${m.kind === "video" ? ` · ${m.video.rate} 帧/秒` : ""}`
                      : `${m.audio?.sample_rate ?? "—"} Hz`}
                  </span>
                  <span role="img" aria-label={`评分 ${m.organize?.rating ?? 0} 星`}>
                    {"★".repeat(m.organize?.rating ?? 0) || "—"}
                  </span>
                  <span>{used(m)} 段</span>
                </>
              ) : (
                <>
                  <MediaFilm
                    key={`${m.id}:${m.duration}:${m.video?.rate}:${config?.port}:${config?.token}`}
                    media={m}
                    config={config}
                  >
                    {m.kind === "audio" && project ? (
                      <AudioThumbnail project={project} media={m} config={config} width={size} />
                    ) : config ? (
                      [1].map((n) => (
                        <img
                          key={n}
                          alt=""
                          src={mediaUrl(config, "thumb", m.id, m.kind === "image" ? "0s" : middle(m))}
                          draggable={false}
                        />
                      ))
                    ) : (
                      <Icon name={m.kind === "image" ? "image" : "clip"} />
                    )}
                    <span className="zc-media-used">
                      {m.kind === "audio" && <Icon name="audio" />}
                      {used(m) ? `已用 ${used(m)} 段` : "未用"}
                    </span>
                    {m.kind !== "image" && <span className="zc-media-duration">{durationText(m)}</span>}
                    {state.media?.id === m.id && (state.media.in || state.media.out) && (
                      <RangeBar media={m} state={state} />
                    )}
                  </MediaFilm>
                  <span className="zc-media-caption" title={[m.name, m.organize?.note].filter(Boolean).join(" · ")}>
                    {m.name ?? "未命名素材"}
                    {m.organize?.note && <small> · {m.organize.note}</small>}
                  </span>
                </>
              )}
            </button>
          ),
        )}
      </div>
      <section
        aria-label="拖入素材"
        className="zc-media-drop zc-hint"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          if (event.defaultPrevented) return;
          event.preventDefault();
          const paths = event.dataTransfer.getData("text/plain");
          if (paths) importPaths(paths.split("\n").filter(Boolean));
        }}
      >
        <Icon name="export" />
        把视频、音频、图片拖到这里
      </section>
      <p className="zc-hint zc-media-shortcuts zc-media-hint">
        {keymap.mark_in && <kbd>{displayKey(keymap.mark_in)}</kbd>}{" "}
        {keymap.mark_out && <kbd>{displayKey(keymap.mark_out)}</kbd>} 设范围
        {keymap[placementAction] && (
          <>
            　<kbd>{displayKey(keymap[placementAction])}</kbd> 加到时间线
          </>
        )}
      </p>
    </div>
  );
  const parameters = selected ? (
    <div className="zc-panel-body zc-media-info" data-editor-region="media" key={selected.id}>
      {config && selected.kind !== "audio" && (
        <img className="zc-media-cover" alt="素材封面" src={mediaUrl(config, "thumb", selected.id, middle(selected))} />
      )}
      <fieldset className="zc-palette" aria-label="主色">
        {colors.map((color, i) => (
          <button
            type="button"
            key={`${i}-${color}`}
            style={{ background: color }}
            title={color}
            aria-label={`复制色值 ${color}`}
            onClick={() => {
              void (async () => {
                try {
                  await navigator.clipboard.writeText(color);
                } catch {
                  setError("无法复制色值");
                }
              })();
            }}
          />
        ))}
      </fieldset>
      <h3>{selected.name ?? "未命名素材"}</h3>
      <section className="zc-media-group">
        <h4>基本信息</h4>
        <dl>
          <dt>评分</dt>
          <dd>
            <fieldset aria-label="评分" className="zc-stars">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  type="button"
                  key={n}
                  aria-label={`${n} 星`}
                  aria-pressed={(selected.organize?.rating ?? 0) >= n}
                  disabled={busy}
                  onClick={() => organize("rating", selected.organize?.rating === n ? 0 : n)}
                >
                  ★
                </button>
              ))}
            </fieldset>
          </dd>
          {selected.kind === "audio" ? (
            <>
              <dt>采样率</dt>
              <dd>{selected.audio?.sample_rate ?? "—"} Hz</dd>
              <dt>声道</dt>
              <dd>{selected.audio?.channels ?? "—"}</dd>
            </>
          ) : (
            <>
              <dt>尺寸</dt>
              <dd>{selected.video ? `${selected.video.width} × ${selected.video.height}` : "—"}</dd>
            </>
          )}
          {selected.kind === "video" && (
            <>
              <dt>帧率</dt>
              <dd>{selected.video ? `${selected.video.rate} 帧/秒` : "—"}</dd>
            </>
          )}
          {selected.kind !== "image" && (
            <>
              <dt>时长</dt>
              <dd>{durationText(selected)}</dd>
            </>
          )}
          <dt>格式</dt>
          <dd>{selected.name?.split(".").at(-1)?.toUpperCase()}</dd>
          <dt>卷名</dt>
          <dd>{selected.reel ?? "—"}</dd>
          {selected.kind !== "image" && (
            <>
              <dt>选中范围</dt>
              <dd>
                {range &&
                  timecode(range.source_start, {
                    edit_rate: selected.kind === "video" ? (selected.video?.rate ?? "25") : "25",
                    start_timecode: selected.start_timecode ?? "00:00:00:00",
                    drop_frame: Boolean(selected.start_timecode?.includes(";")),
                  } as ProjectView)}{" "}
                · {range && durationText({ ...selected, kind: "video", duration: range.duration })}
              </dd>
            </>
          )}
          <dt>时间线使用</dt>
          <dd>{used(selected)} 段</dd>
        </dl>
      </section>
      {(["tags", "folders"] as const).map((field) => (
        <section className="zc-media-group" key={`${selected.id}-${field}`}>
          <h4>{field === "tags" ? "标签" : "文件夹"}</h4>
          <div className="zc-media-tags">
            {(field === "folders" ? joinedFolders : selected.organize?.tags)?.map((v) => (
              <span key={v} className="zc-chip is-sm">
                {field === "folders" && <Icon name="folder" />}
                {v}
                <button
                  type="button"
                  aria-label={`删除${field === "tags" ? "标签" : "文件夹"} ${v}`}
                  disabled={busy}
                  onClick={() =>
                    field === "folders"
                      ? void changeFolders(v, true)
                      : organize(
                          "tags",
                          selected.organize?.tags?.filter((s) => s !== v),
                        )
                  }
                >
                  ×
                </button>
              </span>
            ))}
            <AddValue
              disabled={busy}
              label={field === "tags" ? "添加标签" : "添加文件夹"}
              options={field === "folders" ? folders : undefined}
              commit={(v) =>
                field === "folders"
                  ? void changeFolders(v)
                  : organize("tags", [...new Set([...(selected.organize?.tags ?? []), ...splitValues(v)])])
              }
            />
          </div>
        </section>
      ))}
      <Field
        disabled={busy}
        label="注释"
        placeholder="添加注释"
        value={selected.organize?.note ?? ""}
        commit={(v) => organize("note", v)}
      />
      <Field
        disabled={busy}
        label="来源链接"
        placeholder="http://"
        value={selected.organize?.link ?? ""}
        commit={(v) => organize("link", v)}
      />
      <button type="button" className="zc-btn" disabled={busy || !canPlace} onClick={() => place()}>
        加到时间线 {keymap[placementAction] && <kbd>{displayKey(keymap[placementAction])}</kbd>}
      </button>
      {isDesktop() && selected.path && (
        <button
          type="button"
          className="zc-btn"
          onClick={() => {
            void revealItemInDir(selected.path ?? "").catch(() => setError("无法在访达中显示素材"));
          }}
        >
          在访达中显示
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  ) : (
    <p className="zc-muted">选择一份素材</p>
  );
  return { header, library, parameters, selected };
}

import { div, mul, rational } from "./timeline.js";

export function RangeBar({ media, state }: { media: MediaView; state: UiState }) {
  const range = mediaRange(media, state);
  const total = parseRational(mediaDuration(media), true);
  if (total.numerator === 0n) return null;
  const percent = (value: string) => {
    const r = mul(div(parseRational(value, true), total), rational(100n));
    return Number(r.numerator) / Number(r.denominator);
  };
  return (
    <span
      className="zc-media-range"
      style={{ left: `${percent(range.source_start)}%`, width: `${percent(range.duration)}%` }}
    />
  );
}
