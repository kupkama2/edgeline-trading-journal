import React, { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { venueRecord, type Origin } from "../shared/call-venues";
import { CoachLinks } from "@/components/call-sheet/coach-links";
import { TradeVenues, VenueBadges } from "@/components/call-sheet/venue-links";

beforeEach(()=>void vi.stubGlobal("React", React));
afterEach(()=>vi.unstubAllGlobals());
const mode = vi.hoisted(()=>({isPublic:false}));
vi.mock("@/lib/public-mode",()=>({usePublicMode:()=>mode}));
const origin: Origin = {kind:"trade",id:"sample:1",coach:"sample",instrument:"BTC",side:"long"};
const demo = venueRecord(1,"2026-01-01",origin,{kind:"manual",tradeId:6},[
  {id:6,account:"Test",externalId:"hl-order:Test:1",terminal:null,paper:false,symbol:"BTC",direction:"long",status:"pending"},
])!;
const ownit = venueRecord(2,"2026-01-02",origin,{kind:"ownit",submitted:1,total:2},[])!;

it("keeps links off button rows and never turns a bridge receipt into a fill",()=>{
  const html = (linked:boolean)=>renderToStaticMarkup(h(VenueBadges,{rows:[demo,ownit],linked}));
  expect(html(false)).not.toContain("href");
  expect(html(true)).toContain('href="#/trade/6"');
  expect(html(true)).toContain("Ownit submitted 1/2");
  expect(html(true)).toContain("fill unknown");
});
it("links both ways only for the owner and hides even cached links in public mode",()=>{
  const client = new QueryClient({defaultOptions:{queries:{queryFn:async()=>null}}});
  client.setQueryData(["/api/session"],{admin:true});
  client.setQueryData(["/api/call-sheet/venue-links"],[demo,ownit]);
  const html=()=>renderToStaticMarkup(h(QueryClientProvider,{client},
    h(TradeVenues,{id:origin.id}),h(CoachLinks,{journalIds:[6]})));
  try {
    expect(html()).toContain("#/calls/traders/trade%3Asample%3A1");
    expect(html()).toContain("Hyperliquid waiting");
    mode.isPublic=true;
    expect(html()).toBe("");
    mode.isPublic=false;
    client.setQueryData(["/api/session"],{admin:false});
    expect(html()).toBe("");
  } finally { mode.isPublic=false; client.clear(); }
});
