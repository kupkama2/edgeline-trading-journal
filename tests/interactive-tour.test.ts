import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync("client/public/" + file, "utf8");
const js = read("tour/demo.js");
const logic = js.slice(0, js.indexOf("function draw()"));

describe("anonymous trading tour", () => {
  it("uses standalone assets with no session, order, model or messaging client", () => {
    const html = read("tour.html");
    expect(html).toContain('src="/tour/demo.js"');
    expect(html).toContain('href="/tour/demo.css"');
    expect(html + js + read("tour/demo.css")).not.toMatch(/<iframe|\/api\/|\/demo\?|fetch\(|WebSocket|XMLHttpRequest|sendBeacon|localStorage|postMessage|document\.cookie/);
    expect(html).toContain("/chart?s=BTC");
  });

  it("only requests the fixed public replay on the native tour and omits credentials", () => {
    const replay = read("tour/replay.js");
    expect(read("tour.html")).toContain('src="/tour/replay.js"');
    expect(replay.match(/fetch\(/g)).toHaveLength(1);
    expect(replay).toContain('fetch("/tour/replays.json",{credentials:"omit",redirect:"error"');
    expect(replay).not.toMatch(/\/api\/|WebSocket|XMLHttpRequest|sendBeacon|localStorage|postMessage|document\.cookie/);
  });

  it("replays the same pullback, limit and exit on all chart frames", () => {
    const result = runInNewContext(logic + `
      frames.map(tf=>{
        state.tf=tf;
        return [0,3,4].map(step=>{
          state.step=step;
          const bars=market();
          return [bars.at(-1).c,Math.min(...bars.map(b=>b.l)),Math.max(...bars.map(b=>b.h))];
        });
      })`);
    for (const replay of result) expect(replay).toEqual([[68230,66800,70000],[67485,66800,70000],[68335,66800,70000]]);
  });

  it("keeps R based on original risk through a breakeven move and respects venue selection", () => {
    expect(runInNewContext(logic + `
      state.stop=entry;
      state.enabled[1]=false;
      const before=[risk(),rr(state.stop),rr(mark),rr(state.target)];
      state.enabled[0]=false;
      [...before,validRisk()]`)).toEqual([100,0,1.7,3,false]);
  });
});
