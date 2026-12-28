import type { Board } from "@shared/accounts";
import type { Row } from "./home-trade";

export function followerRows(board:Board) {
  const open:(Row & {opened?:number})[]=[];
  const orders:Row[]=[];
  for (const row of board.rows) {
    const cell=row.cells.ownit;
    const f=cell?.follower;
    if (!cell || !f) continue;
    const source="Ownit";
    const refs=cell.refs?.map(r=>r.id);
    const base={source,refs,market:f.coin,side:f.side,href:"/calls/propr",mark:f.mark};
    if (cell.state==="open") open.push({...base, key:"ownit:"+row.id, price:f.entry, entry:f.entry,
      size:f.size || null, opened:f.opened, stop:f.stop ?? null, target:f.target ?? null,
      initialRisk:cell.unit, liveRisk:cell.open, pnl:cell.pnl, r:cell.unit && cell.pnl!=null ? cell.pnl/cell.unit : null});
    if (f.waiting>0) orders.push({...base,key:"ownit-limit:"+row.id, pending:true,kind:"entry",
      price:f.limit,entry:f.limit,size:f.waiting,stop:f.limitStop ?? null,target:f.limitTarget ?? null,
      tradeId:JSON.stringify(["ownit",row.id]),liveRisk:f.limitStop ? cell.rest : null});
  }
  return {open,orders};
}
