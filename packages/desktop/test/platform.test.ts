// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { isDesktop, listenFileDrop, openDialog, revealItemInDir, saveDialog } from "../src/platform.js";

const tauri = vi.hoisted(() => ({
  isTauri: vi.fn(),
  open: vi.fn(),
  save: vi.fn(),
  reveal: vi.fn(),
  listen: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: tauri.isTauri }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ onDragDropEvent: tauri.listen }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: tauri.open, save: tauri.save }));
vi.mock("@tauri-apps/plugin-opener", () => ({ revealItemInDir: tauri.reveal }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function electron() {
  const bridge = {
    openDialog: vi.fn(async () => ["/项目/片段.mov"]),
    saveDialog: vi.fn(async () => null),
    revealItemInDir: vi.fn(async () => {}),
    getPathForFile: vi.fn((file: File) => (file.name === "片段.mov" ? "/项目/片段.mov" : "")),
  };
  vi.stubGlobal("__ZCUT_ELECTRON__", bridge);
  return bridge;
}

it("uses the Electron bridge first and preserves dialog return values", async () => {
  tauri.isTauri.mockReturnValue(true);
  const bridge = electron();
  const options = { multiple: true, directory: false } as const;
  expect(isDesktop()).toBe(true);
  await expect(openDialog(options)).resolves.toEqual(["/项目/片段.mov"]);
  expect(bridge.openDialog).toHaveBeenCalledWith(options);
  await expect(saveDialog({ defaultPath: "项目.zcut.json" })).resolves.toBeNull();
  expect(bridge.saveDialog).toHaveBeenCalledWith({ defaultPath: "项目.zcut.json" });
  await revealItemInDir("/项目");
  expect(bridge.revealItemInDir).toHaveBeenCalledWith("/项目");
  expect(tauri.isTauri).not.toHaveBeenCalled();
  expect(tauri.open).not.toHaveBeenCalled();
  expect(tauri.save).not.toHaveBeenCalled();
  expect(tauri.reveal).not.toHaveBeenCalled();
});

it("falls back to Tauri and removes a listener even if registration finishes after cleanup", async () => {
  tauri.isTauri.mockReturnValue(false);
  expect(isDesktop()).toBe(false);
  tauri.isTauri.mockReturnValue(true);
  expect(isDesktop()).toBe(true);
  tauri.open.mockResolvedValue("/素材");
  tauri.save.mockResolvedValue("/工程.zcut.json");
  await expect(openDialog({ directory: true })).resolves.toBe("/素材");
  await expect(saveDialog({})).resolves.toBe("/工程.zcut.json");
  await revealItemInDir("/素材");
  expect(tauri.reveal).toHaveBeenCalledWith("/素材");

  const unlisten = vi.fn();
  tauri.listen.mockResolvedValue(unlisten);
  const handler = vi.fn();
  const stop = listenFileDrop(handler, vi.fn());
  const event = { event: "tauri://drag-leave", id: 7, payload: { type: "leave" } };
  const emit = tauri.listen.mock.calls[0]?.[0];
  emit(event);
  expect(handler).toHaveBeenCalledExactlyOnceWith(event);
  stop();
  emit(event);
  await Promise.resolve();
  expect(unlisten).toHaveBeenCalledOnce();
  expect(handler).toHaveBeenCalledOnce();
});

it("converts Electron file drags to physical coordinates and resolves paths when Chromium exposes the files", () => {
  const bridge = electron();
  vi.stubGlobal("devicePixelRatio", 2);
  const handler = vi.fn();
  const stop = listenFileDrop(handler, vi.fn());
  const drag = (type: string, files: File[] = [], types = ["Files"]) => {
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
      clientX: 20,
      clientY: 30,
      dataTransfer: { files, types },
    });
    document.body.dispatchEvent(event);
    return event;
  };
  try {
    expect(drag("dragover", [], ["text/plain"]).defaultPrevented).toBe(false);
    drag("dragenter");
    drag("dragenter");
    drag("dragleave");
    expect(drag("dragover").defaultPrevented).toBe(true);
    const file = new File([], "片段.mov");
    expect(drag("drop", [file, new File([], "virtual.mov")]).defaultPrevented).toBe(true);
    drag("dragenter");
    drag("dragleave");
    expect(handler.mock.calls.map(([event]) => event.payload)).toEqual([
      { type: "enter", paths: [], position: { type: "Physical", x: 40, y: 60 } },
      { type: "over", position: { type: "Physical", x: 40, y: 60 } },
      { type: "drop", paths: ["/项目/片段.mov"], position: { type: "Physical", x: 40, y: 60 } },
      { type: "enter", paths: [], position: { type: "Physical", x: 40, y: 60 } },
      { type: "leave" },
    ]);
    expect(bridge.getPathForFile).toHaveBeenCalledWith(file);
    expect(tauri.listen).not.toHaveBeenCalled();
  } finally {
    stop();
  }
  expect(drag("dragover").defaultPrevented).toBe(false);
  expect(handler).toHaveBeenCalledTimes(5);
});
