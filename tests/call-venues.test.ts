import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { rowsByReceipt, venueWords, receiptOwners, candidate, forCall, venueLabel, venueRecord, type JournalRow, type Origin, type VenueReceipt } from "../shared/call-venues";
import { registerVenueLinks, saveVenueReceipt, venueLinks } from "../server/call-venues";
import { accounts, callSheetStore, initSchema, storageFor } from "../server/storage";
import { adminOnly } from "../server/admin";

const origin: Origin = {kind:"trade", id:"test-setup", coach:"coach", instrument:"BTC", side:"long", postId:"discord__1"};
const receipt: VenueReceipt = {kind:"hl", account:"Test", coin:"BTC", orders:[{oid:121,tradeId:10},{oid:122,tradeId:null}],total:3};
const at = "2026-01-01T10:00:00Z";
const row: JournalRow = {id:10,symbol:"BTC",direction:"long",status:"pending",paper:false,account:"Test",externalId:"hl-order:Test:121",terminal:null};
const ref = JSON.stringify({account:"Test",venue:"hyperliquid",symbol:"BTC",entryOrderId:121,addOrderIds:[122]});
const resolve = (rows:JournalRow[]) => venueRecord(1,at,origin,receipt,rows)!;

describe("attribution",()=>{
  it("keeps conflicting and daily-only receipts out of price matching", () => {
    const a = resolve([row]);
    const b = { ...a, origin: { ...origin, id: "another" } };
    expect(receiptOwners([a, a])).toEqual({ "journal:10": origin.id });
    expect(receiptOwners([a, b, a])).toEqual({ "journal:10": null });
    expect(receiptOwners([{ ...a, origin: { ...origin, kind: "call" } }])).toEqual({ "journal:10": null });
  });
  it("uses explicit source references and never another post on the same market",()=>{
    const match = (postId:string) => forCall(origin,"day","coach",{instrument:"BTC",postId});
    expect(match("discord__1")).toBe(true);
    expect(match("discord__2")).toBe(false);
    expect(forCall(origin,"day","coach",{instrument:"BTC",plan:"(trades/test-setup-2)"})).toBe(false);
    expect(forCall(origin,"day","coach",{instrument:"BTC",plan:"(trades/test-setup)"})).toBe(true);
    expect(forCall(origin,"day","other",{instrument:"BTC",postId:origin.postId})).toBe(false);
    expect(candidate({...origin,instrument:"XAU"},{...row,symbol:"GOLD"})).toBe(true);
  });
  it("tracks a moved waiting order or a netted fill by identity, never price",()=>{
    const moved = resolve([{...row,externalId:"hl-order:Test:501",pausedAt:at}]);
    expect(moved.entries).toEqual([{id:10,state:"paused"}]);
    expect(moved.unresolved).toBe(1);
    const net = resolve([{...row,id:22,status:"open",externalId:null,terminal:ref}]);
    expect(net.entries).toEqual([{id:22,state:"open"}]);
    expect(net.unresolved).toBe(0);
    expect(venueLabel(net)).toBe("Hyperliquid open 2/3");
    expect(resolve([{...row,status:"closed",terminal:ref}]).entries[0].state).toBe("closed");
  });
  it("leaves a position to what opened it, though an order for another call added to it",()=>{
    const net = venueRecord(1,at,origin,{...receipt,orders:[{oid:122,tradeId:null}]} as VenueReceipt,[{...row,id:22,status:"open",externalId:null,terminal:ref}])!;
    expect(net.entries).toEqual([{id:22,state:"open",added:true}]);
    expect(receiptOwners([net])).toEqual({});
  });
  it("says one word a venue on a row, and nothing of what is over beside what is on",()=>{
    const of = (state:string,venue="Hyperliquid") => ({...resolve([row]),unresolved:0,venue,entries:[{id:1,state}]});
    expect(venueWords([of("waiting"),of("open"),of("closed"),of("closed","Binance")])).toEqual(["Hyperliquid open"]);
    expect(venueWords([of("closed"),of("closed")])).toEqual(["Hyperliquid closed"]);
  });
  it("finds the same by the ids as by going through every trade",()=>{
    const rows = [row,{...row,id:22,status:"open",externalId:null,terminal:ref},{...row,id:9,externalId:"hl-order:Test:99"},{...row,id:8,account:"Other",terminal:ref}];
    expect(rowsByReceipt(rows)(receipt).map(t=>t.id).sort()).toEqual([10,22,8]);
    expect(venueRecord(1,at,origin,receipt,rowsByReceipt(rows)(receipt))).toEqual(resolve(rows));
  });
  it("rejects ambiguity, test accounts, a conflicting fill and unrelated entries",()=>{
    const clash = {...row, status:"open", terminal:ref};
    expect(resolve([clash,{...clash,id:33}]).entries).toEqual([]);
    for (const other of [{account:"Other"},{paper:true},{direction:"short"},{symbol:"ETH"},
      {status:"open",terminal:ref.replace("121","501").replace("122","502")},
      {id:9,externalId:"hl-order:Test:99"},{terminal:JSON.stringify({...JSON.parse(ref),env:"testnet"})}]) {
      expect(resolve([{...row,...other}]).entries).toEqual([]);
    }
  });
  it("an Ownit receipt is only a submission, even if a trade exists",()=>{
    const r=venueRecord(1,at,origin,{kind:"ownit",submitted:1,total:2},[row])!;
    expect(venueLabel(r)).toBe("Ownit submitted 1/2");
    expect(r.entries).toEqual([]);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("private receipt storage",()=>{
  let server:Server, base:string, user:number, other:number, id:number;
  const send = (method:string, body?:unknown, path="",owner=true) => fetch(base+path,{
    method,headers:{"content-type":"application/json","x-test-owner":String(owner)},body:body && JSON.stringify(body) || undefined,
  });
  beforeAll(async()=>{
    await initSchema();
    const make = async(n:number)=>accounts.create({googleSub:"venue-test"+n,email:`venue-test${n}@example.test`});
    user=(await make(1)).id;
    other=(await make(2)).id;
    await callSheetStore.set("trades",origin.id,JSON.stringify({source:"coach",instrument:"BTC",side:"long",postId:origin.postId}),at);
    id=(await storageFor(user).createTrade({
      symbol:"BTC",direction:"long",size:1,sizeUnit:"base",entryPrice:100,initialStop:98,entryTime:at,status:"pending",
      account:row.account,externalId:row.externalId,paper:false,
    } as Parameters<ReturnType<typeof storageFor>["createTrade"]>[0])).id;
    const app=express();
    app.use(express.json());
    app.use((req,_res,next)=>{
      Object.assign(req,{userId:user,account:{isOwner:req.get("x-test-owner")==="true"}});
      next();
    });
    app.use("/api/call-sheet",adminOnly);
    registerVenueLinks(app);
    await new Promise<void>(resolve=>{server=app.listen(0,"127.0.0.1",resolve)});
    base=`http://127.0.0.1:${(server.address() as {port:number}).port}/api/call-sheet/venue-links`;
  });
  afterAll(async()=>{
    if (server) await new Promise<void>(resolve=>server.close(()=>resolve()));
    await callSheetStore.remove("trades",origin.id);
    await callSheetStore.remove("calls","test-venue-day");
  });

  it("blocks public access, fabricated HL acknowledgements and zero submissions",async()=>{
    expect((await send("GET",undefined,"",false)).status).toBe(404);
    expect((await send("POST",{origin,receipt})).status).toBe(400);
    expect((await send("POST",{origin,receipt:{kind:"ownit",submitted:0,total:1}})).status).toBe(400);
    expect((await send("POST",{origin:{...origin,id:"missing"},receipt:{kind:"ownit",submitted:1,total:1}})).status).toBe(409);
  });
  it("scopes manual links to one journal and leaves trading state unchanged",async()=>{
    const before = await storageFor(user).getTrade(id);
    const doc = await callSheetStore.get("trades",origin.id);
    const manual = {kind:"manual" as const,tradeId:id};
    expect(await saveVenueReceipt(other,origin,manual)).toBe(false);
    const body={origin,receipt:manual};
    expect((await send("POST",body)).status).toBe(201);
    // Picked again for another call, it moves there: one trade is of one call.
    const other2 = {...origin,id:"test-setup-2"};
    await callSheetStore.set("trades",other2.id,JSON.stringify({source:"coach",instrument:"BTC",side:"long",postId:origin.postId}),at);
    expect((await send("POST",{...body,origin:other2})).status).toBe(201);
    expect((await venueLinks(user)).map(r=>r.origin.id)).toEqual(["test-setup-2"]);
    expect((await send("POST",body)).status).toBe(201);
    await callSheetStore.remove("trades",other2.id);
    const [saved]=await venueLinks(user);
    expect(saved).toMatchObject({manual:true,venue:"Hyperliquid",entries:[{id,state:"waiting"}]});
    expect((await send("DELETE",undefined,"/"+saved.id)).status).toBe(204);
    expect(await venueLinks(user)).toEqual([]);
    expect(await storageFor(user).getTrade(id)).toEqual(before);
    expect(await callSheetStore.get("trades",origin.id)).toEqual(doc);
  });
  it("returns no account names or order IDs, and preserves server receipts",async()=>{
    await saveVenueReceipt(user,origin,{...receipt,orders:[{oid:121,tradeId:null}]});
    const result = await (await send("GET")).json();
    expect(result[0].entries).toEqual([{id,state:"waiting"}]);
    expect(JSON.stringify(result)).not.toMatch(/Test|121|externalId|terminal/);
    expect(await venueLinks(other)).toEqual([]);
    expect((await send("DELETE",undefined,"/"+result[0].id)).status).toBe(404);
    await callSheetStore.set("calls","test-venue-day",JSON.stringify({source:"coach",items:[{instrument:"BTC",postId:origin.postId}]}),at);
    const own={origin:{...origin,id:"test-venue-day",kind:"call"},receipt:{kind:"ownit",submitted:1,total:3}};
    expect((await send("POST",own)).status).toBe(201);
    expect((await venueLinks(user))[0]).toMatchObject({venue:"Ownit",submitted:1,total:3,entries:[]});
  });
});
