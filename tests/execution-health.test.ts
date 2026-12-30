import { expect, it } from "vitest";
import { boardOf, ownitView } from "@shared/accounts";
import { emptyFollow, FOLLOW, type FollowTrade } from "@shared/ownit-follow";
import { executionHealth } from "@shared/execution-health";
const now=1_800_000_000_000;
const t:FollowTrade={id:"call",source:"teacher",at:now,coin:"ABC",long:true,entry:100,stop:95,target:120,
  risk:50,size:10,state:"open",left:4,fill:99,openedAt:now};
const read=(trade:FollowTrade)=>boardOf([ownitView({...emptyFollow(),on:true,readAt:now,trades:[trade]},now)]);
it("distinguishes fresh reads, staleness and unknown protection",()=>{
  expect(executionHealth(read(t),now)).toMatchObject([{attention:false}]);
  expect(executionHealth(read(t),now+100_000)).toMatchObject([{stale:true,attention:true}]);
  expect(executionHealth(read({...t,bare:FOLLOW.gone}),now)[0].status).toContain("stop unconfirmed");
  expect(executionHealth(boardOf([]),now)).toEqual([]);
});
it("never marks an unread or halted session healthy",()=>{
  const board=read(t);
  board.accounts[0].at=null;
  board.accounts[0].halted="Check account";
  expect(executionHealth(board,now)).toMatchObject([{attention:true,stale:true,status:"Check account · Stale"}]);
});
it("says nothing against an account that is switched off, however old its reading",()=>{
  const board=read(t);
  board.accounts[0].on=false;
  expect(executionHealth(board,now+3_600_000)).toMatchObject([{attention:false,status:"Off"}]);
  board.accounts[0].extra=1;
  expect(executionHealth(board,now)).toMatchObject([{attention:true,status:"1 untracked"}]);
});
