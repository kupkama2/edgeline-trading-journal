import { storageFor } from "./storage";

/**
 * The account's storage for this request.
 *
 * Every handler goes through here rather than a module-level singleton, which is what makes cross-account reads
 * impossible to write: there is no storage object in a route file that isn't tied to the signed-in user.
 * requireUser has already run (see setupAuth), so a missing id is a wiring bug, not a request a visitor can make —
 * hence the throw rather than a 401.
 */
export function store(req: { userId?: number }) {
  if (!req.userId) throw new Error("no account on request — auth middleware missing");
  return storageFor(req.userId);
}
