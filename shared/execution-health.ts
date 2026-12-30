import { ACCOUNTS, type Board } from "./accounts";

/** What needs a look now: an account that stopped itself, or a position whose stop is not confirmed. The age of a
 * reading and positions nobody follows are said elsewhere on Home and on Accounts, and are normal for hours. */
export function executionHealth(board: Board) {
  return board.accounts.filter((a) => !a.own && (a.on || a.live || a.halted)).map((a) => ({
    id: a.id,
    name: ACCOUNTS[a.id],
    at: a.at,
    attention: !!a.halted || a.unknown > 0,
    status: [a.halted, a.unknown > 0 && `${a.unknown} stop${a.unknown === 1 ? "" : "s"} unconfirmed`].filter(Boolean).join(" · ") || (a.on ? "On" : "Off"),
  }));
}
