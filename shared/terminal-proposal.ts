/**
 * What the chat proposes (its propose_orders tool), checked, worded, and made into the requests the Arm button
 * under the answer sends. Pure, so the server checks the model's plan and the page arms exactly what it showed.
 * The model never chooses the risk or the account: the page adds his own (the ticket's) when he arms it.
 */
import { planLine, px } from "./terminal-rules";

type Side = "long" | "short";
interface Px {
  side: Side;
  entry: number;
  stop: number;
  target?: number;
}
export interface Proposal {
  coin: string;
  orders: Px[];
  rules: {
    if: { price?: number; at?: string; order?: number; trade?: number; on?: "filled" | "loss" | "win" | "closed" }[];
    then: { cancel_order?: number; cancel_trade?: number; place?: Px }[];
  }[];
  peg?: { side: Side; vwap: "day" | "week" | "month"; stop_distance: number; target_distance?: number };
}

const sideProblem = (o: Px, what: string): string | null => {
  const dir = o.side === "long" ? 1 : -1;
  if ((o.entry - o.stop) * dir <= 0) return `${what}: the stop is on the wrong side for a ${o.side}.`;
  if (o.target != null && (o.target - o.entry) * dir <= 0) return `${what}: the target is on the wrong side for a ${o.side}.`;
  return null;
};

/** What is wrong with the plan, in words for the model to fix; empty when it can be shown. */
export function checkProposal(p: Proposal): string[] {
  const out: string[] = [];
  if (!p.orders.length && !p.rules.length && !p.peg) out.push("There is nothing to set up.");
  p.orders.forEach((o, i) => {
    const x = sideProblem(o, `Order ${i}`);
    if (x) out.push(x);
  });
  p.rules.forEach((r, i) => {
    for (const c of r.if) {
      const kinds = [c.price != null, c.at != null, c.order != null || c.trade != null].filter(Boolean).length;
      if (kinds !== 1) out.push(`Rule ${i}: each condition is one of a price, a time, or an order with what happens to it.`);
      else if ((c.order != null || c.trade != null) && !c.on) out.push(`Rule ${i}: say what happens to the order (filled, loss, win, closed).`);
      if (c.order != null && c.order >= p.orders.length) out.push(`Rule ${i}: there is no order ${c.order}.`);
      if (c.at != null && !Number.isFinite(Date.parse(c.at))) out.push(`Rule ${i}: ${c.at} is not a time.`);
    }
    for (const a of r.then) {
      const kinds = [a.cancel_order != null, a.cancel_trade != null, a.place != null].filter(Boolean).length;
      if (kinds !== 1) out.push(`Rule ${i}: each action is one cancel or one order to place.`);
      if (a.cancel_order != null && a.cancel_order >= p.orders.length) out.push(`Rule ${i}: there is no order ${a.cancel_order}.`);
      if (a.place) {
        const x = sideProblem(a.place, `Rule ${i}'s order`);
        if (x) out.push(x);
      }
    }
  });
  return out;
}

const pxLine = (o: Px) => planLine({ long: o.side === "long", entry: o.entry, stop: o.stop, target: o.target ?? null });
const ref = (p: Proposal, order?: number, trade?: number) => (order != null ? pxLine(p.orders[order]).replace(/ stop .*$/, "") : `trade ${trade}`);
const on = { filled: "fills", loss: "fails", win: "wins", closed: "ends" } as const;

/** The plan one line each: the orders placed now, then each rule as if → then. */
export function proposalLines(p: Proposal): string[] {
  const m = p.coin.replace(/^.*:/, "").toUpperCase();
  const lines = p.orders.map((o) => `${m} ${pxLine(o)}`);
  for (const r of p.rules) {
    const ifs = r.if.map((c) => (c.price != null ? `${px(c.price)}` : c.at != null ? `${new Date(c.at).toISOString().slice(11, 16)} UTC` : `${ref(p, c.order, c.trade)} ${on[c.on ?? "filled"]}`));
    const then = r.then.map((a) => (a.place ? `place ${pxLine(a.place)}` : `cancel ${ref(p, a.cancel_order, a.cancel_trade)}`));
    lines.push(`${m} if ${ifs.join(" or ")} → ${then.join(", ")}`);
  }
  if (p.peg) lines.push(`${m} ${p.peg.side} on ${p.peg.vwap === "day" ? "VWAP" : `${p.peg.vwap}ly VWAP`}, stop ${px(p.peg.stop_distance)} away${p.peg.target_distance ? `, target ${px(p.peg.target_distance)} away` : ""}`);
  return lines;
}

/** The requests the Arm button sends (POST /api/terminal/rules), with his account and risk. */
export function proposalRequests(p: Proposal, his: { account: string; risk: number }): Record<string, unknown>[] {
  const plan = (o: Px) => ({ account: his.account, coin: p.coin, long: o.side === "long", entry: o.entry, stop: o.stop, target: o.target ?? null, risk: his.risk });
  const out: Record<string, unknown>[] = [];
  if (p.orders.length || p.rules.length) {
    out.push({
      kind: "when",
      coin: p.coin,
      orders: p.orders.map(plan),
      rules: p.rules.map((r) => ({
        if: r.if.map((c) => (c.price != null ? { price: c.price } : c.at != null ? { at: new Date(c.at).toISOString() } : { trade: c.order != null ? { order: c.order } : c.trade, on: c.on ?? "filled" })),
        then: r.then.map((a) => (a.place ? { place: plan(a.place) } : { cancel: a.cancel_order != null ? { order: a.cancel_order } : a.cancel_trade })),
      })),
    });
  }
  if (p.peg) out.push({ kind: "pegged_order", account: his.account, coin: p.coin, long: p.peg.side === "long", risk: his.risk, source: { vwap: p.peg.vwap }, stopOff: p.peg.stop_distance, targetOff: p.peg.target_distance ?? null });
  return out;
}
