import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { attachRelay } from "../server/relay";

const server = createServer((_req, res) => res.end("ok"));
let port = 0;
beforeAll(async () => {
  attachRelay(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => server.close());

const upgrade = (path: string) =>
  new Promise<string>((resolve) => {
    let got = "";
    const s = connect(port, "127.0.0.1", () => s.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`));
    s.on("data", (b) => (got += b));
    s.on("error", () => {});
    s.on("close", () => resolve(got));
  });

it("hangs up on a socket request that is not the relay's, and goes on serving", async () => {
  for (const path of ["//", "/other"]) expect(await upgrade(path)).toBe("");
  expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("ok");
});
