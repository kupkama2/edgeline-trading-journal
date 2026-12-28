import { describe, expect, it } from "vitest";
import { boardOf } from "@shared/accounts";
import { emptyFollow, type FollowTrade } from "@shared/ownit-follow";
import { executionHealth, followerView } from "@shared/execution-health";
import { followerRows } from "@/lib/follower-rows";

const now = 1_800_000_000_000;
const t:FollowTrade = {id:"call",source:"teacher",at:now,coin:"ABC",long:true,entry:100,stop:95,target:120,
  risk:50,size:10,state:"open",left:4,fill:99,openedAt:now,display:{at:now,mark:101,stop:95,target:119,waiting:6,limitStop:94,limitTarget:121}};
const read=(trade:FollowTrade,at=now) => boardOf([followerView({...emptyFollow(),on:true,readAt:now,
  runner:"private-runner",account:"private-account",trades:[trade]},at)]);

describe("the follower on the board",()=>{
  it("distinguishes the held trade and working quantity with their own exits",()=>{
    const board=read(t);
    expect(board.open.usd).toBe(16);
    expect(board.waiting.usd).toBe(36);
    expect(JSON.stringify(board)).not.toContain("private-");
    const rows=followerRows(board);
    expect(rows.open).toMatchObject([{refs:["call"],pnl:8,price:99,stop:95,target:119,size:4}]);
    expect(rows.orders).toMatchObject([{refs:["call"],price:100,stop:94,target:121,size:6}]);
    expect(executionHealth(board,now)).toMatchObject([{attention:false}]);
  });
  it("does not claim a position or a limit on the basis of sending",()=>{
    expect(read({...t,state:"sent"}).rows).toEqual([]);
    expect(read({...t,state:"new"}).rows).toEqual([]);
    expect(read({...t,state:"done"}).rows).toEqual([]);
  });
  it("shows missing protection and stops presenting old marks as fresh",()=>{
    const old=read({...t,display:undefined});
    expect(executionHealth(old,now)).toMatchObject([{stale:true,attention:true}]);
    expect(followerRows(old).open[0]).toMatchObject({liveRisk:null,stop:null,pnl:undefined});
    const late=read(t,now+100_000);
    expect(executionHealth(late,now+100_000)[0].stale).toBe(true);
    expect(followerRows(late).open[0].pnl).toBeUndefined();
  });
  it("keeps a short's profit and protection signed correctly",()=>{
    const board=read({...t,long:false,display:{at:now,mark:97,stop:105}});
    expect(board.open.usd).toBe(24);
    expect(followerRows(board).open[0].pnl).toBe(8);
  });
});
