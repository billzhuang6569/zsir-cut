// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import type { ProjectChanged } from "../../app-host/src/revision-events.js";
import { connectHost, requestError } from "../src/connection.js";
import { initialState } from "../src/state.js";

afterEach(() => vi.unstubAllGlobals());
it("exposes revision events to subscribers while refreshing the project and subtitle progress", async () => {
  let socket: FakeSocket | undefined;
  const requests: string[] = [];
  const messages: Record<string, unknown>[] = [];
  class FakeSocket {
    readyState = 1;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onclose = null;
    constructor() {
      socket = this;
    }
    receive(value: unknown) {
      this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(value) }));
    }
    send(raw: string) {
      const message = JSON.parse(raw);
      messages.push(message);
      requests.push(message.verb ?? message.type);
      if (message.verb === "import_media") {
        queueMicrotask(() =>
          this.receive({
            id: message.id,
            envelope: {
              ok: true,
              result: { imported: [{ media_id: "med_new" }] },
              receipt: { before: "rev_2", after: "rev_3" },
            },
          }),
        );
        return;
      }
      if (message.verb === "answer" || message.verb === "undo") {
        queueMicrotask(() =>
          this.receive({
            id: message.id,
            envelope:
              message.verb === "answer"
                ? {
                    ok: false,
                    result: { decision: { execution: { state: "failed", error: { message: "失败原因" } } } },
                    error: { code: "E_LOCKED" },
                  }
                : { ok: false, error: { code: "E_UNDO_CONFLICT", details: { keys: ["clp_a"] } } },
          }),
        );
        return;
      }
      if (message.verb === "session_approve") {
        queueMicrotask(() =>
          this.receive({
            id: message.id,
            envelope: { ok: false, error: { code: "E_CONFLICT", message: "Session replay failed" } },
          }),
        );
        return;
      }
      const result =
        message.request?.view === "brief"
          ? { project: { name: "项目", revision: { id: "rev_2", seq: 2 } }, transcripts: [] }
          : message.type === "preview_data"
            ? { media: [], cues: [], styles: [] }
            : { tracks: [], markers: [] };
      queueMicrotask(() => this.receive({ id: message.id, envelope: { ok: true, result } }));
    }
    close() {}
  }
  vi.stubGlobal("WebSocket", FakeSocket);
  const previewCache = vi.fn();
  window.addEventListener("desktop-preview-cache", previewCache);
  const project = vi.fn();
  const projectChanged = vi.fn();
  const aiChanged = vi.fn();
  const decisionsChanged = vi.fn();
  const error = vi.fn();
  const disconnect = connectHost(
    { port: 1, token: "test" },
    {
      ui: initialState,
      project,
      projectChanged,
      aiChanged,
      decisionsChanged,
      icon: vi.fn(),
      error,
    },
  );
  try {
    const status = {
      type: "preview_cache",
      segments: [{ clip_id: "c", key: "key", state: "ready" }],
      directory_ok: true,
      projects: [],
    };
    socket?.receive(status);
    expect(previewCache.mock.calls[0]?.[0].detail).toEqual(status);
    socket?.receive({
      type: "bootstrap",
      project: "/project.zcut.json",
    });
    await vi.waitFor(() => expect(project).toHaveBeenCalledTimes(2));
    project.mockClear();
    requests.length = 0;
    const payload: ProjectChanged = {
      type: "project_changed",
      target: "session",
      session_id: "ses_test",
      revision: { seq: 2, id: "rev_2" },
      verb: "edit",
      label: "草稿",
      reason: "调整开头",
      author: { kind: "agent", name: "test" },
      batch: null,
      turn: "turn_test",
      summary: { marker: { added: 1, removed: 0, changed: 0 } },
      changes: [{ key: "mrk_test", entity: "marker" }],
      truncated: false,
    };
    const subscriber = vi.fn();
    const unsubscribe = disconnect.subscribe(subscriber);
    socket?.receive(payload);
    expect(subscriber).toHaveBeenCalledExactlyOnceWith(payload);
    unsubscribe();
    expect(projectChanged).toHaveBeenCalledExactlyOnceWith(payload);
    await vi.waitFor(() => expect(project).toHaveBeenCalledTimes(1));
    expect(requests).toEqual(["inspect", "inspect", "preview_data"]);
    socket?.receive({ type: "ai_changed", refresh: true });
    await vi.waitFor(() => expect(project).toHaveBeenCalledTimes(2));
    expect(aiChanged).toHaveBeenCalledTimes(1);
    expect(projectChanged).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
    socket?.receive({ type: "decisions_changed", pending: 1, changed: ["dec_test"] });
    expect(decisionsChanged).toHaveBeenCalledOnce();
    await expect(disconnect.call("undo", {})).rejects.toMatchObject({
      code: "E_UNDO_CONFLICT",
      details: { keys: ["clp_a"] },
    });
    await expect(disconnect.call("answer", {})).rejects.toMatchObject({
      result: { decision: { execution: { state: "failed" } } },
    });
    await disconnect.call("preview_data", { session_id: "ses_test", at_revision: "rev_draft" });
    expect(messages.at(-1)).toMatchObject({ type: "preview_data", session_id: "ses_test", at_revision: "rev_draft" });
    expect(messages.at(-1)).not.toHaveProperty("verb");
    await expect(disconnect.call("import_media", { paths: ["/素材.mov"] })).resolves.toEqual({
      imported: [{ media_id: "med_new" }],
      receipt: { before: "rev_2", after: "rev_3" },
    });
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(disconnect.call("session_approve", { session_id: "ses_test" })).rejects.toMatchObject({
        code: "E_CONFLICT",
        cause: "E_CONFLICT Session replay failed",
      });
    } finally {
      diagnostic.mockRestore();
    }
  } finally {
    window.removeEventListener("desktop-preview-cache", previewCache);
    disconnect();
  }
});

it.each(["success", "failure"])("pins snapshot reads and ignores a superseded refresh's late %s", async (late) => {
  type Request = { id: string; verb?: string; type?: string; request?: Record<string, unknown>; at_revision?: string };
  const requests: Request[] = [];
  let receive: (message: unknown) => void = () => {};
  vi.stubGlobal(
    "WebSocket",
    class {
      readyState = 1;
      onmessage?: (event: MessageEvent) => void;
      constructor() {
        receive = (value) => this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(value) }));
      }
      send(raw: string) {
        requests.push(JSON.parse(raw));
      }
      close() {}
    },
  );
  const path = "/project.zcut.json";
  const publish = vi.fn();
  const error = vi.fn();
  const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  const disconnect = connectHost(
    { port: 1, token: "test" },
    { ui: initialState, project: publish, icon: vi.fn(), error },
  );
  const reply = (request: Request, result: unknown) => receive({ id: request.id, envelope: { ok: true, result } });
  const snapshotRequests = async (seq: number) => {
    const revision = { id: `rev_${seq}`, seq };
    const brief = requests.findLast((request) => request.request?.view === "brief") as Request;
    expect(brief.request).toEqual({ project: path, view: "brief" });
    reply(brief, { project: { name: "项目", revision }, transcripts: [{ id: "tr_a" }, { id: "tr_b" }] });
    await Promise.resolve();
    const reads = requests.slice(-4);
    const snapshot = { project: path, at_revision: revision.id };
    expect(reads).toMatchObject([
      { verb: "inspect", request: { ...snapshot, view: "timeline" } },
      { type: "preview_data", at_revision: revision.id },
      { verb: "inspect", request: { ...snapshot, view: "entity", id: "tr_a" } },
      { verb: "inspect", request: { ...snapshot, view: "entity", id: "tr_b" } },
    ]);
    return reads;
  };
  const replySnapshot = ([timeline, preview, ...transcripts]: Request[], seq: number) => {
    if (!timeline || !preview) throw new Error("Missing snapshot requests");
    reply(timeline, { tracks: [`timeline_${seq}`] });
    reply(preview, { media: [`preview_${seq}`] });
    for (const request of transcripts) {
      reply(request, { entity: { id: request.request?.id, media_id: `media_${seq}`, tokens: [], cues: [] } });
    }
  };
  try {
    receive({ type: "bootstrap", project: path });
    const olderReads = await snapshotRequests(1);
    receive({ type: "project_changed", revision: { id: "rev_2", seq: 2 } });
    replySnapshot(await snapshotRequests(2), 2);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
    expect(publish).toHaveBeenLastCalledWith(path, {
      name: "项目",
      revision: { id: "rev_2", seq: 2 },
      tracks: ["timeline_2"],
      media: ["preview_2"],
      transcripts: [
        { id: "tr_a", media_id: "media_2", tokens: [], cues: [] },
        { id: "tr_b", media_id: "media_2", tokens: [], cues: [] },
      ],
    });
    if (late === "success") replySnapshot(olderReads, 1);
    else receive({ id: olderReads[0]?.id, envelope: { ok: false, error: { code: "E_NOT_FOUND" } } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(publish).toHaveBeenCalledTimes(2);
    expect(error).not.toHaveBeenCalled();
  } finally {
    disconnect();
    diagnostic.mockRestore();
  }
});

it("tells the editor how to retry a locked-track edit", () => {
  expect(requestError({ ok: false, result: null, error: { code: "E_LOCKED", message: "Track is locked" } })).toBe(
    "请先在轨道头解锁相关轨道，再重试",
  );
});
