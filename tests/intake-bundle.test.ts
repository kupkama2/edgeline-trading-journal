import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { inspectBundle } from "../server/intake-bundle";

it("checks content hashes, prior context and first readings offline without printing records", () => {
  const root = mkdtempSync(join(tmpdir(),"preflight-"));
  try {
    mkdirSync(join(root,"media"));
    const bytes = Buffer.from("89504e470d0a1a0a00000000","hex");
    const file = createHash("sha256").update(bytes).digest("hex") + ".png";
    const path = join(root,"media",file);
    writeFileSync(path,bytes);
    const at = "2026-01-01T10:00:00Z";
    const row = {id:"a",coach:"one",kind:"original",at,receivedAt:at,text:"",parents:[],media:[file],
      missingMedia:0,baseline:{model:"saved",reading:{kind:"noise"}}};
    const reply = {...row,id:"b",kind:"reply",at:"2026-01-01T11:00:00Z",receivedAt:"2026-01-01T11:00:01Z",
      text:"change",media:[],parents:["a"]};
    const check = (rows: object[]) => {
      writeFileSync(join(root,"events.jsonl"),rows.map(r => JSON.stringify(r)).join("\n"));
      return inspectBundle(root);
    };
    expect(check([row,reply])).toMatchObject({comparable:2,missingImages:0});
    writeFileSync(path,Buffer.concat([bytes,Buffer.from("changed")]));
    const out = check([row, row, {...reply,parents:["missing","b"],baseline:undefined}, {...row,id:"c",media:["../bad.jpg"]}]);
    expect(out).toMatchObject({invalid:2,missingImages:1,missingParents:1,lateParents:1,withoutBaseline:1,comparable:0,noContent:1});
    expect(JSON.stringify(out)).not.toContain("change");
  } finally { rmSync(root,{recursive:true,force:true}); }
});
