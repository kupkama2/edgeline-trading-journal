import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { intakeBodySchema } from "../shared/call-sheet-intake";

it("recovers a tab opened before setup, retries malformed replies and respects channel scope", async () => {
  const menu: Record<string,()=>void> = {};
  const settings: Record<string,string> = {};
  const timers: Record<number,()=>void> = {};
  const messages: string[] = [];
  const posts: string[] = [];
  const location = {pathname:"/channels/111/222",origin:"https://discord.com"};
  const item = {id:"chat-messages-222-333",querySelector:(key:string) => key.startsWith("#message-content") ?
    {innerText:"Sample",querySelectorAll:() => []} : key.includes("datetime") ? {getAttribute:()=>"2025-01-01T00:00:00Z"} : null};
  const tick = () => new Promise(resolve => setImmediate(resolve));
  let beats = 0;
  runInNewContext(readFileSync("tools/call-sheet-intake.user.js","utf8"),{
    location,document:{title:"x".repeat(300),body:{},querySelectorAll:()=>[item]},
    alert:(s:string)=>messages.push(s),prompt:(s:string)=>s.includes("address") ? "https://sample.onrender.com" : "private",
    GM_registerMenuCommand:(key:string,fn:()=>void)=>menu[key]=fn,
    GM_getValue:(key:string,d:string)=>settings[key] ?? d,
    GM_setValue:(key:string,v:string)=>settings[key]=v,
    GM_xmlhttpRequest:({url,data,onload}:any)=>{
      let responseText = '{"data":{"channels":{"222":{}}}}';
      if (url.endsWith("/heartbeat")) { beats++; responseText='{"ok":true}'; }
      if (url.endsWith("/intake")) {
        posts.push(data);
        responseText=posts.length===1 ? "<html>" : '{"received":1,"stored":1}';
      }
      onload({status:200,responseText});
    },
    MutationObserver:class {observe(){}},
    setTimeout:()=>1,setInterval:(fn:()=>void,ms:number)=>timers[ms]=fn,
  });
  await tick();
  timers[3000]();
  menu["Set Edgeline address"]();
  menu["Set Edgeline token"]();
  await tick();
  expect(beats).toBe(1);
  for (let i=0;i<3;i++) { timers[3000](); await tick(); }
  expect(posts).toHaveLength(2);
  expect(posts[0]).toEqual(posts[1]);
  expect(JSON.parse(posts[0]).posts[0].postedAt).toBe("2025-01-01T00:00:00.000Z");
  expect(intakeBodySchema.safeParse(JSON.parse(posts[0])).success).toBe(true);
  location.pathname="/channels/111/444";
  timers[3000]();
  menu["Reader status"]();
  expect(messages[0]).toContain("outside");
  expect(messages[0]).toContain("1 newly saved");
  expect(messages[0]).not.toContain("private");
  expect(beats).toBe(1);
});
