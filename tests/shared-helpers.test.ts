import { describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { rewardToRisk } from "../shared/missed";

describe("reward to risk", () => {
  it("is the target's distance in R, either side", () => {
    expect(rewardToRisk(100, 90, 130)).toBe(3);
    expect(rewardToRisk(100, 110, 80)).toBe(2);
  });
  it("is nothing without a stop or target, or with the stop at the entry (never Infinity)", () => {
    expect(rewardToRisk(100, null, 130)).toBeNull();
    expect(rewardToRisk(100, 90, undefined)).toBeNull();
    expect(rewardToRisk(100, 100, 130)).toBeNull();
  });
});

describe("a door opened by a bearer token", () => {
  it("refuses a wrong token before the body is read, and lets the right one through", async () => {
    const express = (await import("express")).default;
    const { bearerOnly } = await import("../server/bearer");
    process.env.TEST_DOOR_TOKEN = "t".repeat(32);
    let bodiesRead = 0;
    const app = express();
    app.post("/door", bearerOnly("TEST_DOOR_TOKEN"), (req, _res, next) => {
      bodiesRead++;
      next();
    }, express.text({ type: () => true }), (req, res) => res.json({ got: String(req.body).length }));
    const server = createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as any).port}/door`;
    const send = (token: string) => fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: "x".repeat(1000) });
    expect((await send("wrong")).status).toBe(401);
    expect(bodiesRead).toBe(0);
    const ok = await send("t".repeat(32));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ got: 1000 });
    delete process.env.TEST_DOOR_TOKEN;
    const closed = await send("t".repeat(32));
    expect(closed.status).toBe(404);
    server.close();
  });
});
