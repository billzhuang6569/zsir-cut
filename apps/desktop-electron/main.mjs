import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from "electron";
import { desktopDevUrl, launch, parseHostConfig, root } from "./runtime.mjs";

let host;
let closing = false;
let exitCode = 0;

function fail(error) {
  if (closing) return;
  console.error("桌面版启动或宿主运行失败：", error.message);
  exitCode = 1;
  if (host) app.quit();
  else app.exit(exitCode);
}

async function startHost() {
  const node = process.env.ZCUT_NODE_BIN || "node";
  const version = execFileSync(node, ["--version"], { encoding: "utf8", timeout: 5000 }).trim();
  if (!version.startsWith("v24.")) throw new Error(`app-host 需要 Node.js 24，当前为 ${version}`);
  const args = [join(root, "packages/app-host/dist/index.js"), "--desktop"];
  if (process.env.ZCUT_PROJECT) args.push("--project", process.env.ZCUT_PROJECT);
  const server = launch(node, args, {
    cwd: root,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    stdio: ["pipe", "pipe", "inherit"],
  });
  host = server;
  const output = createInterface({ input: server.child.stdout, crlfDelay: Infinity });
  const exited = server.exited.then(([code, signal]) => {
    throw new Error(`app-host 已退出（${signal ?? code}）`);
  });
  void exited.catch(fail);
  try {
    const [line] = await Promise.race([once(output, "line", { signal: AbortSignal.timeout(30000) }), exited]);
    return parseHostConfig(line);
  } finally {
    output.close();
    // The host also uses stdout for MCP messages. Keep draining it after the handshake.
    server.child.stdout.resume();
  }
}

function openWindow(devUrl, config) {
  nativeTheme.themeSource = "dark";
  const window = new BrowserWindow({
    title: "庄Sir剪辑助手",
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 700,
    backgroundColor: "#0A0A0A",
    webPreferences: {
      preload: fileURLToPath(new URL("./preload.cjs", import.meta.url)),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const trusted = (event) =>
    event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame &&
    URL.parse(event.senderFrame?.url ?? "")?.origin === devUrl.origin;

  ipcMain.on("zcut:host:config", (event) => {
    event.returnValue = trusted(event) ? config : null;
  });
  const handle = (name, action) => {
    ipcMain.handle(`zcut:${name}`, (event, options) => {
      if (!trusted(event)) throw new Error("窗口无权调用桌面接口");
      return action(options);
    });
  };
  handle("open-dialog", async ({ directory, multiple, canCreateDirectories = true, ...options }) => {
    const properties = [directory ? "openDirectory" : "openFile"];
    if (multiple) properties.push("multiSelections");
    if (canCreateDirectories) properties.push("createDirectory");
    const { canceled, filePaths } = await dialog.showOpenDialog(window, { ...options, properties });
    if (canceled) return null;
    return multiple ? filePaths : (filePaths[0] ?? null);
  });
  handle("save-dialog", async ({ canCreateDirectories = true, ...options }) => {
    const properties = canCreateDirectories ? ["createDirectory"] : [];
    const { canceled, filePath } = await dialog.showSaveDialog(window, { ...options, properties });
    return canceled ? null : (filePath ?? null);
  });
  handle("reveal-item", (path) => shell.showItemInFolder(path));

  const stayLocal = (event) => {
    if (URL.parse(event.url)?.origin !== devUrl.origin) event.preventDefault();
  };
  window.webContents.on("will-navigate", stayLocal);
  window.webContents.on("will-redirect", stayLocal);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (URL.parse(url)?.protocol === "https:") void shell.openExternal(url).catch(() => {});
    return { action: "deny" };
  });
  return window.loadURL(devUrl.href);
}

app.on("window-all-closed", () => app.quit());
app.on("before-quit", (event) => {
  if (!host) return;
  event.preventDefault();
  if (closing) return;
  closing = true;
  void host.stop().finally(() => app.exit(exitCode));
});
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => app.quit());

void app
  .whenReady()
  .then(async () => {
    const devUrl = desktopDevUrl();
    const config = await startHost();
    if (!closing) await openWindow(devUrl, config);
  })
  .catch(fail);
