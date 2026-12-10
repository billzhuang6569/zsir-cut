import { isTauri } from "@tauri-apps/api/core";
import { PhysicalPosition } from "@tauri-apps/api/dpi";
import { type EventCallback, TauriEvent } from "@tauri-apps/api/event";
import { type DragDropEvent, getCurrentWindow } from "@tauri-apps/api/window";
import { type OpenDialogOptions, open, type SaveDialogOptions, save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir as tauriReveal } from "@tauri-apps/plugin-opener";

type SaveOptions = Pick<SaveDialogOptions, "title" | "defaultPath" | "filters" | "canCreateDirectories">;
type OpenOptions = SaveOptions & Pick<OpenDialogOptions, "directory" | "multiple">;

interface ElectronBridge {
  openDialog(options: OpenOptions): Promise<string | string[] | null>;
  saveDialog(options: SaveOptions): Promise<string | null>;
  revealItemInDir(path: string): Promise<void>;
  getPathForFile(file: File): string;
}

declare global {
  interface Window {
    __ZCUT_ELECTRON__?: ElectronBridge;
  }
}

export function isDesktop() {
  return Boolean(window.__ZCUT_ELECTRON__) || isTauri();
}

export function openDialog(options: OpenOptions & { multiple: true }): Promise<string[] | null>;
export function openDialog(options: OpenOptions & { multiple?: false }): Promise<string | null>;
export function openDialog(options: OpenOptions): Promise<string | string[] | null>;
export function openDialog(options: OpenOptions) {
  return window.__ZCUT_ELECTRON__?.openDialog(options) ?? open(options);
}

export function saveDialog(options: SaveOptions) {
  return window.__ZCUT_ELECTRON__?.saveDialog(options) ?? save(options);
}

export function revealItemInDir(path: string) {
  return window.__ZCUT_ELECTRON__?.revealItemInDir(path) ?? tauriReveal(path);
}

function listenElectronFileDrop(bridge: ElectronBridge, handler: EventCallback<DragDropEvent>) {
  let depth = 0;
  const paths = (event: DragEvent) =>
    Array.from(event.dataTransfer?.files ?? [], (file) => bridge.getPathForFile(file)).filter(Boolean);
  const position = (event: DragEvent) =>
    new PhysicalPosition(event.clientX * window.devicePixelRatio, event.clientY * window.devicePixelRatio);
  const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files");
  const enter = (event: DragEvent, files: string[]) =>
    handler({
      event: TauriEvent.DRAG_ENTER,
      id: 0,
      payload: { type: "enter", paths: files, position: position(event) },
    });
  const leave = () => handler({ event: TauriEvent.DRAG_LEAVE, id: 0, payload: { type: "leave" } });
  const onEnter = (event: DragEvent) => {
    if (!hasFiles(event)) return;
    if (depth++ === 0) enter(event, paths(event));
  };
  const onOver = (event: DragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (depth === 0) {
      depth = 1;
      enter(event, paths(event));
    }
    handler({ event: TauriEvent.DRAG_OVER, id: 0, payload: { type: "over", position: position(event) } });
  };
  const onDrop = (event: DragEvent) => {
    if (!hasFiles(event)) return;
    // Stop Chromium file navigation and let the renderer skip its browser-only fallback.
    event.preventDefault();
    const files = paths(event);
    // Chromium can withhold the FileList until the drop, even when it advertises Files during hover.
    if (files.length) {
      if (depth === 0) enter(event, files);
      handler({
        event: TauriEvent.DRAG_DROP,
        id: 0,
        payload: { type: "drop", paths: files, position: position(event) },
      });
    } else if (depth > 0) leave();
    depth = 0;
  };
  const onLeave = () => {
    if (depth > 0 && --depth === 0) leave();
  };
  window.addEventListener("dragenter", onEnter, true);
  window.addEventListener("dragover", onOver, true);
  window.addEventListener("drop", onDrop, true);
  window.addEventListener("dragleave", onLeave, true);
  return () => {
    window.removeEventListener("dragenter", onEnter, true);
    window.removeEventListener("dragover", onOver, true);
    window.removeEventListener("drop", onDrop, true);
    window.removeEventListener("dragleave", onLeave, true);
  };
}

export function listenFileDrop(handler: EventCallback<DragDropEvent>, onError: () => void) {
  const bridge = window.__ZCUT_ELECTRON__;
  if (bridge) return listenElectronFileDrop(bridge, handler);

  let active = true;
  let unlisten: (() => void) | undefined;
  if (isTauri())
    void getCurrentWindow()
      .onDragDropEvent((event) => {
        if (active) handler(event);
      })
      .then((stop) => {
        if (active) unlisten = stop;
        else stop();
      })
      .catch(() => {
        if (active) onError();
      });
  return () => {
    active = false;
    unlisten?.();
  };
}
