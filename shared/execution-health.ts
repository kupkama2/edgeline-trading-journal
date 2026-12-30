import { ACCOUNTS, type Board } from "./accounts";

/** Recency is evidence of a reading only. A halted or unprotected account needs attention even when fresh; one that
 * is switched off does not, nor does the age of its reading. */
export function executionHealth(board:Board,now:number) {
  return board.accounts.filter(a=>!a.own && (a.on || a.live || a.halted || a.extra)).map(a=>{
    const timeout=a.id==="ownit" ? a.on ? 90_000 : 600_000 : 360_000;
    const stale=!a.at || a.at>now+30_000 || now-a.at>timeout;
    const issues=[a.halted,a.on && stale && "Stale",a.unknown && a.unknown+" stop unconfirmed",
      a.extra && a.extra+" untracked"].filter(Boolean);
    return {id:a.id,name:ACCOUNTS[a.id],at:a.at,stale,attention:!!issues.length,
      status:issues.join(" · ") || (a.on ? "On" : "Off")};
  });
}
