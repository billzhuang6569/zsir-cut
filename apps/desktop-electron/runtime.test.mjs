import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHostConfig } from "./runtime.mjs";

const token = "abcdef01".repeat(8);

test("parses the app-host port and token from its first line", () => {
  assert.deepEqual(parseHostConfig(`14201 ${token}\r\n`), { port: 14201, token });
});

test("rejects invalid ports, credentials and extra output without leaking the token", () => {
  for (const line of [
    "",
    `0 ${token}`,
    `65536 ${token}`,
    `1.5 ${token}`,
    `14201\n${token}`,
    "14201 invalid",
    `14201 ${token} unexpected`,
    `warning\n14201 ${token}`,
  ]) {
    assert.throws(() => parseHostConfig(line), { message: "宿主进程返回的连接信息无效" });
  }
});
