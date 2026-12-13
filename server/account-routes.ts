/** A member's own settings: accounts and balances, preferences, styles, demons, and (for the owner) who may sign in. */
import type { Express } from "express";
import { accounts } from "./storage";
// Deliberately unscoped, and the one exception that proves the rule: the
// allowlist is consulted before there is an account to scope to. It holds no
// trade data, so the isolation guarantee is untouched.
import { invitations } from "./storage";
import { envAllowlist } from "./auth";
import { store } from "./request-store";
import { verifyKey, verifyTradingKey } from "./binance-account";
import { relayStatus } from "./relay";
import { guardRailsProblem } from "@shared/guardrails";
import { open, seal } from "./secrets";
import type { AccountSettings } from "@shared/schema";
import {
  insertMistakeTagSchema,
  insertTradingStyleSchema,
  mergeAccountsSchema,
  upsertAccountSettingsSchema,
  insertAccountBalanceSchema,
  updateUserPrefsSchema,
} from "@shared/schema";

/**
 * What the browser is told about an account's Binance key: that there is
 * one, and how it ends. The secret never leaves the server, sealed or not —
 * nothing in the client needs it, and a thing the client never receives is
 * a thing a browser extension, a screenshot or a shared screen cannot leak.
 */
const publicSettings = (a: AccountSettings) => {
  const { binanceSecret: _secret, binanceKey, hlAgentKey, ...rest } = a;
  return {
    ...rest,
    // Only that an API wallet is kept for trading; its key stays on the server.
    hlAgent: !!hlAgentKey,
    binanceKeyHint: binanceKey ? `…${binanceKey.slice(-4)}` : null,
    // The relay, when the account has one: whether it is here right now, and what it brought.
    relay: a.relayToken ? relayStatus(a.userId, a.name) : null,
    // Whether THIS server can open the sealed secret. False after a move to
    // a server with a new SESSION_SECRET: the key is there and unusable, and
    // the row should say so rather than let every read fail downstream.
    binanceKeyReadable: binanceKey && !a.relayToken ? open(_secret) != null : null,
  };
};

/**
 * Who may sign in. Owner only — everyone else gets a 404 rather than a 403,
 * so the endpoint does not confirm it exists to someone who may not use it.
 */
function ownerOnly(req: any, res: any): boolean {
  if (req.account?.isOwner) return true;
  res.status(404).json({ message: "Not found" });
  return false;
}

export function registerAccountRoutes(app: Express): void {
  app.get("/api/account-balances", async (req, res) => {
    res.json(await store(req).listAccountBalances());
  });

  app.post("/api/account-balances", async (req, res) => {
    const parsed = insertAccountBalanceSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid balance", issues: parsed.error.issues });
    if (parsed.data.at && !Number.isFinite(new Date(parsed.data.at).getTime()))
      return res.status(400).json({ message: "That is not a date" });
    res.status(201).json(await store(req).addAccountBalance(parsed.data));
  });

  app.delete("/api/account-balances/:id", async (req, res) => {
    await store(req).deleteAccountBalance(Number(req.params.id));
    res.status(204).end();
  });

  /*
   * The person's own settings. Read and written for the signed-in account
   * only — there is no id in the path, so there is nobody else's to ask for.
   */
  app.get("/api/prefs", async (req, res) => {
    res.json(await accounts.prefs(req.userId!));
  });

  app.patch("/api/prefs", async (req, res) => {
    const parsed = updateUserPrefsSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid settings", issues: parsed.error.issues });
    // The rails are judged together, as they will be after the change.
    if (parsed.data.guard) {
      const current = await accounts.prefs(req.userId!);
      const problem = guardRailsProblem({ ...current.guard, ...parsed.data.guard });
      if (problem) return res.status(400).json({ message: problem });
    }
    res.json(await accounts.setPrefs(req.userId!, parsed.data));
  });

  app.get("/api/styles", async (req, res) => {
    res.json(await store(req).listTradingStyles());
  });

  app.post("/api/styles", async (req, res) => {
    const parsed = insertTradingStyleSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid style", issues: parsed.error.issues });
    res.status(201).json(await store(req).createTradingStyle(parsed.data));
  });

  app.patch("/api/styles/:id", async (req, res) => {
    const parsed = insertTradingStyleSchema.partial().safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid style", issues: parsed.error.issues });
    const updated = await store(req).updateTradingStyle(Number(req.params.id), parsed.data);
    if (!updated) return res.status(404).json({ message: "Style not found" });
    res.json(updated);
  });

  app.delete("/api/styles/:id", async (req, res) => {
    await store(req).deleteTradingStyle(Number(req.params.id));
    res.status(204).end();
  });

  app.get("/api/account-settings", async (req, res) => {
    res.json((await store(req).listAccountSettings()).map(publicSettings));
  });

  app.put("/api/account-settings", async (req, res) => {
    const parsed = upsertAccountSettingsSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid account settings", issues: parsed.error.issues });
    const data = { ...parsed.data };
    // Taking a relay: the key, if any, leaves this server — the relay holds its own.
    if (data.relay === true) {
      data.binanceKey = null;
      delete data.binanceSecret;
    }
    if (data.binanceKey) {
      /*
       * A key is asked what it may do BEFORE it is kept, and refused if the
       * answer is anything a stolen key could spend. The check is the venue's
       * own word, not a guess from the key's shape; failing to reach the check
       * fails the key, because "probably fine" is not a permission.
       */
      if (!data.binanceSecret)
        return res.status(400).json({ message: "A key needs its secret." });
      // A testnet key is a trading key by nature: the testnet has nothing to
      // read that was not put there by trading, and nothing to lose.
      const env = data.binanceEnv ?? "live";
      const trades = env === "testnet" || data.binanceTrade === true;
      const creds = { key: data.binanceKey, secret: data.binanceSecret };
      const verdict = trades ? await verifyTradingKey(creds, env) : await verifyKey(creds);
      if (!verdict.ok) return res.status(400).json({ message: verdict.reason });
      data.binanceEnv = env;
      data.binanceTrade = trades;
      // The venue's word, kept so the terminal can say when a live trading
      // key is not locked to an IP. Null where nobody asked (read-only, testnet).
      data.binanceIpLocked = trades && env === "live" ? (verdict.restrictions?.ipRestrict ?? null) : null;
      data.binanceSecret = seal(data.binanceSecret);
    }
    res.json(publicSettings(await store(req).upsertAccountSettings(data)));
  });

  /*
   * An evaluation that passed, folded into the funded account it became.
   * The trades that got you there are real and belong in the record; they
   * were only ever logged under the name the account had at the time.
   */
  app.post("/api/account-settings/merge", async (req, res) => {
    const parsed = mergeAccountsSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid merge", issues: parsed.error.issues });
    const { from, into } = parsed.data;
    if (from.trim().toLowerCase() === into.trim().toLowerCase())
      return res.status(400).json({ message: "That is the same account." });
    const moved = await store(req).mergeAccounts(from, into);
    res.json({ ok: true, moved });
  });

  app.get("/api/mistake-tags", async (req, res) => {
    res.json(await store(req).listMistakeTags());
  });

  app.post("/api/mistake-tags", async (req, res) => {
    const parsed = insertMistakeTagSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid tag", issues: parsed.error.issues });
    res.status(201).json(await store(req).createMistakeTag(parsed.data));
  });

  app.patch("/api/mistake-tags/:id", async (req, res) => {
    const parsed = insertMistakeTagSchema.partial().safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ message: "Invalid tag", issues: parsed.error.issues });
    const updated = await store(req).updateMistakeTag(Number(req.params.id), parsed.data);
    if (!updated) return res.status(404).json({ message: "Tag not found" });
    res.json(updated);
  });

  app.delete("/api/mistake-tags/:id", async (req, res) => {
    await store(req).deleteMistakeTag(Number(req.params.id));
    res.status(204).end();
  });

  app.get("/api/members", async (req, res) => {
    if (!ownerOnly(req, res)) return;
    const [accountsList, invited] = await Promise.all([
      invitations.members(),
      invitations.list(),
    ]);
    const joined = new Set(accountsList.map((u) => u.email.trim().toLowerCase()));
    res.json({
      members: accountsList.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        picture: u.picture,
        isOwner: u.isOwner,
        lastLoginAt: u.lastLoginAt,
      })),
      // Invited but never signed in. Shown separately because "invited" and
      // "using it" are different states and conflating them hides whether the
      // person ever actually got in.
      pending: invited.filter((i) => !joined.has(i.email)).map((i) => i.email),
      /** Env-var entries can't be removed from in here; the UI says so. */
      fromEnv: envAllowlist(),
    });
  });

  app.post("/api/members", async (req, res) => {
    if (!ownerOnly(req, res)) return;
    const email = String(req.body?.email ?? "").trim().toLowerCase();
    // Deliberately loose: Google decides what a real address is, and a typo
    // here costs nothing — an invite nobody can use is inert.
    if (!email || !email.includes("@") || email.length > 320) {
      return res.status(400).json({ message: "That does not look like an email address" });
    }
    const row = await invitations.add(email, req.userId ?? null);
    res.json({ ok: true, email: row?.email ?? email });
  });

  app.delete("/api/members/:email", async (req, res) => {
    if (!ownerOnly(req, res)) return;
    const email = String(req.params.email ?? "").trim().toLowerCase();
    const owner = req.account?.email?.trim().toLowerCase();
    // Removing yourself would lock you out of your own journal, and the owner
    // is allowed by OWNER_EMAIL anyway, so this could only ever confuse.
    if (email && email === owner) {
      return res.status(400).json({ message: "You cannot remove your own access" });
    }
    await invitations.remove(email);
    res.json({ ok: true });
  });
}
