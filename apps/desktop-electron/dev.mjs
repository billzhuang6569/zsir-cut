import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { desktopDevUrl, launch, root } from "./runtime.mjs";

const args = process.argv.slice(process.argv[2] === "--" ? 3 : 2);
if (args.length > 1) {
  console.error("用法：pnpm electron:dev -- <工程路径>");
  process.exit(1);
}

const require = createRequire(import.meta.url);
const desktopPackage = new URL("../../packages/desktop/package.json", import.meta.url);
const fromDesktop = createRequire(desktopPackage);
const project = args[0] || process.env.ZCUT_PROJECT;
let build;
let vite;
let electron;
let interrupted = false;
for (const [signal, status] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
]) {
  process.once(signal, () => {
    interrupted = true;
    process.exitCode = status;
    void (electron?.stop(8000) ?? build?.stop());
  });
}

try {
  const url = desktopDevUrl();
  build = launch(
    process.execPath,
    [require.resolve("typescript/bin/tsc"), "-b", "packages/core", "packages/app-host"],
    {
      cwd: root,
      stdio: "inherit",
      detached: true,
    },
  );
  const [code, signal] = await build.exited;
  if (code !== 0) throw new Error(`TypeScript 编译失败（${signal ?? code}）`);
  if (!interrupted) {
    const { createServer } = fromDesktop("vite");
    vite = await createServer({
      root: fileURLToPath(new URL(".", desktopPackage)),
      server: { host: url.hostname, port: Number(url.port || 80), strictPort: true },
    });
    await vite.listen();
    vite.printUrls();
  }
  if (!interrupted) {
    electron = launch(require("electron"), [import.meta.dirname], {
      cwd: root,
      env: { ...process.env, ZCUT_PROJECT: project ? resolve(project) : "" },
      stdio: "inherit",
      detached: true,
    });
    const [code, signal] = await electron.exited;
    if (code !== 0) throw new Error(`Electron 已退出（${signal ?? code}）`);
  }
} catch (error) {
  if (!interrupted) {
    console.error("Electron Dev 启动失败：", error.message);
    process.exitCode = 1;
  }
} finally {
  await Promise.all([build?.stop(), vite?.close(), electron?.stop(8000)]);
}
