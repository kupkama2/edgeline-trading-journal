import type { AccountView, Board } from "./accounts";
import { ACCOUNTS } from "./accounts";
import type { FollowTrade, OwnitLive } from "./ownit-follow";

// Pre-upgrade documents have no observation of the held stop or working remainder.
type Seen = FollowTrade & { observedStop?:number; pendingQty?:number; pendingStop?:number };
const old = (at:number|undefined|null, now:number, max:number) => !at || at>now+30_000 || now-at>max;

export function followerView(doc:OwnitLive, now:number):AccountView {
  const view:AccountView = {id:"ownit", on:doc.on, at:doc.readAt ?? null, halted:doc.halted ?? doc.note, rows:[], cells:{}};
  for (const t of doc.trades as Seen[]) {
    // An intention or an add-on acknowledgement cannot establish a resting order.
    if (t.state!=="resting" && t.state!=="open") continue;
    const open=t.state==="open";
    const side=t.long ? "long" : "short";
    const seen=t.display;
    const stale=old(seen?.at,now,90_000) || !!doc.note;
    const held=open ? t.left ?? 0 : 0;
    const waiting=open ? t.pendingQty ?? seen?.waiting ?? 0 : seen?.waiting ?? t.size;
    const entry=open ? t.fill ?? t.entry : t.entry;
    const stop=open ? t.observedStop ?? seen?.stop : seen?.limitStop;
    const target=open ? seen?.target : seen?.limitTarget;
    const limitStop=t.pendingStop ?? seen?.limitStop;
    const sign=t.long ? 1 : -1;
    const unit=t.size>0 ? t.risk/t.size : 0;
    const mark=stale ? undefined : seen?.mark;
    const protection=stop && held>0 ? (entry-stop)*sign*held : null;
    const why=[stale && "Last reading only", open && protection==null && "Stop unconfirmed",
      waiting>0 && !limitStop && "Waiting risk estimated from ticket"].filter(Boolean).join(" · ");
    view.rows.push({id:t.id, source:t.source, instrument:t.coin, coin:t.coin, entry, stop:stop ?? null,
      target:target ?? null, side, from:t.openedAt ?? t.at, riskUnit:unit});
    view.cells[t.id]={
      state:open ? "open" : "order", unit:t.risk, refs:[{id:t.id}], why:why || undefined,
      open:open ? protection : undefined,
      rest:waiting*Math.max(0,limitStop ? (t.entry-limitStop)*sign : unit),
      pnl:open && mark && held ? (mark-entry)*sign*held : undefined,
      follower:{coin:t.coin,side,entry,size:held,mark,stop,target,limit:t.entry,waiting,limitStop,
        limitTarget:seen?.limitTarget,opened:t.openedAt,stale},
    };
  }
  return view;
}

export function executionHealth(board:Board,now:number) {
  return board.accounts.filter(a=>!a.own && (a.on || a.live || a.halted || a.extra)).map(a=>{
    const stale=old(a.at,now,a.id==="ownit" ? 90_000 : 360_000) ||
      (a.id==="ownit" && board.rows.some(r=>r.cells.ownit?.follower?.stale));
    const issues=[a.halted,stale && "Stale",a.unknown && a.unknown+" stop unconfirmed",
      a.extra && a.extra+" untracked",!a.on && !a.halted && "Entries off"].filter(Boolean);
    return {id:a.id,name:ACCOUNTS[a.id],at:a.at,stale,attention:!!issues.length,
      status:issues.join(" · ") || "Fresh read"};
  });
}
