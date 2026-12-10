import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../../", import.meta.url));

function validPort(port) {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

export function desktopDevUrl() {
  const port = Number(process.env.ZCUT_VITE_PORT ?? 1420);
  if (!validPort(port)) throw new Error("ZCUT_VITE_PORT 必须是 1 到 65535 之间的端口号");
  return new URL(`http://127.0.0.1:${port}/`);
}

export function parseHostConfig(line) {
  const match = /^(\d{1,5})[ \t]+([a-f0-9]{64})$/i.exec(line.trim());
  const port = Number(match?.[1]);
  if (!match || !validPort(port)) throw new Error("宿主进程返回的连接信息无效");
  return { port, token: match[2] };
}

export function launch(command, args, options) {
  const child = spawn(command, args, options);
  const exited = once(child, "exit");
  // A process can fail before the caller reaches the part where it awaits exit.
  void exited.catch(() => {});
  let stopping;
  return {
    child,
    exited,
    stop(timeout = 5000) {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
      if (!stopping) {
        child.kill("SIGTERM");
        const force = setTimeout(() => child.kill("SIGKILL"), timeout);
        stopping = exited.finally(() => clearTimeout(force));
      }
      return stopping;
    },
  };
}
